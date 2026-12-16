//! QQ Bot inbound command gateway (C2C private chat).
//!
//! The official QQ Bot WebSocket gateway delivers `C2C_MESSAGE_CREATE` events
//! for private messages. This module connects with the credentials of the
//! configured `qqBot` notification channel, parses simple commands
//! (`/自动流菜单`, `/开始自动流 1`, `/停止自动流`, `/状态`) and drives the
//! saved instances through the same launch/stop path as the UI.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use maapetit_config::AppConfigState;
use maapetit_maa::{self as maa, EventBus, MaaState};
use maapetit_notification::qq_command_api;
use maapetit_notification::weixin;
use maapetit_notification::NotificationConfig;
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;
use uuid::Uuid;

const QQ_INTENTS_GROUP_AND_C2C: u32 = 1 << 25;

/// Callback used to ask the desktop UI to switch to an instance and start it,
/// so QQ commands take the same path as clicking「开始任务」.
pub type StartNotifier = Arc<dyn Fn(String) + Send + Sync>;

/// Callback asking the desktop UI to produce a built-in fishing summary report
/// ("progress" / "summary"); receives the request id used when the UI replies.
pub type StatNotifier = Arc<dyn Fn(&'static str, String) -> bool + Send + Sync>;

/// Where an asynchronous stats reply must be sent.
#[derive(Clone)]
enum ReplyTarget {
    Qq { app_id: String, app_secret: String, openid: String, markdown: bool },
    Weixin { binding_id: String, context_token: String },
}

struct PendingStat {
    _kind: &'static str,
    target: ReplyTarget,
    created_at: Instant,
}

const STATS_PENDING_TTL: Duration = Duration::from_secs(60);
const STATS_PENDING_LIMIT: usize = 16;

static PENDING_STATS: LazyLock<Mutex<HashMap<String, PendingStat>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn prune_pending(map: &mut HashMap<String, PendingStat>) {
    map.retain(|_, pending| pending.created_at.elapsed() < STATS_PENDING_TTL);
}

fn insert_pending(map: &mut HashMap<String, PendingStat>, id: String, pending: PendingStat) {
    prune_pending(map);
    if map.len() >= STATS_PENDING_LIMIT {
        if let Some(oldest) = map
            .iter()
            .min_by_key(|(_, pending)| pending.created_at)
            .map(|(key, _)| key.clone())
        {
            map.remove(&oldest);
        }
    }
    map.insert(id, pending);
}

fn next_active_seq() -> u64 {
    (chrono::Utc::now().timestamp_millis() as u64 % 0xFFFF_FFFF) + 1
}

async fn send_stats_timeout(target: ReplyTarget) {
    const TEXT: &str = "钓鱼统计查询超时，请稍后重试。";
    match target {
        ReplyTarget::Qq { app_id, app_secret, openid, .. } => {
            if let Ok(token) = qq_command_api::qq_access_token(&app_id, &app_secret).await {
                let _ = qq_command_api::qq_send_reply(
                    &token, &openid, None, next_active_seq(), TEXT, None, None,
                )
                .await;
                note("stats timeout reply sent");
            }
        }
        ReplyTarget::Weixin { binding_id, context_token } => {
            if weixin::binding_valid(&binding_id) {
                let _ = weixin::reply_command(&binding_id, &context_token, TEXT).await;
                note("weixin stats timeout reply sent");
            }
        }
    }
}

fn queue_stats(kind: &'static str, target: ReplyTarget, on_stats: &StatNotifier) -> String {
    let id = Uuid::new_v4().simple().to_string();
    if let Ok(mut map) = PENDING_STATS.lock() {
        insert_pending(
            &mut map,
            id.clone(),
            PendingStat { _kind: kind, target: target.clone(), created_at: Instant::now() },
        );
    }
    if !(on_stats)(kind, id.clone()) {
        if let Ok(mut map) = PENDING_STATS.lock() {
            map.remove(&id);
        }
        return id;
    }
    let timeout_id = id.clone();
    tokio::spawn(async move {
        tokio::time::sleep(STATS_PENDING_TTL).await;
        let expired = PENDING_STATS.lock().ok().and_then(|mut map| {
            map.get(&timeout_id)
                .is_some_and(|pending| pending.created_at.elapsed() >= STATS_PENDING_TTL)
                .then(|| map.remove(&timeout_id))
                .flatten()
        });
        if let Some(pending) = expired {
            send_stats_timeout(pending.target).await;
        }
    });
    id
}

/// Result of a parsed command.
enum CommandResult {
    Reply(String, Option<Value>),
    Stats(&'static str),
}

/// 把关键事件同时写进 logs/qq_gateway.log，方便在界面上看不到日志时排查。
fn note(line: &str) {
    log::info!("QQ command gateway: {line}");
    let base = maapetit_storage::get_app_data_dir().unwrap_or_else(|_| std::path::PathBuf::from("."));
    let dir = base.join("logs");
    let _ = std::fs::create_dir_all(&dir);
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("qq_gateway.log"))
    {
        use std::io::Write;
        let _ = writeln!(file, "[{}] {line}", chrono::Local::now().format("%Y-%m-%d %H:%M:%S"));
    }
}

#[derive(Clone, PartialEq, Eq)]
struct Target {
    app_id: String,
    app_secret: String,
    openid: String,
    markdown: bool,
}

/// Collect enabled QQ Bot channels that have complete credentials.
fn qq_targets(config: &AppConfigState) -> Vec<Target> {
    let snapshot = config.snapshot();
    let value = &snapshot.value;
    let project = config.loaded_project_name().unwrap_or_default().to_string();
    let mut targets = Vec::new();
    let Some(list) = value["settings"]["externalNotification"]["configs"].as_array() else {
        return targets;
    };
    for item in list {
        if item["enabled"] == false || item["type"] != "qqBot" {
            continue;
        }
        let Ok(opened) = maapetit_config::notification(&project, item) else {
            continue;
        };
        let Ok(channel) = serde_json::from_value::<NotificationConfig>(opened) else {
            continue;
        };
        let (Some(app_id), Some(app_secret), Some(openid)) =
            (channel.app_id, channel.app_secret, channel.user_openid)
        else {
            continue;
        };
        if app_id.trim().is_empty() || app_secret.trim().is_empty() || openid.trim().is_empty() {
            continue;
        }
        targets.push(Target {
            app_id,
            app_secret,
            openid,
            markdown: channel.format.as_deref() == Some("markdown"),
        });
    }
    targets
}

fn commands_enabled_value(delivery: &Value) -> bool {
    // 新键优先；旧配置只有 qqCommands 时兼容读取；都没有则默认开启
    delivery["botCommands"]
        .as_bool()
        .or_else(|| delivery["qqCommands"].as_bool())
        .unwrap_or(true)
}

/// 通知设置里的「Bot 指令控制」开关（QQ 与微信共用）。
/// 关闭时网关仍然保持在线，但收到指令只回复"已关闭"，不执行任何操作。
fn commands_enabled(config: &AppConfigState) -> bool {
    let snapshot = config.snapshot();
    commands_enabled_value(&snapshot.value["settings"]["externalNotification"]["delivery"])
}

/// 指令消息必须以 / 或全角 ／ 开头；普通聊天不处理也不回复。
fn is_command_message(content: &str) -> bool {
    let text = content.trim_start();
    text.starts_with('/') || text.starts_with('／')
}

fn command_name(content: &str) -> String {
    let text = content.trim().replace('／', "/");
    text.split_whitespace()
        .next()
        .unwrap_or("")
        .trim_start_matches('/')
        .to_lowercase()
}

/// 只用于日志的指令分类，不记录用户原文或参数。
fn command_kind(content: &str) -> &'static str {
    match command_name(content).as_str() {
        "菜单" | "自动流菜单" | "menu" | "帮助" | "help" | "?" => "menu",
        "开始" | "开始自动流" | "启动" | "start" | "sart" => "start",
        "停止" | "停止自动流" | "结束" | "stop" => "stop",
        "状态" | "status" => "status",
        "钓鱼进度" | "进度" | "钓鱼" | "fish" | "fishing" => "stats-progress",
        "钓鱼小结" | "小结" | "今日小结" | "当天小结" | "钓鱼统计" | "summary" => {
            "stats-summary"
        }
        _ => "unknown",
    }
}

/// 当前配置里是否仍然存在与这条连接完全一致的启用渠道。
fn target_still_valid(config: &AppConfigState, target: &Target) -> bool {
    qq_targets(config).into_iter().any(|current| {
        current.app_id == target.app_id
            && current.app_secret == target.app_secret
            && current.openid == target.openid
    })
}

/// Run the background command gateway forever. The caller must spawn this on the
/// shared runtime (desktop: `tauri::async_runtime::spawn`; daemon: `tokio::spawn`).
pub async fn run(
    config: Arc<AppConfigState>,
    maa_state: Arc<MaaState>,
    events: Arc<EventBus>,
    on_start: StartNotifier,
    on_stats: StatNotifier,
) {
    let mut last_key: Option<Target> = None;
    let mut missing_noted = false;
    loop {
        let target = match qq_targets(&config).into_iter().next() {
            Some(target) => {
                missing_noted = false;
                target
            }
            None => {
                if !missing_noted {
                    missing_noted = true;
                    note("未找到已启用的 QQ 机器人渠道（需要在设置→通知里绑定）");
                }
                tokio::time::sleep(Duration::from_secs(20)).await;
                continue;
            }
        };
        if last_key.as_ref() != Some(&target) {
            note(&format!("starting for appId {}", target.app_id));
            last_key = Some(target.clone());
        }
        if let Err(error) = run_gateway(&config, &maa_state, &events, &target, &on_start, &on_stats).await {
            note(&format!("stopped: {error}"));
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}

async fn run_gateway(
    config: &Arc<AppConfigState>,
    maa_state: &Arc<MaaState>,
    events: &Arc<EventBus>,
    target: &Target,
    on_start: &StartNotifier,
    on_stats: &StatNotifier,
) -> Result<(), String> {
    let token = qq_command_api::qq_access_token(&target.app_id, &target.app_secret).await?;
    let gateway = qq_command_api::qq_gateway_url(&token).await?;

    let mut request = gateway
        .as_str()
        .into_client_request()
        .map_err(|e| format!("无效的 QQ 网关地址：{e}"))?;
    request.headers_mut().insert(
        "Authorization",
        HeaderValue::from_str(&format!("QQBot {token}"))
            .map_err(|e| format!("无效的 Authorization 头：{e}"))?,
    );
    let (ws, _) = tokio_tungstenite::connect_async(request)
        .await
        .map_err(|e| format!("连接 QQ 网关失败：{e}"))?;
    let (mut write, mut read) = ws.split();
    note("connected");

    let mut heartbeat_interval = Duration::from_secs(30);
    let heartbeat = tokio::time::sleep(heartbeat_interval);
    tokio::pin!(heartbeat);
    let mut last_seq: Option<i64> = None;
    let mut msg_seq: u64 = 0;

    loop {
        tokio::select! {
            message = read.next() => {
                let Some(message) = message else { break };
                let message = message.map_err(|e| format!("QQ 网关读取失败：{e}"))?;
                match message {
                    Message::Text(text) => {
                        let Ok(payload) = serde_json::from_str::<Value>(&text) else { continue };
                        match payload["op"].as_i64() {
                            Some(10) => {
                                if let Some(ms) = payload["d"]["heartbeat_interval"].as_u64() {
                                    heartbeat_interval = Duration::from_millis(ms.max(5000));
                                }
                                let interval = heartbeat_interval;
                                heartbeat.as_mut().reset(tokio::time::Instant::now() + interval);
                                let identify = json!({
                                    "op": 2,
                                    "d": {
                                        "token": format!("QQBot {token}"),
                                        "intents": QQ_INTENTS_GROUP_AND_C2C,
                                        "shard": [0, 1],
                                        "properties": {"$os": "windows", "$browser": "maapetit", "$device": "maapetit"},
                                    }
                                });
                                write.send(Message::Text(identify.to_string())).await
                                    .map_err(|e| format!("QQ 网关 identify 失败：{e}"))?;
                            }
                            Some(0) => {
                                if let Some(seq) = payload["s"].as_i64() {
                                    last_seq = Some(seq);
                                }
                                if payload["t"].as_str() == Some("C2C_MESSAGE_CREATE") {
                                    // 换绑/删除渠道后旧连接在心跳前仍可能收到消息，先确认身份仍有效
                                    if !target_still_valid(config, target) {
                                        return Err("QQ 机器人绑定已变更，重连".into());
                                    }
                                    let event = &payload["d"];
                                    let content = event["content"].as_str().unwrap_or("");
                                    let author = event["author"]["user_openid"].as_str()
                                        .or_else(|| event["author"]["id"].as_str())
                                        .unwrap_or("");
                                    if author != target.openid.as_str() {
                                        log::debug!("QQ command gateway: ignoring message from another user");
                                        continue;
                                    }
                                    if !is_command_message(content) {
                                        // 普通私聊不解析、不记录、不回复
                                        continue;
                                    }
                                    let msg_id = event["id"].as_str().unwrap_or("");
                                    note(&format!("received command: {}", command_kind(content)));
                                    if !commands_enabled(config) {
                                        let reply = "Bot 指令控制已关闭\n请在 MaaPetit 设置 → 通知设置 中打开「Bot 指令控制」后再试。".to_string();
                                        match send_reply(&token, target, msg_id, &mut msg_seq, &reply, None).await {
                                            Ok(()) => note("reply sent (command control disabled)"),
                                            Err(error) => note(&format!("reply failed: {error}")),
                                        }
                                        continue;
                                    }
                                    match handle_command(content, config, maa_state, events, on_start, on_stats) {
                                        CommandResult::Reply(reply, keyboard) => {
                                            match send_reply(&token, target, msg_id, &mut msg_seq, &reply, keyboard).await {
                                                Ok(()) => note("reply sent"),
                                                Err(error) => note(&format!("reply failed: {error}")),
                                            }
                                        }
                                        CommandResult::Stats(kind) => {
                                            queue_stats(
                                                kind,
                                                ReplyTarget::Qq {
                                                    app_id: target.app_id.clone(),
                                                    app_secret: target.app_secret.clone(),
                                                    openid: target.openid.clone(),
                                                    markdown: target.markdown,
                                                },
                                                on_stats,
                                            );
                                        }
                                    }
                                }
                            }
                            Some(1) => {
                                let heartbeat_payload = json!({"op": 1, "d": last_seq});
                                write.send(Message::Text(heartbeat_payload.to_string())).await
                                    .map_err(|e| format!("QQ 网关心跳失败：{e}"))?;
                            }
                            Some(7) => return Err("QQ 网关要求重连".into()),
                            Some(9) => return Err("QQ 网关会话无效".into()),
                            _ => {}
                        }
                    }
                    Message::Ping(data) => {
                        let _ = write.send(Message::Pong(data)).await;
                    }
                    Message::Close(_) => return Err("QQ 网关关闭了连接".into()),
                    _ => {}
                }
            }
            _ = &mut heartbeat => {
                let heartbeat_payload = json!({"op": 1, "d": last_seq});
                if let Err(e) = write.send(Message::Text(heartbeat_payload.to_string())).await {
                    return Err(format!("QQ 网关心跳失败：{e}"));
                }
                // 配置变了（换机器人 / 改开关）就重连
                let changed = qq_targets(config).into_iter().next().as_ref() != Some(target);
                if changed {
                    return Err("QQ 机器人配置已变更，重连".into());
                }
                let interval = heartbeat_interval;
                heartbeat.as_mut().reset(tokio::time::Instant::now() + interval);
            }
        }
    }
    let _ = events;
    Err("QQ 网关断开".into())
}

async fn send_reply(
    token: &str,
    target: &Target,
    msg_id: &str,
    seq: &mut u64,
    reply: &str,
    keyboard: Option<Value>,
) -> Result<(), String> {
    match send_reply_once(token, target, msg_id, seq, reply, keyboard.clone()).await {
        Ok(()) => Ok(()),
        Err(error) if error.contains("HTTP 401") || error.contains("AccessToken") => {
            // QQ access_token 到期后旧 token 仍连接着网关，但发送会 401；换新 token 重试一次
            note("QQ access token expired; retrying reply with a fresh token");
            let fresh = qq_command_api::qq_access_token(&target.app_id, &target.app_secret).await?;
            send_reply_once(&fresh, target, msg_id, seq, reply, keyboard).await
        }
        Err(error) => Err(error),
    }
}

async fn send_reply_once(
    token: &str,
    target: &Target,
    msg_id: &str,
    seq: &mut u64,
    reply: &str,
    keyboard: Option<Value>,
) -> Result<(), String> {
    if target.markdown {
        let mut lines = reply.lines();
        let title = lines.next().unwrap_or("MaaPetit");
        let rest = lines.collect::<Vec<_>>().join("\n");
        let markdown = if rest.is_empty() {
            format!("**{title}**")
        } else {
            format!("**{title}**\n{rest}")
        };
        if let Some(rows) = keyboard.clone() {
            *seq += 1;
            if qq_command_api::qq_send_reply(token, &target.openid, Some(msg_id), *seq, reply,
                                             Some(&markdown), Some(rows)).await.is_ok() {
                return Ok(());
            }
        }
        *seq += 1;
        if qq_command_api::qq_send_reply(token, &target.openid, Some(msg_id), *seq, reply,
                                         Some(&markdown), None).await.is_ok() {
            return Ok(());
        }
    }
    *seq += 1;
    qq_command_api::qq_send_reply(token, &target.openid, Some(msg_id), *seq, reply, None, None).await
}

fn instances(config: &AppConfigState) -> Vec<(String, String)> {
    let snapshot = config.snapshot();
    let mut result = Vec::new();
    if let Some(list) = snapshot.value["instances"].as_array() {
        for item in list {
            let id = item["id"].as_str().unwrap_or_default().to_string();
            let name = item["name"].as_str().unwrap_or(&id).to_string();
            if !id.is_empty() {
                result.push((id, name));
            }
        }
    }
    result
}

fn is_running(maa_state: &MaaState, id: &str) -> bool {
    maa::get_instance_state(maa_state, id).is_ok_and(|state| state.is_running)
}

fn running_label(maa_state: &MaaState, id: &str) -> &'static str {
    if is_running(maa_state, id) { "运行中" } else { "空闲" }
}

/// 解析 1 起始的实例编号；非数字返回 None（继续按名称匹配）。
fn resolve_instance_index(arg: &str, len: usize) -> Option<Result<usize, String>> {
    let index = arg.parse::<usize>().ok()?;
    if index == 0 {
        return Some(Err(format!("编号必须从 1 开始（共 {len} 个）")));
    }
    if index > len {
        return Some(Err(format!("没有编号 {arg} 的实例（共 {len} 个）")));
    }
    Some(Ok(index - 1))
}

fn pick_instance(config: &AppConfigState, arg: &str) -> Result<(String, String), String> {
    let list = instances(config);
    if list.is_empty() {
        return Err("MaaPetit 配置里没有实例".into());
    }
    if !arg.is_empty() {
        if let Some(result) = resolve_instance_index(arg, list.len()) {
            return result.map(|index| list[index].clone());
        }
        if let Some(found) = list.iter().find(|(id, name)| id == arg || name == arg) {
            return Ok(found.clone());
        }
        return Err(format!("找不到实例：{arg}"));
    }
    let snapshot = config.snapshot();
    if let Some(active) = snapshot.value["lastActiveInstanceId"].as_str() {
        if let Some(found) = list.iter().find(|(id, _)| id == active) {
            return Ok(found.clone());
        }
    }
    Ok(list[0].clone())
}

fn button(label: &str, data: &str) -> Value {
    json!({
        "id": format!("{}-{}", label.chars().map(|c| c as u32).sum::<u32>(), data.len()),
        "render_data": {"label": label, "visited_label": label, "style": 1},
        "action": {
            "type": 2,
            "permission": {"type": 2},
            "data": data,
            "enter": true,
            "reply": false,
            "unsupport_tips": "请升级 QQ 客户端",
        }
    })
}

fn keyboard(config: &AppConfigState, maa_state: &MaaState) -> Value {
    let list = instances(config);
    let mut rows = Vec::new();
    let mut row_buttons = Vec::new();
    for (index, _instance) in list.iter().take(6).enumerate() {
        row_buttons.push(button(&format!("开始 {}", index + 1), &format!("/开始自动流 {}", index + 1)));
    }
    for chunk in row_buttons.chunks(3) {
        rows.push(json!({"buttons": chunk}));
    }
    if !rows.is_empty() {
        rows.push(json!({"buttons": [
            button("■ 停止当前", "/停止自动流"),
            button("状态", "/状态"),
            button("菜单", "/菜单"),
        ]}));
        rows.push(json!({"buttons": [
            button("钓鱼进度", "/钓鱼进度"),
            button("钓鱼小结", "/钓鱼小结"),
        ]}));
    }
    let _ = maa_state;
    Value::Array(rows)
}

fn handle_command(
    content: &str,
    config: &Arc<AppConfigState>,
    maa_state: &Arc<MaaState>,
    events: &Arc<EventBus>,
    on_start: &StartNotifier,
    on_stats: &StatNotifier,
) -> CommandResult {
    let text = content.trim().replace('／', "/");
    let mut parts = text.split_whitespace();
    let command = parts.next().unwrap_or("").trim_start_matches('/').to_lowercase();
    let arg = parts.next().unwrap_or("");

    match command.as_str() {
        "菜单" | "自动流菜单" | "menu" | "帮助" | "help" | "?" => CommandResult::Reply(
            menu_text(config.as_ref(), maa_state.as_ref()),
            Some(keyboard(config.as_ref(), maa_state.as_ref())),
        ),
        "开始" | "开始自动流" | "启动" | "start" | "sart" => CommandResult::Reply(
            start_instance(arg, config, maa_state, events, on_start),
            None,
        ),
        "停止" | "停止自动流" | "结束" | "stop" => {
            CommandResult::Reply(stop_instance(arg, config.as_ref(), maa_state.as_ref()), None)
        }
        "状态" | "status" => CommandResult::Reply(
            status_text(config.as_ref(), maa_state.as_ref()),
            Some(keyboard(config.as_ref(), maa_state.as_ref())),
        ),
        "钓鱼进度" | "进度" | "钓鱼" | "fish" | "fishing" => {
            let _ = on_stats;
            CommandResult::Stats("progress")
        }
        "钓鱼小结" | "小结" | "今日小结" | "当天小结" | "钓鱼统计" | "summary" => {
            let _ = on_stats;
            CommandResult::Stats("summary")
        }
        _ => CommandResult::Reply("未知指令，发 /菜单 看看能用什么。".into(), None),
    }
}

fn menu_text(config: &AppConfigState, maa_state: &MaaState) -> String {
    let mut lines = vec![
        "MaaPetit 指令：".to_string(),
        "/菜单              显示本菜单".into(),
        "/状态              自动流运行状态".into(),
        "/开始自动流 [编号]  启动（默认当前自动流）".into(),
        "/停止自动流        停止".into(),
        "/钓鱼进度          本轮钓鱼进度小结".into(),
        "/钓鱼小结          今日钓鱼小结".into(),
        "".into(),
        "自动流：".into(),
    ];
    for (index, (id, name)) in instances(config).iter().enumerate() {
        lines.push(format!("{}. {}  [{}]", index + 1, name, running_label(maa_state, id)));
    }
    lines.join("\n")
}

fn status_text(config: &AppConfigState, maa_state: &MaaState) -> String {
    let mut lines = vec!["MaaPetit 状态：".to_string()];
    for (index, (id, name)) in instances(config).iter().enumerate() {
        lines.push(format!("{}. {}  [{}]", index + 1, name, running_label(maa_state, id)));
    }
    lines.join("\n")
}

fn needs_admin(config: &AppConfigState, instance_id: &str) -> bool {
    let snapshot = config.snapshot();
    let Some(instance) = snapshot.value["instances"]
        .as_array()
        .and_then(|list| list.iter().find(|item| item["id"] == instance_id))
    else {
        return false;
    };
    let Some(controller_name) = instance["controllerName"].as_str() else {
        return false;
    };
    let Some(project) = config.project() else {
        return false;
    };
    project
        .controllers
        .iter()
        .any(|controller| controller["name"] == controller_name && controller["permission_required"] == true)
}

fn start_instance(
    arg: &str,
    config: &Arc<AppConfigState>,
    maa_state: &Arc<MaaState>,
    _events: &Arc<EventBus>,
    on_start: &StartNotifier,
) -> String {
    let (id, name) = match pick_instance(config.as_ref(), arg) {
        Ok(found) => found,
        Err(error) => return format!("❌ {error}"),
    };
    if is_running(maa_state.as_ref(), &id) {
        return format!("⚠️ {name} 已经在运行了");
    }
    if needs_admin(config.as_ref(), &id) && !maapetit_core::is_elevated() {
        return format!("⚠️ 启动失败：{name} 需要管理员权限，请以管理员身份运行 MaaPetit 后再试。");
    }
    // 交给桌面界面：切换到该自动流并走和「开始任务」按钮一样的启动流程
    (on_start)(id.clone());
    format!("✅ 已提交启动请求：{name}")
}

fn stop_instance(arg: &str, config: &AppConfigState, maa_state: &MaaState) -> String {
    let (id, name) = match pick_instance(config, arg) {
        Ok(found) => found,
        Err(error) => return format!("❌ {error}"),
    };
    let Ok(states) = maa::get_all_states(maa_state) else {
        return "❌ 读取运行状态失败".into();
    };
    let Some(state) = states.instances.get(&id) else {
        return format!("❌ 实例未初始化：{name}");
    };
    let Some(active) = &state.active_run else {
        return format!("当前没有在运行：{name}");
    };
    match maa::stop_task(maa_state, &id, &active.id) {
        Ok(_) => format!("✅ 已发送停止：{name}"),
        Err(error) => format!("❌ 停止失败：{error}"),
    }
}

/// 界面按内置格式生成统计文本后，按发起指令的通道把结果发回去。
pub async fn complete_stats(
    config: &Arc<AppConfigState>,
    request_id: &str,
    plain: &str,
    markdown: Option<&str>,
) -> Result<(), String> {
    let pending = PENDING_STATS
        .lock()
        .ok()
        .and_then(|mut map| map.remove(request_id));
    let Some(pending) = pending else {
        return Err("统计请求已过期".into());
    };
    if pending.created_at.elapsed() >= STATS_PENDING_TTL {
        return Err("统计请求已过期".into());
    }
    if !commands_enabled(config) {
        return Err("Bot 指令控制已关闭".into());
    }
    match pending.target {
        ReplyTarget::Qq { app_id, app_secret, openid, markdown: markdown_ok } => {
            if !qq_targets(config).into_iter().any(|current| {
                current.app_id == app_id
                    && current.app_secret == app_secret
                    && current.openid == openid
            }) {
                return Err("QQ 机器人绑定已变更".into());
            }
            let token = qq_command_api::qq_access_token(&app_id, &app_secret).await?;
            let seq = next_active_seq();
            if markdown_ok {
                if let Some(md) = markdown {
                    if qq_command_api::qq_send_reply(
                        &token, &openid, None, seq, plain, Some(md), None,
                    )
                    .await
                    .is_ok()
                    {
                        note("stats reply sent (markdown)");
                        return Ok(());
                    }
                }
            }
            qq_command_api::qq_send_reply(&token, &openid, None, seq, plain, None, None)
                .await
                .map_err(|e| e.to_string())?;
            note("stats reply sent (text)");
            Ok(())
        }
        ReplyTarget::Weixin { binding_id, context_token } => {
            if !weixin::binding_valid(&binding_id) {
                return Err("微信绑定已变更".into());
            }
            weixin::reply_command(&binding_id, &context_token, plain).await?;
            note("weixin stats reply sent");
            Ok(())
        }
    }
}

/// 微信 ClawBot 指令网关：长轮询绑定用户的私聊消息，执行 /菜单 等指令。
pub async fn run_weixin(
    config: Arc<AppConfigState>,
    maa_state: Arc<MaaState>,
    events: Arc<EventBus>,
    on_start: StartNotifier,
    on_stats: StatNotifier,
) {
    let mut cursor = String::new();
    let mut connected_noted = false;
    let mut last_error = String::new();
    let mut last_binding: Option<String> = None;
    loop {
        match weixin::poll_commands(&cursor).await {
            Ok(None) => {
                cursor.clear();
                last_binding = None;
                connected_noted = false;
                tokio::time::sleep(Duration::from_secs(15)).await;
            }
            Ok(Some(update)) => {
                // 绑定变化时丢弃这一批并重置游标，下一次用新绑定重新拉取
                if last_binding.as_deref() != Some(update.binding_id.as_str()) {
                    let changed = last_binding.is_some();
                    last_binding = Some(update.binding_id.clone());
                    connected_noted = false;
                    if changed {
                        cursor.clear();
                        continue;
                    }
                }
                cursor = update.cursor;
                last_error.clear();
                if !connected_noted {
                    connected_noted = true;
                    note("weixin command gateway connected");
                }
                if !weixin::binding_valid(&update.binding_id) {
                    cursor.clear();
                    last_binding = None;
                    connected_noted = false;
                    continue;
                }
                for message in update.messages {
                    let text = message.text.trim();
                    // 只响应斜杠指令，普通聊天/历史校验码直接忽略
                    if !is_command_message(text) {
                        continue;
                    }
                    note(&format!("weixin received command: {}", command_kind(text)));
                    if !commands_enabled(&config) {
                        let _ = weixin::reply_command(
                            &update.binding_id,
                            &message.context_token,
                            "Bot 指令控制已关闭\n请在 MaaPetit 设置 → 通知设置 中打开「Bot 指令控制」后再试。",
                        )
                        .await;
                        continue;
                    }
                    if !weixin::binding_valid(&update.binding_id) {
                        cursor.clear();
                        last_binding = None;
                        connected_noted = false;
                        break;
                    }
                    match handle_command(text, &config, &maa_state, &events, &on_start, &on_stats) {
                        CommandResult::Reply(reply, _) => {
                            if let Err(error) = weixin::reply_command(
                                &update.binding_id,
                                &message.context_token,
                                &reply,
                            )
                            .await
                            {
                                note(&format!("weixin reply failed: {error}"));
                            }
                        }
                        CommandResult::Stats(kind) => {
                            queue_stats(
                                kind,
                                ReplyTarget::Weixin {
                                    binding_id: update.binding_id.clone(),
                                    context_token: message.context_token.clone(),
                                },
                                &on_stats,
                            );
                        }
                    }
                }
            }
            Err(error) => {
                connected_noted = false;
                if error != last_error {
                    note(&format!("weixin command gateway: {error}"));
                    last_error = error;
                }
                tokio::time::sleep(Duration::from_secs(10)).await;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn command_messages_require_slash_prefix() {
        for text in ["/菜单", "／菜单", "  /start", "／钓鱼小结"] {
            assert!(is_command_message(text), "{text}");
        }
        for text in ["菜单", "开始", "停止", "start", "stop", "", "   ", "你好/菜单"] {
            assert!(!is_command_message(text), "{text}");
        }
    }

    #[test]
    fn command_kind_does_not_need_arguments() {
        assert_eq!(command_kind("/菜单"), "menu");
        assert_eq!(command_kind("／开始自动流 2"), "start");
        assert_eq!(command_kind("/sart"), "start");
        assert_eq!(command_kind("/stop"), "stop");
        assert_eq!(command_kind("/状态"), "status");
        assert_eq!(command_kind("/钓鱼进度"), "stats-progress");
        assert_eq!(command_kind("/钓鱼统计"), "stats-summary");
        assert_eq!(command_kind("/unknown-argument-secret"), "unknown");
    }

    #[test]
    fn instance_index_is_one_based() {
        assert_eq!(resolve_instance_index("1", 3), Some(Ok(0)));
        assert_eq!(resolve_instance_index("3", 3), Some(Ok(2)));
        assert!(resolve_instance_index("0", 3).unwrap().is_err());
        assert!(resolve_instance_index("4", 3).unwrap().is_err());
        assert!(resolve_instance_index("name", 3).is_none());
        assert!(resolve_instance_index("", 3).is_none());
    }

    #[test]
    fn old_and_new_command_switch_agree() {
        assert!(commands_enabled_value(&json!({})));
        assert!(commands_enabled_value(&json!({"qqCommands": true})));
        assert!(!commands_enabled_value(&json!({"qqCommands": false})));
        assert!(commands_enabled_value(&json!({"botCommands": true, "qqCommands": false})));
        assert!(!commands_enabled_value(&json!({"botCommands": false, "qqCommands": true})));
    }

    #[test]
    fn pending_stats_are_pruned_and_bounded() {
        let mut map = HashMap::new();
        let old = Instant::now() - STATS_PENDING_TTL - Duration::from_secs(1);
        map.insert(
            "old".to_string(),
            PendingStat {
                _kind: "progress",
                target: ReplyTarget::Weixin {
                    binding_id: "b".into(),
                    context_token: "c".into(),
                },
                created_at: old,
            },
        );
        prune_pending(&mut map);
        assert!(map.is_empty());

        for index in 0..(STATS_PENDING_LIMIT + 5) {
            insert_pending(
                &mut map,
                format!("id-{index}"),
                PendingStat {
                    _kind: "summary",
                    target: ReplyTarget::Weixin {
                        binding_id: "b".into(),
                        context_token: "c".into(),
                    },
                    created_at: Instant::now(),
                },
            );
        }
        assert_eq!(map.len(), STATS_PENDING_LIMIT);
    }
}
