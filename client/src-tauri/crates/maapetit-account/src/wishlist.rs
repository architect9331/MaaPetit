//! One account's wishlist: which furniture and clothing it wants, how many of each, and whether a
//! piece that can be both crafted and bought is to be bought. Furniture and clothing never share
//! an item id, so one list holds both.
//!
//! Stored in `config/wishlist` (`account_files`). The desktop and web clients edit it.
use std::path::Path;

use serde_json::{json, Map, Value};

use super::account_files::AccountFiles;
use super::cuisine::now;
use maapetit_storage::get_app_data_dir;

const SCHEMA_VERSION: u64 = 1;
const FILES: AccountFiles = AccountFiles {
    folder: "wishlist",
    label: "愿望单",
};
const MAX_WISHES: usize = 2048;
const MAX_COUNT: u64 = 999;
const MAX_ID_LEN: usize = 10;
const WAYS: [&str; 2] = ["craft", "glenn"];

fn valid_item_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= MAX_ID_LEN && id.bytes().all(|b| b.is_ascii_digit())
}

/// `{"count": 1..=999, "way"?: "craft" | "glenn"}`; without `way` the client uses its default.
fn clean_wish(value: &Value) -> Option<Value> {
    let wish = value.as_object()?;
    if wish.keys().any(|key| key != "count" && key != "way") {
        return None;
    }
    let count = wish.get("count")?.as_u64().filter(|n| (1..=MAX_COUNT).contains(n))?;
    match wish.get("way") {
        None | Some(Value::Null) => Some(json!({ "count": count })),
        Some(way) => {
            let way = way.as_str().filter(|way| WAYS.contains(way))?;
            Some(json!({ "count": count, "way": way }))
        }
    }
}

fn parse(value: &Value) -> Option<Map<String, Value>> {
    if value.get("schema_version")?.as_u64()? != SCHEMA_VERSION {
        return None;
    }
    let wishes = value.get("wishes")?.as_object()?;
    wishes
        .iter()
        .map(|(id, wish)| valid_item_id(id).then(|| Some((id.clone(), clean_wish(wish)?)))?)
        .collect()
}

fn response(key: &str, wishes: Map<String, Value>) -> Value {
    json!({ "account_key": key, "wishes": wishes })
}

fn read_wishlist_in(root: &Path) -> Result<Value, String> {
    let _lock = FILES.lock(root)?;
    let key = FILES.shown_key(root);
    let wishes = FILES.load(root, &key, parse)?.unwrap_or_default();
    Ok(response(&key, wishes))
}

/// Apply `{item id: {"count", "way"?} | null}` to one account's list: each piece is set or
/// removed on its own, so two clients editing different pieces keep each other's changes.
fn update_wishlist_in(
    root: &Path,
    key: &str,
    changes: &Map<String, Value>,
) -> Result<Value, String> {
    let _lock = FILES.lock(root)?;
    let key = FILES.changed_key(root, key)?;
    let mut wishes = FILES.load(root, &key, parse)?.unwrap_or_default();
    for (id, change) in changes {
        if !valid_item_id(id) {
            return Err("物品编号无效。".into());
        }
        if change.is_null() {
            wishes.remove(id);
        } else {
            wishes.insert(id.clone(), clean_wish(change).ok_or("想要的件数无效。")?);
        }
    }
    if wishes.len() > MAX_WISHES {
        return Err(format!("愿望单最多 {MAX_WISHES} 种物品。"));
    }
    let file = json!({ "schema_version": SCHEMA_VERSION, "wishes": wishes, "updated_at": now() });
    FILES.save(root, &key, &file)?;
    Ok(response(&key, wishes))
}

pub async fn get_wishlist() -> Result<Value, String> {
    let root = get_app_data_dir()?;
    tokio::task::spawn_blocking(move || read_wishlist_in(&root))
        .await
        .map_err(|error| error.to_string())?
}

/// Apply the changes, then call `notify` so other clients reload.
pub async fn update_wishlist(
    notify: impl FnOnce(),
    account_key: String,
    changes: Map<String, Value>,
) -> Result<Value, String> {
    let root = get_app_data_dir()?;
    let result = tokio::task::spawn_blocking(move || {
        update_wishlist_in(&root, &account_key, &changes)
    })
    .await
    .map_err(|error| error.to_string())??;
    notify();
    Ok(result)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;
    use crate::account_files::DEFAULT_KEY;

    const ACCOUNT: &str = "CN:100000001";

    struct TempRoot(PathBuf);

    impl Drop for TempRoot {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn update(root: &Path, key: &str, changes: Value) -> Result<Value, String> {
        update_wishlist_in(root, key, changes.as_object().unwrap())
    }

    fn sign_in(root: &Path, key: &str) {
        let dir = root.join("config/accounts");
        std::fs::create_dir_all(&dir).unwrap();
        let index = json!({ "active_game_account": key }).to_string();
        std::fs::write(dir.join("index.json"), index).unwrap();
    }

    #[test]
    fn pieces_are_set_and_removed_one_at_a_time() {
        let temp = TempRoot(crate::make_temp_root("wishes"));
        let root = &temp.0;
        sign_in(root, ACCOUNT);
        assert_eq!(
            read_wishlist_in(root).unwrap(),
            json!({ "account_key": ACCOUNT, "wishes": {} })
        );
        update(root, ACCOUNT, json!({ "1001": { "count": 2 } })).unwrap();
        update(root, ACCOUNT, json!({ "1002": { "count": 1, "way": "glenn" } })).unwrap();
        update(root, ACCOUNT, json!({ "1001": { "count": 3, "way": null }, "9": null })).unwrap();
        let wishes = json!({ "1001": { "count": 3 }, "1002": { "count": 1, "way": "glenn" } });
        assert_eq!(read_wishlist_in(root).unwrap()["wishes"], wishes);
        let saved = update(root, ACCOUNT, json!({ "1001": null })).unwrap();
        assert_eq!(saved["wishes"], json!({ "1002": { "count": 1, "way": "glenn" } }));
    }

    #[test]
    fn the_list_is_locked_apart_from_the_cooking_records() {
        let temp = TempRoot(crate::make_temp_root("wishes-lock"));
        let root = &temp.0;
        update(root, ACCOUNT, json!({ "1001": { "count": 1 } })).unwrap();
        read_wishlist_in(root).unwrap();
        assert!(root.join("config/wishlist/store.lock").exists());
        assert!(!root.join("config/cuisine").exists());
        std::fs::remove_dir_all(root.join("config/wishlist")).unwrap();
        std::fs::create_dir_all(root.join("config/wishlist/store.lock")).unwrap();
        assert_eq!(read_wishlist_in(root).unwrap_err(), "无法打开愿望单锁文件。");
    }

    #[test]
    fn the_first_known_account_takes_over_the_list_made_without_one() {
        let temp = TempRoot(crate::make_temp_root("wishes-default"));
        let root = &temp.0;
        update(root, DEFAULT_KEY, json!({ "1001": { "count": 2 } })).unwrap();
        sign_in(root, ACCOUNT);
        let seen = read_wishlist_in(root).unwrap();
        assert_eq!(seen, json!({ "account_key": ACCOUNT, "wishes": { "1001": { "count": 2 } } }));
        update(root, ACCOUNT, json!({ "1002": { "count": 1 } })).unwrap();
        assert_eq!(
            read_wishlist_in(root).unwrap()["wishes"],
            json!({ "1001": { "count": 2 }, "1002": { "count": 1 } })
        );
        sign_in(root, "CN:100000002");
        assert_eq!(read_wishlist_in(root).unwrap()["wishes"], json!({}));
    }

    #[test]
    fn looking_at_the_list_is_enough_to_take_it_over() {
        let temp = TempRoot(crate::make_temp_root("wishes-look"));
        let root = &temp.0;
        let other = "CN:100000002";
        let wishes = || read_wishlist_in(root).unwrap()["wishes"].clone();
        let two = json!({ "1101": { "count": 2 } });
        update(root, DEFAULT_KEY, two.clone()).unwrap();
        sign_in(root, ACCOUNT);
        assert_eq!(wishes(), two);
        // The first account edited nothing. The second one starts with a list of its own.
        sign_in(root, other);
        assert_eq!(wishes(), json!({}));
        update(root, other, json!({ "1102": { "count": 1 } })).unwrap();
        assert_eq!(wishes(), json!({ "1102": { "count": 1 } }));
        sign_in(root, ACCOUNT);
        assert_eq!(wishes(), two);
        // An edit still on its way from before the account was known goes to the account.
        let saved = update(root, DEFAULT_KEY, json!({ "1103": { "count": 1 } })).unwrap();
        assert_eq!(saved["account_key"], ACCOUNT);
        assert_eq!(wishes(), json!({ "1101": { "count": 2 }, "1103": { "count": 1 } }));
        assert!(!FILES.path(root, DEFAULT_KEY).exists());
        sign_in(root, other);
        assert_eq!(wishes(), json!({ "1102": { "count": 1 } }));
    }

    #[test]
    fn a_default_list_that_does_not_read_is_not_taken_over() {
        let temp = TempRoot(crate::make_temp_root("wishes-default-bad"));
        let root = &temp.0;
        update(root, DEFAULT_KEY, json!({ "1101": { "count": 2 } })).unwrap();
        let path = FILES.path(root, DEFAULT_KEY);
        std::fs::write(&path, r#"{"schema_version": 2, "wishes": {}}"#).unwrap();
        sign_in(root, ACCOUNT);
        assert!(read_wishlist_in(root).is_err());
        assert!(path.exists() && !FILES.path(root, ACCOUNT).exists());
    }

    #[test]
    fn bad_changes_and_bad_files_are_refused_and_nothing_is_written() {
        let temp = TempRoot(crate::make_temp_root("wishes-bad"));
        let root = &temp.0;
        update(root, ACCOUNT, json!({ "1001": { "count": 2 } })).unwrap();
        let path = FILES.path(root, ACCOUNT);
        let before = std::fs::read(&path).unwrap();
        for changes in [
            json!({ "../x": { "count": 1 } }),
            json!({ "1002": { "count": 0 } }),
            json!({ "1002": { "count": 1000 } }),
            json!({ "1002": { "count": 1, "way": "gacha" } }),
            json!({ "1002": { "count": 1, "note": "" } }),
            json!({ "1002": 1 }),
        ] {
            assert!(update(root, ACCOUNT, changes.clone()).is_err(), "{changes}");
        }
        assert!(update(root, "CN:../x", json!({})).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before);
        for text in [
            r#"{"schema_version": 2, "wishes": {}}"#,
            r#"{"schema_version": 1}"#,
            r#"{"schema_version": 1, "wishes": {"1001": {"count": 0}}}"#,
        ] {
            std::fs::write(&path, text).unwrap();
            assert!(update(root, ACCOUNT, json!({ "1002": { "count": 1 } })).is_err(), "{text}");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        }
    }
}
