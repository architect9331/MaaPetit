//! Remote start requests and delayed result feedback.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use maapetit_config::AppConfigState;
use uuid::Uuid;

use super::channel::{send_target_message, ReplyTarget};
use super::{note, StartNotifier};

const START_PENDING_TTL: Duration = Duration::from_secs(120);
const START_PENDING_LIMIT: usize = 8;

struct PendingStart {
    target: ReplyTarget,
    name: String,
    created_at: Instant,
}

static PENDING_STARTS: LazyLock<Mutex<HashMap<String, PendingStart>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn prune_pending(map: &mut HashMap<String, PendingStart>) {
    map.retain(|_, pending| pending.created_at.elapsed() < START_PENDING_TTL);
}

fn insert_pending(
    map: &mut HashMap<String, PendingStart>,
    id: String,
    pending: PendingStart,
) -> bool {
    prune_pending(map);
    if map.len() >= START_PENDING_LIMIT {
        return false;
    }
    map.insert(id, pending);
    true
}

fn result_message(name: &str, status: &str, reason: Option<&str>) -> String {
    match status {
        "started" => format!("✅ 自动流已启动：{name}"),
        "cancelled" => format!("已取消启动：{name}"),
        "failed" => match reason {
            Some("permission") => format!(
                "⚠️ 启动失败：{name} 需要管理员权限，请以管理员身份运行 MaaPetit。"
            ),
            Some("preflight") => format!(
                "⚠️ 启动失败：{name} 未通过启动前检查，请检查任务配置或游戏环境。"
            ),
            Some("busy") => format!("⚠️ 启动失败：{name} 当前正在启动或停止中，请稍后再试。"),
            Some("missing") => format!("⚠️ 启动失败：找不到自动流 {name}。"),
            Some("unavailable") => {
                format!("⚠️ 启动失败：桌面端尚未就绪，请确认 MaaPetit 正常运行。")
            }
            _ => format!("❌ 启动失败：{name}，请查看 MaaPetit 日志。"),
        },
        _ => format!("❌ 启动结果无效：{name}"),
    }
}

/// Queue a remote start request. Returns the immediate acknowledgement text.
pub async fn queue_start(
    config: Arc<AppConfigState>,
    target: ReplyTarget,
    id: &str,
    name: &str,
    on_start: &StartNotifier,
) -> String {
    let request_id = Uuid::new_v4().simple().to_string();
    let inserted = PENDING_STARTS.lock().ok().is_some_and(|mut map| {
        insert_pending(
            &mut map,
            request_id.clone(),
            PendingStart {
                target: target.clone(),
                name: name.to_string(),
                created_at: Instant::now(),
            },
        )
    });
    if !inserted {
        note("start request rejected: pending queue is full");
        return "⚠️ 启动请求过多，请稍后重试。".to_string();
    }
    if !(on_start)(id.to_string(), request_id.clone()) {
        if let Ok(mut map) = PENDING_STARTS.lock() {
            map.remove(&request_id);
        }
        note("start request failed to reach the desktop frontend");
        return "❌ 启动请求发送失败：桌面端可能尚未就绪，请稍后重试。".to_string();
    }
    let timeout_id = request_id.clone();
    tokio::spawn(async move {
        tokio::time::sleep(START_PENDING_TTL).await;
        let expired = PENDING_STARTS.lock().ok().and_then(|mut map| {
            let expired = map
                .get(&timeout_id)
                .is_some_and(|pending| pending.created_at.elapsed() >= START_PENDING_TTL);
            if expired {
                map.remove(&timeout_id)
            } else {
                None
            }
        });
        if let Some(pending) = expired {
            note("start request timed out waiting for the desktop");
            if let Err(error) = send_target_message(
                &config,
                &pending.target,
                &format!(
                    "⏱️ 启动请求超时：{} 未收到桌面端结果，请确认 MaaPetit 界面正常运行后重试。",
                    pending.name
                ),
                None,
            )
            .await
            {
                note(&format!("start timeout reply dropped: {error}"));
            }
        }
    });
    format!("✅ 已提交启动请求：{name}")
}

/// Complete a pending start request with the result reported by the desktop.
pub async fn complete_start(
    config: &Arc<AppConfigState>,
    request_id: &str,
    status: &str,
    reason: Option<&str>,
) -> Result<(), String> {
    let pending = PENDING_STARTS
        .lock()
        .ok()
        .and_then(|mut map| map.remove(request_id));
    let Some(pending) = pending else {
        return Err("启动请求已过期".into());
    };
    if pending.created_at.elapsed() >= START_PENDING_TTL {
        return Err("启动请求已过期".into());
    }
    let text = result_message(&pending.name, status, reason);
    if let Err(error) = send_target_message(config, &pending.target, &text, None).await {
        note(&format!("start result dropped: {error}"));
        return Err(error);
    }
    note(&format!("start result sent: {status}"));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn start_result_messages_cover_each_outcome() {
        assert_eq!(result_message("甲", "started", None), "✅ 自动流已启动：甲");
        assert!(result_message("甲", "failed", Some("permission")).contains("管理员权限"));
        assert!(result_message("甲", "failed", Some("preflight")).contains("启动前检查"));
        assert!(result_message("甲", "failed", Some("unexpected")).contains("启动失败"));
        assert!(result_message("甲", "cancelled", None).contains("取消"));
    }

    #[test]
    fn pending_starts_age_out_and_are_bounded() {
        let mut map = HashMap::new();
        map.insert(
            "old".to_string(),
            PendingStart {
                target: ReplyTarget::Weixin {
                    binding_id: "b".into(),
                    context_token: "c".into(),
                },
                name: "old".into(),
                created_at: Instant::now() - START_PENDING_TTL - Duration::from_secs(1),
            },
        );
        prune_pending(&mut map);
        assert!(map.is_empty());

        let pending = || PendingStart {
            target: ReplyTarget::Weixin {
                binding_id: "b".into(),
                context_token: "c".into(),
            },
            name: "n".into(),
            created_at: Instant::now(),
        };
        for index in 0..START_PENDING_LIMIT {
            assert!(insert_pending(&mut map, format!("id-{index}"), pending()));
        }
        assert!(!insert_pending(&mut map, "too-many".into(), pending()));
    }
}
