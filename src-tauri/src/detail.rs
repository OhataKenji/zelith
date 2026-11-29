//! Read-side views of a saved invocation: the record plus each observation it
//! left behind (log, build results). Every observation is wrapped
//! in [`Section`] so a missing or unreadable artifact never hides the record
//! or another observation.
//!
//! The BES receiver writes these artifacts; this module only reads.

use crate::bep::{self, Bep};
use crate::store::{self, InvocationRecord};
use serde::Serialize;
use std::fs::File;
use std::io::{self, Read};
use std::path::Path;

#[derive(Debug, Serialize)]
pub struct InvocationDetail {
    pub record: InvocationRecord,
    pub log: Section<String>,
    pub bep: Section<Bep>,
}

/// Observation availability is independent of the process exit code.
/// Only complete and partial observations carry data.
#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum Section<T> {
    Ok { data: T },
    Incomplete { data: T, note: String },
    Missing,
    Pending,
    ParseError { note: String },
    ReadError { note: String },
}

/// Read the record and available observations from an invocation dir. A
/// missing or unreadable observation never hides the record or another
/// observation.
#[tracing::instrument(target = "zelith::operations", name = "invocation.detail", skip_all)]
pub fn invocation_detail(data: &Path, workspace: &Path, id: &str) -> io::Result<InvocationDetail> {
    let record = store::read_record(data, workspace, id)?;
    let (log, bep) = match store::event_artifact(data, workspace, id).map_err(io::Error::from) {
        Err(error) => {
            if error.kind() == io::ErrorKind::NotFound {
                (Section::Missing, Section::Missing)
            } else {
                event_failure(bep::EventFailure::Read, error.to_string())
            }
        }
        Ok((file, complete)) => event_sections(file, complete)?,
    };
    Ok(InvocationDetail { record, log, bep })
}

/// Log and build-result views of the open event artifact. A stream that fails
/// before its first usable event fails both sections alike; afterwards each
/// reports its own completeness.
fn event_sections(file: File, complete: bool) -> io::Result<(Section<String>, Section<Bep>)> {
    let length = file.metadata()?.len();
    // Started can be visible in history before the writer flushes its first events.
    if length == 0 && !complete {
        return Ok((Section::Pending, Section::Pending));
    }
    let parsed = bep::parse_zstd(file, length);
    if let Some(failure) = parsed.failure
        && parsed.events == 0
    {
        let note = "BEP contains an invalid or incomplete event".to_string();
        return Ok(event_failure(failure, note));
    }
    let log_incomplete = parsed.failure.is_some() || !complete;
    let bep_incomplete = parsed.bep.truncated || !complete;
    Ok((
        observation(
            parsed.log,
            log_incomplete,
            if parsed.failure.is_some() {
                "BEP ended with an invalid or incomplete event"
            } else {
                "Build event stream is incomplete"
            },
        ),
        observation(
            parsed.bep,
            bep_incomplete,
            "BEP is incomplete or reached its display limit",
        ),
    ))
}

/// Both sections report the same failure when the event stream is unusable as
/// a whole.
fn event_failure(failure: bep::EventFailure, note: String) -> (Section<String>, Section<Bep>) {
    if failure == bep::EventFailure::Read {
        (
            Section::ReadError { note: note.clone() },
            Section::ReadError { note },
        )
    } else {
        (
            Section::ParseError { note: note.clone() },
            Section::ParseError { note },
        )
    }
}

/// A parsed observation keeps its data either way; the status only records
/// whether the stream and the display limit let it finish.
fn observation<T>(data: T, incomplete: bool, note: &str) -> Section<T> {
    if incomplete {
        Section::Incomplete {
            data,
            note: note.into(),
        }
    } else {
        Section::Ok { data }
    }
}

/// Read the zstd-compressed `test.log` saved for one test target.
#[tracing::instrument(target = "zelith::operations", name = "invocation.test_log", skip_all)]
pub fn invocation_test_log(
    data: &Path,
    workspace: &Path,
    id: &str,
    label: &str,
) -> io::Result<Section<String>> {
    store::read_record(data, workspace, id)?;
    let file = match store::test_log(data, workspace, id, label) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Section::Missing),
        Err(error) => {
            return Ok(Section::ReadError {
                note: error.to_string(),
            });
        }
        Ok(file) => file,
    };
    let mut decoder = match zstd::stream::read::Decoder::new(file) {
        Ok(decoder) => decoder,
        Err(error) => {
            return Ok(Section::ParseError {
                note: error.to_string(),
            });
        }
    };
    let mut original_size = [0; size_of::<u64>()];
    let mut bytes = Vec::new();
    if let Err(error) = decoder.read_exact(&mut original_size).and_then(|()| {
        decoder
            .take(store::events::TEST_LOG_LIMIT as u64 + 1)
            .read_to_end(&mut bytes)
    }) {
        return Ok(Section::ParseError {
            note: error.to_string(),
        });
    }
    if bytes.len() > store::events::TEST_LOG_LIMIT {
        return Ok(Section::ParseError {
            note: "saved test log exceeds size limit".to_string(),
        });
    }
    let data = String::from_utf8_lossy(&bytes).into_owned();
    let original_size = u64::from_le_bytes(original_size);
    if original_size == 0 {
        return Ok(Section::Ok { data });
    }
    let original_size = format_test_log_size(original_size);
    let note = if data.is_empty() {
        format!("Test log truncated: no complete lines fit (original size: {original_size}).")
    } else {
        format!(
            "Test log truncated: showing last {} of {original_size}.",
            format_test_log_size(data.len() as u64)
        )
    };
    Ok(Section::Incomplete { data, note })
}

fn format_test_log_size(bytes: u64) -> String {
    const MIB: u64 = 1024 * 1024;
    if bytes >= MIB {
        return format!("{:.1} MiB", bytes as f64 / MIB as f64);
    }
    if bytes == 1 {
        return "1 byte".into();
    }
    let digits = bytes.to_string();
    let mut grouped = String::new();
    for (index, digit) in digits.char_indices() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            grouped.push(',');
        }
        grouped.push(digit);
    }
    grouped.push_str(" bytes");
    grouped
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::bep as wire;
    use crate::store::events::test_support::Fixture;
    use std::fs;
    #[test]
    fn complete_event_shares_log_and_build_result_sections() {
        let f = Fixture::new();
        f.complete();
        let id = &f.stream.invocation_id;
        let detail = invocation_detail(&f.data, &f.ws, id).unwrap();
        assert_eq!(detail.record.exit_code, Some(0));
        assert!(matches!(detail.log, Section::Ok { .. }));
        assert!(matches!(detail.bep, Section::Ok { .. }));
    }

    #[test]
    fn unsafe_zstd_artifact_reports_read_error() {
        use std::os::unix::fs::symlink;

        let f = Fixture::new();
        f.complete();
        let path = f.dir().join("attempt/1/bep.binpb.zst");
        fs::remove_file(&path).unwrap();
        symlink(f.data.join("zelith.db"), path).unwrap();
        let detail = invocation_detail(&f.data, &f.ws, &f.stream.invocation_id).unwrap();
        assert!(matches!(detail.log, Section::ReadError { .. }));
        assert!(matches!(detail.bep, Section::ReadError { .. }));
    }

    #[test]
    fn buffered_events_are_pending_until_the_receipt_is_flushed() {
        let f = Fixture::new();
        let mut receipt = store::events::Receipt::begin(&f.data, &f.stream).unwrap();
        receipt.append(&f.ordered(1, f.started())).unwrap();
        let detail = invocation_detail(&f.data, &f.ws, &f.stream.invocation_id).unwrap();
        assert!(matches!(
            (detail.log, detail.bep),
            (Section::Pending, Section::Pending)
        ));
        receipt.partial().unwrap();
        let detail = invocation_detail(&f.data, &f.ws, &f.stream.invocation_id).unwrap();
        assert!(matches!(
            (detail.log, detail.bep),
            (Section::Incomplete { .. }, Section::Incomplete { .. })
        ));
        assert_eq!(detail.record.exit_code, None);
    }
    #[test]
    fn missing_event_artifact_still_yields_the_record() {
        let f = Fixture::new();
        f.complete();
        let id = &f.stream.invocation_id;
        let record = invocation_detail(&f.data, &f.ws, id).unwrap().record;
        fs::remove_file(f.dir().join("attempt/1/bep.binpb.zst")).unwrap();
        let missing = invocation_detail(&f.data, &f.ws, id).unwrap();
        assert_eq!(missing.record, record);
        assert!(matches!(missing.log, Section::Missing));
        assert!(matches!(missing.bep, Section::Missing));
    }
    #[test]
    fn malformed_event_artifact_marks_both_sections_parse_error() {
        let f = Fixture::new();
        f.complete();
        let id = &f.stream.invocation_id;
        fs::write(
            f.dir().join("attempt/1/bep.binpb.zst"),
            zstd::stream::encode_all(&b"\xff"[..], 0).unwrap(),
        )
        .unwrap();
        let detail = invocation_detail(&f.data, &f.ws, id).unwrap();
        assert_eq!(detail.record.exit_code, Some(0));
        assert!(matches!(detail.log, Section::ParseError { .. }));
        assert!(matches!(detail.bep, Section::ParseError { .. }));
    }

    #[test]
    fn malformed_zstd_is_a_parse_error() {
        let f = Fixture::new();
        f.complete();
        fs::write(f.dir().join("attempt/1/bep.binpb.zst"), b"invalid zstd").unwrap();
        let detail = invocation_detail(&f.data, &f.ws, &f.stream.invocation_id).unwrap();
        assert!(matches!(detail.log, Section::ParseError { .. }));
        assert!(matches!(detail.bep, Section::ParseError { .. }));
    }
    #[test]
    fn unknown_workspace_fails_detail() {
        let f = Fixture::new();
        f.complete();
        let id = &f.stream.invocation_id;
        let other = f.root.join("other");
        fs::create_dir(&other).unwrap();
        assert!(invocation_detail(&f.data, &other, id).is_err());
        assert!(invocation_test_log(&f.data, &other, id, "//pkg:t").is_err());
    }

    #[test]
    fn invocation_test_log_reads_per_test_zstd_and_reports_missing() {
        let f = Fixture::new();
        f.complete();
        let id = &f.stream.invocation_id;
        let logs_dir = f.dir().join("attempt/1/test_logs");
        fs::create_dir_all(&logs_dir).unwrap();
        fs::write(
            logs_dir.join(store::test_log_name("//pkg:fail_test")),
            zstd::stream::encode_all(
                0u64.to_le_bytes()
                    .as_slice()
                    .chain(b"FAIL: boom\n".as_slice()),
                0,
            )
            .unwrap(),
        )
        .unwrap();

        assert!(matches!(
            invocation_test_log(&f.data, &f.ws, id, "//pkg:fail_test").unwrap(),
            Section::Ok { ref data } if data == "FAIL: boom\n"
        ));
        assert!(matches!(
            invocation_test_log(&f.data, &f.ws, id, "//pkg:missing").unwrap(),
            Section::Missing
        ));
    }

    #[test]
    fn invocation_test_log_reports_truncation_and_returns_the_tail() {
        let f = Fixture::new();
        let label = "//pkg:fail_test";
        let source = f.root.join("test.log");
        let mut contents =
            vec![b'x'; store::events::TEST_LOG_LIMIT + store::events::TEST_LOG_LIMIT / 32];
        contents.extend_from_slice(b"\nFAIL: boom\n");
        fs::write(&source, &contents).unwrap();
        let mut receipt = store::events::Receipt::begin(&f.data, &f.stream).unwrap();
        receipt.append(&f.ordered(1, f.started())).unwrap();
        let summary = wire::BuildEvent {
            id: Some(wire::BuildEventId {
                id: Some(wire::build_event_id::Id::TestSummary(
                    wire::build_event_id::TestSummaryId {
                        label: label.into(),
                        ..Default::default()
                    },
                )),
            }),
            payload: Some(wire::build_event::Payload::TestSummary(wire::TestSummary {
                overall_status: wire::TestStatus::Failed as i32,
                failed: vec![wire::File {
                    file: Some(wire::file::File::Uri(
                        url::Url::from_file_path(&source).unwrap().to_string(),
                    )),
                    ..Default::default()
                }],
                ..Default::default()
            })),
            ..Default::default()
        };
        receipt.append(&f.ordered(2, summary)).unwrap();
        receipt.append(&f.ordered(3, f.finished())).unwrap();
        receipt.finish().unwrap();
        fs::remove_file(&source).unwrap();

        let id = &f.stream.invocation_id;
        assert!(matches!(
            invocation_test_log(&f.data, &f.ws, id, label).unwrap(),
            Section::Incomplete { data, note }
                if data == "FAIL: boom\n"
                    && note == "Test log truncated: showing last 11 bytes of 16.5 MiB."
        ));
    }

    #[test]
    fn test_log_sizes_use_mib_or_grouped_bytes() {
        assert_eq!(format_test_log_size(0), "0 bytes");
        assert_eq!(format_test_log_size(1), "1 byte");
        assert_eq!(format_test_log_size(1_024), "1,024 bytes");
        assert_eq!(format_test_log_size(1_048_575), "1,048,575 bytes");
        assert_eq!(format_test_log_size(1_048_576), "1.0 MiB");
        assert_eq!(format_test_log_size(16_777_216), "16.0 MiB");
        assert_eq!(format_test_log_size(17_300_000), "16.5 MiB");
    }
}
