//! Command parsing, authorization checks and command replies.
//!
//! This module deliberately has no network or channel code: both QQ and WeChat
//! loops call `plan` and execute the returned action.

use std::sync::Arc;

use maapetit_config::AppConfigState;
use maapetit_maa::{self as maa, MaaState};
use serde_json::{json, Value};

#[derive(Clone, Copy)]
pub enum StatsKind {
    Progress,
    Summary,
}

impl StatsKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Progress => "progress",
            Self::Summary => "summary",
        }
    }
}

pub enum CommandAction {
    Reply {
        text: String,
        keyboard: bool,
    },
    Start {
        id: String,
        name: String,
    },
    Stats(StatsKind),
}

/// Only slash-prefixed messages are commands; ordinary chat is ignored.
pub fn is_command_message(content: &str) -> bool {
    let text = content.trim_start();
    text.starts_with('/') || text.starts_with('／')
}

/// Normalize a command message into its command name and argument remainder.
fn split_command(content: &str) -> (String, String) {
    let text = content.trim().replace('／', "/");
    let text = text.trim_start_matches('/');
    let mut parts = text.splitn(2, char::is_whitespace);
    let name = parts.next().unwrap_or("").to_lowercase();
    let arg = parts.next().unwrap_or("").trim().to_string();
    (name, arg)
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Command {
    Menu,
    Start,
    Stop,
    Status,
    StatsProgress,
    StatsSummary,
    Unknown,
}

fn parse_name(name: &str) -> Command {
    match name {
        "菜单" | "自动流菜单" | "menu" | "帮助" | "help" | "?" | "選單" | "メニュー" | "메뉴" => {
            Command::Menu
        }
        "开始" | "开始自动流" | "启动" | "start" | "sart" | "開始" | "開始自動流" | "시작" => {
            Command::Start
        }
        "停止" | "停止自动流" | "结束" | "stop" | "終了" | "停止自動流" | "중지" => Command::Stop,
        "状态" | "status" | "狀態" | "ステータス" | "상태" => Command::Status,
        "钓鱼进度" | "进度" | "钓鱼" | "fish" | "fishing" | "釣魚進度" | "釣り進捗" => {
            Command::StatsProgress
        }
        "钓鱼小结" | "小结" | "今日小结" | "当天小结" | "钓鱼统计" | "summary" | "釣魚小結"
        | "釣り小結" | "요약" => Command::StatsSummary,
        _ => Command::Unknown,
    }
}

/// Command category for logs; never includes the original message or arguments.
pub fn command_kind(content: &str) -> &'static str {
    let (name, _) = split_command(content);
    match parse_name(&name) {
        Command::Menu => "menu",
        Command::Start => "start",
        Command::Stop => "stop",
        Command::Status => "status",
        Command::StatsProgress => "stats-progress",
        Command::StatsSummary => "stats-summary",
        Command::Unknown => "unknown",
    }
}

pub fn instances(config: &AppConfigState) -> Vec<(String, String)> {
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
    if is_running(maa_state, id) {
        "运行中"
    } else {
        "空闲"
    }
}

/// Parse a 1-based instance index; non-numeric values return None.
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

pub fn keyboard(config: &AppConfigState) -> Value {
    let list = instances(config);
    let mut rows = Vec::new();
    let mut row_buttons = Vec::new();
    for index in 0..list.len().min(6) {
        row_buttons.push(button(
            &format!("开始 {}", index + 1),
            &format!("/开始自动流 {}", index + 1),
        ));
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
    Value::Array(rows)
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

/// Be conservative when the controller or project is missing: a permission
/// check failure must never silently downgrade to "no administrator needed".
fn needs_admin(config: &AppConfigState, instance_id: &str) -> bool {
    let snapshot = config.snapshot();
    let Some(instance) = snapshot.value["instances"]
        .as_array()
        .and_then(|list| list.iter().find(|item| item["id"] == instance_id))
    else {
        return true;
    };
    let Some(controller_name) = instance["controllerName"].as_str() else {
        return true;
    };
    let Some(project) = config.project() else {
        return true;
    };
    let Some(controller) = project
        .controllers
        .iter()
        .find(|controller| controller["name"] == controller_name)
    else {
        return true;
    };
    controller["permission_required"] == true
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

/// Parse and plan a command. Start commands return a `Start` action only after
/// the host-side checks pass; the channel layer then queues the actual request.
pub fn plan(content: &str, config: &Arc<AppConfigState>, maa_state: &Arc<MaaState>) -> CommandAction {
    let (name, arg) = split_command(content);
    match parse_name(&name) {
        Command::Menu => CommandAction::Reply {
            text: menu_text(config, maa_state),
            keyboard: true,
        },
        Command::Status => CommandAction::Reply {
            text: status_text(config, maa_state),
            keyboard: true,
        },
        Command::Start => match pick_instance(config, &arg) {
            Err(error) => CommandAction::Reply {
                text: format!("❌ {error}"),
                keyboard: false,
            },
            Ok((id, name)) => {
                if is_running(maa_state, &id) {
                    CommandAction::Reply {
                        text: format!("⚠️ {name} 已经在运行了"),
                        keyboard: false,
                    }
                } else if needs_admin(config, &id) && !maapetit_core::is_elevated() {
                    CommandAction::Reply {
                        text: format!(
                            "⚠️ 启动失败：{name} 需要管理员权限，请以管理员身份运行 MaaPetit 后再试。"
                        ),
                        keyboard: false,
                    }
                } else {
                    CommandAction::Start { id, name }
                }
            }
        },
        Command::Stop => CommandAction::Reply {
            text: stop_instance(&arg, config, maa_state),
            keyboard: false,
        },
        Command::StatsProgress => CommandAction::Stats(StatsKind::Progress),
        Command::StatsSummary => CommandAction::Stats(StatsKind::Summary),
        Command::Unknown => CommandAction::Reply {
            text: "未知指令，发 /菜单 看看能用什么。".into(),
            keyboard: false,
        },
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
    fn localized_hint_commands_are_recognized() {
        for text in [
            "/選單", "/開始自動流", "/釣魚小結", "/メニュー", "/메뉴", "/menu",
        ] {
            assert_ne!(command_kind(text), "unknown", "{text}");
        }
    }

    #[test]
    fn split_command_keeps_spaces_in_instance_names() {
        assert_eq!(split_command("/开始自动流 钓鱼 一号"), ("开始自动流".into(), "钓鱼 一号".into()));
        assert_eq!(split_command("／start   2"), ("start".into(), "2".into()));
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
        assert!(crate::bot::channel::commands_enabled_value(&json!({})));
        assert!(crate::bot::channel::commands_enabled_value(&json!({"qqCommands": true})));
        assert!(!crate::bot::channel::commands_enabled_value(&json!({"qqCommands": false})));
        assert!(crate::bot::channel::commands_enabled_value(
            &json!({"botCommands": true, "qqCommands": false})
        ));
        assert!(!crate::bot::channel::commands_enabled_value(
            &json!({"botCommands": false, "qqCommands": true})
        ));
    }
}
