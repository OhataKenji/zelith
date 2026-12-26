//! Read-side views of a saved invocation: the record plus each observation it
//! left behind (log, build results). Every observation is wrapped
//! in [`Section`] so a missing or unreadable artifact never hides the record
//! or another observation.
//!
//! The BES receiver writes these artifacts; this module only reads.

use crate::bep::{self, Bep};
use crate::store::analytics::Scope;
use crate::store::{self, InvocationRecord, TestKey};
use serde::Serialize;
use std::io::{self, Read};
use std::path::Path;

#[derive(Debug, Serialize)]
pub struct InvocationDetail {
    pub record: InvocationRecord,
    pub log: Section<String>,
    pub bep: Section<Bep>,
}

#[derive(Serialize)]
pub struct ComparisonInvocation {
    record: InvocationRecord,
    bep: Section<Bep>,
}

impl InvocationDetail {
    pub fn into_comparison(self) -> ComparisonInvocation {
        ComparisonInvocation {
            record: self.record,
            bep: self.bep,
        }
    }
}

/// Observation availability is independent of the process exit code.
/// Only complete and partial observations carry data.
#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum Section<T> {
    Ok { data: T },
    Incomplete { data: T, note: String },
    Truncated { data: T, note: String },
    Missing,
    Pending,
    ParseError { note: String },
    ReadError { note: String },
}

/// Read the record and available observations from an invocation dir. A
/// missing or unreadable observation never hides the record or another
/// observation.
#[tracing::instrument(target = "zelith::operations", name = "invocation.detail", skip_all)]
pub fn invocation_detail(
    data: &Path,
    workspace: &Path,
    scope: &Scope,
    id: &str,
) -> io::Result<InvocationDetail> {
    Ok(record_detail(store::read_invocation(
        data, workspace, scope, id,
    )?))
}

pub(crate) fn record_detail(saved: store::SavedInvocation) -> InvocationDetail {
    let store::SavedInvocation { record, events } = saved;
    let (log, bep) = match events {
        Err(error) => {
            if error.kind() == io::ErrorKind::NotFound {
                (Section::Missing, Section::Missing)
            } else {
                event_failure(bep::EventFailure::Read, error.to_string())
            }
        }
        Ok((file, complete)) => event_sections(&file, complete, file.metadata().map(|m| m.len())),
    };
    InvocationDetail { record, log, bep }
}

/// Log and build-result views of the open event artifact. A stream that fails
/// before its first usable event fails both sections alike; afterwards each
/// reports its own completeness.
fn event_sections(
    file: impl Read,
    complete: bool,
    length: io::Result<u64>,
) -> (Section<String>, Section<Bep>) {
    let length = match length {
        Ok(length) => length,
        Err(error) => return event_failure(bep::EventFailure::Read, error.to_string()),
    };
    // Started can be visible in history before the writer flushes its first events.
    if length == 0 && !complete {
        return (Section::Pending, Section::Pending);
    }
    let parsed = bep::parse_zstd(file, length);
    if let Some(failure) = parsed.failure
        && parsed.events == 0
    {
        let note = "BEP contains an invalid or incomplete event".to_string();
        return event_failure(failure, note);
    }
    let log_incomplete = parsed.failure.is_some() || !complete;
    let bep_incomplete = parsed.bep.truncated || !complete;
    (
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
    )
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
    scope: &Scope,
    id: &str,
    key: TestKey<'_>,
) -> io::Result<Section<String>> {
    store::scoped_record(data, workspace, scope, id)?;
    let (file, truncated) = match store::test_log(data, workspace, scope, id, key) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Section::Missing),
        Err(error) => {
            return Ok(Section::ReadError {
                note: error.to_string(),
            });
        }
        Ok(entry) => entry,
    };
    let mut decoder = match zstd::stream::read::Decoder::new(file) {
        Ok(decoder) => decoder.take(store::events::TEST_LOG_LIMIT as u64 + 1),
        Err(error) => {
            return Ok(Section::ParseError {
                note: error.to_string(),
            });
        }
    };
    let mut bytes = Vec::new();
    if let Err(error) = decoder.read_to_end(&mut bytes) {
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
    Ok(if truncated {
        Section::Truncated {
            data,
            note: "Showing the tail — the full log did not fit in storage.".into(),
        }
    } else {
        Section::Ok { data }
    })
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
        let detail = invocation_detail(&f.data, &f.ws, &Scope::Repository, id).unwrap();
        assert_eq!(detail.record.exit_code, Some(0));
        assert!(matches!(detail.log, Section::Ok { .. }));
        assert!(matches!(detail.bep, Section::Ok { .. }));
    }

    #[test]
    fn comparison_serializes_only_record_and_bep() {
        let f = Fixture::new();
        f.complete();
        let detail =
            invocation_detail(&f.data, &f.ws, &Scope::Repository, &f.stream.invocation_id).unwrap();
        let mut expected = serde_json::to_value(&detail).unwrap();
        expected.as_object_mut().unwrap().remove("log");
        assert_eq!(
            serde_json::to_value(detail.into_comparison()).unwrap(),
            expected
        );
    }

    #[test]
    fn missing_snapshot_length_fails_both_sections() {
        let sections = event_sections(
            io::empty(),
            true,
            Err(io::Error::other("metadata unavailable")),
        );
        assert!(matches!(
            sections,
            (Section::ReadError { .. }, Section::ReadError { .. })
        ));
    }

    #[test]
    fn unsafe_zstd_artifact_reports_read_error() {
        use std::os::unix::fs::symlink;

        let f = Fixture::new();
        f.complete();
        let path = f.dir().join("attempt/1/bep.binpb.zst");
        fs::remove_file(&path).unwrap();
        symlink(f.data.join("zelith.db"), path).unwrap();
        let detail =
            invocation_detail(&f.data, &f.ws, &Scope::Repository, &f.stream.invocation_id).unwrap();
        assert!(matches!(detail.log, Section::ReadError { .. }));
        assert!(matches!(detail.bep, Section::ReadError { .. }));
    }

    #[test]
    fn buffered_events_are_pending_until_the_receipt_is_flushed() {
        let f = Fixture::new();
        let mut receipt = store::events::Receipt::begin(&f.data, &f.stream).unwrap();
        receipt.append(&f.ordered(1, f.started())).unwrap();
        let detail =
            invocation_detail(&f.data, &f.ws, &Scope::Repository, &f.stream.invocation_id).unwrap();
        assert!(matches!(
            (detail.log, detail.bep),
            (Section::Pending, Section::Pending)
        ));
        receipt.partial().unwrap();
        let detail =
            invocation_detail(&f.data, &f.ws, &Scope::Repository, &f.stream.invocation_id).unwrap();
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
        let record = invocation_detail(&f.data, &f.ws, &Scope::Repository, id)
            .unwrap()
            .record;
        fs::remove_file(f.dir().join("attempt/1/bep.binpb.zst")).unwrap();
        let missing = invocation_detail(&f.data, &f.ws, &Scope::Repository, id).unwrap();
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
        let detail = invocation_detail(&f.data, &f.ws, &Scope::Repository, id).unwrap();
        assert_eq!(detail.record.exit_code, Some(0));
        assert!(matches!(detail.log, Section::ParseError { .. }));
        assert!(matches!(detail.bep, Section::ParseError { .. }));
    }

    #[test]
    fn malformed_zstd_is_a_parse_error() {
        let f = Fixture::new();
        f.complete();
        fs::write(f.dir().join("attempt/1/bep.binpb.zst"), b"invalid zstd").unwrap();
        let detail =
            invocation_detail(&f.data, &f.ws, &Scope::Repository, &f.stream.invocation_id).unwrap();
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
        assert!(invocation_detail(&f.data, &other, &Scope::Repository, id).is_err());
        assert!(
            invocation_test_log(
                &f.data,
                &other,
                &Scope::Repository,
                id,
                TestKey {
                    label: "//pkg:t",
                    configuration: None
                }
            )
            .is_err()
        );
    }

    fn failed_test(key: TestKey<'_>, source: &Path) -> wire::BuildEvent {
        wire::BuildEvent {
            id: Some(wire::BuildEventId {
                id: Some(wire::build_event_id::Id::TestSummary(
                    wire::build_event_id::TestSummaryId {
                        label: key.label.into(),
                        configuration: key
                            .configuration
                            .map(|id| wire::build_event_id::ConfigurationId { id: id.into() }),
                    },
                )),
            }),
            payload: Some(wire::build_event::Payload::TestSummary(wire::TestSummary {
                overall_status: wire::TestStatus::Failed as i32,
                failed: vec![wire::File {
                    file: Some(wire::file::File::Uri(
                        url::Url::from_file_path(source).unwrap().to_string(),
                    )),
                    ..Default::default()
                }],
                ..Default::default()
            })),
            ..Default::default()
        }
    }

    #[test]
    fn same_label_keeps_the_first_failure_log_for_each_configuration() {
        let f = Fixture::new();
        let mut receipt = store::events::Receipt::begin(&f.data, &f.stream).unwrap();
        receipt.append(&f.ordered(1, f.started())).unwrap();
        let source = f.root.join("test.log");
        let key = |configuration| TestKey {
            label: "//pkg:t",
            configuration,
        };
        let a = key(Some("../a/構成"));
        let b = key(Some("none"));
        fs::write(&source, "A").unwrap();
        receipt
            .append(&f.ordered(2, failed_test(a, &source)))
            .unwrap();
        fs::write(&source, "B").unwrap();
        receipt
            .append(&f.ordered(3, failed_test(b, &source)))
            .unwrap();
        receipt
            .append(&f.ordered(4, failed_test(a, &source)))
            .unwrap();
        receipt.append(&f.ordered(5, f.finished())).unwrap();
        receipt.finish().unwrap();
        fs::remove_file(source).unwrap();

        let id = &f.stream.invocation_id;
        let Section::Ok { data } = invocation_detail(&f.data, &f.ws, &Scope::Repository, id)
            .unwrap()
            .bep
        else {
            panic!("expected complete BEP")
        };
        assert_eq!(
            data.tests
                .iter()
                .map(|test| test.configuration.as_deref())
                .collect::<Vec<_>>(),
            [a.configuration, b.configuration, a.configuration]
        );
        let text = |test| match invocation_test_log(&f.data, &f.ws, &Scope::Repository, id, test)
            .unwrap()
        {
            Section::Ok { data } => Some(data),
            Section::Missing => None,
            other => panic!("unexpected test log: {other:?}"),
        };
        assert_eq!(text(a).as_deref(), Some("A"));
        assert_eq!(text(b).as_deref(), Some("B"));
        assert_eq!(text(key(None)), None);
        assert_eq!(text(key(Some("unknown"))), None);
    }

    #[test]
    fn invocation_test_log_reports_truncation_and_returns_the_tail() {
        let f = Fixture::new();
        let key = TestKey {
            label: "//pkg:fail_test",
            configuration: None,
        };
        let source = f.root.join("test.log");
        let mut contents =
            vec![b'x'; store::events::TEST_LOG_LIMIT + store::events::TEST_LOG_LIMIT / 32];
        contents.extend_from_slice(b"\nFAIL: boom\n");
        fs::write(&source, &contents).unwrap();
        let mut receipt = store::events::Receipt::begin(&f.data, &f.stream).unwrap();
        receipt.append(&f.ordered(1, f.started())).unwrap();
        let summary = failed_test(key, &source);
        receipt.append(&f.ordered(2, summary)).unwrap();
        receipt.append(&f.ordered(3, f.finished())).unwrap();
        receipt.finish().unwrap();
        fs::remove_file(&source).unwrap();

        let id = &f.stream.invocation_id;
        assert!(matches!(
            invocation_test_log(&f.data, &f.ws, &Scope::Repository, id, key).unwrap(),
            Section::Truncated { data, note }
                if data == "FAIL: boom\n"
                    && note == "Showing the tail — the full log did not fit in storage."
        ));
    }
}
