//! On-demand fishing stats requests and delayed reply ownership.

use super::pending::{Claim, PendingTable};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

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
    created_at: Duration,
}

static PENDING_STATS: LazyLock<Mutex<PendingTable<PendingStat>>> = LazyLock::new(|| {
    Mutex::new(PendingTable::new(
        STATS_PENDING_LIMIT,
        STATS_PENDING_TTL,
        |p: &PendingStat| p.created_at,
    ))
});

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
        map.insert(
            id.clone(),
            PendingStat {
                kind,
                target: target.clone(),
                created_at: super::pending::now(),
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
    let timeout_id = id.clone();
    tokio::spawn(async move {
        loop {
            let remaining = PENDING_STATS
                .lock()
                .ok()
                .and_then(|map| map.remaining(&timeout_id, super::pending::now()));
            let Some(remaining) = remaining else { return };
            if !remaining.is_zero() {
                tokio::time::sleep(remaining).await;
                continue;
            }
            let expired = PENDING_STATS
                .lock()
                .ok()
                .and_then(|mut map| map.claim(&timeout_id, super::pending::now(), Claim::Expired));
            if let Some(pending) = expired {
                note(&format!("stats timeout kind={}", pending.kind));
                let lang = Lang::from_config(&config);
                if let Err(error) =
                    send_target_message(&config, &pending.target, lang.stats_timeout(), None).await
                {
                    note(&format!("stats timeout reply dropped: {error}"));
                }
            }
            return;
        }
    });
}

/// Complete a pending stats request while it is still live.
pub async fn complete_stats(
    config: &Arc<AppConfigState>,
    request_id: &str,
    plain: &str,
    markdown: Option<&str>,
) -> Result<(), String> {
    let pending = PENDING_STATS
        .lock()
        .ok()
        .and_then(|mut map| map.claim(request_id, super::pending::now(), Claim::Live));
    let Some(pending) = pending else {
        return Err("统计请求已过期".into());
    };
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

    fn pending(created_at: Duration) -> PendingStat {
        PendingStat {
            kind: "summary",
            target: ReplyTarget::Weixin {
                binding_id: "binding".into(),
                context_token: "context".into(),
                grant: crate::bot::auth::Grant::weixin(&maapetit_config::Snapshot::default()),
            },
            created_at,
        }
    }

    #[test]
    fn late_completion_leaves_timeout_to_the_timer() {
        let started = Duration::from_secs(200);
        let mut map =
            PendingTable::new(STATS_PENDING_LIMIT, STATS_PENDING_TTL, |p: &PendingStat| {
                p.created_at
            });
        assert!(map.insert("id".into(), pending(started)));
        let deadline = started + STATS_PENDING_TTL;
        assert!(map.claim("id", deadline, Claim::Live).is_none());
        assert!(map.get("id").is_some());
        assert!(map.claim("id", deadline, Claim::Expired).is_some());
        assert!(map.claim("id", deadline, Claim::Expired).is_none());
    }

    #[test]
    fn live_completion_claims_once_before_deadline() {
        let started = Duration::from_secs(200);
        let mut map =
            PendingTable::new(STATS_PENDING_LIMIT, STATS_PENDING_TTL, |p: &PendingStat| {
                p.created_at
            });
        assert!(map.insert("id".into(), pending(started)));
        let before = started + STATS_PENDING_TTL - Duration::from_millis(1);
        assert!(map.claim("id", before, Claim::Live).is_some());
        assert!(map
            .claim("id", started + STATS_PENDING_TTL, Claim::Expired)
            .is_none());
    }

    #[test]
    fn pending_stats_are_bounded() {
        let started = Duration::from_secs(200);
        let mut map =
            PendingTable::new(STATS_PENDING_LIMIT, STATS_PENDING_TTL, |p: &PendingStat| {
                p.created_at
            });
        for index in 0..STATS_PENDING_LIMIT {
            assert!(map.insert(format!("id-{index}"), pending(started)));
        }
        assert!(!map.insert("one-too-many".into(), pending(started)));
        assert!(map.claim("id-0", started, Claim::Live).is_some());
        assert!(!map.insert("id-1".into(), pending(started)));
        assert!(map.insert("replacement".into(), pending(started)));
    }
}
