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

/// Compare both logs in the left invocation's repository, even in All workspaces.
#[tracing::instrument(target = "zelith::operations", name = "execution_logs.read", skip_all)]
pub fn compare_saved_execution_logs(
    data: &Path,
    current: &Path,
    left_id: &str,
    right_id: &str,
) -> Result<[String; 2], String> {
    let ws = invocation_workspace(data, current, left_id).map_err(|e| e.to_string())?;
    let open = |id, side| {
        artifact(data, &ws, id, events::EXECUTION_LOG).map_err(|error| match error.kind() {
            std::io::ErrorKind::NotFound => {
                format!("No saved execution log for the {side} invocation.")
            }
            _ => format!("Cannot read the {side} execution log: {error}"),
        })
    };
    crate::execution_log::compare(open(left_id, "left")?, open(right_id, "right")?)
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
