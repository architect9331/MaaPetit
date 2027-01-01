//! Shared project configuration, backup recovery and credential migration.
mod app_config;
mod market_region;
mod channel_fields;
mod channel_index;
pub use channel_index::{ChannelGrant, NotificationChannels, MAX_NOTIFICATION_CHANNELS};
mod error;
mod future_channels;
mod keychain;
mod redact;
mod renamed_tasks;
pub use error::CommitError;
mod progress;
pub use progress::{notification_task, progress_interval, progress_options, FishingScene, ProgressKind};
mod notification_revisions;
pub use notification_revisions::{bot_commands_enabled, preference as notification_preference};
mod config_secrets;
mod credential;
pub use config_secrets::publication::PublicationFile;

pub use app_config::{
    AppConfigState, CommitReceipt, ConfigRecoveryNotice, NotificationGuard, NotificationHost, Project,
    Snapshot, WebhookApprovals, WebhookSpec,
};
pub use credential::{
    credential_status, delete_credential, get_credential_if_configured, migrate_legacy_at_startup,
    set_credential, CredentialKind, CredentialReceipt, CredentialStatus, MigrationReport,
};

mod web;
pub use config_secrets::{
    action_arguments, has_sealed_prefix, input_secret, notification, reject_sealed_payload,
};
pub use web::ConfigChange;

pub use app_config::{parse_jsonc, read_interface_project_name};
pub use credential::{clear_os_credentials,preview_os_credentials};

/// Parse a local time in exactly the form matched by the scheduler.
pub fn schedule_time(value: &str) -> Option<chrono::NaiveTime> {
    let time = chrono::NaiveTime::parse_from_str(value, "%H:%M").ok()?;
    (time.format("%H:%M").to_string() == value).then_some(time)
}

impl AppConfigState {
    /// A desktop form can omit a locked field. Check the saved task before running it.
    pub fn check_task_secrets(
        &self,
        instance: &str,
        selected: &[Option<&str>],
    ) -> Result<(), String> {
        use config_secrets::{ConfigContainer::Instances, LockedSecretScope::*};
        let status = config_secrets::inspect_locked(
            self.loaded_project_name().unwrap_or_default(),
            &self.snapshot().value,
        );
        for entry in status.locked_secrets {
            let blocked = match entry.scope {
                GlobalPasswordOption { .. } => true,
                SpecialTask {
                    container: Instances,
                    instance_id,
                    task_id,
                    ..
                }
                | PasswordOption {
                    container: Instances,
                    instance_id,
                    task_id,
                    ..
                } => {
                    instance_id == instance
                        && selected.iter().any(|id| id.is_none_or(|id| id == task_id))
                }
                _ => false,
            };
            if blocked {
                return Err("当前任务包含锁定的配置，请先解锁或重置".into());
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod credential_boundaries;

/// Resolve older profiles that only stored the community provider.
fn configured_server(config: &serde_json::Value) -> Option<&str> {
    let settings = &config["settings"];
    match settings["gameServer"].as_str() {
        Some(server @ ("cn" | "asia" | "us" | "eu" | "cht")) => Some(server),
        _ => match settings["aggregatorSource"].as_str() {
            Some("cn") => Some("cn"),
            Some("gameta_asia") => Some("asia"),
            Some("gameta_us") => Some("us"),
            Some("gameta_eu") => Some("eu"),
            Some("gameta_cht") => Some("cht"),
            _ => None,
        },
    }
}

pub fn game_server(config: &serde_json::Value) -> &str {
    configured_server(config).unwrap_or("cn")
}

/// Minimum telemetry consent version required before any optional telemetry channel may send data.
pub const REQUIRED_TELEMETRY_CONSENT_VERSION: u64 = 1;

/// Validate the shape of a `settings.legalConsent` object before persisting it or enabling telemetry.
/// Requires all three mandatory legal documents (`userAgreement`, `riskDisclaimer`, `privacyPolicy`).
pub fn is_valid_legal_consent(value: &serde_json::Value) -> bool {
    let Some(obj) = value.as_object() else {
        return false;
    };
    let valid_doc = |key: &str| match obj.get(key) {
        Some(serde_json::Value::Object(doc)) => {
            doc.get("version")
                .and_then(|v| v.as_str())
                .is_some_and(|s| !s.trim().is_empty())
                && doc
                    .get("revisedAt")
                    .and_then(|v| v.as_str())
                    .is_some_and(|s| !s.trim().is_empty())
        }
        _ => false,
    };
    let confirmed_ok = obj
        .get("confirmedAt")
        .and_then(|v| v.as_u64())
        .is_some_and(|ts| ts > 0);
    let telemetry_ver_ok = obj
        .get("telemetryConsentVersion")
        .and_then(|v| v.as_u64())
        .is_some();
    confirmed_ok
        && telemetry_ver_ok
        && valid_doc("userAgreement")
        && valid_doc("riskDisclaimer")
        && valid_doc("privacyPolicy")
}

/// True only when settings carry a valid confirmation record for all mandatory legal docs and the current telemetry consent version.
pub fn telemetry_consent_valid(settings: &serde_json::Value) -> bool {
    let Some(consent) = settings.get("legalConsent") else {
        return false;
    };
    is_valid_legal_consent(consent)
        && consent
            .get("telemetryConsentVersion")
            .and_then(|v| v.as_u64())
            .is_some_and(|v| v >= REQUIRED_TELEMETRY_CONSENT_VERSION)
}

/// Resolve whether error & crash diagnostics may run under the saved settings.
pub fn diagnostics_telemetry_enabled(settings: &serde_json::Value) -> bool {
    telemetry_consent_valid(settings)
        && settings
            .get("helpImproveSoftware")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
}

#[cfg(test)]
mod legal_consent_tests {
    use super::*;
    use serde_json::json;

    fn full_legal_consent(telemetry_ver: u64, confirmed_at: u64) -> serde_json::Value {
        json!({
            "userAgreement": { "version": "1.0", "revisedAt": "2026-12-22" },
            "riskDisclaimer": { "version": "1.0", "revisedAt": "2026-12-27" },
            "privacyPolicy": { "version": "1.0", "revisedAt": "2026-12-28" },
            "confirmedAt": confirmed_at,
            "telemetryConsentVersion": telemetry_ver
        })
    }

    #[test]
    fn telemetry_consent_requires_docs_version_and_timestamp() {
        assert!(!telemetry_consent_valid(&json!({})));
        assert!(!telemetry_consent_valid(&json!({ "helpImproveSoftware": true })));
        assert!(!telemetry_consent_valid(&json!({
            "legalConsent": { "confirmedAt": 1767000000000u64, "telemetryConsentVersion": 1 }
        })));
        assert!(!telemetry_consent_valid(&json!({
            "legalConsent": full_legal_consent(1, 0)
        })));
        assert!(!telemetry_consent_valid(&json!({
            "legalConsent": full_legal_consent(0, 1767000000000u64)
        })));
        assert!(telemetry_consent_valid(&json!({
            "legalConsent": full_legal_consent(1, 1767000000000u64)
        })));
    }

    #[test]
    fn diagnostics_telemetry_defaults_off_and_gates_on_consent() {
        assert!(!diagnostics_telemetry_enabled(&json!({})));
        assert!(!diagnostics_telemetry_enabled(&json!({ "helpImproveSoftware": true })));
        assert!(!diagnostics_telemetry_enabled(&json!({
            "legalConsent": full_legal_consent(1, 1767000000000u64)
        })));
        assert!(diagnostics_telemetry_enabled(&json!({
            "helpImproveSoftware": true,
            "legalConsent": full_legal_consent(1, 1767000000000u64)
        })));
    }
}
