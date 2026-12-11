//! Local 06:00-game-day fishing statistics reader and management commands.
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{json, Value};
use tauri::State;

use crate::events::{CoreEvent, EventBus};

use super::account_state::{read_json, valid_account_key};
use super::utils::{get_app_data_dir, write_atomic};

fn stats_file_path(root: &Path, key: &str) -> Result<PathBuf, String> {
    if key == "default" {
        return Ok(root.join("config/fishing_stats/default.json"));
    }
    if valid_account_key(key) {
        return Ok(root
            .join("config/fishing_stats/CN")
            .join(format!("{}.json", &key[3..])));
    }
    Err("无效的钓鱼统计账号标识。".into())
}

fn empty_stats(key: &str) -> Value {
    json!({
        "schema_version": 1,
        "scope": "fishing_stats",
        "account_key": key,
        "updated_at": Value::Null,
        "totals": {
            "first_recorded_at": Value::Null,
            "active_days": 0,
            "total_sessions": 0,
            "completed_sessions": 0,
            "total_casts": 0,
            "total_catches": 0,
            "total_gold_catches": 0,
            "total_purple_catches": 0,
            "total_gold_rarity_catches": 0,
            "total_radiant_catches": 0,
            "total_new_catches": 0,
            "total_unidentified_catches": 0,
            "total_eats": 0,
            "total_escaped": 0,
            "total_timeouts": 0,
            "total_duration_secs": 0,
            "best_catches_per_hour": 0.0,
            "fish": {},
            "by_mode": {},
        },
        "days": {},
    })
}

fn read_stats_file(path: &Path, key: &str) -> Result<Value, String> {
    let Some(doc) = read_json(path)? else {
        return Ok(empty_stats(key));
    };
    if doc["schema_version"] != 1 || !doc["days"].is_object() {
        return Ok(empty_stats(key));
    }
    Ok(doc)
}

fn collect_stats_keys(root: &Path) -> Vec<String> {
    let mut keys = BTreeSet::new();
    let cn_dir = root.join("config/fishing_stats/CN");
    if let Ok(entries) = std::fs::read_dir(cn_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|v| v.to_str()) != Some("json") {
                continue;
            }
            if let Some(uid) = path.file_stem().and_then(|v| v.to_str()) {
                let key = format!("CN:{uid}");
                if valid_account_key(&key) {
                    keys.insert(key);
                }
            }
        }
    }
    let mut list: Vec<String> = keys.into_iter().collect();
    if list.is_empty() || root.join("config/fishing_stats/default.json").is_file() {
        list.push("default".to_string());
    }
    list
}

fn resolve_key(root: &Path, account_key: Option<String>) -> String {
    let requested = account_key
        .as_deref()
        .map(str::trim)
        .filter(|k| !k.is_empty() && (*k == "default" || valid_account_key(k)))
        .map(str::to_string);
    requested.unwrap_or_else(|| {
        let keys = collect_stats_keys(root);
        keys.into_iter()
            .next()
            .unwrap_or_else(|| "default".to_string())
    })
}

pub fn build_fishing_stats_response(account_key: Option<String>) -> Result<Value, String> {
    let root = get_app_data_dir()?;
    let keys = collect_stats_keys(&root);
    let selected_key = resolve_key(&root, account_key);

    let mut accounts = Vec::new();
    for key in &keys {
        let path = stats_file_path(&root, key)?;
        let doc = read_stats_file(&path, key)?;
        let days_count = doc["days"].as_object().map(|d| d.len()).unwrap_or(0);
        let label = key
            .strip_prefix("CN:")
            .map(|uid| format!("UID {uid}"))
            .unwrap_or_else(|| "默认记录".to_string());
        accounts.push(json!({
            "key": key,
            "uid": key.strip_prefix("CN:"),
            "label": label,
            "days_count": days_count,
            "updated_at": doc["updated_at"],
        }));
    }

    let selected_path = stats_file_path(&root, &selected_key)?;
    let selected_stats = read_stats_file(&selected_path, &selected_key)?;

    Ok(json!({
        "selected_key": selected_key,
        "accounts": accounts,
        "stats": selected_stats,
    }))
}

pub fn clear_fishing_stats_file(account_key: Option<String>) -> Result<Value, String> {
    let root = get_app_data_dir()?;
    let selected_key = resolve_key(&root, account_key);
    let dir = root.join("config/fishing_stats");
    std::fs::create_dir_all(&dir).map_err(|_| "无法创建钓鱼统计目录。")?;
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join("store.lock"))
        .map_err(|_| "无法打开钓鱼统计锁文件。")?;
    lock.lock().map_err(|_| "无法锁定钓鱼统计文件。")?;

    let path = stats_file_path(&root, &selected_key)?;
    let blank = empty_stats(&selected_key);
    let bytes = serde_json::to_vec_pretty(&blank).map_err(|_| "钓鱼统计编码失败。")?;
    write_atomic(&path, bytes).map_err(|_| "无法重置钓鱼统计文件。")?;
    build_fishing_stats_response(Some(selected_key))
}

/// 获取本地钓鱼统计数据的核心实现（不依赖 Tauri）。
pub async fn get_fishing_stats_impl(account_key: Option<String>) -> Result<Value, String> {
    tokio::task::spawn_blocking(move || build_fishing_stats_response(account_key))
        .await
        .map_err(|error| error.to_string())?
}

/// 清空指定账号钓鱼统计并通过事件总线广播变更的核心实现（不依赖 Tauri）。
pub async fn clear_fishing_stats_impl(
    events: &EventBus,
    account_key: Option<String>,
) -> Result<Value, String> {
    let result = tokio::task::spawn_blocking(move || clear_fishing_stats_file(account_key))
        .await
        .map_err(|error| error.to_string())??;
    events.emit(CoreEvent::FishingStatsChanged);
    Ok(result)
}

/// 获取本地钓鱼统计数据（Tauri 命令封装）。
#[tauri::command]
pub async fn get_fishing_stats(account_key: Option<String>) -> Result<Value, String> {
    get_fishing_stats_impl(account_key).await
}

/// 清空指定账号的钓鱼统计数据（Tauri 命令封装）。
#[tauri::command]
pub async fn clear_fishing_stats(
    events: State<'_, Arc<EventBus>>,
    account_key: Option<String>,
) -> Result<Value, String> {
    clear_fishing_stats_impl(&events, account_key).await
}
