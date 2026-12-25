//! Workspaces and Bazel invocations in SQLite, with event details in local files.

pub mod analytics;
mod database;
pub mod events;
mod migration;
mod redact;
mod redact_recording;
#[path = "securefs.rs"]
mod securefs;

pub use database::*;
use database::{Store, fail, id};
pub use redact_recording::redact_recording;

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
