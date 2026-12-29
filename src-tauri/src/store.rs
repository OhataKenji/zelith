//! Workspaces and Bazel invocations in SQLite, with event details in local files.

pub mod analytics;
mod database;
pub mod events;
mod migration;
mod redact;
#[path = "securefs.rs"]
mod securefs;

/// GUI IPC, like saved artifacts, belongs under the user's private data directory.
pub(crate) fn private_directory(data: &std::path::Path) -> std::io::Result<std::path::PathBuf> {
    Ok(securefs::Dir::root(data)?.path().to_owned())
}

pub use database::*;
use database::{fail, id};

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
