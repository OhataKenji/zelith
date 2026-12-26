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

#[derive(Clone, Copy)]
pub(crate) struct TestKey<'a> {
    pub label: &'a str,
    pub configuration: Option<&'a str>,
}

impl TestKey<'_> {
    fn fingerprint(self) -> u128 {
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
        hash
    }

    pub fn log_name(self, truncated: bool) -> String {
        let hash = self.fingerprint();
        let suffix = if truncated { ".truncated.zst" } else { ".zst" };
        format!("test-{hash:032x}{suffix}")
    }
}
