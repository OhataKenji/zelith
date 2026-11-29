//! Bounded reads of the saved Bazel profiling trace. The gzip artifact is
//! handed to the bundled Perfetto viewer verbatim, and a separate bounded pass
//! extracts the top critical-path steps for the invocation details view.
use std::cmp::Ordering;
use std::fs::File;
use std::io::{self, BufReader, Read};
use std::path::Path;

use flate2::read::GzDecoder;
use serde::de::{Deserializer, SeqAccess, Visitor};
use serde::{Deserialize, Serialize};
use std::fmt;

use crate::store;

/// Compressed artifact bound. The viewer ingests the gzip directly, so the
/// expanded JSON has no Rust-side transfer limit.
pub const COMPRESSED_LIMIT: u64 = 64 * 1024 * 1024;
const EXPANDED_SCAN_LIMIT: u64 = 128 * 1024 * 1024;
const CRITICAL_PATH_LIMIT: usize = 5;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CriticalPathStep {
    pub name: String,
    pub duration_us: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CriticalPathSummary {
    pub total_us: f64,
    pub steps: Vec<CriticalPathStep>,
}

#[derive(Deserialize)]
struct TraceArgs {
    target: Option<String>,
}

#[derive(Deserialize)]
struct TraceEvent {
    cat: Option<String>,
    name: Option<String>,
    ts: Option<f64>,
    dur: Option<f64>,
    args: Option<TraceArgs>,
}

#[derive(Deserialize)]
struct TraceFile {
    #[serde(
        rename = "traceEvents",
        default,
        deserialize_with = "deserialize_critical_path"
    )]
    critical_path: CriticalPathSummary,
}

fn parse_critical_path_step(ev: TraceEvent) -> Option<(CriticalPathStep, f64)> {
    if ev.cat.as_deref() != Some("critical path component") {
        return None;
    }
    let duration_us = ev.dur.filter(|d| d.is_finite() && *d > 0.0)?;
    let raw_name = ev.name.unwrap_or_default();
    let name = raw_name
        .strip_prefix("action '")
        .and_then(|s| s.strip_suffix('\''))
        .unwrap_or(&raw_name)
        .to_string();
    let target = ev.args.and_then(|a| a.target);
    let ts = ev.ts.filter(|t| t.is_finite()).unwrap_or(0.0);
    Some((
        CriticalPathStep {
            name,
            duration_us,
            target,
        },
        ts,
    ))
}

struct CriticalPathVisitor;

impl<'de> Visitor<'de> for CriticalPathVisitor {
    type Value = CriticalPathSummary;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a sequence of trace events")
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        let mut raw: Vec<(CriticalPathStep, f64)> = Vec::new();
        while let Some(ev) = seq.next_element::<TraceEvent>()? {
            raw.extend(parse_critical_path_step(ev));
        }
        let total_us = raw.iter().map(|(s, _)| s.duration_us).sum();
        raw.sort_by(|a, b| {
            b.0.duration_us
                .partial_cmp(&a.0.duration_us)
                .unwrap_or(Ordering::Equal)
                .then_with(|| a.1.partial_cmp(&b.1).unwrap_or(Ordering::Equal))
        });
        raw.truncate(CRITICAL_PATH_LIMIT);
        Ok(CriticalPathSummary {
            total_us,
            steps: raw.into_iter().map(|(s, _)| s).collect(),
        })
    }
}

fn deserialize_critical_path<'de, D>(deserializer: D) -> Result<CriticalPathSummary, D::Error>
where
    D: Deserializer<'de>,
{
    deserializer.deserialize_seq(CriticalPathVisitor)
}

/// Extract the top critical-path steps from an open `profile.json.gz` handle,
/// streaming `traceEvents` so non-critical-path events are never retained in memory.
/// Returns an empty summary on malformed or oversized expanded traces.
pub fn critical_path(file: File) -> CriticalPathSummary {
    let decoder = BufReader::new(
        GzDecoder::new(BufReader::new(file.take(COMPRESSED_LIMIT))).take(EXPANDED_SCAN_LIMIT),
    );
    serde_json::from_reader::<_, TraceFile>(decoder)
        .map(|trace| trace.critical_path)
        .unwrap_or_default()
}

/// Open the saved trace artifact for a one-shot grant, refusing anything past
/// the compressed bound before the handle is issued. Metadata rejects
/// oversized files before any allocation; holding the `File` keeps the read
/// pinned to the validated inode.
pub fn open(data: &Path, workspace: &Path, id: &str) -> io::Result<File> {
    let file = store::artifact(data, workspace, id, "profile.json.gz")?;
    if file.metadata()?.len() > COMPRESSED_LIMIT {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "profile exceeds the 64 MiB limit",
        ));
    }
    Ok(file)
}

/// Read a granted artifact. The bounded read stays as a backstop if the file
/// grew past the limit after `open`.
pub fn read(file: File) -> io::Result<Vec<u8>> {
    trace_bytes(file, COMPRESSED_LIMIT)
}

fn trace_bytes(input: impl Read, limit: u64) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    input.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "profile exceeds the transfer size limit",
        ));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::events::test_support::Fixture;

    fn fixture_with_profile(bytes: &[u8]) -> (Fixture, String) {
        let f = Fixture::new();
        f.complete();
        let dir = f.dir().join("attempt/1");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("profile.json.gz"), bytes).unwrap();
        let id = f.stream.invocation_id.clone();
        (f, id)
    }

    #[test]
    fn open_and_read_return_the_artifact_bytes_unchanged() {
        let expected = [0x1f, 0x8b, 0xff, 0x00];
        let (f, id) = fixture_with_profile(&expected);
        let file = open(&f.data, &f.ws, &id).unwrap();
        assert_eq!(read(file).unwrap(), expected);
    }

    #[test]
    fn open_rejects_an_over_cap_artifact() {
        // Sparse file: the metadata bound trips on length, not allocation.
        let (f, id) = fixture_with_profile(b"gzip");
        let path = f.dir().join("attempt/1/profile.json.gz");
        let file = std::fs::File::create(&path).unwrap();
        file.set_len(COMPRESSED_LIMIT + 1).unwrap();
        assert!(open(&f.data, &f.ws, &id).is_err());
    }

    #[test]
    fn open_fails_closed_without_an_artifact() {
        let f = Fixture::new();
        f.complete();
        let id = f.stream.invocation_id.clone();
        assert_eq!(
            open(&f.data, &f.ws, &id).unwrap_err().kind(),
            io::ErrorKind::NotFound
        );
    }

    #[test]
    fn trace_bytes_stops_one_past_the_bound() {
        // Reads up to `limit` bytes; one byte more fails as InvalidData.
        assert_eq!(trace_bytes(&b"abc"[..], 3).unwrap(), b"abc");
        assert_eq!(
            trace_bytes(&b"abcd"[..], 3).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
    }

    #[test]
    fn critical_path_extracts_top_five() {
        use flate2::Compression;
        use flate2::write::GzEncoder;
        use std::io::Write;

        let json = serde_json::json!({
            "otherData": {},
            "traceEvents": [
                {"cat": "action processing", "name": "ignored", "dur": 99999},
                {"cat": "critical path component", "name": "action 'Slow //pkg:a'", "ts": 10, "dur": 600, "args": {"target": "//pkg:a"}},
                {"cat": "critical path component", "name": "action 'Mid //pkg:b'", "ts": 20, "dur": 400},
                {"cat": "critical path component", "name": "step 3", "ts": 30, "dur": 300},
                {"cat": "critical path component", "name": "step 4", "ts": 40, "dur": 200},
                {"cat": "critical path component", "name": "step 5", "ts": 50, "dur": 100},
                {"cat": "critical path component", "name": "step 6", "ts": 60, "dur": 50}
            ]
        });
        let mut gz = GzEncoder::new(Vec::new(), Compression::fast());
        gz.write_all(json.to_string().as_bytes()).unwrap();
        let bytes = gz.finish().unwrap();

        let (f, id) = fixture_with_profile(&bytes);
        let file = open(&f.data, &f.ws, &id).unwrap();
        let summary = critical_path(file);
        assert_eq!(summary.total_us, 1650.0);
        assert_eq!(summary.steps.len(), 5);
        assert_eq!(summary.steps[0].name, "Slow //pkg:a");
        assert_eq!(summary.steps[0].target.as_deref(), Some("//pkg:a"));
    }

    #[test]
    fn critical_path_returns_empty_on_invalid_gzip() {
        let bad = b"not gzip";
        let (f, id) = fixture_with_profile(bad);
        let file = open(&f.data, &f.ws, &id).unwrap();
        assert_eq!(critical_path(file), CriticalPathSummary::default());
    }
}
