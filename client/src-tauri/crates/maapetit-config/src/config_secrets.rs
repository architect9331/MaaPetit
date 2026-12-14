//! Desktop-only plaintext boundary. The OS store holds one verified 256-bit key per
//! project, so large templates and old snapshots don't need separate credentials.
use super::credential::CredentialStore;
use aes_gcm::{
    aead::{Aead, Payload},
    Aes256Gcm, KeyInit, Nonce,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fmt;
use std::sync::Mutex;

const PREFIX: &str = "enc:v2:";
pub const LEGACY_PREACTION_KEY: &str = "__legacy_preaction__";
pub const LEGACY_PREACTION_INDEX_PREFIX: &str = "__legacy_preaction_idx_";
const LEGACY_CHANNEL_INDEX_PREFIX: &str = "__legacy_channel_idx_";

fn parse_legacy_channel_index(id: &str) -> Option<usize> {
    id.strip_prefix(LEGACY_CHANNEL_INDEX_PREFIX)?
        .strip_suffix("__")?
        .parse::<usize>()
        .ok()
}

pub(super) const INVALID: &str = "无法验证配置密文，请检查系统凭据库或恢复原配置";
const UNAVAILABLE: &str = "系统凭据库中的配置密钥不可用";
const MIXED_KEY_MSG: &str =
    "当前配置包含其他账户加密的敏感项，无法混合写入新密钥；请先删除锁定项或重置已锁定的加密配置";
const LOCKED_DELETE_MSG: &str = "WebUI 无权删除包含其他账户加密配置的项，请在桌面端操作";
const STALE_DEGRADED_MSG: &str =
    "系统凭据库已恢复，请重新加载配置后再保存，避免覆盖已恢复的加密凭据";
const SEALED_EXEC_BLOCKED_MSG: &str = "任务或前置动作包含未解密的锁定密文，当前账户无法直接执行";

static KEY_LOCK: Mutex<()> = Mutex::new(());

pub fn has_sealed_prefix(value: &str) -> bool {
    value.starts_with(PREFIX)
}

/// Reject any string containing an undecrypted `enc:v2:` ciphertext at execution boundaries.
pub(super) fn json_contains_sealed_prefix(value: &Value) -> bool {
    match value {
        Value::String(s) => s.starts_with(PREFIX),
        Value::Array(items) => items.iter().any(json_contains_sealed_prefix),
        Value::Object(map) => map.values().any(json_contains_sealed_prefix),
        _ => false,
    }
}

pub fn reject_sealed_payload(value: &str) -> Result<(), String> {
    if value.starts_with(PREFIX) {
        return Err(SEALED_EXEC_BLOCKED_MSG.to_string());
    }
    if let Ok(parsed) = serde_json::from_str::<Value>(value) {
        if json_contains_sealed_prefix(&parsed) {
            return Err(SEALED_EXEC_BLOCKED_MSG.to_string());
        }
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SecretErrorKind {
    KeyMissing,
    StoreUnavailable,
    DecryptFailed,
    MalformedCiphertext,
    MixedKeyRejected,
    LockedDeleteForbidden,
    StaleDegradedView,
}

impl SecretErrorKind {
    pub fn as_code(self) -> &'static str {
        match self {
            Self::KeyMissing => "keyMissing",
            Self::StoreUnavailable => "storeUnavailable",
            Self::DecryptFailed => "decryptFailed",
            Self::MalformedCiphertext => "malformedCiphertext",
            Self::MixedKeyRejected => "mixedKeyRejected",
            Self::LockedDeleteForbidden => "lockedDeleteForbidden",
            Self::StaleDegradedView => "staleDegradedView",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SecretError {
    pub kind: SecretErrorKind,
    pub message: String,
}

impl SecretError {
    pub fn new(kind: SecretErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
        }
    }

    pub fn mixed_key_rejected() -> Self {
        Self::new(SecretErrorKind::MixedKeyRejected, MIXED_KEY_MSG)
    }

    pub fn locked_delete_forbidden() -> Self {
        Self::new(SecretErrorKind::LockedDeleteForbidden, LOCKED_DELETE_MSG)
    }

    pub fn stale_degraded_view() -> Self {
        Self::new(SecretErrorKind::StaleDegradedView, STALE_DEGRADED_MSG)
    }
}

impl fmt::Display for SecretError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl From<SecretError> for String {
    fn from(value: SecretError) -> Self {
        value.message
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ConfigContainer {
    Instances,
    RecentlyClosed,
}

impl ConfigContainer {
    fn key(self) -> &'static str {
        match self {
            Self::Instances => "instances",
            Self::RecentlyClosed => "recentlyClosed",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LockedSecretScope {
    ExternalNotification {
        #[serde(rename = "channelId")]
        channel_id: String,
        index: usize,
    },
    SpecialTask {
        container: ConfigContainer,
        #[serde(rename = "instanceId")]
        instance_id: String,
        #[serde(rename = "taskId")]
        task_id: String,
        entry: String,
        #[serde(rename = "optionKey")]
        option_key: String,
    },
    PreAction {
        container: ConfigContainer,
        #[serde(rename = "instanceId")]
        instance_id: String,
        #[serde(rename = "actionKey")]
        action_key: String,
        #[serde(rename = "legacyWithoutId")]
        legacy_without_id: bool,
        index: usize,
    },
    PasswordOption {
        container: ConfigContainer,
        #[serde(rename = "instanceId")]
        instance_id: String,
        #[serde(rename = "taskId")]
        task_id: String,
        #[serde(rename = "optionKey")]
        option_key: String,
    },
    GlobalPasswordOption {
        #[serde(rename = "optionKey")]
        option_key: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LockedSecretEntry {
    pub scope: LockedSecretScope,
    pub field: String,
    pub reason: SecretErrorKind,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretLockStatus {
    pub locked_secrets: Vec<LockedSecretEntry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub store_error: Option<String>,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenConfigResponse {
    pub config: Value,
    pub locked_secrets: Vec<LockedSecretEntry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub store_error: Option<String>,
}

/// 旧版加密算法：Base64(XOR(utf8, key))。仅用于迁移读取，禁止用于新写入。
pub(super) fn decrypt_legacy_secret(encrypted: &str, key: &str) -> Result<String, String> {
    if encrypted.is_empty() {
        return Ok(String::new());
    }
    let decoded = STANDARD
        .decode(encrypted.as_bytes())
        .map_err(|e| format!("旧版 CDK/PAT 密文不是合法 Base64：{e}"))?;
    let key_bytes = key.as_bytes();
    if key_bytes.is_empty() {
        return Err("旧版加密密钥为空".to_string());
    }
    let plain: Vec<u8> = decoded
        .iter()
        .enumerate()
        .map(|(i, byte)| byte ^ key_bytes[i % key_bytes.len()])
        .collect();
    String::from_utf8(plain).map_err(|_| "旧版 CDK/PAT 解密结果不是合法 UTF-8".to_string())
}

/// Drop retired GET channels before touching the keychain, including unreadable v2 URLs.
pub(super) fn remove_legacy_webhooks(config: &mut Value) -> usize {
    let Some(settings) = config.get_mut("settings").and_then(Value::as_object_mut) else {
        return 0;
    };
    let mut removed = usize::from(settings.remove("runResultWebhook").is_some());
    let Some(notification) = settings.get_mut("externalNotification") else {
        return removed;
    };
    if let Some(channels) = notification
        .get_mut("configs")
        .and_then(Value::as_array_mut)
    {
        let before = channels.len();
        channels.retain(|channel| channel["type"] != "legacyWebhook");
        removed += before - channels.len();
        if removed > 0 && channels.is_empty() {
            if let Some(delivery) = notification
                .get_mut("delivery")
                .and_then(Value::as_object_mut)
            {
                delivery.insert("enable".into(), Value::Bool(false));
            }
        }
    }
    removed
}

fn load_cipher(
    store: &dyn CredentialStore,
    project: &str,
    create: bool,
) -> Result<Aes256Gcm, SecretError> {
    let _guard = KEY_LOCK
        .lock()
        .map_err(|_| SecretError::new(SecretErrorKind::StoreUnavailable, UNAVAILABLE))?;
    let account = format!(
        "config-v2:{}",
        super::credential::normalize_project(project)
    );
    let encoded = match store
        .get(&account)
        .map_err(|e| SecretError::new(SecretErrorKind::StoreUnavailable, e))?
    {
        Some(key) => key,
        None if create => {
            let mut key = [0u8; 32];
            getrandom::getrandom(&mut key).map_err(|_| {
                SecretError::new(SecretErrorKind::StoreUnavailable, "无法生成配置密钥")
            })?;
            let encoded = STANDARD.encode(key);
            store
                .set(&account, &encoded)
                .map_err(|e| SecretError::new(SecretErrorKind::StoreUnavailable, e))?;
            let readback = store
                .get(&account)
                .map_err(|e| SecretError::new(SecretErrorKind::StoreUnavailable, e))?;
            if readback.as_ref() != Some(&encoded) {
                return Err(SecretError::new(
                    SecretErrorKind::StoreUnavailable,
                    "系统凭据库密钥回读校验失败",
                ));
            }
            encoded
        }
        None => return Err(SecretError::new(SecretErrorKind::KeyMissing, UNAVAILABLE)),
    };
    let key = STANDARD
        .decode(encoded)
        .map_err(|_| SecretError::new(SecretErrorKind::StoreUnavailable, UNAVAILABLE))?;
    Aes256Gcm::new_from_slice(&key)
        .map_err(|_| SecretError::new(SecretErrorKind::StoreUnavailable, UNAVAILABLE))
}

#[derive(Clone, Copy, PartialEq)]
pub enum Operation {
    Open,
    Seal,
    // CDK/PAT updates receive the original on-disk snapshot, not a desktop form.
    MigrateStored,
}

enum CipherSlot {
    Unloaded,
    // Aes256Gcm 体积较大，装箱避免枚举整体膨胀（clippy::large_enum_variant）。
    Loaded(Box<Aes256Gcm>),
    Failed(SecretError),
}

struct ConfigCipher<'a> {
    store: &'a dyn CredentialStore,
    project: &'a str,
    cipher: CipherSlot,
    operation: Operation,
    skip_paths: &'a HashSet<String>,
    forbid_new_encryption: bool,
}

impl<'a> ConfigCipher<'a> {
    fn new(
        store: &'a dyn CredentialStore,
        project: &'a str,
        operation: Operation,
        skip_paths: &'a HashSet<String>,
        forbid_new_encryption: bool,
    ) -> Self {
        Self::with_cipher_slot(
            store,
            project,
            operation,
            skip_paths,
            forbid_new_encryption,
            CipherSlot::Unloaded,
        )
    }

    fn with_cipher_slot(
        store: &'a dyn CredentialStore,
        project: &'a str,
        operation: Operation,
        skip_paths: &'a HashSet<String>,
        forbid_new_encryption: bool,
        cipher: CipherSlot,
    ) -> Self {
        Self {
            store,
            project,
            cipher,
            operation,
            skip_paths,
            forbid_new_encryption,
        }
    }

    fn ensure_cipher(&mut self, create: bool) -> Result<&Aes256Gcm, SecretError> {
        let should_load = match &self.cipher {
            CipherSlot::Unloaded => true,
            CipherSlot::Failed(err) if create && err.kind == SecretErrorKind::KeyMissing => true,
            _ => false,
        };
        if should_load {
            match load_cipher(self.store, self.project, create) {
                Ok(c) => self.cipher = CipherSlot::Loaded(Box::new(c)),
                Err(e) => self.cipher = CipherSlot::Failed(e),
            }
        }
        match &self.cipher {
            CipherSlot::Loaded(c) => Ok(c.as_ref()),
            CipherSlot::Failed(e) => Err(e.clone()),
            CipherSlot::Unloaded => unreachable!(),
        }
    }

    fn decrypt_v2(&mut self, text: &str, context: &str) -> Result<String, SecretError> {
        let Some(encoded) = text.strip_prefix(PREFIX) else {
            return Err(SecretError::new(
                SecretErrorKind::MalformedCiphertext,
                INVALID,
            ));
        };
        let data = STANDARD
            .decode(encoded)
            .map_err(|_| SecretError::new(SecretErrorKind::MalformedCiphertext, INVALID))?;
        if data.len() < 28 {
            return Err(SecretError::new(
                SecretErrorKind::MalformedCiphertext,
                INVALID,
            ));
        }
        let cipher = self.ensure_cipher(false)?;
        let (nonce, msg) = data
            .split_at_checked(12)
            .ok_or_else(|| SecretError::new(SecretErrorKind::MalformedCiphertext, INVALID))?;
        let plain = cipher
            .decrypt(
                Nonce::from_slice(nonce),
                Payload {
                    msg,
                    aad: context.as_bytes(),
                },
            )
            .map_err(|_| SecretError::new(SecretErrorKind::DecryptFailed, INVALID))?;
        String::from_utf8(plain)
            .map_err(|_| SecretError::new(SecretErrorKind::DecryptFailed, INVALID))
    }

    fn field(&mut self, value: &mut Value, context: &str, path: &str) -> Result<(), SecretError> {
        if self.skip_paths.contains(path) {
            return Ok(());
        }
        let Some(text) = value.as_str().filter(|s| !s.is_empty()) else {
            return Ok(());
        };
        let is_v2 = text.starts_with(PREFIX);
        if self.operation == Operation::Open && !is_v2 {
            return Ok(());
        }
        if is_v2 {
            let plain = self.decrypt_v2(text, context)?;
            if self.operation == Operation::Open {
                *value = Value::String(plain);
            }
        } else {
            if self.forbid_new_encryption {
                return Err(SecretError::mixed_key_rejected());
            }
            let cipher = self.ensure_cipher(true)?;
            let mut nonce = [0u8; 12];
            getrandom::getrandom(&mut nonce).map_err(|_| {
                SecretError::new(SecretErrorKind::StoreUnavailable, "无法生成配置随机数")
            })?;
            let encrypted = cipher
                .encrypt(
                    Nonce::from_slice(&nonce),
                    Payload {
                        msg: text.as_bytes(),
                        aad: context.as_bytes(),
                    },
                )
                .map_err(|_| SecretError::new(SecretErrorKind::StoreUnavailable, "配置加密失败"))?;
            let mut data = nonce.to_vec();
            data.extend(encrypted);
            *value = Value::String(format!("{PREFIX}{}", STANDARD.encode(data)));
        }
        Ok(())
    }

    fn walk(&mut self, value: &mut Value, parent: &str, path: &str) -> Result<(), SecretError> {
        match value {
            Value::Array(items) => {
                for (idx, item) in items.iter_mut().enumerate() {
                    let child_path = format!("{path}/{idx}");
                    self.walk(item, parent, &child_path)?;
                }
            }
            Value::Object(map) => {
                if let Some(channels) = map
                    .get_mut("externalNotification")
                    .and_then(|v| v.get_mut("configs"))
                    .and_then(Value::as_array_mut)
                {
                    for (idx, channel) in channels.iter_mut().enumerate() {
                        let id = channel["id"].as_str().unwrap_or_default().to_owned();
                        for field in ["url", "headers", "body", "appSecret"] {
                            let field_path =
                                format!("{path}/externalNotification/configs/{idx}/{field}");
                            if let Some(secret) = channel.get_mut(field) {
                                if let Some(payload) = secret
                                    .as_str()
                                    .and_then(|text| text.strip_prefix("enc:v1:"))
                                {
                                    let key = legacy_key("MXU-NOTIFICATION", self.project);
                                    *secret = Value::String(
                                        decrypt_legacy_secret(payload, &key).map_err(|_| {
                                            SecretError::new(
                                                SecretErrorKind::MalformedCiphertext,
                                                INVALID,
                                            )
                                        })?,
                                    );
                                }
                                self.field(
                                    secret,
                                    &format!("notification:{id}:{field}"),
                                    &field_path,
                                )?;
                            }
                        }
                    }
                }
                if let Some(Value::Object(mut inputs)) = map.remove("encryptedValues") {
                    for (name, secret) in &mut inputs {
                        let field_path = format!("{path}/encryptedValues/{name}");
                        if self.skip_paths.contains(&field_path) {
                            continue;
                        }
                        if self.operation == Operation::Open
                            && !secret.as_str().is_some_and(|s| s.starts_with(PREFIX))
                        {
                            continue;
                        }
                        if self.operation == Operation::MigrateStored {
                            if let Some(legacy) = secret.as_str().filter(|s| !s.starts_with(PREFIX))
                            {
                                if self.forbid_new_encryption {
                                    return Err(SecretError::mixed_key_rejected());
                                }
                                let key = format!(
                                    "{}-{parent}-{name}",
                                    legacy_key("MXU-INPUT", self.project)
                                );
                                *secret = Value::String(
                                    decrypt_legacy_secret(legacy, &key).map_err(|_| {
                                        SecretError::new(
                                            SecretErrorKind::MalformedCiphertext,
                                            INVALID,
                                        )
                                    })?,
                                );
                            }
                        }
                        self.field(secret, &format!("input:{parent}:{name}"), &field_path)?;
                        if self.operation == Operation::Open {
                            let values =
                                map.entry("values").or_insert_with(|| serde_json::json!({}));
                            values
                                .as_object_mut()
                                .ok_or_else(|| {
                                    SecretError::new(SecretErrorKind::MalformedCiphertext, INVALID)
                                })?
                                .insert(name.clone(), secret.take());
                        }
                    }
                    inputs.retain(|_, secret| !secret.is_null());
                    if !inputs.is_empty() {
                        map.insert("encryptedValues".into(), Value::Object(inputs));
                    }
                }
                let special = match parent {
                    "__MXU_WEBHOOK_OPTION__" => Some("url"),
                    "__MXU_LAUNCH_OPTION__" => Some("args"),
                    _ => None,
                };
                if let Some(name) = special {
                    let field_path = format!("{path}/values/{name}");
                    if let Some(field) = map.get_mut("values").and_then(|v| v.get_mut(name)) {
                        self.field(field, parent, &field_path)?;
                    }
                }
                for (name, child) in map {
                    let child_path = format!("{path}/{name}");
                    match name.as_str() {
                        "args" if matches!(parent, "preAction" | "preActions") => {
                            self.field(child, "preActions:args", &child_path)?
                        }
                        "externalNotification" | "encryptedValues" => (),
                        _ => self.walk(child, name, &child_path)?,
                    }
                }
            }
            _ => (),
        }
        Ok(())
    }
}

// ============================================================================
// Structured secret location & lenient / locked-preserving operations
// ============================================================================

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum LogicalSecretKey {
    ExternalNotification {
        channel_id: String,
        /// Only used when channel_id is empty (missing id on disk)
        empty_id_index: Option<usize>,
        field: String,
    },
    SpecialTask {
        container: ConfigContainer,
        instance_id: String,
        task_id: String,
        option_key: String,
        field: String,
    },
    PreAction {
        container: ConfigContainer,
        instance_id: String,
        action_key: String,
    },
    PasswordOption {
        container: ConfigContainer,
        instance_id: String,
        task_id: String,
        option_key: String,
        input_name: String,
    },
    GlobalPasswordOption {
        option_key: String,
        input_name: String,
    },
}

impl LogicalSecretKey {
    fn other_container(&self) -> Option<Self> {
        let flip = |c: ConfigContainer| match c {
            ConfigContainer::Instances => ConfigContainer::RecentlyClosed,
            ConfigContainer::RecentlyClosed => ConfigContainer::Instances,
        };
        match self {
            Self::SpecialTask {
                container,
                instance_id,
                task_id,
                option_key,
                field,
            } => Some(Self::SpecialTask {
                container: flip(*container),
                instance_id: instance_id.clone(),
                task_id: task_id.clone(),
                option_key: option_key.clone(),
                field: field.clone(),
            }),
            Self::PreAction {
                container,
                instance_id,
                action_key,
            } => Some(Self::PreAction {
                container: flip(*container),
                instance_id: instance_id.clone(),
                action_key: action_key.clone(),
            }),
            Self::PasswordOption {
                container,
                instance_id,
                task_id,
                option_key,
                input_name,
            } => Some(Self::PasswordOption {
                container: flip(*container),
                instance_id: instance_id.clone(),
                task_id: task_id.clone(),
                option_key: option_key.clone(),
                input_name: input_name.clone(),
            }),
            _ => None,
        }
    }
}

#[derive(Clone, Debug)]
struct LockedFieldRecord {
    raw_value: String,
    is_legacy_coexisting: bool,
}

#[derive(Default)]
pub(super) struct LockedSnapshot {
    records: HashMap<LogicalSecretKey, LockedFieldRecord>,
    ordered: Vec<LockedSecretEntry>,
    store_error: Option<String>,
    pub(super) has_locked_v2: bool,
    pub(super) decrypted_v2_count: usize,
    pub(super) has_legacy_candidates: bool,
    pub(super) has_legacy_coexisting: bool,
}

fn preaction_key_for_array(action: &Value, index: usize) -> (String, bool) {
    match action
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        Some(id) => (id.to_string(), false),
        None => (format!("{LEGACY_PREACTION_INDEX_PREFIX}{index}__"), true),
    }
}

fn special_task_entry(option_key: &str) -> &'static str {
    match option_key {
        "__MXU_WEBHOOK_OPTION__" => "MXU_WEBHOOK",
        "__MXU_LAUNCH_OPTION__" => "MXU_LAUNCH",
        _ => "",
    }
}

/// Scan a config snapshot for all undecryptable `enc:v2:` fields (and coexisting legacy secrets).
fn scan_locked_snapshot(
    store: &dyn CredentialStore,
    project: &str,
    config: &Value,
) -> LockedSnapshot {
    scan_locked_snapshot_with_slot(store, project, config).0
}

fn scan_locked_snapshot_with_slot(
    store: &dyn CredentialStore,
    project: &str,
    config: &Value,
) -> (LockedSnapshot, CipherSlot) {
    let empty_skips = HashSet::new();
    let mut cipher = ConfigCipher::new(store, project, Operation::Open, &empty_skips, false);
    let mut snap = LockedSnapshot::default();
    let mut legacy_candidates: Vec<(LogicalSecretKey, LockedSecretScope, String, String)> =
        Vec::new();

    let mut check_v2 =
        |key: LogicalSecretKey, scope: LockedSecretScope, field: &str, raw: &str, aad: &str| {
            if raw.is_empty() {
                return;
            }
            if raw.starts_with(PREFIX) {
                match cipher.decrypt_v2(raw, aad) {
                    Ok(_) => {
                        snap.decrypted_v2_count += 1;
                    }
                    Err(err) => {
                        snap.has_locked_v2 = true;
                        if err.kind == SecretErrorKind::StoreUnavailable
                            && snap.store_error.is_none()
                        {
                            snap.store_error = Some(err.message.clone());
                        }
                        snap.ordered.push(LockedSecretEntry {
                            scope: scope.clone(),
                            field: field.to_string(),
                            reason: err.kind,
                        });
                        snap.records.insert(
                            key,
                            LockedFieldRecord {
                                raw_value: raw.to_string(),
                                is_legacy_coexisting: false,
                            },
                        );
                    }
                }
            } else {
                // Capture all coexisting legacy/plaintext secrets across all 5 sensitive scopes
                // so ordinary saves by another account do not trigger false mixedKeyRejected.
                legacy_candidates.push((key, scope, field.to_string(), raw.to_string()));
            }
        };

    // 1. settings.externalNotification.configs
    if let Some(channels) = config
        .get("settings")
        .and_then(|s| s.get("externalNotification"))
        .and_then(|n| n.get("configs"))
        .and_then(Value::as_array)
    {
        for (idx, channel) in channels.iter().enumerate() {
            let channel_id = channel["id"].as_str().unwrap_or_default().to_string();
            let empty_id_index = channel_id.is_empty().then_some(idx);
            for field in ["url", "headers", "body", "appSecret"] {
                if let Some(raw) = channel.get(field).and_then(Value::as_str) {
                    let key = LogicalSecretKey::ExternalNotification {
                        channel_id: channel_id.clone(),
                        empty_id_index,
                        field: field.to_string(),
                    };
                    let scope = LockedSecretScope::ExternalNotification {
                        channel_id: channel_id.clone(),
                        index: idx,
                    };
                    check_v2(
                        key,
                        scope,
                        field,
                        raw,
                        &format!("notification:{channel_id}:{field}"),
                    );
                }
            }
        }
    }

    // 2. instances & recentlyClosed
    for container in [ConfigContainer::Instances, ConfigContainer::RecentlyClosed] {
        let Some(instances) = config.get(container.key()).and_then(Value::as_array) else {
            continue;
        };
        for inst in instances {
            let instance_id = inst["id"].as_str().unwrap_or_default().to_string();

            // 2a. singular legacy preAction
            if let Some(raw) = inst
                .get("preAction")
                .and_then(|a| a.get("args"))
                .and_then(Value::as_str)
            {
                let key = LogicalSecretKey::PreAction {
                    container,
                    instance_id: instance_id.clone(),
                    action_key: LEGACY_PREACTION_KEY.to_string(),
                };
                let scope = LockedSecretScope::PreAction {
                    container,
                    instance_id: instance_id.clone(),
                    action_key: LEGACY_PREACTION_KEY.to_string(),
                    legacy_without_id: true,
                    index: 0,
                };
                check_v2(key, scope, "args", raw, "preActions:args");
            }

            // 2b. preActions array
            if let Some(actions) = inst.get("preActions").and_then(Value::as_array) {
                for (idx, action) in actions.iter().enumerate() {
                    let Some(raw) = action.get("args").and_then(Value::as_str) else {
                        continue;
                    };
                    let (action_key, legacy_without_id) = preaction_key_for_array(action, idx);
                    let key = LogicalSecretKey::PreAction {
                        container,
                        instance_id: instance_id.clone(),
                        action_key: action_key.clone(),
                    };
                    let scope = LockedSecretScope::PreAction {
                        container,
                        instance_id: instance_id.clone(),
                        action_key,
                        legacy_without_id,
                        index: idx,
                    };
                    check_v2(key, scope, "args", raw, "preActions:args");
                }
            }

            // 2c. tasks
            if let Some(tasks) = inst.get("tasks").and_then(Value::as_array) {
                for task in tasks {
                    let task_id = task["id"].as_str().unwrap_or_default().to_string();
                    let Some(opts) = task.get("optionValues").and_then(Value::as_object) else {
                        continue;
                    };
                    for (opt_key, opt_val) in opts {
                        let special = match opt_key.as_str() {
                            "__MXU_WEBHOOK_OPTION__" => Some("url"),
                            "__MXU_LAUNCH_OPTION__" => Some("args"),
                            _ => None,
                        };
                        if let Some(field) = special {
                            if let Some(raw) = opt_val
                                .get("values")
                                .and_then(|v| v.get(field))
                                .and_then(Value::as_str)
                            {
                                let key = LogicalSecretKey::SpecialTask {
                                    container,
                                    instance_id: instance_id.clone(),
                                    task_id: task_id.clone(),
                                    option_key: opt_key.clone(),
                                    field: field.to_string(),
                                };
                                let scope = LockedSecretScope::SpecialTask {
                                    container,
                                    instance_id: instance_id.clone(),
                                    task_id: task_id.clone(),
                                    entry: special_task_entry(opt_key).to_string(),
                                    option_key: opt_key.clone(),
                                };
                                check_v2(key, scope, field, raw, opt_key);
                            }
                        }
                        if let Some(enc_map) =
                            opt_val.get("encryptedValues").and_then(Value::as_object)
                        {
                            for (input_name, secret) in enc_map {
                                if let Some(raw) = secret.as_str() {
                                    let key = LogicalSecretKey::PasswordOption {
                                        container,
                                        instance_id: instance_id.clone(),
                                        task_id: task_id.clone(),
                                        option_key: opt_key.clone(),
                                        input_name: input_name.clone(),
                                    };
                                    let scope = LockedSecretScope::PasswordOption {
                                        container,
                                        instance_id: instance_id.clone(),
                                        task_id: task_id.clone(),
                                        option_key: opt_key.clone(),
                                    };
                                    check_v2(
                                        key,
                                        scope,
                                        input_name,
                                        raw,
                                        &format!("input:{opt_key}:{input_name}"),
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // 3. globalOptionValues
    if let Some(global_opts) = config.get("globalOptionValues").and_then(Value::as_object) {
        for (opt_key, opt_val) in global_opts {
            if let Some(enc_map) = opt_val.get("encryptedValues").and_then(Value::as_object) {
                for (input_name, secret) in enc_map {
                    if let Some(raw) = secret.as_str() {
                        let key = LogicalSecretKey::GlobalPasswordOption {
                            option_key: opt_key.clone(),
                            input_name: input_name.clone(),
                        };
                        let scope = LockedSecretScope::GlobalPasswordOption {
                            option_key: opt_key.clone(),
                        };
                        check_v2(
                            key,
                            scope,
                            input_name,
                            raw,
                            &format!("input:{opt_key}:{input_name}"),
                        );
                    }
                }
            }
        }
    }

    snap.has_legacy_candidates = !legacy_candidates.is_empty();
    // If any v2 secret is locked, also protect coexisting legacy v1/XOR secrets so saving
    // ordinary settings doesn't submit legacy plaintext and trip the single-KEK guard.
    if snap.has_locked_v2 {
        for (key, _scope, _field, raw_value) in legacy_candidates {
            if !snap.records.contains_key(&key) {
                snap.has_legacy_coexisting = true;
                snap.records.insert(
                    key,
                    LockedFieldRecord {
                        raw_value,
                        is_legacy_coexisting: true,
                    },
                );
            }
        }
    }

    (snap, cipher.cipher)
}

/// Blank out locked fields in a view before returning it to desktop frontend,
/// and return the JSON pointer paths to skip in `ConfigCipher::walk(Open)`.
fn mask_locked_fields_for_open(config: &mut Value, snap: &LockedSnapshot) -> HashSet<String> {
    let mut skip_paths = HashSet::new();
    if snap.records.is_empty() {
        return skip_paths;
    }
    // 共存旧密文/明文只用于保存时原样回填，不属于“其他账户锁定”，不能脱敏或上报给前端。
    let is_locked = |key: &LogicalSecretKey| {
        snap.records
            .get(key)
            .is_some_and(|record| !record.is_legacy_coexisting)
    };

    if let Some(channels) = config
        .get_mut("settings")
        .and_then(|s| s.get_mut("externalNotification"))
        .and_then(|n| n.get_mut("configs"))
        .and_then(Value::as_array_mut)
    {
        for (idx, channel) in channels.iter_mut().enumerate() {
            let channel_id = channel["id"].as_str().unwrap_or_default().to_string();
            let empty_id_index = channel_id.is_empty().then_some(idx);
            for field in ["url", "headers", "body", "appSecret"] {
                let key = LogicalSecretKey::ExternalNotification {
                    channel_id: channel_id.clone(),
                    empty_id_index,
                    field: field.to_string(),
                };
                if is_locked(&key) {
                    if let Some(slot) = channel.get_mut(field) {
                        *slot = Value::String(String::new());
                    }
                    skip_paths.insert(format!(
                        "/settings/externalNotification/configs/{idx}/{field}"
                    ));
                }
            }
        }
    }

    for container in [ConfigContainer::Instances, ConfigContainer::RecentlyClosed] {
        let Some(instances) = config
            .get_mut(container.key())
            .and_then(Value::as_array_mut)
        else {
            continue;
        };
        for (inst_idx, inst) in instances.iter_mut().enumerate() {
            let instance_id = inst["id"].as_str().unwrap_or_default().to_string();

            let singular_key = LogicalSecretKey::PreAction {
                container,
                instance_id: instance_id.clone(),
                action_key: LEGACY_PREACTION_KEY.to_string(),
            };
            if is_locked(&singular_key) {
                if let Some(slot) = inst.get_mut("preAction").and_then(|a| a.get_mut("args")) {
                    *slot = Value::String(String::new());
                }
                skip_paths.insert(format!("/{}/{inst_idx}/preAction/args", container.key()));
            }

            if let Some(actions) = inst.get_mut("preActions").and_then(Value::as_array_mut) {
                for (act_idx, action) in actions.iter_mut().enumerate() {
                    let (action_key, _) = preaction_key_for_array(action, act_idx);
                    let key = LogicalSecretKey::PreAction {
                        container,
                        instance_id: instance_id.clone(),
                        action_key,
                    };
                    if is_locked(&key) {
                        if let Some(slot) = action.get_mut("args") {
                            *slot = Value::String(String::new());
                        }
                        skip_paths.insert(format!(
                            "/{}/{inst_idx}/preActions/{act_idx}/args",
                            container.key()
                        ));
                    }
                }
            }

            if let Some(tasks) = inst.get_mut("tasks").and_then(Value::as_array_mut) {
                for (task_idx, task) in tasks.iter_mut().enumerate() {
                    let task_id = task["id"].as_str().unwrap_or_default().to_string();
                    let Some(opts) = task.get_mut("optionValues").and_then(Value::as_object_mut)
                    else {
                        continue;
                    };
                    for (opt_key, opt_val) in opts {
                        let special = match opt_key.as_str() {
                            "__MXU_WEBHOOK_OPTION__" => Some("url"),
                            "__MXU_LAUNCH_OPTION__" => Some("args"),
                            _ => None,
                        };
                        if let Some(field) = special {
                            let key = LogicalSecretKey::SpecialTask {
                                container,
                                instance_id: instance_id.clone(),
                                task_id: task_id.clone(),
                                option_key: opt_key.clone(),
                                field: field.to_string(),
                            };
                            if is_locked(&key) {
                                if let Some(slot) =
                                    opt_val.get_mut("values").and_then(|v| v.get_mut(field))
                                {
                                    *slot = Value::String(String::new());
                                }
                                skip_paths.insert(format!(
                                    "/{}/{inst_idx}/tasks/{task_idx}/optionValues/{opt_key}/values/{field}",
                                    container.key()
                                ));
                            }
                        }
                        if let Some(enc_map) = opt_val
                            .get_mut("encryptedValues")
                            .and_then(Value::as_object_mut)
                        {
                            let mut masked_inputs = Vec::new();
                            for input_name in enc_map.keys() {
                                let key = LogicalSecretKey::PasswordOption {
                                    container,
                                    instance_id: instance_id.clone(),
                                    task_id: task_id.clone(),
                                    option_key: opt_key.clone(),
                                    input_name: input_name.clone(),
                                };
                                if is_locked(&key) {
                                    masked_inputs.push(input_name.clone());
                                }
                            }
                            for input_name in &masked_inputs {
                                enc_map.remove(input_name);
                                skip_paths.insert(format!(
                                    "/{}/{inst_idx}/tasks/{task_idx}/optionValues/{opt_key}/encryptedValues/{input_name}",
                                    container.key()
                                ));
                            }
                            if let Some(vals) =
                                opt_val.get_mut("values").and_then(Value::as_object_mut)
                            {
                                for input_name in masked_inputs {
                                    vals.insert(input_name, Value::String(String::new()));
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if let Some(global_opts) = config
        .get_mut("globalOptionValues")
        .and_then(Value::as_object_mut)
    {
        for (opt_key, opt_val) in global_opts {
            if let Some(enc_map) = opt_val
                .get_mut("encryptedValues")
                .and_then(Value::as_object_mut)
            {
                let mut masked_inputs = Vec::new();
                for input_name in enc_map.keys() {
                    let key = LogicalSecretKey::GlobalPasswordOption {
                        option_key: opt_key.clone(),
                        input_name: input_name.clone(),
                    };
                    if is_locked(&key) {
                        masked_inputs.push(input_name.clone());
                    }
                }
                for input_name in &masked_inputs {
                    enc_map.remove(input_name);
                    skip_paths.insert(format!(
                        "/globalOptionValues/{opt_key}/encryptedValues/{input_name}"
                    ));
                }
                if let Some(vals) = opt_val.get_mut("values").and_then(Value::as_object_mut) {
                    for input_name in masked_inputs {
                        vals.insert(input_name, Value::String(String::new()));
                    }
                }
            }
        }
    }

    skip_paths
}

/// Inspect locked status without mutating config.
pub(super) fn inspect_locked_with_store(
    store: &dyn CredentialStore,
    project: &str,
    config: &Value,
) -> SecretLockStatus {
    inspect_locked_with_counts_with_store(store, project, config).0
}

pub(super) fn inspect_locked_with_counts_with_store(
    store: &dyn CredentialStore,
    project: &str,
    config: &Value,
) -> (SecretLockStatus, usize) {
    let snap = scan_locked_snapshot(store, project, config);
    let decrypted = snap.decrypted_v2_count;
    (
        SecretLockStatus {
            locked_secrets: snap.ordered,
            store_error: snap.store_error,
        },
        decrypted,
    )
}

pub(crate) fn inspect_locked(project: &str, config: &Value) -> SecretLockStatus {
    inspect_locked_with_store(store(), project, config)
}

/// Leniently open config for desktop view: undecryptable `enc:v2:` fields are blanked
/// and reported in `locked_secrets` instead of blocking startup.
pub(super) fn open_lenient_with_store(
    store: &dyn CredentialStore,
    project: &str,
    mut config: Value,
) -> OpenConfigResponse {
    remove_legacy_webhooks(&mut config);
    let (snap, loaded_slot) = scan_locked_snapshot_with_slot(store, project, &config);
    let skip_paths = mask_locked_fields_for_open(&mut config, &snap);
    let mut opener = ConfigCipher::with_cipher_slot(
        store,
        project,
        Operation::Open,
        &skip_paths,
        false,
        loaded_slot,
    );
    if let Err(err) = opener.walk(&mut config, "", "") {
        log::warn!(
            "config_secrets: lenient open encountered unexpected error: {}",
            err
        );
    }
    OpenConfigResponse {
        config,
        locked_secrets: snap.ordered,
        store_error: snap.store_error,
    }
}

pub(crate) fn open_lenient(project: &str, config: Value) -> OpenConfigResponse {
    open_lenient_with_store(store(), project, config)
}

/// Result of sealing while preserving locked `enc:v2:` ciphertexts.
#[derive(Debug)]
pub(super) struct SealPreservingOutcome {
    pub(super) config: Value,
    pub(super) status: SecretLockStatus,
    pub(super) deleted_locked_secrets: bool,
    pub(super) had_legacy_coexisting: bool,
}

/// Inspect locked secrets once for reset, returning `Err` if the OS credential store is
/// temporarily unavailable so callers can abort before writing backups or mutating disk.
pub(super) fn prepare_reset_locked_with_store(
    store: &dyn CredentialStore,
    project: &str,
    config: &Value,
) -> Result<LockedSnapshot, String> {
    let snap = scan_locked_snapshot(store, project, config);
    if snap.store_error.is_some() {
        return Err("系统凭据库不可用，已中止重置；请稍后重试".to_string());
    }
    Ok(snap)
}

/// Clear all undecryptable `enc:v2:` fields in-place using a previously captured snapshot.
pub(super) fn apply_reset_locked_with_snapshot(
    store: &dyn CredentialStore,
    project: &str,
    config: &mut Value,
    snap: &LockedSnapshot,
) -> OpenConfigResponse {
    remove_legacy_webhooks(config);

    // Clear only locked v2 fields (not legacy v1/XOR which can now migrate cleanly)
    let is_locked_v2 = |key: &LogicalSecretKey| {
        snap.records
            .get(key)
            .is_some_and(|rec| !rec.is_legacy_coexisting)
    };

    if let Some(channels) = config
        .get_mut("settings")
        .and_then(|s| s.get_mut("externalNotification"))
        .and_then(|n| n.get_mut("configs"))
        .and_then(Value::as_array_mut)
    {
        for (idx, channel) in channels.iter_mut().enumerate() {
            let channel_id = channel["id"].as_str().unwrap_or_default().to_string();
            let empty_id_index = channel_id.is_empty().then_some(idx);
            let mut cleared_critical = false;
            for field in ["url", "headers", "body", "appSecret"] {
                let key = LogicalSecretKey::ExternalNotification {
                    channel_id: channel_id.clone(),
                    empty_id_index,
                    field: field.to_string(),
                };
                if is_locked_v2(&key) {
                    if let Some(slot) = channel.get_mut(field) {
                        *slot = Value::String(String::new());
                    }
                    if matches!(field, "url" | "appSecret") {
                        cleared_critical = true;
                    }
                }
            }
            if cleared_critical {
                if let Some(obj) = channel.as_object_mut() {
                    obj.insert("enabled".into(), Value::Bool(false));
                }
            }
        }
    }

    for container in [ConfigContainer::Instances, ConfigContainer::RecentlyClosed] {
        let Some(instances) = config
            .get_mut(container.key())
            .and_then(Value::as_array_mut)
        else {
            continue;
        };
        for inst in instances {
            let instance_id = inst["id"].as_str().unwrap_or_default().to_string();

            let singular_key = LogicalSecretKey::PreAction {
                container,
                instance_id: instance_id.clone(),
                action_key: LEGACY_PREACTION_KEY.to_string(),
            };
            if is_locked_v2(&singular_key) {
                if let Some(slot) = inst.get_mut("preAction").and_then(|a| a.get_mut("args")) {
                    *slot = Value::String(String::new());
                }
            }

            if let Some(actions) = inst.get_mut("preActions").and_then(Value::as_array_mut) {
                for (act_idx, action) in actions.iter_mut().enumerate() {
                    let (action_key, _) = preaction_key_for_array(action, act_idx);
                    let key = LogicalSecretKey::PreAction {
                        container,
                        instance_id: instance_id.clone(),
                        action_key,
                    };
                    if is_locked_v2(&key) {
                        if let Some(slot) = action.get_mut("args") {
                            *slot = Value::String(String::new());
                        }
                    }
                }
            }

            if let Some(tasks) = inst.get_mut("tasks").and_then(Value::as_array_mut) {
                for task in tasks {
                    let task_id = task["id"].as_str().unwrap_or_default().to_string();
                    let Some(opts) = task.get_mut("optionValues").and_then(Value::as_object_mut)
                    else {
                        continue;
                    };
                    for (opt_key, opt_val) in opts {
                        let special = match opt_key.as_str() {
                            "__MXU_WEBHOOK_OPTION__" => Some("url"),
                            "__MXU_LAUNCH_OPTION__" => Some("args"),
                            _ => None,
                        };
                        if let Some(field) = special {
                            let key = LogicalSecretKey::SpecialTask {
                                container,
                                instance_id: instance_id.clone(),
                                task_id: task_id.clone(),
                                option_key: opt_key.clone(),
                                field: field.to_string(),
                            };
                            if is_locked_v2(&key) {
                                if let Some(slot) =
                                    opt_val.get_mut("values").and_then(|v| v.get_mut(field))
                                {
                                    *slot = Value::String(String::new());
                                }
                            }
                        }
                        if let Some(enc_map) = opt_val
                            .get_mut("encryptedValues")
                            .and_then(Value::as_object_mut)
                        {
                            enc_map.retain(|input_name, _| {
                                let key = LogicalSecretKey::PasswordOption {
                                    container,
                                    instance_id: instance_id.clone(),
                                    task_id: task_id.clone(),
                                    option_key: opt_key.clone(),
                                    input_name: input_name.clone(),
                                };
                                !is_locked_v2(&key)
                            });
                            if enc_map.is_empty() {
                                opt_val.as_object_mut().map(|m| m.remove("encryptedValues"));
                            }
                        }
                    }
                }
            }
        }
    }

    if let Some(global_opts) = config
        .get_mut("globalOptionValues")
        .and_then(Value::as_object_mut)
    {
        for (opt_key, opt_val) in global_opts {
            if let Some(enc_map) = opt_val
                .get_mut("encryptedValues")
                .and_then(Value::as_object_mut)
            {
                enc_map.retain(|input_name, _| {
                    let key = LogicalSecretKey::GlobalPasswordOption {
                        option_key: opt_key.clone(),
                        input_name: input_name.clone(),
                    };
                    !is_locked_v2(&key)
                });
                if enc_map.is_empty() {
                    opt_val.as_object_mut().map(|m| m.remove("encryptedValues"));
                }
            }
        }
    }

    open_lenient_with_store(store, project, config.clone())
}

#[cfg(test)]
pub(super) fn reset_locked_with_store(
    store: &dyn CredentialStore,
    project: &str,
    config: &mut Value,
) -> OpenConfigResponse {
    remove_legacy_webhooks(config);
    let snap = scan_locked_snapshot(store, project, config);
    apply_reset_locked_with_snapshot(store, project, config, &snap)
}

/// Seal or migrate `incoming` while preserving any locked `enc:v2:` secrets from `baseline`
/// and enforcing the single-KEK invariant.
#[cfg(test)]
pub(super) fn seal_preserving_locked_with_store(
    store: &dyn CredentialStore,
    project: &str,
    baseline: &Value,
    incoming: Value,
    operation: Operation,
    allow_delete_locked: bool,
) -> Result<SealPreservingOutcome, SecretError> {
    seal_preserving_locked_with_store_and_view(
        store,
        project,
        baseline,
        incoming,
        operation,
        allow_delete_locked,
        false,
    )
}

pub(super) fn seal_preserving_locked_with_store_and_view(
    store: &dyn CredentialStore,
    project: &str,
    baseline: &Value,
    mut incoming: Value,
    operation: Operation,
    allow_delete_locked: bool,
    client_in_degraded_view: bool,
) -> Result<SealPreservingOutcome, SecretError> {
    remove_legacy_webhooks(&mut incoming);
    let (snap, slot) = scan_locked_snapshot_with_slot(store, project, baseline);
    if !snap.has_locked_v2 {
        // If the desktop client last loaded a sanitized degraded view (e.g. while OS keyring
        // was temporarily locked) and the store has since recovered so baseline v2 secrets are
        // now decryptable, refuse to overwrite them with the client's blanked "" fields.
        if client_in_degraded_view
            && operation == Operation::Seal
            && (snap.decrypted_v2_count > 0 || snap.has_legacy_candidates)
        {
            return Err(SecretError::stale_degraded_view());
        }
        let empty_skips = HashSet::new();
        let mut cipher =
            ConfigCipher::with_cipher_slot(store, project, operation, &empty_skips, false, slot);
        cipher.walk(&mut incoming, "", "")?;
        return Ok(SealPreservingOutcome {
            config: incoming,
            status: SecretLockStatus::default(),
            deleted_locked_secrets: false,
            had_legacy_coexisting: false,
        });
    }

    let mut skip_paths: HashSet<String> = HashSet::new();
    let mut matched_keys: HashSet<LogicalSecretKey> = HashSet::new();

    let lookup_record = |key: &LogicalSecretKey| -> Option<(LogicalSecretKey, &LockedFieldRecord)> {
        if let Some(rec) = snap.records.get(key) {
            return Some((key.clone(), rec));
        }
        if let Some(alt) = key.other_container() {
            if let Some(rec) = snap.records.get(&alt) {
                return Some((alt, rec));
            }
        }
        None
    };

    // 1. Backfill settings.externalNotification.configs
    if let Some(channels) = incoming
        .get_mut("settings")
        .and_then(|s| s.get_mut("externalNotification"))
        .and_then(|n| n.get_mut("configs"))
        .and_then(Value::as_array_mut)
    {
        for (idx, channel) in channels.iter_mut().enumerate() {
            let raw_channel_id = channel["id"].as_str().unwrap_or_default().to_string();
            let (channel_id, empty_id_index) =
                if let Some(orig_idx) = parse_legacy_channel_index(&raw_channel_id) {
                    if let Some(obj) = channel.as_object_mut() {
                        obj.insert("id".into(), Value::String(String::new()));
                    }
                    (String::new(), Some(orig_idx))
                } else {
                    let empty_idx = raw_channel_id.is_empty().then_some(idx);
                    (raw_channel_id, empty_idx)
                };
            for field in ["url", "headers", "body", "appSecret"] {
                let key = LogicalSecretKey::ExternalNotification {
                    channel_id: channel_id.clone(),
                    empty_id_index,
                    field: field.to_string(),
                };
                let Some((matched_key, rec)) = lookup_record(&key) else {
                    continue;
                };
                let current = channel
                    .get(field)
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if current.is_empty() || current == rec.raw_value {
                    if let Some(obj) = channel.as_object_mut() {
                        obj.insert(field.to_string(), Value::String(rec.raw_value.clone()));
                        matched_keys.insert(matched_key);
                        skip_paths.insert(format!(
                            "/settings/externalNotification/configs/{idx}/{field}"
                        ));
                    }
                } else {
                    return Err(SecretError::mixed_key_rejected());
                }
            }
        }
    }

    // 2. Backfill instances & recentlyClosed
    for container in [ConfigContainer::Instances, ConfigContainer::RecentlyClosed] {
        let Some(instances) = incoming
            .get_mut(container.key())
            .and_then(Value::as_array_mut)
        else {
            continue;
        };
        for (inst_idx, inst) in instances.iter_mut().enumerate() {
            let instance_id = inst["id"].as_str().unwrap_or_default().to_string();

            // 2a. singular preAction
            if let Some(pre_action) = inst.get_mut("preAction").and_then(Value::as_object_mut) {
                let key = LogicalSecretKey::PreAction {
                    container,
                    instance_id: instance_id.clone(),
                    action_key: LEGACY_PREACTION_KEY.to_string(),
                };
                if let Some((matched_key, rec)) = lookup_record(&key) {
                    let current = pre_action
                        .get("args")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    if current.is_empty() || current == rec.raw_value {
                        pre_action.insert("args".into(), Value::String(rec.raw_value.clone()));
                        matched_keys.insert(matched_key);
                        skip_paths
                            .insert(format!("/{}/{inst_idx}/preAction/args", container.key()));
                    } else {
                        return Err(SecretError::mixed_key_rejected());
                    }
                }
            }

            // 2b. preActions array (also matches migrated singular preAction via LEGACY_PREACTION_KEY)
            if let Some(actions) = inst.get_mut("preActions").and_then(Value::as_array_mut) {
                for (act_idx, action) in actions.iter_mut().enumerate() {
                    let (action_key, _) = preaction_key_for_array(action, act_idx);
                    let key = LogicalSecretKey::PreAction {
                        container,
                        instance_id: instance_id.clone(),
                        action_key,
                    };
                    if let Some((matched_key, rec)) = lookup_record(&key) {
                        let current = action
                            .get("args")
                            .and_then(Value::as_str)
                            .unwrap_or_default();
                        if current.is_empty() || current == rec.raw_value {
                            if let Some(obj) = action.as_object_mut() {
                                obj.insert("args".into(), Value::String(rec.raw_value.clone()));
                                matched_keys.insert(matched_key);
                                skip_paths.insert(format!(
                                    "/{}/{inst_idx}/preActions/{act_idx}/args",
                                    container.key()
                                ));
                            }
                        } else {
                            return Err(SecretError::mixed_key_rejected());
                        }
                    }
                }
            }

            // 2c. tasks
            if let Some(tasks) = inst.get_mut("tasks").and_then(Value::as_array_mut) {
                for (task_idx, task) in tasks.iter_mut().enumerate() {
                    let task_id = task["id"].as_str().unwrap_or_default().to_string();

                    // Prefer same-container matches over cross-container matches for PasswordOption.
                    let mut pw_by_opt: HashMap<(String, String), (LogicalSecretKey, String)> =
                        HashMap::new();
                    for (k, rec) in &snap.records {
                        if let LogicalSecretKey::PasswordOption {
                            container: rec_container,
                            instance_id: rid,
                            task_id: rtid,
                            option_key: rok,
                            input_name,
                        } = k
                        {
                            if rid == &instance_id && rtid == &task_id {
                                let pair = (rok.clone(), input_name.clone());
                                if *rec_container == container || !pw_by_opt.contains_key(&pair) {
                                    pw_by_opt.insert(pair, (k.clone(), rec.raw_value.clone()));
                                }
                            }
                        }
                    }

                    // Re-insert option keys omitted by the frontend after open stripped
                    // encryptedValues.
                    if !pw_by_opt.is_empty() {
                        if let Some(task_obj) = task.as_object_mut() {
                            let opts_val = task_obj
                                .entry("optionValues")
                                .or_insert_with(|| serde_json::json!({}));
                            if let Some(opts_map) = opts_val.as_object_mut() {
                                for (opt_key, _) in pw_by_opt.keys() {
                                    opts_map.entry(opt_key.clone()).or_insert_with(
                                        || serde_json::json!({ "type": "input", "values": {} }),
                                    );
                                }
                            }
                        }
                    }

                    let Some(opts) = task.get_mut("optionValues").and_then(Value::as_object_mut)
                    else {
                        continue;
                    };
                    for (opt_key, opt_val) in opts {
                        let special = match opt_key.as_str() {
                            "__MXU_WEBHOOK_OPTION__" => Some("url"),
                            "__MXU_LAUNCH_OPTION__" => Some("args"),
                            _ => None,
                        };
                        if let Some(field) = special {
                            let key = LogicalSecretKey::SpecialTask {
                                container,
                                instance_id: instance_id.clone(),
                                task_id: task_id.clone(),
                                option_key: opt_key.clone(),
                                field: field.to_string(),
                            };
                            if let Some((matched_key, rec)) = lookup_record(&key) {
                                let current = opt_val
                                    .get("values")
                                    .and_then(|v| v.get(field))
                                    .and_then(Value::as_str)
                                    .unwrap_or_default();
                                if current.is_empty() || current == rec.raw_value {
                                    if let Some(opt_obj) = opt_val.as_object_mut() {
                                        let vals = opt_obj
                                            .entry("values")
                                            .or_insert_with(|| serde_json::json!({}));
                                        if let Some(vals_obj) = vals.as_object_mut() {
                                            vals_obj.insert(
                                                field.to_string(),
                                                Value::String(rec.raw_value.clone()),
                                            );
                                            matched_keys.insert(matched_key);
                                            skip_paths.insert(format!(
                                                "/{}/{inst_idx}/tasks/{task_idx}/optionValues/{opt_key}/values/{field}",
                                                container.key()
                                            ));
                                        }
                                    }
                                } else {
                                    return Err(SecretError::mixed_key_rejected());
                                }
                            }
                        }

                        // Password options in this task option
                        let matching_pw_keys: Vec<(LogicalSecretKey, String, String)> = pw_by_opt
                            .iter()
                            .filter_map(|((rok, input_name), (k, raw_value))| {
                                if rok == opt_key {
                                    Some((k.clone(), input_name.clone(), raw_value.clone()))
                                } else {
                                    None
                                }
                            })
                            .collect();
                        for (matched_key, input_name, raw_value) in matching_pw_keys {
                            let current_enc = opt_val
                                .get("encryptedValues")
                                .and_then(|e| e.get(&input_name))
                                .and_then(Value::as_str)
                                .unwrap_or_default();
                            let current_plain = opt_val
                                .get("values")
                                .and_then(|v| v.get(&input_name))
                                .and_then(Value::as_str)
                                .unwrap_or_default();
                            if !current_plain.is_empty()
                                || (!current_enc.is_empty() && current_enc != raw_value)
                            {
                                return Err(SecretError::mixed_key_rejected());
                            }
                            if let Some(opt_obj) = opt_val.as_object_mut() {
                                let enc_map = opt_obj
                                    .entry("encryptedValues")
                                    .or_insert_with(|| serde_json::json!({}));
                                if let Some(enc_obj) = enc_map.as_object_mut() {
                                    enc_obj.insert(input_name.clone(), Value::String(raw_value));
                                    matched_keys.insert(matched_key);
                                    skip_paths.insert(format!(
                                        "/{}/{inst_idx}/tasks/{task_idx}/optionValues/{opt_key}/encryptedValues/{input_name}",
                                        container.key()
                                    ));
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // 3. Backfill globalOptionValues (re-insert omitted global option keys stripped on open)
    let global_pw_records: Vec<(LogicalSecretKey, String, String, String)> = snap
        .records
        .iter()
        .filter_map(|(k, rec)| match k {
            LogicalSecretKey::GlobalPasswordOption {
                option_key,
                input_name,
            } => Some((
                k.clone(),
                option_key.clone(),
                input_name.clone(),
                rec.raw_value.clone(),
            )),
            _ => None,
        })
        .collect();
    if !global_pw_records.is_empty() {
        if let Some(root_obj) = incoming.as_object_mut() {
            let global_val = root_obj
                .entry("globalOptionValues")
                .or_insert_with(|| serde_json::json!({}));
            if let Some(global_opts) = global_val.as_object_mut() {
                for (matched_key, opt_key, input_name, raw_value) in global_pw_records {
                    let opt_val = global_opts
                        .entry(opt_key.clone())
                        .or_insert_with(|| serde_json::json!({ "type": "input", "values": {} }));
                    let current_enc = opt_val
                        .get("encryptedValues")
                        .and_then(|e| e.get(&input_name))
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    let current_plain = opt_val
                        .get("values")
                        .and_then(|v| v.get(&input_name))
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    if !current_plain.is_empty()
                        || (!current_enc.is_empty() && current_enc != raw_value)
                    {
                        return Err(SecretError::mixed_key_rejected());
                    }
                    if let Some(opt_obj) = opt_val.as_object_mut() {
                        let enc_map = opt_obj
                            .entry("encryptedValues")
                            .or_insert_with(|| serde_json::json!({}));
                        if let Some(enc_obj) = enc_map.as_object_mut() {
                            enc_obj.insert(input_name.clone(), Value::String(raw_value));
                            matched_keys.insert(matched_key);
                            skip_paths.insert(format!(
                                "/globalOptionValues/{opt_key}/encryptedValues/{input_name}"
                            ));
                        }
                    }
                }
            }
        }
    }

    // 4. Detect locked v2 deletion once; WebUI forbids deleting entities with locked v2 secrets
    let deleted_any_locked_v2 = snap
        .records
        .iter()
        .any(|(k, rec)| !rec.is_legacy_coexisting && !matched_keys.contains(k));
    if !allow_delete_locked && deleted_any_locked_v2 {
        return Err(SecretError::locked_delete_forbidden());
    }

    // 5. Determine whether any locked v2 secret remains in `incoming`
    let has_remaining_locked_v2 = snap
        .records
        .iter()
        .any(|(k, rec)| !rec.is_legacy_coexisting && matched_keys.contains(k));

    let mut cipher = ConfigCipher::with_cipher_slot(
        store,
        project,
        operation,
        &skip_paths,
        has_remaining_locked_v2,
        slot,
    );
    cipher.walk(&mut incoming, "", "")?;

    let post_status = if has_remaining_locked_v2 {
        inspect_locked_with_store(store, project, &incoming)
    } else {
        SecretLockStatus::default()
    };

    Ok(SealPreservingOutcome {
        config: incoming,
        status: post_status,
        deleted_locked_secrets: deleted_any_locked_v2,
        had_legacy_coexisting: snap.has_legacy_coexisting,
    })
}

pub(super) fn transform_with_store(
    store: &dyn CredentialStore,
    project: &str,
    config: &mut Value,
    operation: Operation,
) -> Result<(), SecretError> {
    remove_legacy_webhooks(config);
    let empty_skips = HashSet::new();
    ConfigCipher::new(store, project, operation, &empty_skips, false).walk(config, "", "")
}

fn legacy_key(prefix: &str, project: &str) -> String {
    if project.is_empty() {
        prefix.to_owned()
    } else {
        format!("{prefix}-{project}")
    }
}

pub(super) fn transform(project: &str, config: &mut Value, op: Operation) -> Result<(), String> {
    transform_with_store(store(), project, config, op).map_err(String::from)
}

/// Open one saved input without expanding the rest of the snapshot.
pub fn input_secret(
    project: &str,
    option: &str,
    name: &str,
    encoded: &str,
) -> Result<String, String> {
    if !encoded.starts_with(PREFIX) {
        return decrypt_legacy_secret(
            encoded,
            &format!("{}-{option}-{name}", legacy_key("MXU-INPUT", project)),
        );
    }
    open_field(project, encoded, &format!("input:{option}:{name}"))
}

/// Read arguments from a locally registered preparation action.
pub fn action_arguments(project: &str, args: &str) -> Result<String, String> {
    open_field(project, args, "preActions:args")
}

/// Authenticate a field using the same context used at commit.
fn open_field(project: &str, text: &str, context: &str) -> Result<String, String> {
    let mut field = Value::String(text.to_owned());
    ConfigCipher::new(store(), project, Operation::Open, &HashSet::new(), false)
        .field(&mut field, context, "")?;
    match field {
        Value::String(s) => Ok(s),
        _ => Err(INVALID.into()),
    }
}

/// Decrypt only the channel selected for delivery.
pub fn notification(project: &str, channel: &Value) -> Result<Value, String> {
    let mut copy = serde_json::json!({"externalNotification":{"configs":[channel]}});
    transform(project, &mut copy, Operation::Open)?;
    Ok(copy["externalNotification"]["configs"][0].take())
}

/// Use the platform store in production and isolate test keys from user accounts.
pub(super) fn store() -> &'static dyn CredentialStore {
    #[cfg(test)]
    {
        static KEYS: std::sync::LazyLock<super::credential::tests::MemoryStore> =
            std::sync::LazyLock::new(Default::default);
        &*KEYS
    }
    #[cfg(not(test))]
    {
        &super::credential::OsCredentialStore
    }
}

#[derive(Default)]
pub(super) struct ProjectKey(std::sync::OnceLock<String>);
impl ProjectKey {
    pub(super) fn seal(
        &self,
        project: &str,
        pi: Option<&Value>,
        config: &mut Value,
        operation: Operation,
    ) -> Result<(), String> {
        let baseline = config.clone();
        self.prepare(project, pi, &baseline, config, operation, None)
            .map(|_| ())
            .map_err(|err| err.to_string())
    }

    pub(super) fn prepare(
        &self,
        project: &str,
        pi: Option<&Value>,
        baseline: &Value,
        config: &mut Value,
        operation: Operation,
        desktop: Option<bool>,
    ) -> Result<SealPreservingOutcome, super::CommitError> {
        let account = format!(
            "config-v2:{}",
            super::credential::normalize_project(project)
        );
        if let Some(pin) = self.0.get() {
            if store().get(&account)?.as_ref() != Some(pin) {
                return Err(super::CommitError::Invalid(INVALID));
            }
        }
        let mut outcome = seal_preserving_locked_with_store_and_view(
            store(),
            project,
            baseline,
            config.take(),
            operation,
            desktop.is_some(),
            desktop.unwrap_or(false),
        )
        .map_err(|err| super::CommitError::Invalid(err.kind.as_code()))?;
        if let Some(pi) = pi {
            let skips = HashSet::new();
            let mut cipher = ConfigCipher::new(
                store(),
                project,
                Operation::Seal,
                &skips,
                !outcome.status.locked_secrets.is_empty(),
            );
            protect_inputs(&mut cipher, pi, &mut outcome.config)?;
        }
        if outcome.status.locked_secrets.is_empty() && json_contains_sealed_prefix(&outcome.config)
        {
            let key = store()
                .get(&account)?
                .ok_or(super::CommitError::Invalid(INVALID))?;
            if self.0.get_or_init(|| key.clone()) != &key {
                return Err(super::CommitError::Invalid(INVALID));
            }
        }
        *config = outcome.config.take();
        Ok(outcome)
    }
}
/// Move old plaintext password values into authenticated storage, including global options.
fn protect_inputs(
    cipher: &mut ConfigCipher<'_>,
    pi: &Value,
    config: &mut Value,
) -> Result<(), super::CommitError> {
    let Some(options) = pi["option"].as_object() else {
        return Ok(());
    };
    fn visit(
        cipher: &mut ConfigCipher<'_>,
        options: &serde_json::Map<String, Value>,
        values: &mut Value,
    ) -> Result<(), super::CommitError> {
        for (key, saved) in values.as_object_mut().into_iter().flatten() {
            let Some(def) = options.get(key) else {
                continue;
            };
            for input in def["inputs"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|v| v["password"] == true)
            {
                let name = input["name"]
                    .as_str()
                    .ok_or(super::CommitError::Invalid(INVALID))?;
                if !saved["values"][name]
                    .as_str()
                    .is_some_and(|v| !v.is_empty())
                {
                    continue;
                }
                let mut text = saved["values"][name].take();
                cipher
                    .field(&mut text, &format!("input:{key}:{name}"), "")
                    .map_err(|err| super::CommitError::Invalid(err.kind.as_code()))?;
                saved["values"][name] = Value::String(String::new());
                if !saved["encryptedValues"].is_null() && !saved["encryptedValues"].is_object() {
                    return Err(super::CommitError::Invalid(INVALID));
                }
                saved["encryptedValues"][name] = text;
            }
        }
        Ok(())
    }
    if let Some(global) = config.get_mut("globalOptionValues") {
        visit(cipher, options, global)?
    }
    for container in [ConfigContainer::Instances, ConfigContainer::RecentlyClosed] {
        for instance in config
            .get_mut(container.key())
            .and_then(Value::as_array_mut)
            .into_iter()
            .flatten()
        {
            for task in instance
                .get_mut("tasks")
                .and_then(Value::as_array_mut)
                .into_iter()
                .flatten()
            {
                if let Some(values) = task.get_mut("optionValues") {
                    visit(cipher, options, values)?
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn missing_or_replaced_project_key_cannot_silently_rekey_a_live_snapshot() {
        let pin = ProjectKey::default();
        let mut config = json!({"preActions":[{"args":"private"}]});
        pin.seal("isolated", None, &mut config, Operation::Seal)
            .unwrap();
        store().delete("config-v2:isolated").unwrap();
        assert!(pin
            .seal("isolated", None, &mut json!({}), Operation::Seal)
            .is_err());
        assert!(store().get("config-v2:isolated").unwrap().is_none());
        store()
            .set("config-v2:isolated", &STANDARD.encode([0u8; 32]))
            .unwrap();
        assert!(pin
            .seal("isolated", None, &mut json!({}), Operation::Seal)
            .is_err());
    }

    #[test]
    fn closed_instances_use_the_same_input_protection_and_errors() {
        let pi = json!({"option":{"login":{"inputs":[{"name":"pin","password":true}]}}});
        let mut config = json!({"recentlyClosed":[{"tasks":[{"optionValues":{
            "login":{"values":{"pin":"sample"}}
        }}]}]});
        let skips = HashSet::new();
        let cipher = |locked| ConfigCipher::new(store(), "closed", Operation::Seal, &skips, locked);
        assert!(matches!(
            protect_inputs(&mut cipher(true), &pi, &mut config.clone()),
            Err(crate::CommitError::Invalid("mixedKeyRejected"))
        ));
        protect_inputs(&mut cipher(false), &pi, &mut config).unwrap();
        let login = &config["recentlyClosed"][0]["tasks"][0]["optionValues"]["login"];
        assert_eq!(login["values"]["pin"], "");
        assert!(login["encryptedValues"]["pin"]
            .as_str()
            .unwrap()
            .starts_with(PREFIX));
    }

    #[test]
    fn migrates_legacy_inputs_and_notifications_once() {
        let key = b"MXU-INPUT-MaaPetit-login-pin";
        let encoded = STANDARD.encode(
            b"sample"
                .iter()
                .zip(key)
                .map(|(a, b)| a ^ b)
                .collect::<Vec<_>>(),
        );
        let mut saved = json!({"globalOptionValues":{"login":{"encryptedValues":{"pin":encoded}}},
            "settings":{"externalNotification":{"configs":[{"id":"channel","url":"enc:v1:JSwhXT11e2YjMSIsJCUqYEQjFwA8DBA="}]}}});
        transform("MaaPetit", &mut saved, Operation::MigrateStored).unwrap();
        let sealed = saved.clone();
        transform("MaaPetit", &mut saved, Operation::MigrateStored).unwrap();
        assert_eq!(saved, sealed);
        let pin = saved["globalOptionValues"]["login"]["encryptedValues"]["pin"]
            .as_str()
            .unwrap();
        assert!(pin.starts_with(PREFIX));
        assert_eq!(
            input_secret("MaaPetit", "login", "pin", pin).unwrap(),
            "sample"
        );
        assert!(input_secret("MaaPetit", "other", "pin", pin).is_err());
        let target = &saved["settings"]["externalNotification"]["configs"][0];
        assert_eq!(
            notification("MaaPetit", target).unwrap()["url"],
            "https://example.invalid"
        );
    }
}

#[cfg(test)]
mod compatibility;
