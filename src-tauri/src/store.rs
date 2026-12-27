//! Workspaces and Bazel invocations in SQLite, with event details in local files.

pub mod analytics;
mod database;
pub mod events;
mod migration;
mod redact;
#[path = "securefs.rs"]
mod securefs;

pub use database::*;
use database::{Store, fail, id};
use std::path::Path;

/// Return normalized text in the same order as the invocation columns.
#[tracing::instrument(target = "zelith::operations", name = "execution_logs.read", skip_all)]
pub fn compare_saved_execution_logs(
    data: &Path,
    ws: &Path,
    left_id: &str,
    right_id: &str,
) -> Result<[crate::execution_log::NormalizedLog; 2], String> {
    let open = |id, side| {
        artifact(data, ws, id, events::EXECUTION_LOG).map_err(|error| match error.kind() {
            std::io::ErrorKind::NotFound => {
                format!("No saved execution log for the {side} invocation.")
            }
            _ => format!("Cannot read the {side} execution log: {error}"),
        })
    };
    let left = open(left_id, "left")?;
    let right = open(right_id, "right")?;
    Ok([
        crate::execution_log::normalize(left)?,
        crate::execution_log::normalize(right)?,
    ])
}

#[derive(Clone, Copy)]
pub(crate) struct TestKey<'a> {
    pub label: &'a str,
    pub configuration: Option<&'a str>,
}

impl TestKey<'_> {
    pub fn log_name(self, truncated: bool) -> String {
        // 0xff cannot occur in either UTF-8 field. Empty IDs mean no configuration.
        let bytes = self
            .label
            .bytes()
            .chain([0xff])
            .chain(self.configuration.unwrap_or_default().bytes());
        let mut hash: u128 = 0x6c62272e07bb014262b821756295c58d;
        for byte in bytes {
            hash = (hash ^ u128::from(byte)).wrapping_mul(0x0000000001000000000000000000013b);
        }
        let suffix = if truncated { ".truncated.zst" } else { ".zst" };
        format!("test-{hash:032x}{suffix}")
    }
}
