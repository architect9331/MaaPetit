//! On-demand fishing stats requests and delayed reply ownership.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use maapetit_config::AppConfigState;
use uuid::Uuid;

use super::channel::{send_target_message, ReplyTarget};
use super::i18n::Lang;
use super::{note, StatNotifier};

const STATS_PENDING_TTL: Duration = Duration::from_secs(60);
const STATS_PENDING_LIMIT: usize = 16;

struct PendingStat {
    kind: &'static str,
    target: ReplyTarget,
    created_at: Instant,
}

static PENDING_STATS: LazyLock<Mutex<HashMap<String, PendingStat>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn prune_pending(map: &mut HashMap<String, PendingStat>) {
    map.retain(|_, pending| pending.created_at.elapsed() < STATS_PENDING_TTL);
}

fn insert_pending(
    map: &mut HashMap<String, PendingStat>,
    id: String,
    pending: PendingStat,
) -> bool {
    prune_pending(map);
    if map.len() >= STATS_PENDING_LIMIT {
        return false;
    }
    map.insert(id, pending);
    true
}

async fn send_error(config: &Arc<AppConfigState>, target: ReplyTarget, text: &str) {
    if let Err(error) = send_target_message(config, &target, text, None).await {
        note(&format!("stats request error reply dropped: {error}"));
    }
}

/// Queue a stats request owned by the original requester.
///
/// The caller has already parsed the command and checked the switch/binding.
/// A full queue, a failed frontend event or a timeout always produces an
/// explicit result instead of silently dropping the request.
pub async fn request_stats(
    config: Arc<AppConfigState>,
    kind: &'static str,
    target: ReplyTarget,
    on_stats: &StatNotifier,
) {
    let lang = Lang::from_config(&config);
    let id = Uuid::new_v4().simple().to_string();
    let inserted = PENDING_STATS.lock().ok().is_some_and(|mut map| {
        insert_pending(
            &mut map,
            id.clone(),
            PendingStat {
                kind,
                target: target.clone(),
                created_at: Instant::now(),
            },
        )
    });
    if !inserted {
        note("stats request rejected: pending queue is full");
        send_error(&config, target, lang.stats_queue_full()).await;
        return;
    }
    if !(on_stats)(kind, id.clone()) {
        if let Ok(mut map) = PENDING_STATS.lock() {
            map.remove(&id);
        }
        note("stats request failed to reach the desktop frontend");
        send_error(&config, target, lang.stats_emit_failed()).await;
        return;
    }
    tokio::spawn(async move {
        tokio::time::sleep(STATS_PENDING_TTL).await;
        let expired = PENDING_STATS.lock().ok().and_then(|mut map| {
            let expired = map
                .get(&id)
                .is_some_and(|pending| pending.created_at.elapsed() >= STATS_PENDING_TTL);
            if expired {
                map.remove(&id)
            } else {
                None
            }
        });
        if let Some(pending) = expired {
            note(&format!("stats timeout kind={}", pending.kind));
            let lang = Lang::from_config(&config);
            if let Err(error) = send_target_message(
                &config,
                &pending.target,
                lang.stats_timeout(),
                None,
            )
            .await
            {
                note(&format!("stats timeout reply dropped: {error}"));
            }
        }
    });
}

/// Complete a pending stats request after the desktop generated the report.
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
    if let Err(error) = send_target_message(config, &pending.target, plain, markdown).await {
        note(&format!("stats reply dropped: {error}"));
        return Err(error);
    }
    note("stats reply sent");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pending() -> PendingStat {
        PendingStat {
            kind: "summary",
            target: ReplyTarget::Weixin {
                binding_id: "binding".into(),
                context_token: "context".into(),
            },
            created_at: Instant::now(),
        }
    }

    #[test]
    fn pending_stats_are_pruned_and_bounded() {
        let mut map = HashMap::new();
        map.insert(
            "old".to_string(),
            PendingStat {
                created_at: Instant::now() - STATS_PENDING_TTL - Duration::from_secs(1),
                ..pending()
            },
        );
        prune_pending(&mut map);
        assert!(map.is_empty());

        for index in 0..STATS_PENDING_LIMIT {
            assert!(insert_pending(&mut map, format!("id-{index}"), pending()));
        }
        assert!(!insert_pending(&mut map, "one-too-many".into(), pending()));
        assert_eq!(map.len(), STATS_PENDING_LIMIT);
    }
}
