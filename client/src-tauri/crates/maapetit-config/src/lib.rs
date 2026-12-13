//! Shared project configuration, backup recovery and credential migration.
mod app_config;
mod credential;

pub use app_config::{
    CommitError, Snapshot, take_config_recovery_notice, AppConfigState, ConfigRecoveryNotice,
};
pub use credential::{
    decrypt_legacy_secret, credential_status, delete_credential, get_credential_if_configured, migrate_legacy_at_startup,
    set_credential, CredentialKind, CredentialStatus, MigrationReport,
};

mod web;
pub use web::ConfigChange;
