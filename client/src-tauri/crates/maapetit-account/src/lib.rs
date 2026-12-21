//! Account journals, fishing history and redemption catalogs shared by both transports.
mod account_rules;
mod account_state;
mod cuisine;
mod fishing_report;
mod fishing_stats;
mod harvest_stats;
mod ledger;
mod redeem_codes;
mod report_stats;
mod sessions;
mod stats_query;

pub use account_state::{AlbumSyncError, get_account_state, read_album_sync};
pub use cuisine::{get_cuisine_record, update_cuisine_record};
pub use fishing_report::{fishing_report_stats, fishing_report_totals};
pub use fishing_stats::{clear_fishing_stats, get_fishing_stats, get_fishing_stats_readonly};
pub use harvest_stats::{clear_harvest_stats, get_harvest_stats};
pub use redeem_codes::{get_redeem_codes_state, set_redeem_code_status};
pub use report_stats::{FishingMetric, FishingReportStats, FishingStop};
pub use sessions::{FishingRun, track_fishing_run};
pub use stats_query::delete_stats_account;

/// Reserve a new directory atomically even when tests share a process or a PID is reused.
#[cfg(test)]
fn make_temp_root(tag: &str) -> std::path::PathBuf {
    use std::sync::atomic::{AtomicUsize, Ordering};
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    loop {
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();
        let path = std::env::temp_dir().join(format!("maapetit-account-{tag}-{pid}-{id}"));
        match std::fs::create_dir(&path) {
            Ok(()) => return path,
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => panic!("cannot reserve test directory: {err}"),
        }
    }
}
