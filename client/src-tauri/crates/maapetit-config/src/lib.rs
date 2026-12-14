//! Shared project configuration, backup recovery and credential migration.
mod app_config;
mod config_secrets;
mod credential;

pub use app_config::{
    take_config_recovery_notice, AppConfigState, CommitError, ConfigRecoveryNotice, Snapshot,
};
pub use credential::{
    credential_status, delete_credential, get_credential_if_configured, migrate_legacy_at_startup,
    set_credential, CredentialKind, CredentialStatus, MigrationReport,
};

mod web;
pub use config_secrets::{action_arguments, input_secret, notification};
pub use web::ConfigChange;

pub use app_config::read_interface_project_name;
pub use credential::clear_os_credentials;
