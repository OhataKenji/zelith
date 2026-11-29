//! Bazel invocation facts in SQLite, with event details in local files.

pub mod analytics;
mod database;
pub mod events;
#[path = "securefs.rs"]
mod securefs;

pub use database::*;
use database::{Store, fail, id};

pub(crate) fn test_log_name(label: &str, truncated: bool) -> String {
    let mut hash: u128 = 0x6c62272e07bb014262b821756295c58d;
    for byte in label.as_bytes() {
        hash = (hash ^ u128::from(*byte)).wrapping_mul(0x0000000001000000000000000000013b);
    }
    let suffix = if truncated { ".truncated.zst" } else { ".zst" };
    format!("{hash:032x}{suffix}")
}
