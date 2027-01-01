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
/// Kept in lockstep with `resource/data/legal_protocols.json` (verified in unit tests).
pub const REQUIRED_TELEMETRY_CONSENT_VERSION: u64 = 1;

const LEGAL_PROTOCOLS_JSON: &str =
    include_str!("../../../../../resource/data/legal_protocols.json");

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegalDocBaseline {
    version: String,
    revised_at: String,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegalDocumentsBaseline {
    user_agreement: LegalDocBaseline,
    risk_disclaimer: LegalDocBaseline,
    privacy_policy: LegalDocBaseline,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegalProtocolsBaseline {
    required_telemetry_consent_version: u64,
    documents: LegalDocumentsBaseline,
}

static LEGAL_PROTOCOLS_BASELINE: std::sync::LazyLock<LegalProtocolsBaseline> =
    std::sync::LazyLock::new(|| {
        serde_json::from_str(LEGAL_PROTOCOLS_JSON)
            .expect("resource/data/legal_protocols.json must be valid JSON")
    });

/// Build a current `settings.legalConsent` JSON value matching the shared baseline.
pub fn current_legal_consent_value(confirmed_at: u64) -> serde_json::Value {
    let base = &*LEGAL_PROTOCOLS_BASELINE;
    serde_json::json!({
        "userAgreement": {
            "version": base.documents.user_agreement.version,
            "revisedAt": base.documents.user_agreement.revised_at,
        },
        "riskDisclaimer": {
            "version": base.documents.risk_disclaimer.version,
            "revisedAt": base.documents.risk_disclaimer.revised_at,
        },
        "privacyPolicy": {
            "version": base.documents.privacy_policy.version,
            "revisedAt": base.documents.privacy_policy.revised_at,
        },
        "confirmedAt": confirmed_at.max(1),
        "telemetryConsentVersion": base.required_telemetry_consent_version,
    })
}

/// Maximum safe integer shared with JavaScript (`Number.MAX_SAFE_INTEGER = 2^53 - 1`).
const MAX_SAFE_INTEGER: u64 = (1u64 << 53) - 1;

/// Validate the shape of a `settings.legalConsent` object before persisting it.
/// Requires all three mandatory legal documents (`userAgreement`, `riskDisclaimer`, `privacyPolicy`)
/// and JS-safe integer bounds matching TypeScript `normalizeLegalConsent`.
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
        .is_some_and(|ts| ts > 0 && ts <= MAX_SAFE_INTEGER);
    let telemetry_ver_ok = obj
        .get("telemetryConsentVersion")
        .and_then(|v| v.as_u64())
        .is_some_and(|ver| ver <= MAX_SAFE_INTEGER);
    confirmed_ok
        && telemetry_ver_ok
        && valid_doc("userAgreement")
        && valid_doc("riskDisclaimer")
        && valid_doc("privacyPolicy")
}

/// True only when a `legalConsent` value matches all three current protocol documents
/// (`version` and `revisedAt`, trimmed to match TypeScript normalization).
/// Optional telemetry consent is checked separately via `telemetry_consent_valid`.
pub fn legal_consent_is_current(consent: &serde_json::Value) -> bool {
    if !is_valid_legal_consent(consent) {
        return false;
    }
    let base = &*LEGAL_PROTOCOLS_BASELINE;
    let doc_matches = |key: &str, expected: &LegalDocBaseline| {
        consent.get(key).and_then(|v| v.as_object()).is_some_and(|doc| {
            doc.get("version").and_then(|v| v.as_str()).map(str::trim)
                == Some(expected.version.as_str())
                && doc
                    .get("revisedAt")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    == Some(expected.revised_at.as_str())
        })
    };
    doc_matches("userAgreement", &base.documents.user_agreement)
        && doc_matches("riskDisclaimer", &base.documents.risk_disclaimer)
        && doc_matches("privacyPolicy", &base.documents.privacy_policy)
}

/// True when `incoming` would downgrade an existing valid current host `legalConsent`.
pub fn legal_consent_is_downgrade(
    previous_settings: &serde_json::Value,
    incoming: &serde_json::Value,
) -> bool {
    let Some(prev) = previous_settings.get("legalConsent") else {
        return false;
    };
    if !legal_consent_is_current(prev) {
        return false;
    }
    if incoming.is_null() || !legal_consent_is_current(incoming) {
        return true;
    }
    let prev_ver = prev
        .get("telemetryConsentVersion")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let next_ver = incoming
        .get("telemetryConsentVersion")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    if next_ver < prev_ver {
        return true;
    }
    if next_ver == prev_ver {
        let prev_ts = prev.get("confirmedAt").and_then(|v| v.as_u64()).unwrap_or(0);
        let next_ts = incoming
            .get("confirmedAt")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        if next_ts < prev_ts {
            return true;
        }
    }
    false
}

/// True only when settings carry a valid confirmation record matching all three current legal
/// documents (`version` and `revisedAt`).
/// Mirrors `hasAcceptedRequiredLegal` in TypeScript.
pub fn has_accepted_required_legal(settings: &serde_json::Value) -> bool {
    settings
        .get("legalConsent")
        .is_some_and(legal_consent_is_current)
}

/// True only when settings carry a valid confirmation record for all three current legal documents
/// AND meet the current telemetry consent version baseline.
/// Mirrors `hasValidTelemetryConsent` in TypeScript.
pub fn telemetry_consent_valid(settings: &serde_json::Value) -> bool {
    let Some(consent) = settings.get("legalConsent") else {
        return false;
    };
    legal_consent_is_current(consent)
        && consent
            .get("telemetryConsentVersion")
            .and_then(|v| v.as_u64())
            .is_some_and(|v| v >= LEGAL_PROTOCOLS_BASELINE.required_telemetry_consent_version)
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

    #[test]
    fn baseline_matches_constant() {
        assert_eq!(
            LEGAL_PROTOCOLS_BASELINE.required_telemetry_consent_version,
            REQUIRED_TELEMETRY_CONSENT_VERSION
        );
    }

    #[test]
    fn telemetry_consent_requires_current_docs_version_and_timestamp() {
        assert!(!telemetry_consent_valid(&json!({})));
        assert!(!telemetry_consent_valid(&json!({ "helpImproveSoftware": true })));
        assert!(!telemetry_consent_valid(&json!({
            "legalConsent": { "confirmedAt": 1767000000000u64, "telemetryConsentVersion": 1 }
        })));
        let mut zero_ts = current_legal_consent_value(1767000000000);
        zero_ts["confirmedAt"] = json!(0);
        assert!(!telemetry_consent_valid(&json!({ "legalConsent": zero_ts })));

        let mut old_ver = current_legal_consent_value(1767000000000);
        old_ver["telemetryConsentVersion"] = json!(0);
        assert!(has_accepted_required_legal(&json!({ "legalConsent": old_ver })));
        assert!(!telemetry_consent_valid(&json!({ "legalConsent": old_ver })));

        // Trimmed doc strings match TS normalizeLegalConsent behavior
        let mut padded = current_legal_consent_value(1767000000000);
        padded["userAgreement"]["version"] = json!(format!(" {} ", LEGAL_PROTOCOLS_BASELINE.documents.user_agreement.version));
        padded["userAgreement"]["revisedAt"] = json!(format!(" {} ", LEGAL_PROTOCOLS_BASELINE.documents.user_agreement.revised_at));
        assert!(has_accepted_required_legal(&json!({ "legalConsent": padded })));
        assert!(telemetry_consent_valid(&json!({ "legalConsent": padded })));

        // Integers above JS MAX_SAFE_INTEGER are rejected consistently with TypeScript
        let mut unsafe_ts = current_legal_consent_value(1767000000000);
        unsafe_ts["confirmedAt"] = json!(MAX_SAFE_INTEGER + 1);
        assert!(!is_valid_legal_consent(&unsafe_ts));
        assert!(!has_accepted_required_legal(&json!({ "legalConsent": unsafe_ts })));

        let mut unsafe_ver = current_legal_consent_value(1767000000000);
        unsafe_ver["telemetryConsentVersion"] = json!(MAX_SAFE_INTEGER + 1);
        assert!(!is_valid_legal_consent(&unsafe_ver));
        assert!(!telemetry_consent_valid(&json!({ "legalConsent": unsafe_ver })));

        let mut old_doc = current_legal_consent_value(1767000000000);
        old_doc["privacyPolicy"]["version"] = json!("0.9");
        assert!(!telemetry_consent_valid(&json!({ "legalConsent": old_doc })));
        assert!(!has_accepted_required_legal(&json!({ "legalConsent": old_doc })));

        let mut old_date = current_legal_consent_value(1767000000000);
        old_date["userAgreement"]["revisedAt"] = json!("2026-01-01");
        assert!(!telemetry_consent_valid(&json!({ "legalConsent": old_date })));

        let valid = current_legal_consent_value(1767000000000);
        assert!(telemetry_consent_valid(&json!({ "legalConsent": valid })));
    }

    #[test]
    fn legal_consent_downgrade_detection_blocks_stale_overwrite() {
        let prev = json!({ "legalConsent": current_legal_consent_value(1767000000000) });
        let mut stale_doc = current_legal_consent_value(1768000000000);
        stale_doc["privacyPolicy"]["version"] = json!("0.9");
        assert!(legal_consent_is_downgrade(&prev, &stale_doc));
        assert!(legal_consent_is_downgrade(&prev, &serde_json::Value::Null));
        assert!(legal_consent_is_downgrade(
            &prev,
            &current_legal_consent_value(1766000000000)
        ));
        assert!(!legal_consent_is_downgrade(
            &prev,
            &current_legal_consent_value(1767000000000)
        ));
        assert!(!legal_consent_is_downgrade(
            &prev,
            &current_legal_consent_value(1768000000000)
        ));
    }

    #[test]
    fn diagnostics_telemetry_defaults_off_and_gates_on_consent() {
        let valid = current_legal_consent_value(1767000000000);
        assert!(!diagnostics_telemetry_enabled(&json!({})));
        assert!(!diagnostics_telemetry_enabled(&json!({ "helpImproveSoftware": true })));
        assert!(!diagnostics_telemetry_enabled(&json!({ "legalConsent": valid })));
        assert!(diagnostics_telemetry_enabled(&json!({
            "helpImproveSoftware": true,
            "legalConsent": current_legal_consent_value(1767000000000)
        })));
    }
}
