//! Records kept in one file per account: `config/<folder>/CN/<uid>.json`, or
//! `config/<folder>/default.json` before any game account is known.
use std::fs::File;
use std::path::{Path, PathBuf};

use serde_json::Value;

use super::account_rules::valid_account_key;
use super::cuisine::{active_key, known_accounts};
use super::lock::lock_file;
use maapetit_storage::{read_json, write_atomic};

pub(crate) const DEFAULT_KEY: &str = "default";

/// The file of one account in `dir`.
pub(crate) fn account_path(dir: &Path, key: &str) -> PathBuf {
    match key.strip_prefix("CN:") {
        Some(uid) => dir.join("CN").join(format!("{uid}.json")),
        None => dir.join("default.json"),
    }
}

/// The account the player uses: the active one, or the only one there is. `None` before any is
/// known, and when several are and none is active.
fn certain_key(root: &Path) -> Option<String> {
    active_key(root).or_else(|| {
        let mut known = known_accounts(root).into_iter();
        known.next().filter(|_| known.next().is_none())
    })
}

/// One kind of record. The first account that is known takes over what was recorded without one, as
/// soon as its record is read or changed.
pub(crate) struct AccountFiles {
    pub folder: &'static str,
    /// What the record is called in an error.
    pub label: &'static str,
}

impl AccountFiles {
    fn dir(&self, root: &Path) -> PathBuf {
        root.join("config").join(self.folder)
    }

    pub(crate) fn path(&self, root: &Path, key: &str) -> PathBuf {
        account_path(&self.dir(root), key)
    }

    fn create_dir(&self, path: &Path) -> Result<(), String> {
        let Some(dir) = path.parent() else {
            return Ok(());
        };
        std::fs::create_dir_all(dir).map_err(|_| format!("无法创建{}目录。", self.label))
    }

    /// Hold `store.lock` in the folder (creating it) until the returned file is dropped.
    pub(crate) fn lock(&self, root: &Path) -> Result<File, String> {
        let path = self.dir(root).join("store.lock");
        self.create_dir(&path)?;
        lock_file(&path, self.label)
    }

    /// The account the client shows. When several are known and none is active, the record made
    /// without one goes on being shown; without such a record, the first account that has one.
    pub(crate) fn shown_key(&self, root: &Path) -> String {
        let recorded = |key: &str| self.path(root, key).exists();
        certain_key(root)
            .or_else(|| {
                let mut known = known_accounts(root).into_iter();
                known.find(|key| !recorded(DEFAULT_KEY) && recorded(key))
            })
            .unwrap_or_else(|| DEFAULT_KEY.to_string())
    }

    /// The account a change made for `key` belongs to: one of the default record that arrives
    /// after an account became known goes to that account.
    pub(crate) fn changed_key(&self, root: &Path, key: &str) -> Result<String, String> {
        if key != DEFAULT_KEY && !valid_account_key(key) {
            return Err("账号 UID 无效。".into());
        }
        let known = certain_key(root).filter(|_| key == DEFAULT_KEY);
        Ok(known.unwrap_or_else(|| key.to_string()))
    }

    /// The record in a file, or `None` without one. A file that `parse` does not read is refused
    /// as a whole: the next change would otherwise drop what was left out.
    fn read<T>(
        &self,
        path: &Path,
        parse: impl Fn(&Value) -> Option<T>,
    ) -> Result<Option<T>, String> {
        let Some(value) = read_json(path)? else {
            return Ok(None);
        };
        parse(&value)
            .map(Some)
            .ok_or_else(|| format!("{}文件格式无效。", self.label))
    }

    /// The account's record. An account without one takes over the default one, unless that would be
    /// a guess: the file is moved in one step, so no other account can have it as well, and when that
    /// fails nothing has changed. The caller holds the lock.
    pub(crate) fn load<T>(
        &self,
        root: &Path,
        key: &str,
        parse: impl Fn(&Value) -> Option<T>,
    ) -> Result<Option<T>, String> {
        let path = self.path(root, key);
        let own = self.read(&path, &parse)?;
        if own.is_some() || key == DEFAULT_KEY || certain_key(root).as_deref() != Some(key) {
            return Ok(own);
        }
        let default = self.path(root, DEFAULT_KEY);
        let Some(left) = self.read(&default, &parse)? else {
            return Ok(None);
        };
        self.create_dir(&path)?;
        std::fs::rename(&default, &path)
            .map_err(|_| format!("无法把{}转到当前账号。", self.label))?;
        Ok(Some(left))
    }

    /// Replace the account's file. The caller holds the lock.
    pub(crate) fn save(&self, root: &Path, key: &str, file: &Value) -> Result<(), String> {
        let path = self.path(root, key);
        self.create_dir(&path)?;
        let bytes =
            serde_json::to_vec_pretty(file).map_err(|_| format!("{}编码失败。", self.label))?;
        write_atomic(&path, bytes).map_err(|_| format!("无法保存{}。", self.label))
    }
}
