//! Remote start requests and delayed result feedback.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use maapetit_config::AppConfigState;
use uuid::Uuid;

use super::channel::{send_target_message, ReplyTarget};
use super::i18n::Lang;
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

/// Queue a remote start request. Returns the immediate acknowledgement text.
pub async fn queue_start(
    config: Arc<AppConfigState>,
    target: ReplyTarget,
    id: &str,
    name: &str,
    on_start: &StartNotifier,
) -> String {
    let lang = Lang::from_config(&config);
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
        return lang.start_queue_full().to_string();
    }
    if !(on_start)(id.to_string(), request_id.clone()) {
        if let Ok(mut map) = PENDING_STARTS.lock() {
            map.remove(&request_id);
        }
        note("start request failed to reach the desktop frontend");
        return lang.start_emit_failed().to_string();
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
            let lang = Lang::from_config(&config);
            if let Err(error) = send_target_message(
                &config,
                &pending.target,
                &lang.start_timeout(&pending.name),
                None,
            )
            .await
            {
                note(&format!("start timeout reply dropped: {error}"));
            }
        }
    });
    lang.start_ack(name)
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
    let text = Lang::from_config(config).start_result(&pending.name, status, reason);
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
