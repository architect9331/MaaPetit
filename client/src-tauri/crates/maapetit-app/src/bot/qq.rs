//! QQ Bot WebSocket gateway (inbound authentication and dispatch).

use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use maapetit_config::AppConfigState;
use maapetit_maa::MaaState;
use maapetit_notification::qq_command_api;
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;

use super::auth;
use super::channel::{
    self, commands_enabled, qq_targets, send_qq_reply, target_still_valid, QqReply, ReplyTarget,
    Target,
};
use super::command::{self, CommandAction};
use super::i18n::Lang;
use super::seen;
use super::{note, start, stats, StartNotifier, StatNotifier};

const QQ_INTENTS_GROUP_AND_C2C: u32 = 1 << 25;

/// Run the QQ command gateway forever, reconnecting on configuration changes.
pub async fn run(
    config: Arc<AppConfigState>,
    maa_state: Arc<MaaState>,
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
            note("starting QQ command gateway");
            last_key = Some(target.clone());
        }
        if let Err(error) = run_gateway(&config, &maa_state, &target, &on_start, &on_stats).await {
            note(&format!("stopped: {error}"));
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}

async fn run_gateway(
    config: &Arc<AppConfigState>,
    maa_state: &Arc<MaaState>,
    target: &Target,
    on_start: &StartNotifier,
    on_stats: &StatNotifier,
) -> Result<(), String> {
    let mut token = channel::token_for(target).await?;
    let gateway = qq_command_api::qq_gateway_url(&target.app_id, &token).await?;

    let mut request = gateway
        .as_str()
        .into_client_request()
        .map_err(|_| "无效的 QQ 网关地址".to_string())?;
    request.headers_mut().insert(
        "Authorization",
        HeaderValue::from_str(&format!("QQBot {token}"))
            .map_err(|_| "无效的 QQ Authorization 头".to_string())?,
    );
    let (ws, _) = tokio_tungstenite::connect_async(request)
        .await
        .map_err(|_| "连接 QQ 网关失败".to_string())?;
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
                let message = message.map_err(|_| "QQ 网关读取失败".to_string())?;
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
                                    .map_err(|_| "QQ 网关 identify 失败".to_string())?;
                            }
                            Some(0) => {
                                if let Some(seq) = payload["s"].as_i64() {
                                    last_seq = Some(seq);
                                }
                                if payload["t"].as_str() != Some("C2C_MESSAGE_CREATE") {
                                    continue;
                                }
                                // 换绑/删除渠道后旧连接在心跳前也可能收到消息，先确认身份仍有效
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
                                if !command::is_command_message(content) {
                                    // 普通私聊不解析、不记录、不回复
                                    continue;
                                }
                                let msg_id = event["id"].as_str().unwrap_or("");
                                if !seen::claim_inbound("qq", msg_id) {
                                    log::debug!("QQ command gateway: duplicate message ignored");
                                    continue;
                                }
                                note(&format!("received command: {}", command::command_kind(content)));
                                let binding_check = || target_still_valid(config, target);
                                if !commands_enabled(config) {
                                    let reply = Lang::from_config(config).commands_disabled();
                                    match send_qq_reply(QqReply {
                                        token: &mut token,
                                        target,
                                        msg_id,
                                        seq: &mut msg_seq,
                                        text: reply,
                                        markdown_override: None,
                                        keyboard: None,
                                        check: &binding_check,
                                    }).await {
                                        Ok(()) => note("reply sent (command control disabled)"),
                                        Err(error) => note(&format!("reply failed: {}", error.safe_message())),
                                    }
                                    continue;
                                }
                                let check = || target_still_valid(config, target) && commands_enabled(config);
                                match command::plan(content, config, maa_state) {
                                    CommandAction::Reply { text, keyboard } => {
                                        let keyboard = keyboard.then(|| command::keyboard(config));
                                        match send_qq_reply(QqReply {
                                            token: &mut token,
                                            target,
                                            msg_id,
                                            seq: &mut msg_seq,
                                            text: &text,
                                            markdown_override: None,
                                            keyboard,
                                            check: &check,
                                        }).await {
                                            Ok(()) => note("reply sent"),
                                            Err(error) => note(&format!("reply failed: {}", error.safe_message())),
                                        }
                                    }
                                    CommandAction::Start { id, name } => {
                                        let auth_epoch = auth::current_epoch(config);
                                        let reply = start::queue_start(
                                            Arc::clone(config),
                                            Arc::clone(maa_state),
                                            ReplyTarget::from_qq(target, msg_id, auth_epoch),
                                            &id,
                                            &name,
                                            on_start,
                                        ).await;
                                        match send_qq_reply(QqReply {
                                            token: &mut token,
                                            target,
                                            msg_id,
                                            seq: &mut msg_seq,
                                            text: &reply,
                                            markdown_override: None,
                                            keyboard: None,
                                            check: &check,
                                        }).await {
                                            Ok(()) => note("start acknowledgement sent"),
                                            Err(error) => note(&format!("start acknowledgement failed: {}", error.safe_message())),
                                        }
                                    }
                                    CommandAction::Stats(kind) => {
                                        let auth_epoch = auth::current_epoch(config);
                                        stats::request_stats(
                                            Arc::clone(config),
                                            kind.as_str(),
                                            ReplyTarget::from_qq(target, msg_id, auth_epoch),
                                            on_stats,
                                        ).await;
                                    }
                                }
                            }
                            Some(1) => {
                                let heartbeat_payload = json!({"op": 1, "d": last_seq});
                                write.send(Message::Text(heartbeat_payload.to_string())).await
                                    .map_err(|_| "QQ 网关心跳失败".to_string())?;
                                let interval = heartbeat_interval;
                                heartbeat.as_mut().reset(tokio::time::Instant::now() + interval);
                            }
                            Some(7) => return Err("QQ 网关要求重连".into()),
                            Some(9) => {
                                qq_command_api::qq_invalidate_token(&target.app_id, &token);
                                return Err("QQ 网关会话无效".into());
                            }
                            _ => {}
                        }
                    }
                    Message::Ping(data) => {
                        write.send(Message::Pong(data)).await.map_err(|_| "QQ 网关 Pong 失败".to_string())?;
                    }
                    Message::Close(_) => return Err("QQ 网关关闭了连接".into()),
                    _ => {}
                }
            }
            _ = &mut heartbeat => {
                let heartbeat_payload = json!({"op": 1, "d": last_seq});
                if write.send(Message::Text(heartbeat_payload.to_string())).await.is_err() {
                    return Err("QQ 网关心跳失败".into());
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
    Err("QQ 网关断开".into())
}
