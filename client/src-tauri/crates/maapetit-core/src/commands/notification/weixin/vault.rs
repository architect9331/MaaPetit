//! One verified record per local data directory and application identity.
//! Only the transaction state is stored outside the OS credential store.
use super::Result;
use crate::commands::{credential_store, utils};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    path::PathBuf,
    sync::OnceLock,
};

const IO: &str = "微信绑定状态无法读写，请检查数据目录权限。";
const LOCKED: &str = "其他进程正在使用此目录的微信绑定，请退出另一实例后重试。";
const STORE: &str = "系统凭据库不可用或保存失败，已暂停微信通知。请解锁凭据库后重试。";
const DAMAGED: &str = "微信凭据缺失或版本不兼容，已暂停发送。请检查系统凭据库或清除后重新绑定。";
const PENDING: &str = "上次微信凭据操作未完成，已暂停发送。请清理后重新绑定。";
const ACTIVE: &str = "v1:active";
const PENDING_WRITE: &str = "v1:writing";
const DELETING: &str = "v1:deleting";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Binding {
    version: u8,
    pub(super) token: String,
    pub(super) owner: String,
    pub(super) bot: String,
    pub(super) context: String,
    pub(super) automatic: bool,
}

impl Binding {
    pub(super) fn new(
        token: String,
        owner: String,
        bot: String,
        context: String,
        automatic: bool,
    ) -> Result<Self> {
        let value = Self {
            version: 1,
            token,
            owner,
            bot,
            context,
            automatic,
        };
        value.validate()?;
        Ok(value)
    }

    fn validate(&self) -> Result<()> {
        if self.version != 1
            || [&self.token, &self.owner, &self.bot, &self.context]
                .iter()
                .any(|s| s.trim().is_empty())
        {
            return Err(DAMAGED);
        }
        Ok(())
    }
}

pub(super) struct Vault {
    account: String,
    marker: PathBuf,
    _lock: File,
}

pub(super) fn local() -> Result<&'static Vault> {
    static LOCAL: OnceLock<Vault> = OnceLock::new();
    if let Some(v) = LOCAL.get() {
        return Ok(v);
    }
    let app = super::application_id(option_env!("MAAPETIT_ILINK_APP_ID"))?;
    let root = utils::get_app_data_dir().map_err(|_| IO)?;
    let vault = Vault::open(root, app)?;
    Ok(LOCAL.get_or_init(|| vault))
}

impl Vault {
    fn open(root: PathBuf, app: &str) -> Result<Self> {
        let root = root.canonicalize().map_err(|_| IO)?;
        let dir = root.join("config");
        fs::create_dir_all(&dir).map_err(|_| IO)?;
        let lock = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(dir.join("clawbot.lock"))
            .map_err(|_| IO)?;
        lock.try_lock().map_err(|_| LOCKED)?;
        let mut hash = Sha256::new();
        hash.update(root.as_os_str().as_encoded_bytes());
        hash.update([0]);
        hash.update(app.as_bytes());
        Ok(Self {
            account: format!("clawbot:v1:{:x}", hash.finalize()),
            marker: dir.join("clawbot.state"),
            _lock: lock,
        })
    }

    fn mark(&self, status: &str) -> Result<()> {
        utils::write_atomic(&self.marker, status).map_err(|_| IO)
    }

    pub(super) fn load(&self) -> Result<Option<Binding>> {
        match fs::read_to_string(&self.marker) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(IO),
            Ok(status) => match status.as_str() {
                ACTIVE => (),
                DELETING => {
                    self.erase()?;
                    return Ok(None);
                }
                PENDING_WRITE => return Err(PENDING),
                _ => return Err(DAMAGED),
            },
        }
        let raw = credential_store::get(&self.account)
            .map_err(|_| STORE)?
            .ok_or(DAMAGED)?;
        let binding: Binding = serde_json::from_str(&raw).map_err(|_| DAMAGED)?;
        binding.validate()?;
        Ok(Some(binding))
    }

    pub(super) fn save(&self, binding: &Binding) -> Result<()> {
        binding.validate()?;
        let raw = serde_json::to_string(binding).map_err(|_| STORE)?;
        self.mark(PENDING_WRITE)?;
        credential_store::set(&self.account, &raw).map_err(|_| STORE)?;
        if credential_store::get(&self.account)
            .map_err(|_| STORE)?
            .as_deref()
            != Some(raw.as_str())
        {
            return Err(STORE);
        }
        self.mark(ACTIVE)
    }

    pub(super) fn erase(&self) -> Result<()> {
        self.mark(DELETING)?;
        credential_store::delete(&self.account).map_err(|_| STORE)?;
        if credential_store::get(&self.account)
            .map_err(|_| STORE)?
            .is_some()
        {
            return Err(PENDING);
        }
        fs::remove_file(&self.marker).map_err(|_| IO)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_incomplete_or_future_bindings() {
        assert!(Binding::new(String::new(), "o".into(), "b".into(), "c".into(), true).is_err());
        let mut b = Binding::new("t".into(), "o".into(), "b".into(), "c".into(), true).unwrap();
        b.version = 2;
        assert!(b.validate().is_err());
    }

    #[test]
    #[cfg(windows)]
    fn windows_restart_roundtrip_and_interrupted_cleanup() {
        let root =
            std::env::temp_dir().join(format!("wx-test-{}", super::super::random().unwrap()));
        fs::create_dir(&root).unwrap();
        let open = || Vault::open(root.clone(), "fixture");
        let v = open().unwrap();
        assert!(open().is_err());
        assert!(v.load().unwrap().is_none());
        let mut b = Binding::new(
            "token-fixture".into(),
            "owner-fixture".into(),
            "bot-fixture".into(),
            "context-fixture".into(),
            false,
        )
        .unwrap();
        v.save(&b).unwrap();
        drop(v);
        let v = open().unwrap();
        assert!(!v.load().unwrap().unwrap().automatic);
        b.automatic = true;
        v.save(&b).unwrap();
        drop(v);
        let v = open().unwrap();
        let restored = v.load().unwrap().unwrap();
        assert!(restored.automatic && restored.token == b.token && restored.context == b.context);
        assert_eq!(fs::read_to_string(&v.marker).unwrap(), ACTIVE);
        v.mark("unknown").unwrap();
        assert!(v.load().is_err());
        assert_eq!(fs::read_to_string(&v.marker).unwrap(), "unknown");
        v.mark(PENDING_WRITE).unwrap();
        assert!(v.load().is_err());
        v.mark(DELETING).unwrap();
        drop(v);
        let v = open().unwrap();
        assert!(v.load().unwrap().is_none());
        assert!(credential_store::get(&v.account).unwrap().is_none());
        drop(v);
        fs::remove_file(root.join("config/clawbot.lock")).unwrap();
        fs::remove_dir(root.join("config")).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
