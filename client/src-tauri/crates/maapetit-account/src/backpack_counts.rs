//! How many of each item a backpack scan (扫描背包) saw: the counted sections of the backpack.
//!
//! One number per item, by handbook id: `{"items": {"<id>": n | null}, "unknown", "source": "scan",
//! "updated_at"}`. Null is an item whose number could not be read, `unknown` how many cells were
//! not recognized. As long as there are such cells, an item counted before and not seen now may
//! be one of them: it keeps its earlier number under `"carried"`, with `"carried_at"` for the
//! oldest of them. Without such cells it is gone.
use std::path::Path;

use serde_json::{json, Map, Value};

use super::backpack::{read_backpack, write_section};
use super::cuisine::{lock_store, now, select_key, valid_material_id};
use maapetit_storage::get_app_data_dir;

/// The sections counted this way. The ingredients have star levels and are kept by `cuisine`.
const SECTIONS: [&str; 2] = ["furniture", "clothing"];
const MAX_ITEMS: usize = 4096;
const MAX_COUNT: u64 = 999_999;

/// `{"<id>": n | null}`. `None` when an id or a number is invalid.
fn clean_items(value: &Value) -> Option<Map<String, Value>> {
    let items = value.as_object().filter(|items| items.len() <= MAX_ITEMS)?;
    items
        .iter()
        .all(|(id, count)| {
            valid_material_id(id)
                && (count.is_null() || count.as_u64().is_some_and(|n| (1..=MAX_COUNT).contains(&n)))
        })
        .then(|| items.clone())
}

fn clean_unknown(value: &Value) -> Option<u64> {
    value["unknown"].as_u64().filter(|n| *n <= MAX_COUNT)
}

/// A stored section, or `None` when it is broken: it then reads as never scanned, and the next
/// scan replaces it.
fn clean_section(value: &Value) -> Option<Value> {
    let stamp = value["updated_at"].as_str()?;
    let mut section = json!({
        "items": clean_items(&value["items"])?, "unknown": clean_unknown(value)?,
        "source": "scan", "updated_at": stamp,
    });
    if let Some(carried) = value.get("carried") {
        section["carried"] = json!(clean_items(carried)?);
        section["carried_at"] = json!(value["carried_at"].as_str()?);
    }
    Some(section)
}

/// What the scan before counted and this one did not see, and when the oldest of it was read. At most
/// `MAX_ITEMS`, the newer ones first: with more, the whole section would read as broken.
fn carried(previous: &Value, items: &Map<String, Value>) -> Option<(Map<String, Value>, String)> {
    let mut kept = Map::new();
    let mut oldest: Option<&str> = None;
    for (counts, stamp) in [("items", "updated_at"), ("carried", "carried_at")] {
        let Some((counts, stamp)) = previous[counts].as_object().zip(previous[stamp].as_str())
        else {
            continue;
        };
        for (id, count) in counts {
            if kept.len() < MAX_ITEMS && !items.contains_key(id) && !kept.contains_key(id) {
                kept.insert(id.clone(), count.clone());
                oldest = Some(oldest.map_or(stamp, |at| at.min(stamp)));
            }
        }
    }
    oldest.map(|at| (kept, at.to_string()))
}

fn response(root: &Path, selected: &str, active: Option<&str>) -> Result<Value, String> {
    let stored = read_backpack(root, selected)?.sections;
    let sections: Map<String, Value> = SECTIONS
        .iter()
        .filter_map(|name| Some((name.to_string(), clean_section(stored.get(*name)?)?)))
        .collect();
    Ok(json!({ "selected_key": selected, "active_key": active, "sections": sections }))
}

fn get_backpack_in(root: &Path, account_key: Option<&str>) -> Result<Value, String> {
    let (selected, active) = select_key(root, account_key)?;
    response(root, &selected, active.as_deref())
}

/// Replace the scanned sections, `{"<section>": {"items": {"<id>": n | null}, "unknown": n}}`, and
/// keep the others. `account_key` is the account the scan read, never a fallback: the one open in
/// the client may have changed since.
fn save_backpack_scan_in(
    root: &Path,
    account_key: &str,
    scanned: &Map<String, Value>,
) -> Result<Value, String> {
    let mut clean = Vec::with_capacity(scanned.len());
    for (name, scan) in scanned {
        let section = SECTIONS.contains(&name.as_str()).then_some(name.as_str());
        let scan = clean_items(&scan["items"]).zip(clean_unknown(scan));
        clean.push(section.zip(scan).ok_or("背包扫描结果格式无效。")?);
    }
    let (selected, active) = select_key(root, Some(account_key))?;
    if selected != account_key {
        return Err("背包扫描结果没有写明是哪个账号的。".into());
    }
    let _lock = lock_store(root)?;
    let before = read_backpack(root, &selected)?.sections;
    let stamp = now();
    for (name, (items, unknown)) in clean {
        let previous = before.get(name).and_then(clean_section);
        let kept = previous
            .filter(|_| unknown > 0)
            .and_then(|previous| carried(&previous, &items));
        let mut section = json!({ "items": items, "unknown": unknown, "source": "scan", "updated_at": stamp });
        if let Some((kept, at)) = kept {
            section["carried"] = json!(kept);
            section["carried_at"] = json!(at);
        }
        write_section(root, &selected, name, &section, &stamp)?;
    }
    response(root, &selected, active.as_deref())
}

/// The counted sections of one account's backpack (the current account without a key).
pub async fn get_backpack(account_key: Option<String>) -> Result<Value, String> {
    let root = get_app_data_dir()?;
    tokio::task::spawn_blocking(move || get_backpack_in(&root, account_key.as_deref()))
        .await
        .map_err(|error| error.to_string())?
}

/// Save what a backpack scan counted, then call `notify` so other clients reload.
pub async fn save_backpack_scan(
    notify: impl FnOnce(),
    account_key: String,
    sections: Map<String, Value>,
) -> Result<Value, String> {
    let root = get_app_data_dir()?;
    let result = tokio::task::spawn_blocking(move || {
        save_backpack_scan_in(&root, &account_key, &sections)
    })
    .await
    .map_err(|error| error.to_string())??;
    notify();
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backpack::{backpack_path, INGREDIENTS};
    use crate::make_temp_root;

    fn save(root: &Path, scanned: Value) -> Result<Value, String> {
        save_backpack_scan_in(root, "CN:500000001", scanned.as_object().unwrap())
    }

    /// Set a stored section's time, so that a test can tell two scans apart.
    fn date(root: &Path, name: &str, stamp: &str) {
        let mut section = read_backpack(root, "CN:500000001").unwrap().sections[name].clone();
        section["updated_at"] = json!(stamp);
        write_section(root, "CN:500000001", name, &section, stamp).unwrap();
    }

    #[test]
    fn a_scan_replaces_its_sections_and_keeps_the_rest_of_the_backpack() {
        let root = make_temp_root("backpack-scan");
        let ingredients = json!({ "items": { "1001": [1, 2, 3] }, "source": "scan" });
        write_section(&root, "CN:500000001", INGREDIENTS, &ingredients, "2026-01-01T00:00:00Z").unwrap();
        save(&root, json!({ "clothing": { "items": { "7": 1 }, "unknown": 0 } })).unwrap();
        let view = save(&root, json!({ "furniture": { "items": { "1": 26, "2": null }, "unknown": 0 } })).unwrap();
        assert_eq!(view["selected_key"], "CN:500000001");
        assert_eq!(view["sections"]["furniture"]["items"], json!({ "1": 26, "2": null }));
        assert_eq!(view["sections"]["clothing"]["items"], json!({ "7": 1 }));
        assert!(view["sections"].get(INGREDIENTS).is_none());
        let stored = read_backpack(&root, "CN:500000001").unwrap().sections;
        assert_eq!(stored[INGREDIENTS], ingredients);
        assert_eq!(get_backpack_in(&root, Some("CN:500000001")).unwrap(), view);
        // Another account has its own backpack.
        let other = get_backpack_in(&root, Some("CN:500000002")).unwrap();
        assert_eq!(other["sections"], json!({}));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_scan_goes_to_the_account_it_read_and_to_no_other() {
        let root = make_temp_root("backpack-account");
        let sign_in = |key: &str| {
            let index = root.join("config/accounts/index.json");
            std::fs::create_dir_all(index.parent().unwrap()).unwrap();
            std::fs::write(index, json!({ "active_game_account": key }).to_string()).unwrap();
        };
        let furniture = |count: u64| json!({ "furniture": { "items": { "1101": count }, "unknown": 0 } });
        let bytes = |key: &str| std::fs::read(backpack_path(&root, key)).unwrap();
        save(&root, furniture(8)).unwrap();
        let other = furniture(2);
        save_backpack_scan_in(&root, "CN:500000002", other.as_object().unwrap()).unwrap();
        let second = bytes("CN:500000002");
        // The client went on to the second account while the first one was scanned.
        sign_in("CN:500000002");
        let view = save(&root, furniture(3)).unwrap();
        assert_eq!((&view["selected_key"], &view["active_key"]), (&json!("CN:500000001"), &json!("CN:500000002")));
        assert_eq!(view["sections"]["furniture"]["items"], json!({ "1101": 3 }));
        assert_eq!(bytes("CN:500000002"), second);
        let first = bytes("CN:500000001");
        // Without an account there is nothing to fall back to, signed in or not.
        for active in ["CN:500000002", ""] {
            sign_in(active);
            for key in ["", " ", " CN:500000001", "CN:x", "../x"] {
                assert!(save_backpack_scan_in(&root, key, other.as_object().unwrap()).is_err(), "{key:?}");
            }
        }
        assert_eq!((bytes("CN:500000001"), bytes("CN:500000002")), (first, second));
        assert!(!backpack_path(&root, "default").exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn what_was_not_seen_is_kept_only_while_cells_were_not_recognized() {
        let root = make_temp_root("backpack-carried");
        let scan = |items: Value, unknown: u64| {
            save(&root, json!({ "furniture": { "items": items, "unknown": unknown } })).unwrap()
                ["sections"]["furniture"].clone()
        };
        assert!(scan(json!({ "1": 5, "2": 3, "3": null }), 1).get("carried").is_none());
        date(&root, "furniture", "2026-01-01T00:00:00Z");
        let second = scan(json!({ "1": 4 }), 2);
        assert_eq!(second["items"], json!({ "1": 4 }));
        assert_eq!(second["carried"], json!({ "2": 3, "3": null }));
        assert_eq!(second["carried_at"], "2026-01-01T00:00:00Z");
        // Seen again it is no longer carried; what is missing longer keeps the oldest time.
        date(&root, "furniture", "2026-02-02T00:00:00Z");
        let third = scan(json!({ "2": 1 }), 1);
        assert_eq!(third["carried"], json!({ "1": 4, "3": null }));
        assert_eq!(third["carried_at"], "2026-01-01T00:00:00Z");
        // Every cell was recognized: what is not there is gone.
        let last = scan(json!({ "2": 1 }), 0);
        assert!(last.get("carried").is_none() && last.get("carried_at").is_none());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn no_more_is_carried_than_a_section_may_hold() {
        let items = |from: usize, to: usize| (from..to).map(|id| (id.to_string(), json!(1))).collect::<Map<_, _>>();
        let previous = json!({
            "items": items(1, 3001), "updated_at": "2026-01-02T00:00:00Z",
            "carried": items(3001, 6001), "carried_at": "2026-01-01T00:00:00Z",
        });
        let (kept, _) = carried(&previous, &Map::new()).unwrap();
        assert_eq!(kept.len(), MAX_ITEMS);
        assert!(clean_items(&json!(kept)).is_some());
        assert!((1..3001).all(|id| kept.contains_key(&id.to_string())), "the newer ones first");
    }

    #[test]
    fn a_malformed_scan_is_refused_and_a_broken_section_reads_as_never_scanned() {
        let root = make_temp_root("backpack-bad-scan");
        for bad in [
            json!({ "ingredients": { "items": {}, "unknown": 0 } }),
            json!({ "furniture": { "items": { "1": 0 }, "unknown": 0 } }),
            json!({ "furniture": { "items": { "x": 1 }, "unknown": 0 } }),
            json!({ "furniture": { "items": {}, "unknown": -1 } }),
            json!({ "furniture": { "items": {} } }),
            json!({ "clothing": { "items": { "1": 1 }, "unknown": 0 }, "furniture": null }),
        ] {
            assert!(save(&root, bad).is_err());
        }
        assert!(!backpack_path(&root, "CN:500000001").exists());
        write_section(&root, "CN:500000001", "furniture", &json!({ "items": 3 }), "2026-01-01T00:00:00Z").unwrap();
        let view = get_backpack_in(&root, Some("CN:500000001")).unwrap();
        assert_eq!(view["sections"], json!({}));
        let view = save(&root, json!({ "furniture": { "items": { "1": 1 }, "unknown": 9 } })).unwrap();
        assert_eq!(view["sections"]["furniture"]["items"], json!({ "1": 1 }));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_backpack_in_an_unknown_format_is_not_overwritten() {
        let root = make_temp_root("backpack-scan-format");
        let path = backpack_path(&root, "CN:500000001");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, br#"{"schema_version": 2, "sections": {}}"#).unwrap();
        let before = std::fs::read(&path).unwrap();
        assert!(get_backpack_in(&root, Some("CN:500000001")).is_err());
        assert!(save(&root, json!({ "furniture": { "items": {}, "unknown": 0 } })).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before);
        std::fs::remove_dir_all(root).unwrap();
    }
}
