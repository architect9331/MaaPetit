//! UID-scoped journals shared with Python AccountState.
use maapetit_storage::{get_app_data_dir, get_exe_directory, read_json};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

use super::account_rules::valid_account_key;

fn account_path(key: &str) -> Result<PathBuf, String> {
    if !valid_account_key(key) {
        return Err("账号 UID 无效。".into());
    }
    Ok(get_app_data_dir()?
        .join("config/accounts/CN")
        .join(format!("{}.json", &key[3..])))
}

pub(super) fn read_role(key: &str) -> Result<Value, String> {
    let path = account_path(key)?;
    let value = read_json(&path)?.unwrap_or_else(|| {
        json!({
            "schema_version": 3, "scope": "game_account", "region": "CN", "uid": &key[3..],
            "tasks": {}, "blessing": {}, "observations": {},
        })
    });
    if value["schema_version"] != 3
        || value["uid"] != key[3..]
        || value["region"] != "CN"
        || !value["tasks"].is_object()
        || !value["blessing"].is_object()
        || !value["observations"].is_object()
        || value.get("migration").is_some_and(|v| !v.is_object())
    {
        return Err("UID 账号存档格式无效。".into());
    }
    Ok(value)
}

fn read_account_state() -> Result<Value, String> {
    let root = get_app_data_dir()?;
    let index = read_json(&root.join("config/accounts/index.json"))?.unwrap_or(json!({}));
    let key = index["active_game_account"]
        .as_str()
        .filter(|key| valid_account_key(key));
    if let Some(key) = key {
        if !account_path(key)?.is_file() {
            return Err("当前 UID 的账号存档缺失，请恢复对应 JSON。".into());
        }
    }
    let account = key.map(read_role).transpose()?;
    let legacy = if account.is_none() {
        read_json(&root.join("config/account_state.json"))?
    } else {
        None
    };
    let source = account.as_ref().or(legacy.as_ref());
    let tasks = source.map(|v| v["tasks"].clone()).unwrap_or(json!({}));
    let observations = source
        .and_then(|v| v.get("observations"))
        .cloned()
        .unwrap_or(json!({}));
    let blessing = match source.and_then(|v| v.get("blessing")) {
        Some(value) => value.clone(),
        None => json!({
            "inventory": read_json(&root.join("config/blessing/inventory.json"))?,
            "last_scan": read_json(&root.join("config/blessing/last_scan.json"))?,
        }),
    };
    let latest = ["inventory", "last_scan"]
        .iter()
        .filter_map(|name| blessing.get(name).filter(|v| v.is_object()))
        .max_by_key(|v| v["record"]["updated_at"].as_str().unwrap_or(""));
    let summary = latest.map(|value| {
        let mut record = value.clone();
        if let Some(object) = record.as_object_mut() {
            for key in ["organization", "excluded_items", "unresolved", "items"] {
                object.remove(key);
            }
        }
        record
    });
    let resources = get_exe_directory()?.join("resource/data");
    let mut wardrobe = source
        .and_then(|v| v.get("wardrobe"))
        .cloned()
        .unwrap_or(json!({}));
    for name in ["inventory", "last_scan"] {
        if let Some(parts) = wardrobe
            .get_mut(name)
            .and_then(|v| v.get_mut("parts"))
            .and_then(Value::as_object_mut)
        {
            for part in parts.values_mut() {
                if let Some(object) = part.as_object_mut() {
                    object.remove("items");
                }
            }
        }
    }
    Ok(json!({
        "account_key": key, "uid": account.as_ref().and_then(|v| v["uid"].as_str()),
        "tasks": tasks, "observations": observations, "blessing": summary, "wardrobe": wardrobe,
        "catalog": read_json(&resources.join("blessing_catalog.json"))?,
        "rotation": read_json(&resources.join("xinghai_rotation.json"))?,
    }))
}

/// 读取当前激活账号状态快照的核心实现（不依赖 Tauri）。
pub async fn get_account_state() -> Result<Value, String> {
    tokio::task::spawn_blocking(read_account_state)
        .await
        .map_err(|error| error.to_string())?
}

const MAX_ALBUM_SYNC_BYTES: u64 = 4 * 1024 * 1024;
const MAX_ALBUM_SYNC_READ_ATTEMPTS: usize = 8;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AlbumSyncError {
    InvalidSession,
    Io(String),
    InvalidData(String),
}

impl std::fmt::Display for AlbumSyncError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidSession => f.write_str("图鉴同步会话无效"),
            Self::Io(msg) | Self::InvalidData(msg) => f.write_str(msg),
        }
    }
}

impl std::error::Error for AlbumSyncError {}

fn valid_album_sync_session(session: &str) -> bool {
    session.len() == 32
        && session
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

#[cfg(windows)]
fn is_transient_sharing_error(err: &std::io::Error) -> bool {
    err.kind() == std::io::ErrorKind::PermissionDenied
        || matches!(err.raw_os_error(), Some(5 | 32))
}

#[cfg(not(windows))]
fn is_transient_sharing_error(_err: &std::io::Error) -> bool {
    false
}

fn read_album_sync_file(path: &Path) -> Result<Option<Value>, AlbumSyncError> {
    use std::io::Read as _;

    for attempt in 0..MAX_ALBUM_SYNC_READ_ATTEMPTS {
        match std::fs::File::open(path) {
            Ok(file) => {
                let mut buf = Vec::new();
                match file.take(MAX_ALBUM_SYNC_BYTES + 1).read_to_end(&mut buf) {
                    Ok(_) => {
                        if buf.len() as u64 > MAX_ALBUM_SYNC_BYTES {
                            return Err(AlbumSyncError::InvalidData(
                                "图鉴同步缓存文件过大".into(),
                            ));
                        }
                        match serde_json::from_slice::<Value>(&buf) {
                            Ok(value) => return Ok(Some(value)),
                            Err(_) if attempt + 1 < MAX_ALBUM_SYNC_READ_ATTEMPTS => {
                                std::thread::sleep(std::time::Duration::from_millis(
                                    20 * (attempt as u64 + 1),
                                ));
                            }
                            Err(_) => {
                                return Err(AlbumSyncError::InvalidData(
                                    "图鉴同步缓存格式无效".into(),
                                ));
                            }
                        }
                    }
                    Err(err)
                        if is_transient_sharing_error(&err)
                            && attempt + 1 < MAX_ALBUM_SYNC_READ_ATTEMPTS =>
                    {
                        std::thread::sleep(std::time::Duration::from_millis(
                            20 * (attempt as u64 + 1),
                        ));
                    }
                    Err(err) if is_transient_sharing_error(&err) => {
                        return Err(AlbumSyncError::Io(
                            "图鉴同步缓存正被占用，请稍后重试".into(),
                        ));
                    }
                    Err(_) => {
                        return Err(AlbumSyncError::Io("无法读取图鉴同步缓存".into()));
                    }
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(err)
                if is_transient_sharing_error(&err)
                    && attempt + 1 < MAX_ALBUM_SYNC_READ_ATTEMPTS =>
            {
                std::thread::sleep(std::time::Duration::from_millis(
                    20 * (attempt as u64 + 1),
                ));
            }
            Err(err) if is_transient_sharing_error(&err) => {
                return Err(AlbumSyncError::Io(
                    "图鉴同步缓存正被占用，请稍后重试".into(),
                ));
            }
            Err(_) => {
                return Err(AlbumSyncError::Io("无法读取图鉴同步缓存".into()));
            }
        }
    }
    Err(AlbumSyncError::Io("无法读取图鉴同步缓存".into()))
}

fn read_album_sync_from_dir(
    data_dir: &Path,
    session: &str,
) -> Result<Option<Value>, AlbumSyncError> {
    if !valid_album_sync_session(session) {
        return Err(AlbumSyncError::InvalidSession);
    }
    let path = data_dir.join("cache/album-sync.json");
    let report = read_album_sync_file(&path)?;
    Ok(report.filter(|value| value["session"].as_str() == Some(session)))
}

/// 读取与当前会话匹配的万象收藏本地扫描缓存（桌面端与 Web API 共用）。
pub async fn read_album_sync(session: String) -> Result<Option<Value>, AlbumSyncError> {
    tokio::task::spawn_blocking(move || {
        if !valid_album_sync_session(&session) {
            return Err(AlbumSyncError::InvalidSession);
        }
        let data_dir =
            get_app_data_dir().map_err(|_| AlbumSyncError::Io("无法定位数据目录".into()))?;
        read_album_sync_from_dir(&data_dir, &session)
    })
    .await
    .map_err(|_| AlbumSyncError::Io("读取图鉴同步缓存任务失败".into()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{account_rules::multi_account_stats_enabled_in,stats_query::delete_stats_account_in};

    #[test]
    fn album_sync_session_validation_requires_32_lowercase_hex_chars() {
        assert!(valid_album_sync_session("0123456789abcdef0123456789abcdef"));
        assert!(!valid_album_sync_session("0123456789abcdef0123456789ABCDEF"));
        assert!(!valid_album_sync_session(""));
        assert!(!valid_album_sync_session("short"));
        assert!(!valid_album_sync_session("../etc/passwd0123456789abcdef012"));
        assert!(!valid_album_sync_session("zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"));
    }

    #[test]
    fn read_album_sync_filters_by_matching_session() {
        let dir = make_temp_root("album_sync_filter");
        let cache_dir = dir.join("cache");
        std::fs::create_dir_all(&cache_dir).unwrap();
        let session = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
        let other = "00000000000000000000000000000000";

        // Missing cache file returns Ok(None).
        assert!(read_album_sync_from_dir(&dir, session).unwrap().is_none());

        std::fs::write(
            cache_dir.join("album-sync.json"),
            serde_json::to_string(&json!({
                "session": session,
                "status": "succeeded",
                "lines": ["done"],
                "results": { "fish": { "count": 1, "names": ["草鱼"] } }
            }))
            .unwrap(),
        )
        .unwrap();

        let matched = read_album_sync_from_dir(&dir, session).unwrap();
        assert!(matched.is_some());
        assert_eq!(matched.unwrap()["status"], "succeeded");
        assert!(read_album_sync_from_dir(&dir, other).unwrap().is_none());
        assert_eq!(
            read_album_sync_from_dir(&dir, "bad"),
            Err(AlbumSyncError::InvalidSession)
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_album_sync_sanitizes_corrupt_and_oversized_files() {
        let dir = make_temp_root("album_sync_bounds");
        let cache_dir = dir.join("cache");
        std::fs::create_dir_all(&cache_dir).unwrap();
        let session = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
        let path = cache_dir.join("album-sync.json");

        // Corrupt JSON returns InvalidData without leaking host paths.
        std::fs::write(&path, b"{not-json").unwrap();
        let err = read_album_sync_from_dir(&dir, session).unwrap_err();
        assert!(matches!(err, AlbumSyncError::InvalidData(_)));
        assert!(!err.to_string().contains("album-sync.json"));

        // Oversized (> 4 MiB) payload is rejected cleanly.
        let oversized = vec![b' '; MAX_ALBUM_SYNC_BYTES as usize + 16];
        std::fs::write(&path, oversized).unwrap();
        let err = read_album_sync_from_dir(&dir, session).unwrap_err();
        assert!(matches!(err, AlbumSyncError::InvalidData(_)));

        let _ = std::fs::remove_dir_all(&dir);
    }

    use crate::make_temp_root;

    #[test]
    fn multi_account_stats_enabled_defaults_true_and_honors_false() {
        let root = make_temp_root("toggle");
        assert!(multi_account_stats_enabled_in(&root));

        let cfg_dir = root.join("config");
        std::fs::create_dir_all(&cfg_dir).unwrap();
        let cfg_path = cfg_dir.join("mxu-MaaPetit.json");

        std::fs::write(&cfg_path, r#"{"settings":{}}"#).unwrap();
        assert!(multi_account_stats_enabled_in(&root));

        std::fs::write(&cfg_path, r#"{"settings":{"multiAccountStats":true}}"#).unwrap();
        assert!(multi_account_stats_enabled_in(&root));

        std::fs::write(&cfg_path, r#"{"settings":{"multiAccountStats":false}}"#).unwrap();
        assert!(!multi_account_stats_enabled_in(&root));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn delete_stats_account_removes_ledgers_resets_current_uid_and_keeps_unrelated_state() {
        let root = make_temp_root("delete_uid");
        let fish_cn = root.join("config/fishing_stats/CN");
        let harvest_cn = root.join("config/harvest_stats/CN");
        std::fs::create_dir_all(&fish_cn).unwrap();
        std::fs::create_dir_all(&harvest_cn).unwrap();

        // Seed a bogus 6-digit OCR UID and a valid 9-digit sibling UID.
        std::fs::write(fish_cn.join("102337.json"), r#"{"schema_version":1,"days":{}}"#).unwrap();
        std::fs::write(fish_cn.join("102337275.json"), r#"{"schema_version":1,"days":{}}"#).unwrap();
        std::fs::write(
            harvest_cn.join("102337.json"),
            r#"{"schema_version":1,"kinds":{"shore":{"days":{}},"insect":{"days":{}}}}"#,
        )
        .unwrap();
        std::fs::write(
            harvest_cn.join("102337275.json"),
            r#"{"schema_version":1,"kinds":{"shore":{"days":{}},"insect":{"days":{}}}}"#,
        )
        .unwrap();

        let state_path = root.join("config/account_state.json");
        std::fs::write(
            &state_path,
            serde_json::to_vec_pretty(&json!({
                "current_uid": "CN:102337",
                "accounts": {
                    "CN:102337": {
                        "last_seen_at": "2026-12-16T08:00:00+08:00",
                        "fishing_footprints_scheduled_claim": {"2026-12-16": true}
                    },
                    "CN:102337275": {
                        "last_seen_at": "2026-12-16T09:00:00+08:00",
                        "redeemed_codes": ["CODE_A"],
                        "fishing_footprints_scheduled_claim": {"2026-12-16": true}
                    }
                }
            }))
            .unwrap(),
        )
        .unwrap();

        // Reject default and invalid keys.
        assert!(delete_stats_account_in(&root, "default").is_err());
        assert!(delete_stats_account_in(&root, "CN:../etc").is_err());
        assert!(delete_stats_account_in(&root, "").is_err());

        // Delete bogus 6-digit UID.
        let res = delete_stats_account_in(&root, "CN:102337").unwrap();
        assert!(!fish_cn.join("102337.json").exists());
        assert!(!harvest_cn.join("102337.json").exists());
        assert!(fish_cn.join("102337275.json").is_file());
        assert!(harvest_cn.join("102337275.json").is_file());
        assert_eq!(res["fishing"]["selected_key"], "CN:102337275");
        assert_eq!(res["harvest"]["selected_key"], "CN:102337275");

        let state = read_json(&state_path).unwrap().unwrap();
        assert!(state["current_uid"].is_null());
        assert!(state["accounts"].get("CN:102337").is_none());
        assert_eq!(state["accounts"]["CN:102337275"]["redeemed_codes"][0], "CODE_A");

        // Deleting sibling UID removes its fishing/harvest files and fishing-only field,
        // while preserving its redeemed_codes bucket.
        let res2 = delete_stats_account_in(&root, "CN:102337275").unwrap();
        assert!(!fish_cn.join("102337275.json").exists());
        assert!(!harvest_cn.join("102337275.json").exists());
        assert_eq!(res2["fishing"]["selected_key"], "default");
        assert_eq!(res2["harvest"]["selected_key"], "default");

        let state2 = read_json(&state_path).unwrap().unwrap();
        assert_eq!(state2["accounts"]["CN:102337275"]["redeemed_codes"][0], "CODE_A");
        assert!(state2["accounts"]["CN:102337275"]
            .get("fishing_footprints_scheduled_claim")
            .is_none());

        let _ = std::fs::remove_dir_all(&root);
    }
}
