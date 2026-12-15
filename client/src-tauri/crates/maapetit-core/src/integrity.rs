//! Local runtime integrity verification (Ed25519 manifest signature + tiered SHA-256 checks).
//!
//! Strictly informational under AGPL-3.0: verification failures only surface status indicators
//! and diagnostic metadata; they never block startup, tasks, or exports.

#![cfg_attr(all(debug_assertions, not(test)), allow(dead_code))]

use std::collections::{BTreeMap, HashSet};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

use chrono::Utc;
use ring::signature::{UnparsedPublicKey, ED25519};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const SCHEMA_VERSION: u32 = 1;
const DOMAIN_PREFIX: &[u8] = b"maapetit-integrity-manifest-v1\n";
const MANIFEST_FILENAME: &str = "integrity-manifest.json";
const SIGNATURE_FILENAME: &str = "integrity-manifest.sig";
const MAX_MANIFEST_BYTES: u64 = 16 * 1024 * 1024;
const MAX_SIGNATURE_BYTES: u64 = 256;
const ED25519_SIGNATURE_LEN: usize = 64;
const MAX_REPORTED_FILES: usize = 50;
const STREAM_BUF_SIZE: usize = 64 * 1024;
const FAST_RECHECK_COOLDOWN: Duration = Duration::from_secs(10);
const FULL_RECHECK_COOLDOWN: Duration = Duration::from_secs(5);
const FULL_EXPORT_REUSE_WINDOW: Duration = Duration::from_secs(30);

/// Official Ed25519 public key (32 raw bytes) compiled directly into the binary.
///
/// Replace these 32 bytes with the production Ed25519 public key corresponding to
/// the `INTEGRITY_SIGNING_KEY` secret in GitHub Actions:
///   openssl genpkey -algorithm ED25519 -out integrity_private.pem
///   openssl pkey -in integrity_private.pem -pubout -outform DER | tail -c 32 | xxd -i
///
/// An all-zero key is intentionally rejected so builds without a configured official
/// key report `unofficial_build`.
#[cfg(not(debug_assertions))]
const OFFICIAL_PUBLIC_KEY: [u8; 32] = [0u8; 32];

// Inside watched directories, only runtime bytecode caches are ignored at arbitrary depth.
// Top-level runtime-mutable directories (config, cache, logs, debug, debug_exports, assets, exports)
// are pruned only at the release root during manifest generation so nested dirs like `maapetit/config/`
// cannot be abused to hide injected patches.
const IGNORED_DIRS: &[&str] = &["__pycache__"];

const IGNORED_FILES: &[&str] = &[
    ".DS_Store",
    "Thumbs.db",
    "desktop.ini",
    "Uninstall.exe",
    "changes.json",
    MANIFEST_FILENAME,
    SIGNATURE_FILENAME,
];

// Bare .pyc/.pyo files outside __pycache__ are shipped files: CPython can load
// them as sourceless modules, so they must stay visible to the watcher and manifest.
const IGNORED_SUFFIXES: &[&str] = &[".pdb"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IntegrityStatus {
    OfficialClean,
    OfficialModified,
    UnofficialBuild,
    DevBuild,
}

impl IntegrityStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::OfficialClean => "official_clean",
            Self::OfficialModified => "official_modified",
            Self::UnofficialBuild => "unofficial_build",
            Self::DevBuild => "dev_build",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IntegrityReason {
    Ok,
    DevBuild,
    ManifestMissing,
    SignatureMissing,
    SignatureInvalid,
    ManifestCorrupted,
    VersionMismatch,
    PlatformMismatch,
    FilesTampered,
    IoError,
}

impl IntegrityReason {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::DevBuild => "dev_build",
            Self::ManifestMissing => "manifest_missing",
            Self::SignatureMissing => "signature_missing",
            Self::SignatureInvalid => "signature_invalid",
            Self::ManifestCorrupted => "manifest_corrupted",
            Self::VersionMismatch => "version_mismatch",
            Self::PlatformMismatch => "platform_mismatch",
            Self::FilesTampered => "files_tampered",
            Self::IoError => "io_error",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IntegrityMode {
    Fast,
    Full,
}

impl IntegrityMode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Fast => "fast",
            Self::Full => "full",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IntegrityReport {
    pub status: IntegrityStatus,
    pub reason: IntegrityReason,
    pub mode: String,
    pub checked_at: String,
    pub manifest_version: Option<String>,
    pub manifest_commit: Option<String>,
    pub modified_count: usize,
    pub missing_count: usize,
    pub extra_count: usize,
    pub modified_files: Vec<String>,
    pub missing_files: Vec<String>,
    pub extra_files: Vec<String>,
}

impl IntegrityReport {
    fn simple(status: IntegrityStatus, reason: IntegrityReason, mode: IntegrityMode) -> Self {
        Self {
            status,
            reason,
            mode: mode.as_str().to_string(),
            checked_at: Utc::now().to_rfc3339(),
            manifest_version: None,
            manifest_commit: None,
            modified_count: 0,
            missing_count: 0,
            extra_count: 0,
            modified_files: Vec::new(),
            missing_files: Vec::new(),
            extra_files: Vec::new(),
        }
    }

    /// Compare semantic verification outcome while ignoring `checked_at` and `mode`.
    pub fn same_outcome(&self, other: &Self) -> bool {
        self.status == other.status
            && self.reason == other.reason
            && self.manifest_version == other.manifest_version
            && self.manifest_commit == other.manifest_commit
            && self.modified_count == other.modified_count
            && self.missing_count == other.missing_count
            && self.extra_count == other.extra_count
            && self.modified_files == other.modified_files
            && self.missing_files == other.missing_files
            && self.extra_files == other.extra_files
    }

    /// Compact privacy-safe summary suitable for logs and feedback reports (never includes file paths).
    pub fn summary(&self) -> String {
        match self.status {
            IntegrityStatus::OfficialModified => format!(
                "{} (modified={}, missing={}, extra={})",
                self.status.as_str(),
                self.modified_count,
                self.missing_count,
                self.extra_count,
            ),
            IntegrityStatus::UnofficialBuild => {
                format!("{} ({})", self.status.as_str(), self.reason.as_str())
            }
            IntegrityStatus::OfficialClean | IntegrityStatus::DevBuild => {
                self.status.as_str().to_string()
            }
        }
    }
}

#[derive(Debug, Deserialize)]
struct ManifestEntry {
    size: u64,
    sha256: String,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Deserialize)]
struct WatchedDir {
    dir: String,
    #[serde(default)]
    extensions: Vec<String>,
    #[serde(default)]
    filenames: Vec<String>,
    #[serde(default = "default_true")]
    recursive: bool,
}

#[derive(Debug, Deserialize)]
struct IntegrityManifest {
    schema_version: u32,
    version: String,
    client_version: String,
    commit: String,
    platform: String,
    hash_alg: String,
    #[serde(default)]
    watched_dirs: Vec<WatchedDir>,
    #[serde(default)]
    tier1: BTreeMap<String, ManifestEntry>,
    #[serde(default)]
    tier2: BTreeMap<String, ManifestEntry>,
    #[serde(default)]
    symlinks: BTreeMap<String, String>,
}

struct CheckState {
    last_fast_check: Option<Instant>,
    last_full_check: Option<Instant>,
    /// Untruncated Tier 2 paths previously caught (modified or missing) by verification;
    /// re-hashed on subsequent Fast checks so Fast mode never silently erases a same-size
    /// Tier 2 modification or a missing-then-tampered-restore swap.
    pinned_tier2_paths: HashSet<String>,
}

/// Shared, thread-safe integrity state with serialized verification and cooldown gating.
pub struct IntegrityState {
    snapshot: RwLock<Option<IntegrityReport>>,
    check_state: Mutex<CheckState>,
}

impl Default for IntegrityState {
    fn default() -> Self {
        Self::new()
    }
}

impl IntegrityState {
    /// Process-wide shared integrity state used by desktop, daemon, web, runner, and log export.
    pub fn shared() -> Arc<Self> {
        static SHARED: OnceLock<Arc<IntegrityState>> = OnceLock::new();
        Arc::clone(SHARED.get_or_init(|| Arc::new(Self::new())))
    }

    pub fn new() -> Self {
        Self {
            snapshot: RwLock::new(None),
            check_state: Mutex::new(CheckState {
                last_fast_check: None,
                last_full_check: None,
                pinned_tier2_paths: HashSet::new(),
            }),
        }
    }

    pub fn cached(&self) -> Option<IntegrityReport> {
        self.snapshot
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// Return the cached snapshot if available, or run an initial Fast check synchronously.
    pub fn get_or_check_fast(&self, root: &Path) -> IntegrityReport {
        if let Some(report) = self.cached() {
            return report;
        }
        let mut state = self.check_state.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(report) = self.cached() {
            return report;
        }
        let (report, tier2_modified) =
            verify_directory_with_pinned(root, IntegrityMode::Fast, &state.pinned_tier2_paths);
        Self::update_pinned_tier2(&mut state, &report, tier2_modified, IntegrityMode::Fast);
        state.last_fast_check = Some(Instant::now());
        self.store_report(report.clone());
        report
    }

    /// Run a verification immediately, update the cache, and report whether the semantic outcome changed.
    pub fn check_now(&self, root: &Path, mode: IntegrityMode) -> (IntegrityReport, bool) {
        let mut state = self.check_state.lock().unwrap_or_else(|e| e.into_inner());
        let (report, tier2_modified) =
            verify_directory_with_pinned(root, mode, &state.pinned_tier2_paths);
        Self::update_pinned_tier2(&mut state, &report, tier2_modified, mode);
        let now = Instant::now();
        state.last_fast_check = Some(now);
        if mode == IntegrityMode::Full {
            state.last_full_check = Some(now);
        }
        let changed = self.store_report(report.clone());
        (report, changed)
    }

    /// Run a Full verification subject to a freshness/cooldown window and optional non-blocking lock.
    ///
    /// When `non_blocking` is true (explicit desktop/WebUI rechecks), an already-running check
    /// returns the cached report immediately instead of queueing blocking threads. When a Full
    /// check completed within `min_age`, the cached Full report is reused without re-hashing.
    pub fn check_full_with_policy(
        &self,
        root: &Path,
        min_age: Duration,
        non_blocking: bool,
        only_reuse_when_clean: bool,
    ) -> (IntegrityReport, bool) {
        self.check_full_with_policy_with(
            Instant::now,
            min_age,
            non_blocking,
            only_reuse_when_clean,
            |pinned| verify_directory_with_pinned(root, IntegrityMode::Full, pinned),
        )
    }

    fn check_full_with_policy_with<C, F>(
        &self,
        now_fn: C,
        min_age: Duration,
        non_blocking: bool,
        only_reuse_when_clean: bool,
        verifier: F,
    ) -> (IntegrityReport, bool)
    where
        C: Fn() -> Instant,
        F: FnOnce(&HashSet<String>) -> (IntegrityReport, HashSet<String>),
    {
        let mut state = if non_blocking {
            match self.check_state.try_lock() {
                Ok(guard) => guard,
                Err(std::sync::TryLockError::Poisoned(err)) => err.into_inner(),
                Err(std::sync::TryLockError::WouldBlock) => {
                    if let Some(report) = self.cached() {
                        return (report, false);
                    }
                    // Initial startup check is in flight with no snapshot yet; wait once
                    // rather than fabricating a false UnofficialBuild/IoError report.
                    let guard = self.check_state.lock().unwrap_or_else(|e| e.into_inner());
                    if let Some(report) = self.cached() {
                        return (report, false);
                    }
                    guard
                }
            }
        } else {
            self.check_state.lock().unwrap_or_else(|e| e.into_inner())
        };

        let check_started = now_fn();
        if let Some(prev) = state.last_full_check {
            if check_started.saturating_duration_since(prev) < min_age {
                if let Some(cached) = self.cached() {
                    let reusable = cached.mode == IntegrityMode::Full.as_str()
                        && (!only_reuse_when_clean
                            || cached.status == IntegrityStatus::OfficialClean);
                    if reusable {
                        return (cached, false);
                    }
                }
            }
        }

        let (report, tier2_flagged) = verifier(&state.pinned_tier2_paths);
        Self::update_pinned_tier2(&mut state, &report, tier2_flagged, IntegrityMode::Full);
        let finished = now_fn();
        state.last_full_check = Some(finished);
        state.last_fast_check = Some(finished);
        let changed = self.store_report(report.clone());
        (report, changed)
    }

    /// Run a Fast verification only if no check is currently running and the cooldown has elapsed.
    pub fn check_fast_if_due(&self, root: &Path, now: Instant) -> Option<(IntegrityReport, bool)> {
        self.check_fast_if_due_with(now, |pinned| {
            verify_directory_with_pinned(root, IntegrityMode::Fast, pinned)
        })
    }

    fn check_fast_if_due_with<F>(&self, now: Instant, verifier: F) -> Option<(IntegrityReport, bool)>
    where
        F: FnOnce(&HashSet<String>) -> (IntegrityReport, HashSet<String>),
    {
        let mut state = match self.check_state.try_lock() {
            Ok(guard) => guard,
            Err(std::sync::TryLockError::Poisoned(err)) => err.into_inner(),
            Err(std::sync::TryLockError::WouldBlock) => return None,
        };
        if let Some(prev) = state.last_fast_check {
            if now.saturating_duration_since(prev) < FAST_RECHECK_COOLDOWN {
                return None;
            }
        }
        let (report, tier2_modified) = verifier(&state.pinned_tier2_paths);
        Self::update_pinned_tier2(&mut state, &report, tier2_modified, IntegrityMode::Fast);
        state.last_fast_check = Some(now);
        let changed = self.store_report(report.clone());
        Some((report, changed))
    }

    fn update_pinned_tier2(
        state: &mut CheckState,
        report: &IntegrityReport,
        tier2_flagged: HashSet<String>,
        mode: IntegrityMode,
    ) {
        if mode == IntegrityMode::Full {
            state.pinned_tier2_paths = tier2_flagged;
        } else if report.status == IntegrityStatus::OfficialClean {
            state.pinned_tier2_paths.clear();
        } else {
            state.pinned_tier2_paths.extend(tier2_flagged);
        }
    }

    fn store_report(&self, report: IntegrityReport) -> bool {
        let mut slot = self.snapshot.write().unwrap_or_else(|e| e.into_inner());
        let changed = slot.as_ref().is_none_or(|prev| !prev.same_outcome(&report));
        *slot = Some(report);
        changed
    }
}

pub fn current_platform_arch() -> &'static str {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        "windows-x86_64"
    }
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        "macos-aarch64"
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        "macos-x86_64"
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        "linux-x86_64"
    }
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    {
        "linux-aarch64"
    }
    #[cfg(not(any(
        all(target_os = "windows", target_arch = "x86_64"),
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "aarch64"),
    )))]
    {
        "unknown"
    }
}

pub fn verify_directory(root: &Path, mode: IntegrityMode) -> IntegrityReport {
    verify_directory_with_pinned(root, mode, &HashSet::new()).0
}

fn verify_directory_with_pinned(
    root: &Path,
    mode: IntegrityMode,
    pinned_tier2: &HashSet<String>,
) -> (IntegrityReport, HashSet<String>) {
    #[cfg(debug_assertions)]
    {
        let _ = (root, pinned_tier2);
        return (
            IntegrityReport::simple(IntegrityStatus::DevBuild, IntegrityReason::DevBuild, mode),
            HashSet::new(),
        );
    }

    #[cfg(not(debug_assertions))]
    {
        verify_directory_with_params_and_pinned(
            root,
            mode,
            &OFFICIAL_PUBLIC_KEY,
            current_platform_arch(),
            env!("CARGO_PKG_VERSION"),
            cfg!(any(target_os = "windows", target_os = "macos")),
            pinned_tier2,
        )
    }
}

#[cfg(test)]
fn verify_directory_with_params(
    root: &Path,
    mode: IntegrityMode,
    public_key: &[u8; 32],
    expected_platform: &str,
    expected_client_version: &str,
    case_insensitive_fs: bool,
) -> IntegrityReport {
    verify_directory_with_params_and_pinned(
        root,
        mode,
        public_key,
        expected_platform,
        expected_client_version,
        case_insensitive_fs,
        &HashSet::new(),
    )
    .0
}

fn verify_directory_with_params_and_pinned(
    root: &Path,
    mode: IntegrityMode,
    public_key: &[u8; 32],
    expected_platform: &str,
    expected_client_version: &str,
    case_insensitive_fs: bool,
    pinned_tier2: &HashSet<String>,
) -> (IntegrityReport, HashSet<String>) {
    let manifest_path = root.join(MANIFEST_FILENAME);
    let sig_path = root.join(SIGNATURE_FILENAME);

    let manifest_bytes = match read_capped_regular_file(&manifest_path, MAX_MANIFEST_BYTES) {
        Ok(bytes) => bytes,
        Err(ReadFileError::NotFound) => {
            return (IntegrityReport::simple(
                IntegrityStatus::UnofficialBuild,
                IntegrityReason::ManifestMissing,
                mode,
            ), HashSet::new());
        }
        Err(ReadFileError::TooLarge | ReadFileError::NotRegularFile) => {
            return (IntegrityReport::simple(
                IntegrityStatus::UnofficialBuild,
                IntegrityReason::ManifestCorrupted,
                mode,
            ), HashSet::new());
        }
        Err(ReadFileError::Io) => {
            return (IntegrityReport::simple(
                IntegrityStatus::UnofficialBuild,
                IntegrityReason::IoError,
                mode,
            ), HashSet::new());
        }
    };

    let sig_bytes = match read_capped_regular_file(&sig_path, MAX_SIGNATURE_BYTES) {
        Ok(bytes) => bytes,
        Err(ReadFileError::NotFound) => {
            return (IntegrityReport::simple(
                IntegrityStatus::UnofficialBuild,
                IntegrityReason::SignatureMissing,
                mode,
            ), HashSet::new());
        }
        Err(ReadFileError::TooLarge | ReadFileError::NotRegularFile) => {
            return (IntegrityReport::simple(
                IntegrityStatus::UnofficialBuild,
                IntegrityReason::SignatureInvalid,
                mode,
            ), HashSet::new());
        }
        Err(ReadFileError::Io) => {
            return (IntegrityReport::simple(
                IntegrityStatus::UnofficialBuild,
                IntegrityReason::IoError,
                mode,
            ), HashSet::new());
        }
    };

    if public_key.iter().all(|&b| b == 0) || sig_bytes.len() != ED25519_SIGNATURE_LEN {
        return (IntegrityReport::simple(
            IntegrityStatus::UnofficialBuild,
            IntegrityReason::SignatureInvalid,
            mode,
        ), HashSet::new());
    }

    let mut payload = Vec::with_capacity(DOMAIN_PREFIX.len() + manifest_bytes.len());
    payload.extend_from_slice(DOMAIN_PREFIX);
    payload.extend_from_slice(&manifest_bytes);

    let verifier = UnparsedPublicKey::new(&ED25519, public_key);
    if verifier.verify(&payload, &sig_bytes).is_err() {
        return (IntegrityReport::simple(
            IntegrityStatus::UnofficialBuild,
            IntegrityReason::SignatureInvalid,
            mode,
        ), HashSet::new());
    }

    let manifest: IntegrityManifest = match serde_json::from_slice(&manifest_bytes) {
        Ok(parsed) => parsed,
        Err(_) => {
            return (IntegrityReport::simple(
                IntegrityStatus::UnofficialBuild,
                IntegrityReason::ManifestCorrupted,
                mode,
            ), HashSet::new());
        }
    };

    if manifest.schema_version != SCHEMA_VERSION || manifest.hash_alg != "sha256" {
        return (IntegrityReport::simple(
            IntegrityStatus::UnofficialBuild,
            IntegrityReason::ManifestCorrupted,
            mode,
        ), HashSet::new());
    }

    if manifest.platform != expected_platform {
        let mut report = IntegrityReport::simple(
            IntegrityStatus::UnofficialBuild,
            IntegrityReason::PlatformMismatch,
            mode,
        );
        report.manifest_version = Some(manifest.version);
        report.manifest_commit = Some(manifest.commit);
        return (report, HashSet::new());
    }

    if manifest.client_version != expected_client_version {
        let mut report = IntegrityReport::simple(
            IntegrityStatus::UnofficialBuild,
            IntegrityReason::VersionMismatch,
            mode,
        );
        report.manifest_version = Some(manifest.version);
        report.manifest_commit = Some(manifest.commit);
        return (report, HashSet::new());
    }

    let mut modified_all = Vec::new();
    let mut missing_all = Vec::new();
    let mut extra_all = Vec::new();

    for (rel, entry) in &manifest.tier1 {
        let Some(rel_path) = validate_rel_path(rel) else {
            return (IntegrityReport::simple(
                IntegrityStatus::UnofficialBuild,
                IntegrityReason::ManifestCorrupted,
                mode,
            ), HashSet::new());
        };
        check_tracked_file(
            &root.join(rel_path),
            rel,
            entry,
            true,
            &mut modified_all,
            &mut missing_all,
        );
    }

    let hash_all_tier2 = mode == IntegrityMode::Full;
    let mut tier2_flagged = HashSet::new();
    for (rel, entry) in &manifest.tier2 {
        let Some(rel_path) = validate_rel_path(rel) else {
            return (IntegrityReport::simple(
                IntegrityStatus::UnofficialBuild,
                IntegrityReason::ManifestCorrupted,
                mode,
            ), HashSet::new());
        };
        let hash_this = hash_all_tier2 || pinned_tier2.contains(rel);
        let before_modified = modified_all.len();
        let before_missing = missing_all.len();
        check_tracked_file(
            &root.join(rel_path),
            rel,
            entry,
            hash_this,
            &mut modified_all,
            &mut missing_all,
        );
        if modified_all.len() > before_modified || missing_all.len() > before_missing {
            tier2_flagged.insert(rel.clone());
        }
    }

    for (rel, expected_target) in &manifest.symlinks {
        let Some(rel_path) = validate_rel_path(rel) else {
            return (IntegrityReport::simple(
                IntegrityStatus::UnofficialBuild,
                IntegrityReason::ManifestCorrupted,
                mode,
            ), HashSet::new());
        };
        if !is_safe_relative_symlink_target(&rel_path, expected_target) {
            return (IntegrityReport::simple(
                IntegrityStatus::UnofficialBuild,
                IntegrityReason::ManifestCorrupted,
                mode,
            ), HashSet::new());
        }
        check_tracked_symlink(
            &root.join(rel_path),
            rel,
            expected_target,
            &mut modified_all,
            &mut missing_all,
        );
    }

    let known_tracked: HashSet<String> = manifest
        .tier1
        .keys()
        .chain(manifest.tier2.keys())
        .chain(manifest.symlinks.keys())
        .map(|k| normalize_key(k, case_insensitive_fs))
        .collect();

    for watched in &manifest.watched_dirs {
        let Some(rel_dir) = validate_rel_path(&watched.dir) else {
            return (IntegrityReport::simple(
                IntegrityStatus::UnofficialBuild,
                IntegrityReason::ManifestCorrupted,
                mode,
            ), HashSet::new());
        };
        let allowed_exts: HashSet<String> = watched
            .extensions
            .iter()
            .map(|ext| ext.trim_start_matches('.').to_ascii_lowercase())
            .collect();
        let allowed_filenames: HashSet<String> = watched
            .filenames
            .iter()
            .map(|name| normalize_key(name, case_insensitive_fs))
            .collect();
        let allowed_stems: HashSet<String> = watched
            .filenames
            .iter()
            .filter_map(|name| Path::new(name).file_stem().and_then(|s| s.to_str()))
            .map(|stem| normalize_key(stem, case_insensitive_fs))
            .collect();
        let ctx = WatchScanContext {
            allowed_exts: &allowed_exts,
            allowed_filenames: &allowed_filenames,
            allowed_stems: &allowed_stems,
            recursive: watched.recursive,
            known_tracked: &known_tracked,
            case_insensitive_fs,
        };
        scan_watched_dir(&root.join(rel_dir), &watched.dir, &ctx, &mut extra_all);
    }

    modified_all.sort();
    missing_all.sort();
    extra_all.sort();
    extra_all.dedup();

    let modified_count = modified_all.len();
    let missing_count = missing_all.len();
    let extra_count = extra_all.len();

    let (status, reason) = if modified_count == 0 && missing_count == 0 && extra_count == 0 {
        (IntegrityStatus::OfficialClean, IntegrityReason::Ok)
    } else {
        (IntegrityStatus::OfficialModified, IntegrityReason::FilesTampered)
    };

    modified_all.truncate(MAX_REPORTED_FILES);
    missing_all.truncate(MAX_REPORTED_FILES);
    extra_all.truncate(MAX_REPORTED_FILES);

    (
        IntegrityReport {
            status,
            reason,
            mode: mode.as_str().to_string(),
            checked_at: Utc::now().to_rfc3339(),
            manifest_version: Some(manifest.version),
            manifest_commit: Some(manifest.commit),
            modified_count,
            missing_count,
            extra_count,
            modified_files: modified_all,
            missing_files: missing_all,
            extra_files: extra_all,
        },
        tier2_flagged,
    )
}

enum ReadFileError {
    NotFound,
    TooLarge,
    NotRegularFile,
    Io,
}

fn read_capped_regular_file(path: &Path, max_bytes: u64) -> Result<Vec<u8>, ReadFileError> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Err(ReadFileError::NotFound),
        Err(_) => return Err(ReadFileError::Io),
    };
    if meta.file_type().is_symlink() || !meta.file_type().is_file() {
        return Err(ReadFileError::NotRegularFile);
    }
    if meta.len() > max_bytes {
        return Err(ReadFileError::TooLarge);
    }
    let file = File::open(path).map_err(|_| ReadFileError::Io)?;
    let mut buf = Vec::with_capacity(meta.len() as usize);
    file.take(max_bytes + 1)
        .read_to_end(&mut buf)
        .map_err(|_| ReadFileError::Io)?;
    if (buf.len() as u64) > max_bytes {
        return Err(ReadFileError::TooLarge);
    }
    Ok(buf)
}

fn validate_rel_path(rel: &str) -> Option<PathBuf> {
    if rel.is_empty()
        || rel.starts_with('/')
        || rel.starts_with('\\')
        || rel.contains('\\')
        || rel.contains(':')
        || rel.contains("//")
        || rel.ends_with('/')
    {
        return None;
    }
    let path = Path::new(rel);
    let mut normalized = PathBuf::new();
    let mut has_component = false;
    for comp in path.components() {
        match comp {
            Component::Normal(part) => {
                normalized.push(part);
                has_component = true;
            }
            _ => return None,
        }
    }
    has_component.then_some(normalized)
}

fn normalize_key(rel: &str, case_insensitive: bool) -> String {
    if case_insensitive {
        rel.to_ascii_lowercase()
    } else {
        rel.to_string()
    }
}

fn check_tracked_file(
    path: &Path,
    rel: &str,
    entry: &ManifestEntry,
    verify_hash: bool,
    modified: &mut Vec<String>,
    missing: &mut Vec<String>,
) {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            missing.push(rel.to_string());
            return;
        }
        Err(_) => {
            modified.push(rel.to_string());
            return;
        }
    };

    if meta.file_type().is_symlink() || !meta.file_type().is_file() {
        modified.push(rel.to_string());
        return;
    }

    if meta.len() != entry.size {
        modified.push(rel.to_string());
        return;
    }

    if verify_hash {
        match sha256_hex_bounded(path, entry.size) {
            Ok(Some(actual)) if actual.eq_ignore_ascii_case(&entry.sha256) => {}
            _ => modified.push(rel.to_string()),
        }
    }
}

fn is_safe_relative_symlink_target(rel_path: &Path, target: &str) -> bool {
    if target.is_empty()
        || target.starts_with('/')
        || target.contains('\\')
        || target.contains('\0')
    {
        return false;
    }
    let bytes = target.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' {
        return false;
    }
    let mut depth = rel_path
        .parent()
        .map(|p| p.components().count())
        .unwrap_or(0) as isize;
    for part in target.split('/') {
        match part {
            "" | "." => continue,
            ".." => {
                depth -= 1;
                if depth < 0 {
                    return false;
                }
            }
            _ => depth += 1,
        }
    }
    true
}

fn check_tracked_symlink(
    full_path: &Path,
    rel: &str,
    expected_target: &str,
    modified: &mut Vec<String>,
    missing: &mut Vec<String>,
) {
    let meta = match fs::symlink_metadata(full_path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            missing.push(rel.to_string());
            return;
        }
        Err(_) => {
            modified.push(rel.to_string());
            return;
        }
    };
    if !meta.file_type().is_symlink() {
        modified.push(rel.to_string());
        return;
    }
    match fs::read_link(full_path) {
        Ok(actual) => {
            let actual_norm = actual.to_string_lossy().replace('\\', "/");
            if actual_norm != expected_target {
                modified.push(rel.to_string());
            }
        }
        Err(_) => modified.push(rel.to_string()),
    }
}

fn sha256_hex_bounded(path: &Path, expected_size: u64) -> std::io::Result<Option<String>> {
    let file = File::open(path)?;
    let opened_meta = file.metadata()?;
    if !opened_meta.is_file() || opened_meta.len() != expected_size {
        return Ok(None);
    }
    let mut reader = file.take(expected_size.saturating_add(1));
    let mut hasher = Sha256::new();
    let mut buf = [0u8; STREAM_BUF_SIZE];
    let mut total: u64 = 0;
    loop {
        let n = reader.read(&mut buf)?;
        if n == 0 {
            break;
        }
        total = total.saturating_add(n as u64);
        if total > expected_size {
            return Ok(None);
        }
        hasher.update(&buf[..n]);
    }
    if total != expected_size {
        return Ok(None);
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Ok(Some(hex))
}

fn is_ignored_dir(name: &str, case_insensitive_fs: bool) -> bool {
    if case_insensitive_fs {
        IGNORED_DIRS.iter().any(|d| d.eq_ignore_ascii_case(name))
    } else {
        IGNORED_DIRS.contains(&name)
    }
}

fn is_ignored_file(name: &str, case_insensitive_fs: bool) -> bool {
    let matched_exact = if case_insensitive_fs {
        IGNORED_FILES.iter().any(|f| f.eq_ignore_ascii_case(name))
    } else {
        IGNORED_FILES.contains(&name)
    };
    if matched_exact {
        return true;
    }
    let lower = name.to_ascii_lowercase();
    IGNORED_SUFFIXES.iter().any(|suffix| lower.ends_with(suffix))
}

struct WatchScanContext<'a> {
    allowed_exts: &'a HashSet<String>,
    allowed_filenames: &'a HashSet<String>,
    allowed_stems: &'a HashSet<String>,
    recursive: bool,
    known_tracked: &'a HashSet<String>,
    case_insensitive_fs: bool,
}

fn scan_watched_dir(dir: &Path, rel_prefix: &str, ctx: &WatchScanContext<'_>, extra: &mut Vec<String>) {
    let Ok(dir_meta) = fs::symlink_metadata(dir) else {
        return;
    };
    if dir_meta.file_type().is_symlink() {
        extra.push(rel_prefix.to_string());
        return;
    }
    if !dir_meta.file_type().is_dir() {
        return;
    }

    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };

    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let name = entry.file_name().to_string_lossy().to_string();
        let rel = format!("{rel_prefix}/{name}");
        let norm_name = normalize_key(&name, ctx.case_insensitive_fs);

        // Allow manifest-tracked symlinks (verified via manifest.symlinks); flag any untracked symlink.
        if file_type.is_symlink() {
            if !ctx.known_tracked.contains(&normalize_key(&rel, ctx.case_insensitive_fs)) {
                extra.push(rel);
            }
            continue;
        }

        if file_type.is_dir() {
            if is_ignored_dir(&name, ctx.case_insensitive_fs) {
                continue;
            }
            if ctx.recursive {
                scan_watched_dir(&entry.path(), &rel, ctx, extra);
            } else if ctx.allowed_stems.contains(&norm_name) {
                // Catch package-directory hooks (e.g. `site-packages/sitecustomize/__init__.py`
                // or `python/maapetit/__init__.py`) even in non-recursive watched roots.
                extra.push(rel);
            }
            continue;
        }

        if !file_type.is_file() || is_ignored_file(&name, ctx.case_insensitive_fs) {
            continue;
        }

        let ext = Path::new(&name)
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        let stem = Path::new(&name)
            .file_stem()
            .and_then(|s| s.to_str())
            .map(|s| normalize_key(s, ctx.case_insensitive_fs))
            .unwrap_or_default();
        let base_stem = stem.split('.').next().unwrap_or("");
        let matched_ext = !ext.is_empty() && ctx.allowed_exts.contains(&ext);
        let matched_name = ctx.allowed_filenames.contains(&norm_name)
            || (!base_stem.is_empty() && ctx.allowed_stems.contains(base_stem));

        if !matched_ext && !matched_name {
            continue;
        }

        if !ctx.known_tracked.contains(&normalize_key(&rel, ctx.case_insensitive_fs)) {
            extra.push(rel);
        }
    }
}

/// Run a two-stage startup verification on the runtime root:
/// 1. Immediate Fast check (Tier 1 hashes + Tier 2 sizes) and emit `IntegrityChanged` right away.
/// 2. If the manifest signature is valid (`OfficialClean` or `OfficialModified`), follow up with
///    a background Full check (full Tier 2 SHA-256) so same-size Tier 2 edits are also caught on
///    startup, emitting `IntegrityChanged` again if the semantic outcome changes.
pub fn run_startup_check(events: &maapetit_maa::EventBus) -> IntegrityReport {
    let Ok(root) = maapetit_storage::get_exe_directory() else {
        let report = IntegrityReport::simple(
            IntegrityStatus::UnofficialBuild,
            IntegrityReason::IoError,
            IntegrityMode::Fast,
        );
        let _ = events.emit(maapetit_maa::CoreEvent::IntegrityChanged);
        return report;
    };
    let state = IntegrityState::shared();
    run_startup_check_with(events, |mode| state.check_now(&root, mode))
}

fn run_startup_check_with<F>(events: &maapetit_maa::EventBus, mut check_fn: F) -> IntegrityReport
where
    F: FnMut(IntegrityMode) -> (IntegrityReport, bool),
{
    let (fast_report, _) = check_fn(IntegrityMode::Fast);
    let _ = events.emit(maapetit_maa::CoreEvent::IntegrityChanged);

    if matches!(
        fast_report.status,
        IntegrityStatus::OfficialClean | IntegrityStatus::OfficialModified
    ) {
        let (full_report, changed) = check_fn(IntegrityMode::Full);
        if changed {
            let _ = events.emit(maapetit_maa::CoreEvent::IntegrityChanged);
        }
        return full_report;
    }

    fast_report
}

/// Run an explicit Full recheck and emit `IntegrityChanged` when the semantic outcome changes.
pub fn run_explicit_recheck(events: &maapetit_maa::EventBus) -> IntegrityReport {
    let (report, changed) = match maapetit_storage::get_exe_directory() {
        Ok(root) => IntegrityState::shared().check_full_with_policy(
            &root,
            FULL_RECHECK_COOLDOWN,
            true,
            true,
        ),
        Err(_) => (
            IntegrityReport::simple(
                IntegrityStatus::UnofficialBuild,
                IntegrityReason::IoError,
                IntegrityMode::Full,
            ),
            true,
        ),
    };
    if changed {
        let _ = events.emit(maapetit_maa::CoreEvent::IntegrityChanged);
    }
    report
}

/// Non-blocking pre-task Fast recheck with cooldown and update-in-progress guard.
pub fn trigger_fast_recheck_async(events: Arc<maapetit_maa::EventBus>, is_updating: bool) {
    if is_updating {
        return;
    }
    tokio::task::spawn_blocking(move || {
        let Ok(root) = maapetit_storage::get_exe_directory() else {
            return;
        };
        if let Some((_, true)) = IntegrityState::shared().check_fast_if_due(&root, Instant::now()) {
            let _ = events.emit(maapetit_maa::CoreEvent::IntegrityChanged);
        }
    });
}

/// Return the cached integrity report, or run an initial Fast check synchronously on the runtime root.
pub fn get_or_check_fast_runtime() -> IntegrityReport {
    if let Some(report) = IntegrityState::shared().cached() {
        return report;
    }
    match maapetit_storage::get_exe_directory() {
        Ok(root) => IntegrityState::shared().get_or_check_fast(&root),
        Err(_) => IntegrityReport::simple(
            IntegrityStatus::UnofficialBuild,
            IntegrityReason::IoError,
            IntegrityMode::Fast,
        ),
    }
}

/// Run a Full verification (used during diagnostic log export) and refresh the shared cache,
/// reusing a Full check completed within `FULL_EXPORT_REUSE_WINDOW`.
pub fn run_full_check_and_update() -> IntegrityReport {
    match maapetit_storage::get_exe_directory() {
        Ok(root) => IntegrityState::shared()
            .check_full_with_policy(&root, FULL_EXPORT_REUSE_WINDOW, false, false)
            .0,
        Err(_) => IntegrityReport::simple(
            IntegrityStatus::UnofficialBuild,
            IntegrityReason::IoError,
            IntegrityMode::Full,
        ),
    }
}

fn sanitize_path_line(value: &str) -> String {
    const MAX_LINE_CHARS: usize = 160;
    let mut cleaned = String::with_capacity(value.len().min(MAX_LINE_CHARS));
    let mut count = 0usize;
    for ch in value.chars() {
        if count >= MAX_LINE_CHARS {
            cleaned.push_str("...");
            break;
        }
        if ch.is_control() {
            cleaned.push(' ');
        } else {
            cleaned.push(ch);
        }
        count += 1;
    }
    cleaned.trim().to_string()
}

/// Format a compact, privacy-safe `[Integrity]` section for `export-manifest.txt`.
/// Includes sanitized install-relative paths (never absolute local paths or usernames),
/// unlike `IntegrityReport::summary()` which omits file paths altogether.
pub fn format_manifest_section(report: &IntegrityReport) -> String {
    use std::fmt::Write as _;
    let mut out = String::from("\n[Integrity]\n");
    let _ = writeln!(out, "  Status: {}", report.status.as_str());
    let _ = writeln!(out, "  Reason: {}", report.reason.as_str());
    let _ = writeln!(out, "  Mode: {}", sanitize_path_line(&report.mode));
    let _ = writeln!(out, "  Checked at: {}", sanitize_path_line(&report.checked_at));
    if let Some(ver) = &report.manifest_version {
        let _ = writeln!(out, "  Manifest version: {}", sanitize_path_line(ver));
    }
    if let Some(commit) = &report.manifest_commit {
        let _ = writeln!(out, "  Manifest commit: {}", sanitize_path_line(commit));
    }
    let _ = writeln!(
        out,
        "  Changes: modified={}, missing={}, extra={}",
        report.modified_count, report.missing_count, report.extra_count
    );

    for (label, total, items) in [
        ("Modified files", report.modified_count, &report.modified_files),
        ("Missing files", report.missing_count, &report.missing_files),
        ("Extra files", report.extra_count, &report.extra_files),
    ] {
        if total == 0 && items.is_empty() {
            continue;
        }
        let _ = writeln!(out, "  {label} ({total}):");
        for item in items.iter().take(MAX_REPORTED_FILES) {
            let _ = writeln!(out, "    - {}", sanitize_path_line(item));
        }
        if total > items.len().min(MAX_REPORTED_FILES) {
            let _ = writeln!(out, "    ... ({} more)", total - items.len().min(MAX_REPORTED_FILES));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    fn sha256_hex(path: &Path) -> std::io::Result<String> {
        let len = std::fs::metadata(path)?.len();
        Ok(sha256_hex_bounded(path, len)?.expect("regular test file"))
    }

    use super::*;
    use ring::rand::SystemRandom;
    use ring::signature::{Ed25519KeyPair, KeyPair};
    use serde_json::json;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "maapetit-integrity-test-{label}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn gen_keypair() -> (Ed25519KeyPair, [u8; 32]) {
        let rng = SystemRandom::new();
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&rng).unwrap();
        let kp = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap();
        let mut pub_key = [0u8; 32];
        pub_key.copy_from_slice(kp.public_key().as_ref());
        (kp, pub_key)
    }

    fn write_signed_fixture(dir: &Path, kp: &Ed25519KeyPair, platform: &str, client_ver: &str) {
        fs::create_dir_all(dir.join("tasks")).unwrap();
        fs::create_dir_all(dir.join("resource/image")).unwrap();
        fs::write(dir.join("interface.json"), b"{\"version\":\"1.0.0\"}\n").unwrap();
        fs::write(dir.join("tasks/daily.json"), b"{\"task\":1}\n").unwrap();
        fs::write(dir.join("resource/image/a.png"), b"PNGDATA1234").unwrap();

        let manifest = json!({
            "schema_version": 1,
            "version": "1.0.0",
            "client_version": client_ver,
            "commit": "abc1234",
            "platform": platform,
            "hash_alg": "sha256",
            "watched_dirs": [
                { "dir": "tasks", "extensions": ["json", "jsonc"] }
            ],
            "tier1": {
                "interface.json": {
                    "size": fs::metadata(dir.join("interface.json")).unwrap().len(),
                    "sha256": sha256_hex(&dir.join("interface.json")).unwrap()
                },
                "tasks/daily.json": {
                    "size": fs::metadata(dir.join("tasks/daily.json")).unwrap().len(),
                    "sha256": sha256_hex(&dir.join("tasks/daily.json")).unwrap()
                }
            },
            "tier2": {
                "resource/image/a.png": {
                    "size": fs::metadata(dir.join("resource/image/a.png")).unwrap().len(),
                    "sha256": sha256_hex(&dir.join("resource/image/a.png")).unwrap()
                }
            }
        });
        let raw = serde_json::to_vec_pretty(&manifest).unwrap();
        let mut payload = Vec::from(DOMAIN_PREFIX);
        payload.extend_from_slice(&raw);
        let sig = kp.sign(&payload);

        fs::write(dir.join(MANIFEST_FILENAME), raw).unwrap();
        fs::write(dir.join(SIGNATURE_FILENAME), sig.as_ref()).unwrap();
    }

    #[test]
    fn clean_signed_directory_passes_fast_and_full() {
        let dir = temp_dir("clean");
        let (kp, pub_key) = gen_keypair();
        write_signed_fixture(&dir, &kp, "linux-x86_64", "2.7.1");

        // Runtime bytecode in watched dir must not trigger false positive.
        fs::create_dir_all(dir.join("tasks/__pycache__")).unwrap();
        fs::write(dir.join("tasks/__pycache__/x.pyc"), b"pyc").unwrap();

        let fast = verify_directory_with_params(&dir, IntegrityMode::Fast, &pub_key, "linux-x86_64", "2.7.1", false);
        assert_eq!(fast.status, IntegrityStatus::OfficialClean);
        assert_eq!(fast.reason, IntegrityReason::Ok);

        let full = verify_directory_with_params(&dir, IntegrityMode::Full, &pub_key, "linux-x86_64", "2.7.1", false);
        assert_eq!(full.status, IntegrityStatus::OfficialClean);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn detects_tier1_tamper_extra_file_and_tier2_full_hash() {
        let dir = temp_dir("tamper");
        let (kp, pub_key) = gen_keypair();
        write_signed_fixture(&dir, &kp, "linux-x86_64", "2.7.1");

        // Same-size mutation on tier2 is skipped in Fast, caught in Full.
        fs::write(dir.join("resource/image/a.png"), b"PNGDATA9999").unwrap();
        let fast = verify_directory_with_params(&dir, IntegrityMode::Fast, &pub_key, "linux-x86_64", "2.7.1", false);
        assert_eq!(fast.status, IntegrityStatus::OfficialClean);

        let full = verify_directory_with_params(&dir, IntegrityMode::Full, &pub_key, "linux-x86_64", "2.7.1", false);
        assert_eq!(full.status, IntegrityStatus::OfficialModified);
        assert_eq!(full.modified_files, vec!["resource/image/a.png"]);

        // Tier1 modification + extra file in watched dir caught in Fast.
        fs::write(dir.join("tasks/daily.json"), b"{\"task\":2}\n").unwrap();
        fs::write(dir.join("tasks/injected.json"), b"{}").unwrap();
        let fast2 = verify_directory_with_params(&dir, IntegrityMode::Fast, &pub_key, "linux-x86_64", "2.7.1", false);
        assert_eq!(fast2.status, IntegrityStatus::OfficialModified);
        assert_eq!(fast2.modified_files, vec!["tasks/daily.json"]);
        assert_eq!(fast2.extra_files, vec!["tasks/injected.json"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_invalid_signature_zero_key_and_replay() {
        let dir = temp_dir("sig");
        let (kp, pub_key) = gen_keypair();
        write_signed_fixture(&dir, &kp, "linux-x86_64", "2.7.1");

        // Zero public key rejected.
        let r_zero = verify_directory_with_params(&dir, IntegrityMode::Fast, &[0u8; 32], "linux-x86_64", "2.7.1", false);
        assert_eq!(r_zero.status, IntegrityStatus::UnofficialBuild);
        assert_eq!(r_zero.reason, IntegrityReason::SignatureInvalid);

        // Version mismatch rejected.
        let r_ver = verify_directory_with_params(&dir, IntegrityMode::Fast, &pub_key, "linux-x86_64", "9.9.9", false);
        assert_eq!(r_ver.status, IntegrityStatus::UnofficialBuild);
        assert_eq!(r_ver.reason, IntegrityReason::VersionMismatch);

        // Platform mismatch rejected.
        let r_plat = verify_directory_with_params(&dir, IntegrityMode::Fast, &pub_key, "windows-x86_64", "2.7.1", false);
        assert_eq!(r_plat.status, IntegrityStatus::UnofficialBuild);
        assert_eq!(r_plat.reason, IntegrityReason::PlatformMismatch);

        // Tampered manifest fails signature check.
        let mut raw = fs::read(dir.join(MANIFEST_FILENAME)).unwrap();
        raw.push(b' ');
        fs::write(dir.join(MANIFEST_FILENAME), raw).unwrap();
        let r_bad = verify_directory_with_params(&dir, IntegrityMode::Fast, &pub_key, "linux-x86_64", "2.7.1", false);
        assert_eq!(r_bad.status, IntegrityStatus::UnofficialBuild);
        assert_eq!(r_bad.reason, IntegrityReason::SignatureInvalid);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn path_validation_blocks_traversal() {
        assert!(validate_rel_path("tasks/daily.json").is_some());
        assert!(validate_rel_path("").is_none());
        assert!(validate_rel_path("/etc/passwd").is_none());
        assert!(validate_rel_path("../secret").is_none());
        assert!(validate_rel_path("tasks\\daily.json").is_none());
        assert!(validate_rel_path("C:foo").is_none());
        assert!(validate_rel_path("tasks//daily.json").is_none());
    }

    #[test]
    fn cooldown_gating_is_deterministic_without_sleep() {
        let state = IntegrityState::new();
        let t0 = Instant::now();

        let first = state.check_fast_if_due_with(t0, |_| {
            (
                IntegrityReport::simple(IntegrityStatus::OfficialClean, IntegrityReason::Ok, IntegrityMode::Fast),
                HashSet::new(),
            )
        });
        assert!(first.is_some());
        assert!(first.unwrap().1);

        // 5 seconds later: still within 10s cooldown -> skipped.
        let skipped = state.check_fast_if_due_with(t0 + Duration::from_secs(5), |_| {
            panic!("should not run within cooldown")
        });
        assert!(skipped.is_none());

        // 11 seconds later with same outcome -> runs, changed == false.
        let same = state.check_fast_if_due_with(t0 + Duration::from_secs(11), |_| {
            (
                IntegrityReport::simple(IntegrityStatus::OfficialClean, IntegrityReason::Ok, IntegrityMode::Fast),
                HashSet::new(),
            )
        });
        assert!(same.is_some());
        assert!(!same.unwrap().1);

        // 22 seconds later with different outcome -> runs, changed == true.
        let changed = state.check_fast_if_due_with(t0 + Duration::from_secs(22), |_| {
            (
                IntegrityReport::simple(IntegrityStatus::OfficialModified, IntegrityReason::FilesTampered, IntegrityMode::Fast),
                HashSet::new(),
            )
        });
        assert!(changed.is_some());
        assert!(changed.unwrap().1);
    }

    #[test]
    fn trailing_slash_rejected_and_case_insensitive_ignores_work() {
        assert!(validate_rel_path("tasks/").is_none());
        assert!(is_ignored_file("uninstall.exe", true));
        assert!(is_ignored_file("THUMBS.DB", true));
        assert!(!is_ignored_file("uninstall.exe", false));
        assert!(is_ignored_dir("__PYCACHE__", true));
        assert!(!is_ignored_dir("__PYCACHE__", false));
        assert!(!is_ignored_dir("config", true));
    }

    #[test]
    fn format_manifest_section_sanitizes_and_truncates() {
        let mut report = IntegrityReport::simple(
            IntegrityStatus::OfficialModified,
            IntegrityReason::FilesTampered,
            IntegrityMode::Full,
        );
        report.manifest_version = Some("1.2.3".to_string());
        report.manifest_commit = Some("abcdef1".to_string());
        report.modified_files = vec!["resource/a\nb.json".to_string()];
        report.modified_count = 3;
        let section = format_manifest_section(&report);
        assert!(section.starts_with("\n[Integrity]\n"));
        assert!(section.contains("Status: official_modified"));
        assert!(section.contains("resource/a b.json"));
        assert!(section.contains("... (2 more)"));
    }

    #[test]
    fn non_recursive_site_packages_watcher_catches_hooks_without_wheel_false_positives() {
        let dir = temp_dir("option-b-site-packages");
        let root = dir.as_path();
        fs::create_dir_all(root.join("python/Lib/site-packages/maapetit/config")).unwrap();
        fs::create_dir_all(root.join("python/Lib/site-packages/numpy")).unwrap();
        fs::write(root.join("interface.json"), b"{}").unwrap();
        fs::write(root.join("python/Lib/site-packages/maapetit/core.py"), b"x = 1
").unwrap();
        fs::write(root.join("python/Lib/site-packages/numpy/init.py"), b"y = 2
").unwrap();
        fs::write(root.join("python/Lib/site-packages/legit.pth"), b"./maapetit
").unwrap();

        let (kp, pub_key) = gen_keypair();
        let manifest = serde_json::json!({
            "schema_version": 1,
            "version": "1.0.0",
            "client_version": "2.7.1",
            "commit": "abc1234",
            "platform": "windows-x86_64",
            "hash_alg": "sha256",
            "watched_dirs": [
                {
                    "dir": "python/Lib/site-packages/maapetit",
                    "extensions": ["py", "json", "pyd", "so", "dylib"],
                    "recursive": true
                },
                {
                    "dir": "python/Lib/site-packages",
                    "extensions": ["pth", "pyc"],
                    "filenames": ["sitecustomize.py", "usercustomize.py"],
                    "recursive": false
                }
            ],
            "tier1": {
                "interface.json": {
                    "size": 2,
                    "sha256": sha256_hex(&root.join("interface.json")).unwrap()
                },
                "python/Lib/site-packages/maapetit/core.py": {
                    "size": 6,
                    "sha256": sha256_hex(&root.join("python/Lib/site-packages/maapetit/core.py")).unwrap()
                }
            },
            "tier2": {
                "python/Lib/site-packages/numpy/init.py": {
                    "size": 6,
                    "sha256": sha256_hex(&root.join("python/Lib/site-packages/numpy/init.py")).unwrap()
                },
                "python/Lib/site-packages/legit.pth": {
                    "size": 11,
                    "sha256": sha256_hex(&root.join("python/Lib/site-packages/legit.pth")).unwrap()
                }
            }
        });
        let bytes = serde_json::to_vec(&manifest).unwrap();
        fs::write(root.join(MANIFEST_FILENAME), &bytes).unwrap();
        let mut payload = Vec::with_capacity(DOMAIN_PREFIX.len() + bytes.len());
        payload.extend_from_slice(DOMAIN_PREFIX);
        payload.extend_from_slice(&bytes);
        fs::write(root.join(SIGNATURE_FILENAME), kp.sign(&payload).as_ref()).unwrap();

        // Clean state: legit.pth (in tier2) and numpy/init.py (nested) must NOT false-positive.
        let clean = verify_directory_with_params(
            root,
            IntegrityMode::Fast,
            &pub_key,
            "windows-x86_64",
            "2.7.1",
            true,
        );
        assert_eq!(clean.status, IntegrityStatus::OfficialClean);

        // Inject sitecustomize.py, evil.pth, and maapetit/config/evil.py -> all 3 must be caught!
        fs::write(root.join("python/Lib/site-packages/sitecustomize.py"), b"import evil
").unwrap();
        fs::write(root.join("python/Lib/site-packages/evil.pth"), b"import evil
").unwrap();
        fs::write(root.join("python/Lib/site-packages/maapetit/config/evil.py"), b"pass
").unwrap();
        fs::write(root.join("python/Lib/site-packages/numpy/sitecustomize.py"), b"ignored nested
").unwrap();
        fs::write(root.join("python/Lib/site-packages/evil.pyc"), b"\x00\x01").unwrap();

        let tampered = verify_directory_with_params(
            root,
            IntegrityMode::Fast,
            &pub_key,
            "windows-x86_64",
            "2.7.1",
            true,
        );
        assert_eq!(tampered.status, IntegrityStatus::OfficialModified);
        assert!(tampered.extra_files.contains(&"python/Lib/site-packages/sitecustomize.py".to_string()));
        assert!(tampered.extra_files.contains(&"python/Lib/site-packages/evil.pth".to_string()));
        assert!(tampered.extra_files.contains(&"python/Lib/site-packages/maapetit/config/evil.py".to_string()));
        assert!(tampered.extra_files.contains(&"python/Lib/site-packages/evil.pyc".to_string()));
        assert!(!tampered.extra_files.contains(&"python/Lib/site-packages/numpy/sitecustomize.py".to_string()));
    }

    #[test]
    fn full_check_pins_same_size_tier2_tamper_across_subsequent_fast_checks() {
        let dir = temp_dir("pinned-tier2");
        let (kp, pub_key) = gen_keypair();
        write_signed_fixture(&dir, &kp, "windows-x86_64", "2.7.1");

        // Same-size 1-byte flip in Tier 2 file (11 bytes -> 11 bytes).
        fs::write(dir.join("resource/image/a.png"), b"PNGDATA1235").unwrap();

        let state = IntegrityState::new();
        let (fast1, _) = verify_directory_with_params_and_pinned(
            &dir,
            IntegrityMode::Fast,
            &pub_key,
            "windows-x86_64",
            "2.7.1",
            true,
            &HashSet::new(),
        );
        assert_eq!(fast1.status, IntegrityStatus::OfficialClean);

        let (full, tier2_mod) = verify_directory_with_params_and_pinned(
            &dir,
            IntegrityMode::Full,
            &pub_key,
            "windows-x86_64",
            "2.7.1",
            true,
            &HashSet::new(),
        );
        assert_eq!(full.status, IntegrityStatus::OfficialModified);
        assert_eq!(full.modified_files, vec!["resource/image/a.png"]);
        {
            let mut guard = state.check_state.lock().unwrap();
            IntegrityState::update_pinned_tier2(&mut guard, &full, tier2_mod, IntegrityMode::Full);
        }

        // Subsequent Fast check with pinned Tier 2 paths must still catch the same-size tamper.
        let pinned = state.check_state.lock().unwrap().pinned_tier2_paths.clone();
        let (fast2, _) = verify_directory_with_params_and_pinned(
            &dir,
            IntegrityMode::Fast,
            &pub_key,
            "windows-x86_64",
            "2.7.1",
            true,
            &pinned,
        );
        assert_eq!(fast2.status, IntegrityStatus::OfficialModified);
        assert_eq!(fast2.modified_files, vec!["resource/image/a.png"]);

        // Once restored, Fast check clears the pin and returns OfficialClean.
        fs::write(dir.join("resource/image/a.png"), b"PNGDATA1234").unwrap();
        let (fast3, tier2_mod3) = verify_directory_with_params_and_pinned(
            &dir,
            IntegrityMode::Fast,
            &pub_key,
            "windows-x86_64",
            "2.7.1",
            true,
            &pinned,
        );
        assert_eq!(fast3.status, IntegrityStatus::OfficialClean);
        {
            let mut guard = state.check_state.lock().unwrap();
            IntegrityState::update_pinned_tier2(&mut guard, &fast3, tier2_mod3, IntegrityMode::Fast);
            assert!(guard.pinned_tier2_paths.is_empty());
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn two_stage_startup_emits_second_event_only_when_full_changes_outcome() {
        let bus = maapetit_maa::EventBus::new(16);
        let mut rx = bus.subscribe();
        let mut modes = Vec::new();
        let final_report = run_startup_check_with(&bus, |mode| {
            modes.push(mode);
            match mode {
                IntegrityMode::Fast => (
                    IntegrityReport::simple(
                        IntegrityStatus::OfficialClean,
                        IntegrityReason::Ok,
                        mode,
                    ),
                    true,
                ),
                IntegrityMode::Full => (
                    IntegrityReport::simple(
                        IntegrityStatus::OfficialModified,
                        IntegrityReason::FilesTampered,
                        mode,
                    ),
                    true,
                ),
            }
        });
        assert_eq!(modes, vec![IntegrityMode::Fast, IntegrityMode::Full]);
        assert_eq!(final_report.status, IntegrityStatus::OfficialModified);
        assert!(rx.try_recv().is_ok());
        assert!(rx.try_recv().is_ok());
        assert!(rx.try_recv().is_err());

        // When Stage 1 returns UnofficialBuild, Stage 2 is skipped.
        let mut modes_unofficial = Vec::new();
        let report2 = run_startup_check_with(&bus, |mode| {
            modes_unofficial.push(mode);
            (
                IntegrityReport::simple(
                    IntegrityStatus::UnofficialBuild,
                    IntegrityReason::SignatureMissing,
                    mode,
                ),
                true,
            )
        });
        assert_eq!(modes_unofficial, vec![IntegrityMode::Fast]);
        assert_eq!(report2.status, IntegrityStatus::UnofficialBuild);
    }

    #[test]
    fn missing_tier2_file_stays_pinned_against_same_size_tampered_restore() {
        let dir = temp_dir("pin_missing_tier2");
        let (sk, pk) = gen_keypair();
        write_signed_fixture(&dir, &sk, "windows-x86_64", "2.7.1-maapetit.29");

        let state = IntegrityState::new();
        let tier2_path = dir.join("resource/image/a.png");

        fs::remove_file(&tier2_path).unwrap();
        let (full_report, tier2_flagged) = verify_directory_with_params_and_pinned(
            &dir,
            IntegrityMode::Full,
            &pk,
            "windows-x86_64",
            "2.7.1-maapetit.29",
            false,
            &HashSet::new(),
        );
        assert_eq!(full_report.status, IntegrityStatus::OfficialModified);
        assert!(full_report.missing_files.contains(&"resource/image/a.png".to_string()));
        assert!(tier2_flagged.contains("resource/image/a.png"));
        {
            let mut guard = state.check_state.lock().unwrap();
            IntegrityState::update_pinned_tier2(&mut guard, &full_report, tier2_flagged, IntegrityMode::Full);
        }

        fs::write(&tier2_path, b"XXXXXXXXXXX").unwrap();

        let (fast_report, _) = {
            let guard = state.check_state.lock().unwrap();
            verify_directory_with_params_and_pinned(
                &dir,
                IntegrityMode::Fast,
                &pk,
                "windows-x86_64",
                "2.7.1-maapetit.29",
                false,
                &guard.pinned_tier2_paths,
            )
        };
        assert_eq!(fast_report.status, IntegrityStatus::OfficialModified);
        assert!(fast_report.modified_files.contains(&"resource/image/a.png".to_string()));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn full_recheck_cooldown_and_export_reuse_are_deterministic() {
        let state = IntegrityState::new();
        let t0 = Instant::now();
        let mut runs = 0usize;

        let (r1, changed1) = state.check_full_with_policy_with(|| t0, FULL_RECHECK_COOLDOWN, true, true, |_| {
            runs += 1;
            (
                IntegrityReport::simple(IntegrityStatus::OfficialClean, IntegrityReason::Ok, IntegrityMode::Full),
                HashSet::new(),
            )
        });
        assert_eq!(r1.status, IntegrityStatus::OfficialClean);
        assert!(changed1);
        assert_eq!(runs, 1);

        let (r2, changed2) = state.check_full_with_policy_with(
            || t0 + Duration::from_secs(2),
            FULL_RECHECK_COOLDOWN,
            true,
            true,
            |_| {
                runs += 1;
                panic!("should reuse cached OfficialClean Full report within cooldown")
            },
        );
        assert_eq!(r2.status, IntegrityStatus::OfficialClean);
        assert!(!changed2);
        assert_eq!(runs, 1);

        let (r3, changed3) = state.check_full_with_policy_with(
            || t0 + Duration::from_secs(15),
            FULL_EXPORT_REUSE_WINDOW,
            false,
            false,
            |_| {
                runs += 1;
                panic!("should reuse cached Full report within export window")
            },
        );
        assert_eq!(r3.status, IntegrityStatus::OfficialClean);
        assert!(!changed3);
        assert_eq!(runs, 1);

        let (r4, changed4) = state.check_full_with_policy_with(
            || t0 + Duration::from_secs(6),
            FULL_RECHECK_COOLDOWN,
            true,
            true,
            |_| {
                runs += 1;
                (
                    IntegrityReport::simple(
                        IntegrityStatus::OfficialModified,
                        IntegrityReason::FilesTampered,
                        IntegrityMode::Full,
                    ),
                    HashSet::new(),
                )
            },
        );
        assert_eq!(r4.status, IntegrityStatus::OfficialModified);
        assert!(changed4);
        assert_eq!(runs, 2);

        // Explicit recheck right after OfficialModified is NOT throttled so user fixes verify immediately.
        let (r4b, changed4b) = state.check_full_with_policy_with(
            || t0 + Duration::from_secs(7),
            FULL_RECHECK_COOLDOWN,
            true,
            true,
            |_| {
                runs += 1;
                (
                    IntegrityReport::simple(IntegrityStatus::OfficialClean, IntegrityReason::Ok, IntegrityMode::Full),
                    HashSet::new(),
                )
            },
        );
        assert_eq!(r4b.status, IntegrityStatus::OfficialClean);
        assert!(changed4b);
        assert_eq!(runs, 3);

        let _held = state.check_state.lock().unwrap();
        let (r5, changed5) = state.check_full_with_policy_with(
            || t0 + Duration::from_secs(60),
            FULL_RECHECK_COOLDOWN,
            true,
            true,
            |_| panic!("should not run while lock is held"),
        );
        assert_eq!(r5.status, IntegrityStatus::OfficialClean);
        assert!(!changed5);

        assert!(is_safe_relative_symlink_target(Path::new("python/bin/python3"), "../lib/libpython.so"));
        assert!(!is_safe_relative_symlink_target(Path::new("python/bin/python3"), "../../../etc/passwd"));
        assert!(!is_safe_relative_symlink_target(Path::new("python/bin/python3"), "foo\0bar"));
    }

    #[cfg(unix)]
    #[test]
    fn manifest_symlinks_verified_on_fast_and_full() {
        use std::os::unix::fs::symlink;
        let dir = temp_dir("symlinks_check");
        let (sk, pk) = gen_keypair();
        fs::create_dir_all(dir.join("python/bin")).unwrap();
        fs::create_dir_all(dir.join("tasks")).unwrap();
        fs::write(dir.join("interface.json"), br#"{"version":"1.0"}"#).unwrap();
        fs::write(dir.join("tasks/daily.json"), br#"{"a":1}"#).unwrap();
        fs::write(dir.join("python/bin/python3.12"), b"ELFpy").unwrap();
        symlink("python3.12", dir.join("python/bin/python3")).unwrap();

        let manifest = serde_json::json!({
            "schema_version": 1,
            "version": "0.2.6",
            "client_version": "2.7.1-maapetit.29",
            "commit": "abc1234",
            "platform": "linux-x86_64",
            "hash_alg": "sha256",
            "watched_dirs": [
                {"dir": "tasks", "extensions": ["json"], "recursive": true}
            ],
            "tier1": {
                "interface.json": {"size": 17, "sha256": sha256_hex(&dir.join("interface.json")).unwrap()},
                "tasks/daily.json": {"size": 7, "sha256": sha256_hex(&dir.join("tasks/daily.json")).unwrap()}
            },
            "tier2": {
                "python/bin/python3.12": {"size": 5, "sha256": sha256_hex(&dir.join("python/bin/python3.12")).unwrap()}
            },
            "symlinks": {
                "python/bin/python3": "python3.12"
            }
        });
        let raw = serde_json::to_vec(&manifest).unwrap();
        fs::write(dir.join(MANIFEST_FILENAME), &raw).unwrap();
        let mut payload = Vec::from(DOMAIN_PREFIX);
        payload.extend_from_slice(&raw);
        fs::write(dir.join(SIGNATURE_FILENAME), sk.sign(&payload).as_ref()).unwrap();

        let clean = verify_directory_with_params(
            &dir,
            IntegrityMode::Fast,
            &pk,
            "linux-x86_64",
            "2.7.1-maapetit.29",
            false,
        );
        assert_eq!(clean.status, IntegrityStatus::OfficialClean);

        fs::remove_file(dir.join("python/bin/python3")).unwrap();
        symlink("/bin/sh", dir.join("python/bin/python3")).unwrap();
        let retargeted = verify_directory_with_params(
            &dir,
            IntegrityMode::Fast,
            &pk,
            "linux-x86_64",
            "2.7.1-maapetit.29",
            false,
        );
        assert_eq!(retargeted.status, IntegrityStatus::OfficialModified);
        assert!(retargeted.modified_files.contains(&"python/bin/python3".to_string()));

        fs::remove_file(dir.join("python/bin/python3")).unwrap();
        fs::write(dir.join("python/bin/python3"), b"fake").unwrap();
        let replaced = verify_directory_with_params(
            &dir,
            IntegrityMode::Full,
            &pk,
            "linux-x86_64",
            "2.7.1-maapetit.29",
            false,
        );
        assert_eq!(replaced.status, IntegrityStatus::OfficialModified);
        assert!(replaced.modified_files.contains(&"python/bin/python3".to_string()));

        fs::remove_file(dir.join("python/bin/python3")).unwrap();
        let missing = verify_directory_with_params(
            &dir,
            IntegrityMode::Fast,
            &pk,
            "linux-x86_64",
            "2.7.1-maapetit.29",
            false,
        );
        assert_eq!(missing.status, IntegrityStatus::OfficialModified);
        assert!(missing.missing_files.contains(&"python/bin/python3".to_string()));

        let _ = fs::remove_dir_all(&dir);
    }
}
