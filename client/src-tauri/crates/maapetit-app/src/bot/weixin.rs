//! WeChat ClawBot command loop (inbound authentication and dispatch).

use std::sync::Arc;
use std::time::Duration;

use maapetit_config::AppConfigState;
use maapetit_maa::MaaState;
use maapetit_notification::weixin::{self, CommandUpdate};

use super::auth::{Grant, Purpose};
use super::channel::{self, commands_enabled, ReplyTarget};
use super::command::{self, CommandAction};
use super::seen;
use super::{note, start, stats, StartNotifier, StatNotifier};

const DISABLED_POLL_INTERVAL: Duration = Duration::from_secs(2);

/// Cursor and binding identity for the long-poll loop.
///
/// A changed binding must clear the cursor and discard the current batch;
/// otherwise the next poll can replay messages from the previous binding.
#[derive(Default)]
struct CursorState {
    cursor: String,
    binding: Option<String>,
}

impl CursorState {
    fn accept(&mut self, update: &CommandUpdate) -> bool {
        if self.binding.as_deref() != Some(update.binding_id.as_str()) {
            let changed = self.binding.is_some();
            self.binding = Some(update.binding_id.clone());
            if changed {
                self.cursor.clear();
                return false;
            }
        }
        if !update.cursor.is_empty() {
            self.cursor = update.cursor.clone();
        }
        true
    }

    fn reset(&mut self) {
        self.cursor.clear();
        self.binding = None;
    }
}

fn binding_lost(state: &CursorState, valid: impl Fn(&str) -> bool) -> bool {
    state.binding.as_deref().is_some_and(|binding| !valid(binding))
}

// The poll may outlive a control setting change. Its query permission and
// binding must survive, but control belongs to the batch at receipt time.
fn received_grant(poll: Grant, snapshot: &maapetit_config::Snapshot) -> Option<Grant> {
    let current = Grant::weixin(snapshot);
    let delivery = &snapshot.value["settings"]["externalNotification"]["delivery"];
    (poll.retained(current, Purpose::Query) && channel::commands_enabled_value(delivery))
        .then_some(current)
}

pub async fn run(
    config: Arc<AppConfigState>,
    maa_state: Arc<MaaState>,
    on_start: StartNotifier,
    on_stats: StatNotifier,
) {
    let mut state = CursorState::default();
    let mut connected_noted = false;
    let mut last_error = String::new();
    loop {
        if !commands_enabled(&config) {
            if connected_noted {
                note("weixin command gateway paused (Bot command query switch is off)");
            }
            state.reset();
            connected_noted = false;
            last_error.clear();
            tokio::time::sleep(DISABLED_POLL_INTERVAL).await;
            continue;
        }
        let poll = Grant::weixin(&config.snapshot());
        let expected_binding = state.binding.clone();
        match weixin::poll_commands(&state.cursor, expected_binding.as_deref()).await {
            Ok(None) => {
                state.reset();
                connected_noted = false;
                tokio::time::sleep(Duration::from_secs(15)).await;
            }
            Ok(Some(update)) => {
                let Some(grant) = received_grant(poll, &config.snapshot()) else {
                    state.reset();
                    connected_noted = false;
                    continue;
                };
                if !state.accept(&update) {
                    connected_noted = false;
                    continue;
                }
                last_error.clear();
                if !connected_noted {
                    connected_noted = true;
                    note("weixin command gateway connected");
                }
                if !weixin::binding_valid(&update.binding_id) {
                    state.reset();
                    connected_noted = false;
                    continue;
                }
                for message in update.messages {
                    if !commands_enabled(&config) {
                        state.reset();
                        connected_noted = false;
                        break;
                    }
                    let text = message.text.trim();
                    // 只响应斜杠指令，普通聊天/历史校验码直接忽略
                    if !command::is_command_message(text) {
                        continue;
                    }
                    if !seen::claim_inbound("weixin", &message.id) {
                        log::debug!("weixin command gateway: duplicate message ignored");
                        continue;
                    }
                    note(&format!("weixin received command: {}", command::command_kind(text)));
                    let target = ReplyTarget::Weixin {
                        binding_id: update.binding_id.clone(),
                        context_token: message.context_token.clone(),
                        grant,
                    };
                    if channel::target_valid(&config, &target).is_err() {
                        state.reset();
                        connected_noted = false;
                        break;
                    }
                    // Avoid re-entering the session lock inside the transport guard.
                    let check = || grant.retained(Grant::weixin(&config.snapshot()), Purpose::Query);
                    let authorize = || channel::control_permission(&config, &target);
                    match command::plan(text, &config, &maa_state, authorize) {
                        CommandAction::Reply { text: reply, .. } => {
                            if let Err(error) = weixin::reply_command_checked(
                                &update.binding_id,
                                &message.context_token,
                                &reply,
                                &check,
                            )
                            .await
                            {
                                note(&format!("weixin reply failed: {error}"));
                            }
                        }
                        CommandAction::Start { id, name } => {
                            let reply = start::queue_start(
                                Arc::clone(&config),
                                Arc::clone(&maa_state),
                                target,
                                &id,
                                &name,
                                &on_start,
                            )
                            .await;
                            if let Err(error) = weixin::reply_command_checked(
                                &update.binding_id,
                                &message.context_token,
                                &reply,
                                &check,
                            )
                            .await
                            {
                                note(&format!("weixin start acknowledgement failed: {error}"));
                            }
                        }
                        CommandAction::Stats(kind) => {
                            stats::request_stats(
                                Arc::clone(&config),
                                kind.as_str(),
                                target,
                                &on_stats,
                            )
                            .await;
                        }
                    }
                }
            }
            Err(error) => {
                connected_noted = false;
                // Rebind/unlink/suspension must drop the old cursor before any
                // retry; keep it for the same binding on transient errors so a
                // network blip does not replay history.
                if binding_lost(&state, weixin::binding_valid) {
                    state.reset();
                    last_error.clear();
                    continue;
                }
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

    use super::super::auth::Denial;
    use super::super::i18n::Lang;
    use serde_json::json;

    fn settings(query: bool, control: bool) -> serde_json::Value {
        json!({
            "version": "1.0",
            "instances": [],
            "settings": {
                "language": "en-US",
                "externalNotification": {
                    "delivery": {"botCommands": query, "botControl": control},
                    "configs": []
                }
            }
        })
    }

    #[test]
    fn control_enabled_during_poll_applies_to_both_commands_but_never_renews_a_queued_grant() {
        let dir = tempfile::tempdir().unwrap();
        let config = Arc::new(AppConfigState::open(dir.path(), dir.path()));
        let first = config.save_config(0, settings(true, false)).unwrap();
        let poll = Grant::weixin(&config.snapshot());
        let enabled = config.save_config(first, settings(true, true)).unwrap();
        let target = ReplyTarget::Weixin {
            binding_id: "owner".into(),
            context_token: "context".into(),
            grant: received_grant(poll, &config.snapshot()).unwrap(),
        };
        let state = Arc::new(MaaState::default());
        let permission = |owner: &str| {
            channel::authorize(&config, &target, Purpose::Control, |id| id == owner)
        };
        let check_reply = |owner: &str, expected: &str| {
            for text in ["/start", "/stop"] {
                let CommandAction::Reply { text: reply, keyboard } =
                    command::plan(text, &config, &state, || permission(owner))
                else {
                    panic!("unexpected action for {text}");
                };
                assert_eq!(reply, expected, "{text}");
                assert!(!keyboard);
            }
        };
        // Empty flows reach instance selection without operating the client.
        check_reply("owner", &format!("❌ {}", Lang::En.no_instances()));
        check_reply("new-owner", Lang::En.authorization_changed());
        let off = config.save_config(enabled, settings(true, false)).unwrap();
        config.save_config(off, settings(true, true)).unwrap();
        assert_eq!(permission("owner"), Err(Denial::GrantChanged));
        check_reply("owner", Lang::En.authorization_changed());
    }

    #[test]
    fn toggling_queries_discards_the_outstanding_poll_even_after_reopening() {
        let dir = tempfile::tempdir().unwrap();
        let config = AppConfigState::open(dir.path(), dir.path());
        let first = config.save_config(0, settings(true, true)).unwrap();
        let poll = Grant::weixin(&config.snapshot());
        let off = config.save_config(first, settings(false, true)).unwrap();
        assert!(received_grant(poll, &config.snapshot()).is_none());
        config.save_config(off, settings(true, true)).unwrap();
        assert!(received_grant(poll, &config.snapshot()).is_none());
    }

    fn update(binding: &str, cursor: &str) -> CommandUpdate {
        CommandUpdate {
            messages: Vec::new(),
            cursor: cursor.to_string(),
            binding_id: binding.to_string(),
        }
    }

    #[test]
    fn binding_change_discards_batch_and_resets_cursor() {
        let mut state = CursorState::default();
        assert!(state.accept(&update("a", "cursor-a")));
        assert_eq!(state.cursor, "cursor-a");
        assert!(!state.accept(&update("b", "cursor-b")));
        assert_eq!(state.cursor, "");
        assert!(state.accept(&update("b", "cursor-b2")));
        assert_eq!(state.cursor, "cursor-b2");
    }

    #[test]
    fn empty_cursor_keeps_previous_position() {
        let mut state = CursorState::default();
        assert!(state.accept(&update("a", "cursor-a")));
        assert!(state.accept(&update("a", "")));
        assert_eq!(state.cursor, "cursor-a");
    }

    #[test]
    fn transient_error_keeps_cursor_but_rebind_clears_it() {
        let mut state = CursorState::default();
        assert!(state.accept(&update("a", "cursor-a")));
        assert!(!binding_lost(&state, |binding| binding == "a"));
        assert!(binding_lost(&state, |binding| binding == "b"));
        state.reset();
        assert_eq!(state.cursor, "");
    }

    #[test]
    fn reset_forces_a_fresh_binding_after_disconnect() {
        let mut state = CursorState::default();
        assert!(state.accept(&update("a", "cursor-a")));
        state.reset();
        assert_eq!(state.cursor, "");
        assert!(state.binding.is_none());
        assert!(state.accept(&update("a", "cursor-b")));
        assert_eq!(state.cursor, "cursor-b");
    }
}
