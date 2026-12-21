//! Only persisted channels may supply editable connection fields. Desktop
//! permits and Weixin sessions belong to their runtime adapters.
use serde_json::Value;

pub(crate) const SECRET_FIELDS: [&str; 5] = ["url", "headers", "body", "appSecret", "sendKey"];

/// No free-form payloads, URLs, identifiers or secrets in the browser snapshot.
pub(crate) const DELIVERY_FIELDS: &[&str] = &[
    "enable",
    "sendWhenComplete",
    "sendWhenError",
    "sendWhenStopped",
    "sendOnRadiantCatch",
    "radiantWhale",
    "detailLevel",
    "includeFishingStats",
    "botCommands",
    "botControl",
];

pub(crate) struct Fields {
    pub primary: &'static str,
    pub editable: &'static [&'static str],
}

pub(crate) fn stored(channel: &Value) -> Option<Fields> {
    Some(match channel["type"].as_str()? {
        "customWebhook" => Fields {
            primary: "url",
            editable: &["url", "headers", "body"],
        },
        "qqBot" => Fields {
            primary: "appSecret",
            editable: &["appId", "appSecret", "userOpenid", "format"],
        },
        "serverChanMax" => Fields {
            primary: "sendKey",
            editable: &["sendKey"],
        },
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn runtime_grants_cannot_be_restored_from_persisted_channels() {
        for kind in ["systemNotification", "clawbotLive", "clawbotOffline", "future"] {
            let item = json!({"type":kind,"id":"desktop","enabled":true,"desktop":true});
            assert!(stored(&item).is_none());
            assert!(crate::notification("", &item).is_err());
        }
    }

    #[test]
    fn every_primary_credential_is_editable_and_protected() {
        for kind in ["customWebhook", "qqBot", "serverChanMax"] {
            let fields = stored(&json!({"type":kind})).unwrap();
            assert!(fields.editable.contains(&fields.primary));
            assert!(SECRET_FIELDS.contains(&fields.primary));
        }
    }
}
