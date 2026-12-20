//! Coordinate account deletion and refresh both ledger views after releasing file locks.
use super::account_rules::valid_account_key;
use maapetit_storage::{get_app_data_dir, read_json, write_atomic};
use serde_json::{json, Value};
use std::path::Path;

fn remove_file_if_exists(path: &Path) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(format!("无法删除统计文件 {}: {err}", path.display())),
    }
}

/// 删除指定 `CN:<uid>` 的钓鱼与收获统计账本，并重置 `account_state.json` 中匹配的当前 UID 记录。
/// 保留非统计资产（如兑换码记录、衣柜/祈愿存档），避免误删无关数据。
pub fn delete_stats_account_in(root: &Path, account_key: &str) -> Result<Value, String> {
    let trimmed = account_key.trim();
    if !valid_account_key(trimmed) {
        return Err("无效的账号 UID，仅支持移除指定 UID 记录。".into());
    }
    let uid = &trimmed[3..];

    let fishing_dir = root.join("config/fishing_stats");
    if fishing_dir.is_dir() {
        let lock = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(fishing_dir.join("store.lock"))
            .map_err(|_| "无法打开钓鱼统计锁文件。")?;
        lock.lock().map_err(|_| "无法锁定钓鱼统计文件。")?;
        remove_file_if_exists(&fishing_dir.join("CN").join(format!("{uid}.json")))?;
    }

    let harvest_dir = root.join("config/harvest_stats");
    if harvest_dir.is_dir() {
        let lock = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(harvest_dir.join("store.lock"))
            .map_err(|_| "无法打开收获统计锁文件。")?;
        lock.lock().map_err(|_| "无法锁定收获统计文件。")?;
        remove_file_if_exists(&harvest_dir.join("CN").join(format!("{uid}.json")))?;
    }

    let state_path = root.join("config/account_state.json");
    if state_path.is_file() {
        let lock = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(root.join("config/account_state.lock"))
            .map_err(|_| "无法打开账号状态锁文件。")?;
        lock.lock().map_err(|_| "无法锁定账号状态文件。")?;
        if let Some(mut state) = read_json(&state_path)? {
            let mut changed = false;
            if let Some(obj) = state.as_object_mut() {
                if obj
                    .get("current_uid")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .is_some_and(|cur| cur == trimmed || cur == uid)
                {
                    obj.insert("current_uid".to_string(), Value::Null);
                    changed = true;
                }
                if let Some(accounts) = obj.get_mut("accounts").and_then(Value::as_object_mut) {
                    for candidate in [trimmed, uid] {
                        let should_remove = if let Some(bucket) =
                            accounts.get_mut(candidate).and_then(Value::as_object_mut)
                        {
                            if bucket
                                .remove("fishing_footprints_scheduled_claim")
                                .is_some()
                            {
                                changed = true;
                            }
                            bucket.keys().all(|k| k == "last_seen_at")
                        } else {
                            false
                        };
                        if should_remove && accounts.remove(candidate).is_some() {
                            changed = true;
                        }
                    }
                }
            }
            if changed {
                let bytes = serde_json::to_vec_pretty(&state).map_err(|_| "账号状态编码失败。")?;
                write_atomic(&state_path, bytes).map_err(|_| "无法更新账号状态文件。")?;
            }
        }
    }

    let fishing = super::fishing_stats::build_fishing_stats_response_in_root(root, None)?;
    let harvest = super::harvest_stats::build_harvest_stats_response_in(root, None)?;
    Ok(json!({
        "fishing": fishing,
        "harvest": harvest,
    }))
}

/// 移除指定 UID 的统计记录并通过回调通知事件总线的核心实现（不依赖 Tauri）。
pub async fn delete_stats_account(
    on_change: impl FnOnce(),
    account_key: String,
) -> Result<Value, String> {
    let result = tokio::task::spawn_blocking(move || {
        let root = get_app_data_dir()?;
        delete_stats_account_in(&root, &account_key)
    })
    .await
    .map_err(|error| error.to_string())??;
    on_change();
    Ok(result)
}
