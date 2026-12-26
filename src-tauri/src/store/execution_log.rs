//! Optional Bazel compact logs. The BEP can select our fixed source, never a path to open.
use super::securefs::Dir;
use crate::protocol::bep::{BuildEvent, build_event::Payload, file::File::Uri};
use prost::Message;
use std::io::{self, Read, Seek};
use std::path::{Path, PathBuf};
use url::Url;

const DIRECTORY: &str = "execution-logs";
const SOURCE: &str = "current.binpb.zst";
pub(super) const NAME: &str = "execution_log.binpb.zst";
const TEMP: &str = "execution_log.binpb.zst.tmp";
const COPY_LIMIT: u64 = 64 * 1024 * 1024;
const HEADER_LIMIT: u64 = 64 * 1024;

pub(crate) fn prepare(data: &Path) -> io::Result<PathBuf> {
    Dir::root(data)?.child(DIRECTORY, true)?;
    Ok(data.join(DIRECTORY).join(SOURCE))
}

#[derive(Default)]
pub(super) enum Selection {
    #[default]
    Absent,
    Selected,
    Rejected,
}

/// Strip even inline data and conflicting references from partial recordings.
pub(super) fn extract(selection: &mut Selection, event: &mut BuildEvent, data: &Path) {
    let Some(Payload::BuildToolLogs(logs)) = &mut event.payload else {
        return;
    };
    logs.log.retain(|log| {
        if log.name != NAME {
            return true;
        }
        let path = match &log.file {
            Some(Uri(uri)) => Url::parse(uri)
                .ok()
                .filter(|u| u.scheme() == "file")
                .and_then(|u| u.to_file_path().ok()),
            _ => None,
        };
        *selection = if !matches!(selection, Selection::Rejected)
            && path == Some(data.join(DIRECTORY).join(SOURCE))
        {
            Selection::Selected
        } else {
            Selection::Rejected
        };
        false
    });
}

#[tracing::instrument(
    target = "zelith::operations",
    name = "bes.save.execution_log",
    skip_all
)]
pub(super) fn save(data: &Path, dir: &Dir, id: &str) -> io::Result<()> {
    let mut source = Dir::existing_root(data)?
        .child(DIRECTORY, false)?
        .artifact(SOURCE)?;
    let before = source.metadata()?;
    if before.len() > COPY_LIMIT {
        return Err(io::ErrorKind::FileTooLarge.into());
    }
    let mut copy = dir.file(TEMP, true)?;
    let write = || -> io::Result<()> {
        let size = io::copy(&mut source.by_ref().take(COPY_LIMIT + 1), &mut copy)?;
        let after = source.metadata()?;
        if size != before.len() || size != after.len() || before.modified()? != after.modified()? {
            return Err(io::ErrorKind::InvalidData.into());
        }
        copy.rewind()?;
        check_header(copy, id)?;
        dir.rename(TEMP, NAME)
    };
    let result = write();
    if result.is_err() {
        let _ = dir.remove(TEMP);
    }
    result
}

// Only the first message is needed at receipt time. Bazel spawn.proto:
// ExecLogEntry.invocation (2) -> Invocation.id (4).
#[derive(Message)]
struct Entry {
    #[prost(message, optional, tag = "2")]
    invocation: Option<Invocation>,
}

#[derive(Message)]
struct Invocation {
    #[prost(string, tag = "4")]
    id: String,
}

fn check_header(input: impl Read, id: &str) -> io::Result<()> {
    let mut decoder = zstd::Decoder::new(input)?;
    decoder.window_log_max(crate::bep::MAX_WINDOW_LOG)?;
    let mut first = [0];
    decoder.read_exact(&mut first)?;
    let len = crate::bep::frame_length(&mut decoder, first[0])
        .filter(|&n| n <= HEADER_LIMIT)
        .ok_or(io::ErrorKind::InvalidData)?;
    let mut bytes = vec![0; len as usize];
    decoder.read_exact(&mut bytes)?;
    let entry = Entry::decode(bytes.as_slice())?;
    if !entry.invocation.is_some_and(|inv| inv.id == id) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::bep;
    use crate::store::{
        artifact,
        events::{Receipt, test_support::Fixture},
    };
    use std::fs;
    use std::os::unix::fs::{MetadataExt, symlink};

    fn compact(id: &str) -> Vec<u8> {
        let entry = Entry {
            invocation: Some(Invocation { id: id.into() }),
        };
        zstd::encode_all(entry.encode_length_delimited_to_vec().as_slice(), 0).unwrap()
    }

    fn receipt(f: &Fixture, files: Vec<bep::file::File>) -> Receipt {
        let mut r = Receipt::begin(&f.data, &f.stream).unwrap();
        r.append(&f.ordered(1, f.started())).unwrap();
        let logs = bep::BuildToolLogs {
            log: files
                .into_iter()
                .map(|file| bep::File {
                    name: NAME.into(),
                    file: Some(file),
                    ..Default::default()
                })
                .collect(),
        };
        r.append(&f.ordered(
            2,
            BuildEvent {
                payload: Some(Payload::BuildToolLogs(logs)),
                last_message: true,
                ..Default::default()
            },
        ))
        .unwrap();
        r
    }

    fn local(path: &Path) -> bep::file::File {
        Uri(Url::from_file_path(path).unwrap().into())
    }

    #[test]
    fn saves_only_the_complete_attempt_and_replay_cannot_replace_it() {
        let f = Fixture::new();
        let source = prepare(&f.data).unwrap();
        let original = compact(&f.stream.invocation_id);
        fs::write(&source, &original).unwrap();
        let open = || artifact(&f.data, &f.ws, &f.stream.invocation_id, NAME);
        let start = || receipt(&f, vec![local(&source)]);
        start().partial().unwrap();
        assert!(!f.dir().join("attempt/1").join(NAME).exists());
        let r = start();
        assert!(open().is_err());
        r.finish().unwrap();
        fs::remove_file(&source).unwrap();
        start().finish().unwrap();
        let dir = f.dir().join("attempt/2");
        assert!(dir.join("bep.binpb.zst").exists());
        assert_eq!(fs::read(dir.join(NAME)).unwrap(), original);
        assert_eq!(open().unwrap().metadata().unwrap().mode() & 0o777, 0o600);
        assert!(artifact(&f.data, &f.root, &f.stream.invocation_id, NAME).is_err());
        fs::remove_file(dir.join(NAME)).unwrap();
        assert!(open().is_err());
    }

    #[test]
    fn rejected_references_are_stripped_even_on_partial_receive() {
        let f = Fixture::new();
        let source = prepare(&f.data).unwrap();
        fs::write(&source, compact(&f.stream.invocation_id)).unwrap();
        let files = vec![
            local(&source),
            bep::file::File::Contents(b"inline-secret".to_vec()),
            Uri("bytestream://example/other".into()),
        ];
        receipt(&f, files.clone()).partial().unwrap();
        let events = artifact(&f.data, &f.ws, &f.stream.invocation_id, "bep.binpb.zst").unwrap();
        let bytes = zstd::decode_all(events).unwrap();
        let mut frames = bytes.as_slice();
        BuildEvent::decode_length_delimited(&mut frames).unwrap();
        let event = BuildEvent::decode_length_delimited(&mut frames).unwrap();
        assert!(matches!(event.payload, Some(Payload::BuildToolLogs(logs)) if logs.log.is_empty()));
        receipt(&f, files).finish().unwrap();
        assert!(!f.dir().join("attempt/2").join(NAME).exists());
    }

    #[test]
    fn missing_or_invalid_log_never_blocks_the_receipt() {
        for case in [
            "disabled",
            "missing",
            "wrong-id",
            "missing-id",
            "oversize-header",
            "truncated",
            "oversize",
            "symlink",
            "another-path",
            "conflict",
        ] {
            assert_rejected(case);
        }
    }

    fn assert_rejected(case: &str) {
        let f = Fixture::new();
        let source = prepare(&f.data).unwrap();
        let other = f.root.join(SOURCE);
        fs::write(&other, compact(&f.stream.invocation_id)).unwrap();
        let mut files = vec![local(&source)];
        match case {
            "disabled" => {
                fs::copy(&other, &source).unwrap();
                files.clear();
            }
            "missing" => (),
            "wrong-id" => fs::write(&source, compact("other")).unwrap(),
            "missing-id" => fs::write(&source, compact("")).unwrap(),
            "oversize-header" => {
                let mut frame = Vec::new();
                prost::encode_length_delimiter(HEADER_LIMIT as usize + 1, &mut frame).unwrap();
                fs::write(&source, zstd::encode_all(frame.as_slice(), 0).unwrap()).unwrap();
            }
            "truncated" => fs::write(&source, b"bad").unwrap(),
            "oversize" => fs::File::create(&source)
                .unwrap()
                .set_len(COPY_LIMIT + 1)
                .unwrap(),
            "symlink" => symlink(&other, &source).unwrap(),
            "another-path" => files = vec![local(&other)],
            "conflict" => {
                fs::copy(&other, &source).unwrap();
                files.push(local(&other));
            }
            _ => unreachable!(),
        }
        let (ack, _) = receipt(&f, files).finish().unwrap();
        assert_eq!(ack.last, 2);
        let dir = f.dir().join("attempt/1");
        assert!(dir.join("bep.binpb.zst").exists());
        assert!(
            !dir.join(NAME).exists() && !dir.join(TEMP).exists(),
            "{case}"
        );
    }

    #[test]
    fn superseded_writer_removes_only_its_own_copy() {
        let f = Fixture::new();
        let source = prepare(&f.data).unwrap();
        fs::write(&source, compact(&f.stream.invocation_id)).unwrap();
        let first = receipt(&f, vec![local(&source)]);
        receipt(&f, vec![local(&source)]).finish().unwrap();
        assert!(first.finish().is_err());
        assert!(!f.dir().join("attempt/1").join(NAME).exists());
        assert!(f.dir().join("attempt/2").join(NAME).exists());
    }
}
