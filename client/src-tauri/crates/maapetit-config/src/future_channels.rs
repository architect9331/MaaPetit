use crate::CommitError::{self, Invalid};
use serde_json::Value;

const PATH: &str = "/settings/externalNotification";
const UNSAFE: &str = "存在当前版本无法安全写回的通知渠道，请使用新版客户端";

pub(crate) fn runtime_only(channel: &Value) -> bool {
    matches!(
        channel["type"].as_str(),
        Some("systemNotification" | "clawbotLive" | "clawbotOffline")
    )
}

pub(crate) fn opaque(channel: &Value) -> bool {
    !runtime_only(channel)
        && matches!(channel["type"].as_str(), Some(kind) if !matches!(kind, "" | "legacyWebhook" | "customWebhook" | "qqBot" | "serverChanMax"))
}

// Null placeholders keep the original indices of legacy channels without
// exposing future schemas to clients or to the current credential codec.
pub(crate) fn mask(config: &mut Value) {
    clear_slots(config, |channel| runtime_only(channel) || opaque(channel));
}

pub(crate) fn discard_runtime(config: &mut Value) {
    clear_slots(config, runtime_only);
}

fn clear_slots(config: &mut Value, hidden: impl Fn(&Value) -> bool) {
    if let Some(items) = config
        .pointer_mut("/settings/externalNotification/configs")
        .and_then(Value::as_array_mut)
    {
        for channel in items {
            if hidden(channel) {
                *channel = Value::Null;
            }
        }
    }
}

pub(crate) fn preserve(saved: &Value, next: &mut Value) -> Result<(), CommitError> {
    // Never let a persisted runtime target claim a permit or a future slot.
    discard_runtime(next);
    let previous = &saved["settings"]["externalNotification"];
    let old = previous["configs"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    if !old.iter().any(opaque) {
        if next["settings"]["externalNotification"]["configs"]
            .as_array()
            .is_some_and(|items| items.iter().any(opaque))
        {
            return Err(Invalid(UNSAFE));
        }
        return Ok(());
    }
    if saved["version"] != next["version"] {
        return Err(Invalid(UNSAFE));
    }
    let notification = next.pointer_mut(PATH).ok_or(Invalid(UNSAFE))?;
    let channels = notification
        .get_mut("configs")
        .and_then(Value::as_array_mut)
        .ok_or(Invalid(UNSAFE))?;
    if channels == old {
        return Ok(());
    }
    if channels.iter().any(opaque) {
        return Err(Invalid(UNSAFE));
    }
    channels.retain(|item| !item.is_null() && item["type"] != "legacyWebhook");
    for (index, item) in old.iter().enumerate().filter(|(_, item)| opaque(item)) {
        let id = item["id"].as_str().filter(|id| !id.is_empty());
        if id.is_some_and(|id| channels.iter().any(|other| other["id"] == id))
            || (id.is_none() && index > channels.len())
        {
            return Err(Invalid(UNSAFE));
        }
        channels.insert(index.min(channels.len()), item.clone());
    }
    if old
        .iter()
        .all(|item| item.is_null() || opaque(item) || runtime_only(item))
        && channels.iter().all(opaque)
    {
        if let Some(delivery) = previous.get("delivery") {
            notification["delivery"] = delivery.clone();
        } else if let Some(fields) = notification.as_object_mut() {
            fields.remove("delivery");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::AppConfigState;
    use serde_json::json;

    #[test]
    fn runtime_targets_never_block_an_unrelated_edit_or_restore_a_grant() {
        for kind in ["systemNotification", "clawbotLive", "clawbotOffline"] {
            let forged = json!({"type":kind,"id":"desktop","desktop":"Test"});
            assert!(!super::opaque(&forged));
            assert!(crate::notification("", &forged).is_err());
            let saved =
                json!({"version":"1.0","settings":{"externalNotification":{"configs":[forged]}}});
            let mut next = saved.clone();
            super::preserve(&saved, &mut next).unwrap();
            assert_eq!(
                next["settings"]["externalNotification"]["configs"],
                json!([null])
            );
            super::preserve(
                &saved,
                &mut json!({"version":"1.0","settings":{"theme":"dark"}}),
            )
            .unwrap();
        }
    }

    #[test]
    fn older_host_round_trips_hidden_slots_without_opening_future_secrets() {
        for mixed in [false, true] {
            let root =
                std::env::temp_dir().join(format!("mp-future-{}-{mixed}", std::process::id()));
            std::fs::create_dir_all(root.join("config")).unwrap();
            let hidden = json!({"type":"future","id":"private","enabled":true,"url":"enc:v2:unreadable","opaque":"secret"});
            let mut channels = vec![hidden.clone()];
            if mixed {
                channels.insert(
                    0,
                    json!({"type":"customWebhook","id":"one","enabled":false}),
                );
            }
            let stored = json!({"version":"1.0","instances":[],"settings":{"externalNotification":{"delivery":{"enable":true},"configs":channels}}});
            std::fs::write(root.join("config/mxu.json"), stored.to_string()).unwrap();
            let state = AppConfigState::acquire(&root, &root).unwrap();
            assert!(!state.web_config().to_string().contains("private"));
            let mut form = state.desktop_config().unwrap()["config"].take();
            assert!(!form.to_string().contains("private"));
            let notify = &mut form["settings"]["externalNotification"];
            notify["configs"]
                .as_array_mut()
                .unwrap()
                .retain(|v| !v.is_null());
            if !mixed {
                notify["delivery"]["enable"] = json!(false);
            }
            form["settings"]["theme"] = json!("dark");
            let revision = state.snapshot().revision;
            state.save_desktop(revision, form.clone(), false).unwrap();
            assert!(state.save_desktop(revision, form.clone(), false).is_err());
            drop(state);
            let state = AppConfigState::acquire(&root, &root).unwrap();
            assert_eq!(
                state.snapshot().value["settings"]["externalNotification"],
                stored["settings"]["externalNotification"]
            );
            assert!(crate::notification("", &hidden).is_err());
            let mut web = state.web_config();
            web["config"]["settings"]["externalNotification"]["configs"]
                .as_array_mut()
                .unwrap()
                .retain(|item| !item.is_null());
            state
                .apply_web(serde_json::from_value(web).unwrap())
                .unwrap();
            assert_eq!(
                state.snapshot().value["settings"]["externalNotification"]["configs"],
                stored["settings"]["externalNotification"]["configs"]
            );
            let mut forged = form.clone();
            forged["settings"]["externalNotification"]["configs"] =
                json!([{"type":"customWebhook","id":"private"}]);
            assert!(state.commit(state.snapshot().revision, forged).is_err());
            form["settings"]["externalNotification"]["configs"] = json!([]);
            state
                .save_desktop(state.snapshot().revision, form, false)
                .unwrap();
            assert_eq!(
                state.snapshot().value["settings"]["externalNotification"]["configs"],
                json!([hidden])
            );
            drop(state);
            std::fs::remove_dir_all(root).unwrap();
        }
    }
}
