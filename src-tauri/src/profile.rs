//! Bounded reads of the saved Bazel profiling trace for the bundled Perfetto
//! viewer and the critical-path summary.
use std::cmp::Ordering;
use std::fs::File;
use std::io::{self, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

use flate2::{Compression, read::GzDecoder, write::GzEncoder};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::store;

/// Compressed artifact bound.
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
    #[serde(rename = "traceEvents", default)]
    trace_events: Vec<TraceEvent>,
}

/// Extract the top critical-path steps from an open `profile.json.gz` handle
/// and rewind the handle to byte 0 so the viewer can read it in full.
/// Returns an empty summary on malformed or oversized expanded traces.
pub fn critical_path(file: &mut File) -> io::Result<CriticalPathSummary> {
    let decoder = BufReader::new(
        GzDecoder::new(BufReader::new(file.take(COMPRESSED_LIMIT))).take(EXPANDED_SCAN_LIMIT),
    );
    let summary = serde_json::from_reader::<_, TraceFile>(decoder)
        .map(|trace| summarize_critical_path(trace.trace_events))
        .unwrap_or_default();
    file.seek(SeekFrom::Start(0))?;
    Ok(summary)
}

fn summarize_critical_path(events: Vec<TraceEvent>) -> CriticalPathSummary {
    let mut raw: Vec<(CriticalPathStep, f64)> = events
        .into_iter()
        .filter(|ev| ev.cat.as_deref() == Some("critical path component"))
        .filter_map(|ev| {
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
        })
        .collect();
    let total_us = raw.iter().map(|(s, _)| s.duration_us).sum();
    raw.sort_by(|a, b| {
        b.0.duration_us
            .partial_cmp(&a.0.duration_us)
            .unwrap_or(Ordering::Equal)
            .then_with(|| a.1.partial_cmp(&b.1).unwrap_or(Ordering::Equal))
    });
    raw.truncate(CRITICAL_PATH_LIMIT);
    CriticalPathSummary {
        total_us,
        steps: raw.into_iter().map(|(s, _)| s).collect(),
    }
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

/// Prepare a granted artifact for Perfetto without modifying the saved file.
pub fn read_for_perfetto(file: File) -> io::Result<Vec<u8>> {
    let bytes = trace_bytes(file, COMPRESSED_LIMIT)?;
    Ok(rebase_for_perfetto(&bytes)?.unwrap_or(bytes))
}

fn rebase_for_perfetto(bytes: &[u8]) -> io::Result<Option<Vec<u8>>> {
    let mut decoder = BufReader::new(GzDecoder::new(bytes).take(EXPANDED_SCAN_LIMIT + 1));
    let Ok(mut trace) = serde_json::from_reader::<_, Value>(&mut decoder) else {
        return Ok(None);
    };
    if decoder.get_ref().limit() == 0 {
        return Ok(None);
    }
    let Some(events) = trace.get_mut("traceEvents").and_then(Value::as_array_mut) else {
        return Ok(None);
    };
    // Perfetto drops events before zero. Move the entire timeline so gaps and
    // durations stay the same, including the gap between startup and later work.
    let min_ts = events
        .iter()
        .filter_map(|event| event.get("ts").and_then(Value::as_f64))
        .fold(0.0, f64::min);
    if min_ts >= 0.0 {
        return Ok(None);
    }
    for event in events {
        if let Some(ts) = event.get_mut("ts")
            && let Some(time) = ts.as_f64()
        {
            *ts = Value::from(time - min_ts);
        }
    }

    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    serde_json::to_writer(&mut encoder, &trace)?;
    let rebased = encoder.finish()?;
    Ok((rebased.len() as u64 <= COMPRESSED_LIMIT).then_some(rebased))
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
        assert_eq!(read_for_perfetto(file).unwrap(), expected);
    }

    #[test]
    fn read_for_perfetto_rebases_launch_blaze_and_leaves_saved_trace_unchanged() {
        let original = include_bytes!("../tests/fixtures/invocation/ok/profile.json.gz");
        let (f, id) = fixture_with_profile(original);
        let file = open(&f.data, &f.ws, &id).unwrap();
        let bytes = read_for_perfetto(file).unwrap();
        let trace: Value = serde_json::from_reader(GzDecoder::new(&bytes[..])).unwrap();
        let saved = open(&f.data, &f.ws, &id).unwrap();
        assert_eq!(trace_bytes(saved, COMPRESSED_LIMIT).unwrap(), original);

        let original: Value = serde_json::from_reader(GzDecoder::new(&original[..])).unwrap();
        assert_eq!(trace["otherData"], original["otherData"]);
        let events = trace["traceEvents"].as_array().unwrap();
        let original_events = original["traceEvents"].as_array().unwrap();
        assert_eq!(events.len(), original_events.len());
        let launch = events
            .iter()
            .find(|event| event["name"] == "Launch Blaze")
            .unwrap();
        assert_eq!(launch["ts"].as_f64(), Some(0.0));
        assert_eq!(launch["dur"], 26_000);
        for (event, original) in events.iter().zip(original_events) {
            assert_eq!(*event, expected_bazel_event(original.clone()));
        }
    }

    fn expected_bazel_event(mut event: Value) -> Value {
        if let Some(ts) = event.get("ts").and_then(Value::as_f64) {
            event["ts"] = Value::from(ts + 26_000.0);
        }
        event
    }

    #[test]
    fn read_for_perfetto_leaves_empty_trace_unchanged() {
        use std::io::Write;

        let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
        encoder.write_all(br#"{ "traceEvents": [] }"#).unwrap();
        let original = encoder.finish().unwrap();
        let (f, id) = fixture_with_profile(&original);
        let file = open(&f.data, &f.ws, &id).unwrap();
        assert_eq!(read_for_perfetto(file).unwrap(), original);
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
    fn critical_path_extracts_top_five_and_rewinds_file() {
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
        let mut file = open(&f.data, &f.ws, &id).unwrap();
        let summary = critical_path(&mut file).unwrap();
        assert_eq!(summary.total_us, 1650.0);
        assert_eq!(summary.steps.len(), 5);
        assert_eq!(summary.steps[0].name, "Slow //pkg:a");
        assert_eq!(summary.steps[0].target.as_deref(), Some("//pkg:a"));
        assert_eq!(read_for_perfetto(file).unwrap(), bytes);
    }

    #[test]
    fn critical_path_returns_empty_on_invalid_gzip_and_rewinds() {
        let bad = b"not gzip";
        let (f, id) = fixture_with_profile(bad);
        let mut file = open(&f.data, &f.ws, &id).unwrap();
        assert_eq!(
            critical_path(&mut file).unwrap(),
            CriticalPathSummary::default()
        );
        assert_eq!(read_for_perfetto(file).unwrap(), bad);
    }
}
