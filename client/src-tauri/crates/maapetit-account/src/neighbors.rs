//! What one account knows about its neighbors: which of their gift preferences it has found out.
//!
//! Stored in `config/neighbors` (`account_files`). The desktop and web clients edit it, by hand and
//! with what a scan of the game read.
use std::path::Path;

use serde_json::{json, Map, Value};

use super::account_files::AccountFiles;
use super::cuisine::now;
use maapetit_storage::get_app_data_dir;

const SCHEMA_VERSION: u64 = 1;
const FILES: AccountFiles = AccountFiles {
    folder: "neighbors",
    label: "友邻记录",
};
const KINDS: [&str; 3] = ["love", "like", "dislike"];
const MAX_NEIGHBORS: usize = 128;
const MAX_NAMES: usize = 64;
const MAX_LEN: usize = 40;

fn valid_id(id: &str) -> bool {
    (1..=MAX_LEN).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// The name of a thing or a tag, as the game writes it.
fn valid_name(name: &str) -> bool {
    (1..=MAX_LEN).contains(&name.chars().count()) && !name.chars().any(char::is_control)
}

/// `{"love"|"like"|"dislike": {name: value}}`, every value accepted by `valid`.
fn valid_found(value: &Value, valid: fn(&Value) -> bool) -> bool {
    value.as_object().is_some_and(|kinds| {
        kinds.iter().all(|(kind, names)| {
            KINDS.contains(&kind.as_str())
                && names.as_object().is_some_and(|names| {
                    names.len() <= MAX_NAMES
                        && names.iter().all(|(name, value)| valid_name(name) && valid(value))
                })
        })
    })
}

/// neighbor id -> kind -> name -> whether it was found out.
fn parse(value: &Value) -> Option<Map<String, Value>> {
    if value.get("schema_version")?.as_u64()? != SCHEMA_VERSION {
        return None;
    }
    let found = value.get("found")?.as_object()?;
    found
        .iter()
        .all(|(id, kinds)| valid_id(id) && valid_found(kinds, Value::is_boolean))
        .then(|| found.clone())
}

fn response(key: &str, found: Map<String, Value>) -> Value {
    json!({ "account_key": key, "found": found })
}

fn read_neighbors_in(root: &Path) -> Result<Value, String> {
    let _lock = FILES.lock(root)?;
    let key = FILES.shown_key(root);
    let found = FILES.load(root, &key, parse)?.unwrap_or_default();
    Ok(response(&key, found))
}

/// Apply `{"found": {neighbor id: {kind: {name: true | false | null}}}}`: every name is set or
/// forgotten on its own, so what a change does not mention stays as it was.
fn update_neighbors_in(
    root: &Path,
    key: &str,
    changes: &Map<String, Value>,
) -> Result<Value, String> {
    let known = |value: &Value| value.is_boolean() || value.is_null();
    let valid = changes.iter().all(|(part, value)| {
        let neighbors = value.as_object();
        neighbors.is_some_and(|neighbors| match part.as_str() {
            "found" => neighbors
                .iter()
                .all(|(id, kinds)| valid_id(id) && valid_found(kinds, known)),
            _ => false,
        })
    });
    if !valid {
        return Err("友邻记录的内容无效。".into());
    }
    let _lock = FILES.lock(root)?;
    let key = FILES.changed_key(root, key)?;
    let mut found = FILES.load(root, &key, parse)?.unwrap_or_default();
    for (id, kinds) in changes.get("found").and_then(Value::as_object).into_iter().flatten() {
        let mut neighbor = found.remove(id).unwrap_or_else(|| json!({}));
        for (kind, names) in kinds.as_object().into_iter().flatten() {
            for (name, value) in names.as_object().into_iter().flatten() {
                neighbor[kind.as_str()][name.as_str()] = value.clone();
            }
            if let Some(names) = neighbor[kind.as_str()].as_object_mut() {
                names.retain(|_, value| !value.is_null());
            }
        }
        if !valid_found(&neighbor, Value::is_boolean) {
            return Err(format!("一位友邻最多记 {MAX_NAMES} 条喜好。"));
        }
        found.insert(id.clone(), neighbor);
    }
    if found.len() > MAX_NEIGHBORS {
        return Err(format!("最多记 {MAX_NEIGHBORS} 位友邻。"));
    }
    let file = json!({ "schema_version": SCHEMA_VERSION, "found": found, "updated_at": now() });
    FILES.save(root, &key, &file)?;
    Ok(response(&key, found))
}

pub async fn get_neighbors() -> Result<Value, String> {
    let root = get_app_data_dir()?;
    tokio::task::spawn_blocking(move || read_neighbors_in(&root))
        .await
        .map_err(|error| error.to_string())?
}

/// Apply the changes, then call `notify` so other clients reload.
pub async fn update_neighbors(
    notify: impl FnOnce(),
    account_key: String,
    changes: Map<String, Value>,
) -> Result<Value, String> {
    let root = get_app_data_dir()?;
    let result = tokio::task::spawn_blocking(move || {
        update_neighbors_in(&root, &account_key, &changes)
    })
    .await
    .map_err(|error| error.to_string())??;
    notify();
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::make_temp_root;

    const ACCOUNT: &str = "CN:100000001";

    fn update(root: &Path, key: &str, changes: Value) -> Result<Value, String> {
        update_neighbors_in(root, key, json!({ "found": changes }).as_object().unwrap())
    }

    #[test]
    fn a_change_leaves_alone_what_it_does_not_mention() {
        let root = make_temp_root("neighbors");
        assert_eq!(
            read_neighbors_in(&root).unwrap(),
            json!({ "account_key": "default", "found": {} })
        );
        let scan = json!({ "heyu": { "love": { "得闲茶炉": true, "地三鲜": false }, "dislike": { "荤菜": true } } });
        update(&root, "default", scan).unwrap();
        update(&root, "default", json!({ "heyu": { "love": { "地三鲜": true, "得闲茶炉": null } }, "tika": {} })).unwrap();
        let found = json!({ "heyu": { "love": { "地三鲜": true }, "dislike": { "荤菜": true } }, "tika": {} });
        assert_eq!(read_neighbors_in(&root).unwrap()["found"], found);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn what_a_scan_read_is_shown_when_it_is_the_only_account() {
        // Nothing says which account is active until some task of the game has written it down.
        let root = make_temp_root("neighbors-account");
        update(&root, "default", json!({ "tika": { "like": { "绿色": true } } })).unwrap();
        update(&root, ACCOUNT, json!({ "heyu": { "like": { "白色": true } } })).unwrap();
        let seen = read_neighbors_in(&root).unwrap();
        assert_eq!(seen["account_key"], ACCOUNT);
        assert_eq!(seen["found"]["heyu"]["like"]["白色"], true);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn of_several_accounts_the_active_one_is_shown() {
        let root = make_temp_root("neighbors-several");
        let other = "CN:100000002";
        update(&root, "default", json!({ "tika": { "like": { "绿色": true } } })).unwrap();
        std::fs::create_dir_all(root.join("config/backpack/CN")).unwrap();
        std::fs::write(root.join("config/backpack/CN/100000001.json"), "{}").unwrap();
        update(&root, other, json!({ "heyu": { "like": { "白色": true } } })).unwrap();
        // Whose the record without an account is stays open, so it stays where it is and in sight.
        let seen = read_neighbors_in(&root).unwrap();
        assert_eq!(seen["account_key"], "default");
        assert_eq!(seen["found"]["tika"]["like"]["绿色"], true);
        // Without it, whoever has a record is shown rather than an account that has none.
        std::fs::remove_file(FILES.path(&root, "default")).unwrap();
        assert_eq!(read_neighbors_in(&root).unwrap()["account_key"], other);
        update(&root, ACCOUNT, json!({})).unwrap();
        assert_eq!(read_neighbors_in(&root).unwrap()["account_key"], ACCOUNT);
        let index = root.join("config/accounts/index.json");
        std::fs::create_dir_all(index.parent().unwrap()).unwrap();
        std::fs::write(index, json!({ "active_game_account": other }).to_string()).unwrap();
        assert_eq!(read_neighbors_in(&root).unwrap()["found"]["heyu"]["like"]["白色"], true);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn bad_changes_and_bad_files_are_refused_and_nothing_is_written() {
        let root = make_temp_root("neighbors-bad");
        update(&root, ACCOUNT, json!({ "heyu": { "like": { "白色": true } } })).unwrap();
        let path = FILES.path(&root, ACCOUNT);
        let before = std::fs::read(&path).unwrap();
        let many: Map<String, Value> =
            (0..MAX_NAMES).map(|n| (format!("标签{n}"), json!(true))).collect();
        for changes in [
            json!({ "../x": {} }),
            json!({ "heyu": { "hate": { "白色": true } } }),
            json!({ "heyu": { "like": { "": true } } }),
            json!({ "heyu": { "like": { "白色": 1 } } }),
            json!({ "heyu": { "like": ["白色"] } }),
            json!({ "heyu": { "like": many } }),
        ] {
            assert!(update(&root, ACCOUNT, changes.clone()).is_err(), "{changes}");
        }
        let other = json!({ "bond": {} });
        assert!(update_neighbors_in(&root, ACCOUNT, other.as_object().unwrap()).is_err());
        assert!(update(&root, "CN:../x", json!({})).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before);
        for text in [
            r#"{"schema_version": 2, "found": {}}"#,
            r#"{"schema_version": 1}"#,
            r#"{"schema_version": 1, "found": {"heyu": {"like": {"白色": null}}}}"#,
        ] {
            std::fs::write(&path, text).unwrap();
            assert!(update(&root, ACCOUNT, json!({ "tika": {} })).is_err(), "{text}");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        }
        let _ = std::fs::remove_dir_all(&root);
    }
}
