use maapetit_storage::read_json;
use serde_json::Value;
use std::path::Path;

pub(super) fn valid_account_key(key: &str) -> bool {
    key.strip_prefix("CN:").is_some_and(|uid| {
        !uid.is_empty() && uid.len() <= 32 && uid.bytes().all(|c| c.is_ascii_digit())
    })
}

pub(crate) fn multi_account_stats_enabled_in(root: &Path) -> bool {
    let cfg_path = root.join("config/mxu-MaaPetit.json");
    let Ok(Some(doc)) = read_json(&cfg_path) else {
        return true;
    };
    doc.get("settings")
        .and_then(|s| s.get("multiAccountStats"))
        .and_then(Value::as_bool)
        .unwrap_or(true)
}
