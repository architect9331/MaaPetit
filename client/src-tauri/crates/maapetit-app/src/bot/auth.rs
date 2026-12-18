//! Authorization epoch for pending Bot requests.
//!
//! Comparing the full config revision would make an active-instance switch
//! invalidate its own start result. This epoch only advances when the command
//! switch, QQ command channels or the WeChat binding change. A watcher observes
//! those transitions so an off→on cycle or rebind-back cannot revive old work.

use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use maapetit_config::AppConfigState;
use serde_json::Value;

use super::channel;

#[derive(Clone, PartialEq, Eq)]
struct Fingerprint {
    enabled: bool,
    qq_channels: Vec<Value>,
    weixin_binding: Option<String>,
}

#[derive(Default)]
struct AuthState {
    fingerprint: Option<Fingerprint>,
    epoch: u64,
}

static AUTH: LazyLock<Mutex<AuthState>> = LazyLock::new(|| Mutex::new(AuthState::default()));

#[cfg(test)]
static TEST_LOCK: Mutex<()> = Mutex::new(());

/// Serialize tests that mutate the process-wide authorization state.
#[cfg(test)]
pub(crate) fn test_lock() -> std::sync::MutexGuard<'static, ()> {
    TEST_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn fingerprint(config: &AppConfigState) -> Fingerprint {
    let snapshot = config.snapshot();
    let value = &snapshot.value;
    let enabled = channel::commands_enabled_value(
        &value["settings"]["externalNotification"]["delivery"],
    );
    let qq_channels = value["settings"]["externalNotification"]["configs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| item["type"] == "qqBot")
        .cloned()
        .collect();
    Fingerprint {
        enabled,
        qq_channels,
        weixin_binding: maapetit_notification::weixin::active_binding_id(),
    }
}

fn advance(state: &mut AuthState, fingerprint: Fingerprint) -> u64 {
    if state.fingerprint.as_ref() != Some(&fingerprint) {
        state.epoch = state.epoch.wrapping_add(1);
        state.fingerprint = Some(fingerprint);
    }
    state.epoch
}

/// Observe the latest authorization state and return its epoch.
pub fn current_epoch(config: &AppConfigState) -> u64 {
    let fingerprint = fingerprint(config);
    let Ok(mut state) = AUTH.lock() else {
        return 0;
    };
    advance(&mut state, fingerprint)
}

/// Background observer for authorization transitions that happen between
/// command executions (for example switch off→on or QQ rebind→same value).
pub async fn watch(config: Arc<AppConfigState>) {
    loop {
        let _ = current_epoch(&config);
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fingerprint(enabled: bool, binding: Option<&str>) -> Fingerprint {
        Fingerprint {
            enabled,
            qq_channels: Vec::new(),
            weixin_binding: binding.map(str::to_string),
        }
    }

    #[test]
    fn epoch_advances_only_when_authorization_changes() {
        let mut state = AuthState::default();
        let first = advance(&mut state, fingerprint(true, Some("a")));
        assert_eq!(advance(&mut state, fingerprint(true, Some("a"))), first);
        // Off then back on: the intermediate transition must advance the epoch.
        assert_ne!(advance(&mut state, fingerprint(false, Some("a"))), first);
        let back_on = advance(&mut state, fingerprint(true, Some("a")));
        assert_ne!(back_on, first);
        let rebound_back = advance(&mut state, fingerprint(true, Some("a")));
        assert_eq!(rebound_back, back_on);
        assert_ne!(advance(&mut state, fingerprint(true, Some("b"))), back_on);
        assert_ne!(advance(&mut state, fingerprint(true, Some("a"))), back_on);
    }
}
