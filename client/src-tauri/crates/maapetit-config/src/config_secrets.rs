//! Project encryption for persisted configuration and scoped reads. The OS store holds one verified 256-bit key per
//! project, so large templates and old snapshots don't need separate credentials.
use super::credential::{decrypt_legacy_secret, CredentialStore};
use aes_gcm::{
    aead::{Aead, Payload},
    Aes256Gcm, KeyInit, Nonce,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::sync::{Mutex, OnceLock};

/// Detect key loss or replacement between reading and saving without retaining the key.
#[derive(Default)]
pub(super) struct ProjectKey(OnceLock<[u8; 32]>);

const PREFIX: &str = "enc:v2:";
pub(super) const INVALID: &str = "无法验证配置密文，请检查系统凭据库或恢复原配置";
static KEY_LOCK: Mutex<()> = Mutex::new(());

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

/// Legacy installations with no project name did not append a separator.
fn legacy_key(prefix: &str, project: &str) -> String {
    if project.is_empty() {
        prefix.to_owned()
    } else {
        format!("{prefix}-{project}")
    }
}

/// Resolve a project key only when the first protected field is encountered.
fn load_cipher(
    store: &dyn CredentialStore,
    project: &str,
    create: bool,
    pin: Option<&ProjectKey>,
) -> Result<Aes256Gcm, String> {
    const UNAVAILABLE: &str = "系统凭据库中的配置密钥不可用";
    let _guard = KEY_LOCK.lock().map_err(|_| UNAVAILABLE)?;
    let account = format!(
        "config-v2:{}",
        super::credential::normalize_project(project)
    );
    let encoded = match store.get(&account)? {
        Some(key) => key,
        None if create && pin.is_none_or(|p| p.0.get().is_none()) => {
            let mut key = [0u8; 32];
            getrandom::getrandom(&mut key).map_err(|_| "无法生成配置密钥")?;
            let encoded = STANDARD.encode(key);
            store.set(&account, &encoded)?;
            if store.get(&account)?.as_ref() != Some(&encoded) {
                return Err("系统凭据库密钥回读校验失败".into());
            }
            encoded
        }
        None => return Err(UNAVAILABLE.into()),
    };
    let key = STANDARD.decode(encoded).map_err(|_| UNAVAILABLE)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| UNAVAILABLE)?;
    if let Some(pin) = pin {
        let digest: [u8; 32] = Sha256::digest(&key).into();
        if *pin.0.get_or_init(|| digest) != digest {
            return Err(INVALID.into());
        }
    }
    Ok(cipher)
}

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Operation {
    Open,
    Seal,
    /// Input from an older installation may still contain XOR-encoded passwords.
    MigrateStored,
}

struct ConfigCipher<'a> {
    store: &'a dyn CredentialStore,
    pin: Option<&'a ProjectKey>,
    project: &'a str,
    cipher: Option<Aes256Gcm>,
    operation: Operation,
}

impl ConfigCipher<'_> {
    fn field(&mut self, value: &mut Value, context: &str) -> Result<(), String> {
        let Some(text) = value.as_str().filter(|s| !s.is_empty()) else {
            return Ok(());
        };
        let stored = text.strip_prefix(PREFIX);
        if self.operation == Operation::Open && stored.is_none() {
            return Ok(()); // legacy plaintext or v1, decoded by the existing importer
        }
        let data = stored
            .map(|s| STANDARD.decode(s))
            .transpose()
            .map_err(|_| INVALID)?;
        if data.as_ref().is_some_and(|data| data.len() < 28) {
            return Err(INVALID.into());
        }
        if self.cipher.is_none() {
            self.cipher = Some(load_cipher(
                self.store,
                self.project,
                stored.is_none(),
                self.pin,
            )?);
        }
        let cipher = self.cipher.as_ref().ok_or(INVALID)?;
        let aad = context.as_bytes();
        if let Some(data) = data {
            // WebUI and backend-only updates carry opaque ciphertext. Verify before reuse.
            let (nonce, msg) = data.split_at_checked(12).ok_or(INVALID)?;
            let plain = cipher
                .decrypt(Nonce::from_slice(nonce), Payload { msg, aad })
                .map_err(|_| INVALID)?;
            if self.operation == Operation::Open {
                *value = Value::String(String::from_utf8(plain).map_err(|_| INVALID)?);
            }
        } else {
            let mut nonce = [0u8; 12];
            getrandom::getrandom(&mut nonce).map_err(|_| "无法生成配置随机数")?;
            let encrypted = cipher
                .encrypt(
                    Nonce::from_slice(&nonce),
                    Payload {
                        msg: text.as_bytes(),
                        aad,
                    },
                )
                .map_err(|_| "配置加密失败")?;
            let mut data = nonce.to_vec();
            data.extend(encrypted);
            *value = Value::String(format!("{PREFIX}{}", STANDARD.encode(data)));
        }
        Ok(())
    }

    fn walk(&mut self, value: &mut Value, parent: &str) -> Result<(), String> {
        match value {
            Value::Array(items) => {
                for item in items {
                    self.walk(item, parent)?;
                }
            }
            Value::Object(map) => {
                if let Some(channels) = map
                    .get_mut("externalNotification")
                    .and_then(|v| v.get_mut("configs"))
                    .and_then(Value::as_array_mut)
                {
                    for channel in channels {
                        let id = channel["id"].as_str().unwrap_or_default().to_owned();
                        for field in ["url", "headers", "body", "appSecret"] {
                            if let Some(secret) = channel.get_mut(field) {
                                if let Some(payload) =
                                    secret.as_str().and_then(|v| v.strip_prefix("enc:v1:"))
                                {
                                    let key = legacy_key("MXU-NOTIFICATION", self.project);
                                    *secret = Value::String(
                                        decrypt_legacy_secret(payload, &key)
                                            .map_err(|_| INVALID)?,
                                    );
                                }
                                self.field(secret, &format!("notification:{id}:{field}"))?;
                            }
                        }
                    }
                }
                if let Some(Value::Object(mut inputs)) = map.remove("encryptedValues") {
                    for (name, secret) in &mut inputs {
                        if self.operation == Operation::Open
                            && !secret.as_str().is_some_and(|s| s.starts_with(PREFIX))
                        {
                            continue;
                        }
                        if self.operation == Operation::MigrateStored {
                            if let Some(legacy) = secret.as_str().filter(|s| !s.starts_with(PREFIX))
                            {
                                let key = format!(
                                    "{}-{parent}-{name}",
                                    legacy_key("MXU-INPUT", self.project)
                                );
                                *secret = Value::String(
                                    decrypt_legacy_secret(legacy, &key).map_err(|_| INVALID)?,
                                );
                            }
                        }
                        self.field(secret, &format!("input:{parent}:{name}"))?;
                        if self.operation == Operation::Open {
                            let values =
                                map.entry("values").or_insert_with(|| serde_json::json!({}));
                            values
                                .as_object_mut()
                                .ok_or(INVALID)?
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
                    if let Some(field) = map.get_mut("values").and_then(|v| v.get_mut(name)) {
                        self.field(field, parent)?;
                    }
                }
                for (name, child) in map {
                    match name.as_str() {
                        "args" if matches!(parent, "preAction" | "preActions") => {
                            self.field(child, "preActions:args")?
                        }
                        "externalNotification" | "encryptedValues" => (),
                        _ => self.walk(child, name)?,
                    }
                }
            }
            _ => (),
        }
        Ok(())
    }
}

/// Authenticate envelopes before publishing them in a shared snapshot.
fn transform_with_store(
    store: &dyn CredentialStore,
    project: &str,
    config: &mut Value,
    operation: Operation,
) -> Result<(), String> {
    remove_legacy_webhooks(config);
    ConfigCipher {
        pin: None,
        store,
        project,
        operation,
        cipher: None,
    }
    .walk(config, "")
}

/// Prepare an editable local copy or seal a candidate before publication.
pub(super) fn transform(project: &str, config: &mut Value, op: Operation) -> Result<(), String> {
    transform_with_store(store(), project, config, op)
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
    ConfigCipher {
        pin: None,
        store: store(),
        project,
        operation: Operation::Open,
        cipher: None,
    }
    .field(&mut field, context)?;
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
fn store() -> &'static dyn CredentialStore {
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

impl ProjectKey {
    /// Authenticate the current key even when an edit removes the final protected field.
    pub(super) fn seal(
        &self,
        project: &str,
        pi: Option<&Value>,
        config: &mut Value,
        operation: Operation,
    ) -> Result<(), String> {
        remove_legacy_webhooks(config);
        let mut cipher = ConfigCipher {
            store: store(),
            project,
            operation,
            pin: Some(self),
            cipher: self
                .0
                .get()
                .map(|_| load_cipher(store(), project, false, Some(self)))
                .transpose()?,
        };
        cipher.walk(config, "")?;
        if let Some(pi) = pi {
            protect_inputs(&mut cipher, pi, config)?;
        }
        Ok(())
    }
}

/// Move old plaintext password values into authenticated storage, including global options.
fn protect_inputs(
    cipher: &mut ConfigCipher<'_>,
    pi: &Value,
    config: &mut Value,
) -> Result<(), String> {
    let Some(options) = pi["option"].as_object() else {
        return Ok(());
    };
    fn visit(
        cipher: &mut ConfigCipher<'_>,
        options: &serde_json::Map<String, Value>,
        values: &mut Value,
    ) -> Result<(), String> {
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
                let name = input["name"].as_str().ok_or(INVALID)?;
                if !saved["values"][name]
                    .as_str()
                    .is_some_and(|v| !v.is_empty())
                {
                    continue;
                }
                let mut text = saved["values"][name].take();
                cipher.field(&mut text, &format!("input:{key}:{name}"))?;
                saved["values"][name] = Value::String(String::new());
                if !saved["encryptedValues"].is_null() && !saved["encryptedValues"].is_object() {
                    return Err(INVALID.into());
                }
                saved["encryptedValues"][name] = text;
            }
        }
        Ok(())
    }
    if let Some(global) = config.get_mut("globalOptionValues") {
        visit(cipher, options, global)?
    }
    for instance in config
        .get_mut("instances")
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
