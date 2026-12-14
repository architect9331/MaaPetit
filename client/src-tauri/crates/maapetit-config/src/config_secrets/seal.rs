//! Pin the project key and protect password inputs in the same transaction.
use super::{apply_reset_locked_with_snapshot, prepare_reset_locked_with_store, SecretLockStatus};
use super::{
    json_contains_sealed_prefix, seal_preserving_locked_with_store_and_view, store, ConfigCipher,
    ConfigContainer, Operation, SealPreservingOutcome, INVALID,
};
use crate::CommitError;
use serde_json::Value;
use std::collections::HashSet;

pub(crate) enum Change {
    Replace(Value),
    Desktop { config: Value, degraded: bool },
    ResetLocked,
}
pub(crate) struct Prepared {
    pub config: Value,
    pub status: SecretLockStatus,
    pub backup_required: bool,
}

#[derive(Default)]
pub(crate) struct ProjectKey(std::sync::OnceLock<String>);
impl ProjectKey {
    pub(crate) fn migrate(
        &self,
        project: &str,
        pi: Option<&Value>,
        config: &mut Value,
    ) -> Result<(), String> {
        let result = self
            .seal(
                project,
                pi,
                config,
                config.clone(),
                Operation::MigrateStored,
                None,
            )
            .map_err(|err| err.to_string())?;
        *config = result.config;
        Ok(())
    }

    pub(crate) fn prepare(
        &self,
        project: &str,
        pi: Option<&Value>,
        baseline: &Value,
        change: Change,
    ) -> Result<Prepared, CommitError> {
        let (config, desktop) = match change {
            Change::Replace(value) => (value, None),
            Change::Desktop { config, degraded } => (config, Some(degraded)),
            Change::ResetLocked => {
                let store = store();
                let locked = prepare_reset_locked_with_store(store, project, baseline)?;
                if !locked.has_locked_v2 {
                    return Err(CommitError::Invalid("没有锁定的配置，请重新加载"));
                }
                let mut config = baseline.clone();
                apply_reset_locked_with_snapshot(store, project, &mut config, &locked);
                self.migrate(project, pi, &mut config)?;
                return Ok(Prepared {
                    config,
                    status: Default::default(),
                    backup_required: true,
                });
            }
        };
        let result = self.seal(project, pi, baseline, config, Operation::Seal, desktop)?;
        Ok(Prepared {
            config: result.config,
            status: result.status,
            backup_required: result.deleted_locked_secrets || result.had_legacy_coexisting,
        })
    }

    fn seal(
        &self,
        project: &str,
        pi: Option<&Value>,
        baseline: &Value,
        config: Value,
        operation: Operation,
        desktop: Option<bool>,
    ) -> Result<SealPreservingOutcome, CommitError> {
        let account = format!("config-v2:{}", crate::keychain::normalize_project(project));
        if let Some(pin) = self.0.get() {
            if store().get(&account)?.as_ref() != Some(pin) {
                return Err(CommitError::Invalid(INVALID));
            }
        }
        let mut outcome = seal_preserving_locked_with_store_and_view(
            store(),
            project,
            baseline,
            config,
            operation,
            desktop.is_some(),
            desktop.unwrap_or(false),
        )
        .map_err(|err| CommitError::Invalid(err.kind.as_code()))?;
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
                .ok_or(CommitError::Invalid(INVALID))?;
            if self.0.get_or_init(|| key.clone()) != &key {
                return Err(CommitError::Invalid(INVALID));
            }
        }
        Ok(outcome)
    }
}
/// Move old plaintext password values into authenticated storage, including global options.
pub(super) fn protect_inputs(
    cipher: &mut ConfigCipher<'_>,
    pi: &Value,
    config: &mut Value,
) -> Result<(), CommitError> {
    let Some(options) = pi["option"].as_object() else {
        return Ok(());
    };
    fn visit(
        cipher: &mut ConfigCipher<'_>,
        options: &serde_json::Map<String, Value>,
        values: &mut Value,
    ) -> Result<(), CommitError> {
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
                    .ok_or(CommitError::Invalid(INVALID))?;
                if !saved["values"][name]
                    .as_str()
                    .is_some_and(|v| !v.is_empty())
                {
                    continue;
                }
                let mut text = saved["values"][name].take();
                cipher
                    .field(&mut text, &format!("input:{key}:{name}"), "")
                    .map_err(|err| CommitError::Invalid(err.kind.as_code()))?;
                saved["values"][name] = Value::String(String::new());
                if !saved["encryptedValues"].is_null() && !saved["encryptedValues"].is_object() {
                    return Err(CommitError::Invalid(INVALID));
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
