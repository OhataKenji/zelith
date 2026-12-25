//! Offline maintenance for saved BEP files. Quit Zelith before applying.
use flate2::read::MultiGzDecoder;
use flate2::write::GzEncoder;
use rustix::fs::{self, AtFlags, Dir, Mode as Permissions, OFlags};
use rustix::io::Errno;
use std::env;
use std::fs::File;
use std::io::{self, BufWriter, Write};
use std::os::unix::fs::MetadataExt;
use std::path::Path;
use std::process::ExitCode;
use uuid::Uuid;
use zelith_lib::redact_recording;

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    DryRun,
    Apply,
}

#[derive(Default)]
struct Summary {
    changed: usize,
    unchanged: usize,
    failed: usize,
}

fn main() -> ExitCode {
    let args: Vec<_> = env::args_os().skip(1).collect();
    let (data, mode) = match args.as_slice() {
        [data] if !data.as_encoded_bytes().starts_with(b"-") => (data, Mode::DryRun),
        [flag, data] if flag == "--apply" => (data, Mode::Apply),
        _ => {
            eprintln!(
                "Usage: redact-history [--apply] DATA_DIR\nQuit Zelith first. --apply permanently replaces changed BEP files."
            );
            return ExitCode::from(2);
        }
    };
    let Ok(summary) = run(Path::new(data), mode, &mut io::stderr().lock()) else {
        eprintln!("Could not scan history. Check the app data directory and its permissions.");
        if mode == Mode::Apply {
            eprintln!("Earlier files may already have been replaced. It is safe to run again.");
        }
        return ExitCode::FAILURE;
    };
    let action = if mode == Mode::Apply {
        "replaced"
    } else {
        "would replace"
    };
    println!(
        "{action} {} BEP files, {} unchanged, {} failed",
        summary.changed, summary.unchanged, summary.failed
    );
    if summary.failed > 0 {
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    }
}

const READ: OFlags = OFlags::RDONLY
    .union(OFlags::CLOEXEC)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::NONBLOCK);

// Keep traversal and replacement relative to owned directories. A dry run
// must not create history, change permissions, or open SQLite.
fn directory(parent: impl std::os::fd::AsFd, path: &Path) -> io::Result<File> {
    let dir = File::from(fs::openat(
        parent,
        path,
        READ | OFlags::DIRECTORY,
        Permissions::empty(),
    )?);
    let meta = dir.metadata()?;
    if meta.uid() != rustix::process::geteuid().as_raw() || meta.mode() & 0o022 != 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(dir)
}

fn children(
    parent: &File,
    accept: fn(&str) -> bool,
    mut visit: impl FnMut(&str, &File) -> io::Result<()>,
) -> io::Result<()> {
    for entry in Dir::read_from(parent)? {
        let entry = entry?;
        if let Ok(name) = entry.file_name().to_str()
            && accept(name)
        {
            visit(name, &directory(parent, Path::new(name))?)?;
        }
    }
    Ok(())
}

fn run(data: &Path, mode: Mode, stderr: &mut impl Write) -> io::Result<Summary> {
    let data = directory(fs::CWD, data)?;
    let invocations = directory(&data, Path::new("invocations"))?;
    let mut summary = Summary::default();
    children(
        &invocations,
        |name| Uuid::parse_str(name).is_ok(),
        |id, invocation| {
            let attempts = directory(invocation, Path::new("attempt"))?;
            children(
                &attempts,
                |name| name.parse::<i64>().is_ok_and(|n| n > 0),
                |number, attempt| {
                    process_attempt(attempt, id, number, mode, &mut summary, stderr);
                    Ok(())
                },
            )
        },
    )?;
    Ok(summary)
}

fn process_attempt(
    dir: &File,
    id: &str,
    number: &str,
    mode: Mode,
    summary: &mut Summary,
    stderr: &mut impl Write,
) {
    for name in ["bep.binpb.zst", "bep.binpb.gz"] {
        let result = match fs::openat(dir, name, READ, Permissions::empty()) {
            Ok(fd) => process(dir, name, File::from(fd), mode),
            Err(Errno::NOENT) => continue,
            Err(error) => Err(io::Error::from(error)),
        };
        match result {
            Ok(true) => summary.changed += 1,
            Ok(false) => summary.unchanged += 1,
            Err(error) => {
                summary.failed += 1;
                // Keep scanning even if stderr is closed. Never print raw errors or the data root.
                let _ = writeln!(
                    stderr,
                    "FAILED invocations/{id}/attempt/{number}/{name} ({:?})",
                    error.kind()
                );
            }
        }
    }
}

fn process(dir: &File, name: &str, input: File, mode: Mode) -> io::Result<bool> {
    let original = input.metadata()?;
    if !original.is_file()
        || original.nlink() != 1
        || original.uid() != rustix::process::geteuid().as_raw()
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    if mode == Mode::DryRun {
        return transcode(name, input, None);
    }
    let temp = format!(".redact-{}", Uuid::new_v4());
    let file = File::from(fs::openat(
        dir,
        &temp,
        OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::CLOEXEC,
        Permissions::from_raw_mode(0o600),
    )?);
    let replace = || -> io::Result<bool> {
        let mut output = BufWriter::new(&file);
        if !transcode(name, input, Some(&mut output))? {
            return Ok(false);
        }
        output.flush()?;
        file.sync_all()?;
        let current = File::from(fs::openat(dir, name, READ, Permissions::empty())?).metadata()?;
        if current.ino() != original.ino()
            || current.dev() != original.dev()
            || current.len() != original.len()
            || current.modified()? != original.modified()?
        {
            return Err(io::ErrorKind::InvalidData.into());
        }
        fs::renameat(dir, &temp, dir, name)?;
        Ok(true)
    };
    let result = replace();
    if matches!(result, Ok(true)) {
        dir.sync_all()?;
    } else {
        fs::unlinkat(dir, &temp, AtFlags::empty())?;
    }
    result
}

fn transcode(name: &str, input: File, output: Option<&mut dyn Write>) -> io::Result<bool> {
    let changes = if name.ends_with(".gz") {
        let decoder = MultiGzDecoder::new(input);
        let Some(output) = output else {
            return Ok(redact_recording(decoder, io::sink())? > 0);
        };
        let mut encoder = GzEncoder::new(output, flate2::Compression::default());
        let changes = redact_recording(decoder, &mut encoder)?;
        encoder.finish()?;
        changes
    } else {
        let mut decoder = zstd::Decoder::new(input)?;
        decoder.window_log_max(23)?;
        let Some(output) = output else {
            return Ok(redact_recording(decoder, io::sink())? > 0);
        };
        let mut encoder = zstd::Encoder::new(output, 0)?;
        encoder.include_checksum(true)?;
        let changes = redact_recording(decoder, &mut encoder)?;
        encoder.finish()?;
        changes
    };
    Ok(changes > 0)
}

#[cfg(test)]
mod tests {
    use super::{Mode, run};
    use flate2::read::{GzEncoder, MultiGzDecoder};
    use prost::Message;
    use std::fs::{self, DirBuilder, Permissions};
    use std::io::{self, Read};
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt, symlink};
    use std::path::{Path, PathBuf};
    use zelith_lib::build_event_protocol::{BuildEvent, OptionsParsed, build_event::Payload};

    fn history() -> io::Result<tempfile::TempDir> {
        tempfile::Builder::new()
            .permissions(Permissions::from_mode(0o700))
            .tempdir()
    }

    fn attempt(root: &Path, number: u32) -> io::Result<PathBuf> {
        let dir = root.join(format!(
            "invocations/03ebc067-f094-4e5f-bfe1-61d170869f5d/attempt/{number}"
        ));
        DirBuilder::new().recursive(true).mode(0o700).create(&dir)?;
        Ok(dir)
    }

    fn recording(value: &str) -> Vec<u8> {
        BuildEvent {
            payload: Some(Payload::OptionsParsed(OptionsParsed {
                cmd_line: vec![format!("--test_env=TOKEN={value}"), "--jobs=2".into()],
                ..Default::default()
            })),
            last_message: true,
            ..Default::default()
        }
        .encode_length_delimited_to_vec()
    }

    fn write_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
        fs::write(path, bytes)?;
        fs::set_permissions(path, Permissions::from_mode(0o600))
    }

    #[test]
    fn reports_only_the_failed_recording_in_mixed_history() -> io::Result<()> {
        let data = history()?;
        let root = data.path();
        let dirty = attempt(root, 1)?.join("bep.binpb.zst");
        let invalid = attempt(root, 2)?.join("bep.binpb.zst");
        let clean = attempt(root, 3)?.join("bep.binpb.zst");
        let mut broken = recording("private");
        broken.push(0x80); // Unterminated frame length.
        write_private(&dirty, &zstd::encode_all(&recording("demo")[..], 0)?)?;
        write_private(&invalid, &zstd::encode_all(&broken[..], 0)?)?;
        write_private(&clean, &zstd::encode_all(&recording("<REDACTED>")[..], 0)?)?;

        let expected = b"FAILED invocations/03ebc067-f094-4e5f-bfe1-61d170869f5d/\
                         attempt/2/bep.binpb.zst (InvalidData)\n";
        let mut stderr = Vec::new();
        let preview = run(root, Mode::DryRun, &mut stderr)?;
        assert_eq!(
            (preview.changed, preview.unchanged, preview.failed),
            (1, 1, 1)
        );
        assert_eq!(stderr.as_slice(), expected);
        stderr.clear();
        let apply = run(root, Mode::Apply, &mut stderr)?;
        assert_eq!((apply.changed, apply.unchanged, apply.failed), (1, 1, 1));
        assert_eq!(stderr.as_slice(), expected);
        Ok(())
    }

    #[test]
    fn previews_then_redacts_all_attempts_once() -> io::Result<()> {
        let data = history()?;
        let root = data.path();
        let gz = attempt(root, 1)?.join("bep.binpb.gz");
        let zst = attempt(root, 2)?.join("bep.binpb.zst");
        let raw = recording("demo");
        let mut gzip = Vec::new();
        GzEncoder::new(&raw[..], flate2::Compression::default()).read_to_end(&mut gzip)?;
        let zstd = zstd::encode_all(&raw[..], 0)?;
        write_private(&gz, &gzip)?;
        write_private(&zst, &zstd)?;

        assert_eq!(run(root, Mode::DryRun, &mut io::sink())?.changed, 2);
        assert_eq!(fs::read(&gz)?, gzip);
        assert_eq!(fs::read(&zst)?, zstd);

        let summary = run(root, Mode::Apply, &mut io::sink())?;
        assert_eq!((summary.changed, summary.failed), (2, 0));
        let expected = recording("<REDACTED>");
        let mut decoded = Vec::new();
        MultiGzDecoder::new(fs::File::open(&gz)?).read_to_end(&mut decoded)?;
        assert_eq!(decoded, expected);
        assert_eq!(zstd::decode_all(fs::File::open(&zst)?)?, expected);
        let saved = zst.metadata()?;
        assert_eq!(saved.mode() & 0o777, 0o600);

        let repeat = run(root, Mode::Apply, &mut io::sink())?;
        assert_eq!((repeat.changed, repeat.failed), (0, 0));
        assert_eq!(zst.metadata()?.ino(), saved.ino());
        Ok(())
    }

    #[test]
    fn refuses_lossy_reencoding_even_when_the_event_length_matches() -> io::Result<()> {
        fn field(tag: u32, value: Vec<u8>) -> Vec<u8> {
            let mut bytes = Vec::new();
            prost::encoding::bytes::encode(tag, &value, &mut bytes);
            bytes
        }

        let mut option = field(2, b"test_env".to_vec());
        option.extend(field(3, b"TOKEN=demo".to_vec()));
        // Packing the single values of fields 4 and 5 adds two bytes,
        // exactly offsetting the loss of unknown field 15 (value 73).
        option.extend([0x20, 1, 0x28, 1, 0x78, 73]);
        let section = field(3, field(1, option));
        let event = field(22, field(2, section));
        let reencoded = BuildEvent::decode(&event[..])?.encode_to_vec();
        assert_eq!(event.len(), reencoded.len());
        assert_ne!(event, reencoded);

        let mut frame = Vec::new();
        prost::encode_length_delimiter(event.len(), &mut frame)?;
        frame.extend(event);
        let original = zstd::encode_all(&frame[..], 0)?;
        let data = history()?;
        let path = attempt(data.path(), 1)?.join("bep.binpb.zst");
        write_private(&path, &original)?;
        let preview = run(data.path(), Mode::DryRun, &mut io::sink())?;
        assert_eq!(fs::read(&path)?, original);
        let apply = run(data.path(), Mode::Apply, &mut io::sink())?;
        assert_eq!(fs::read(path)?, original);
        assert_eq!((preview.failed, apply.failed), (1, 1));
        Ok(())
    }

    #[test]
    fn preserves_original_if_stream_ends_after_a_partial_frame() -> io::Result<()> {
        let data = history()?;
        let dir = attempt(data.path(), 1)?;
        let path = dir.join("bep.binpb.zst");
        let mut bytes = recording("demo");
        bytes.extend([5, 1]);
        let original = zstd::encode_all(&bytes[..], 0)?;
        write_private(&path, &original)?;
        assert_eq!(run(data.path(), Mode::Apply, &mut io::sink())?.failed, 1);
        assert_eq!(fs::read(path)?, original);
        assert_eq!(fs::read_dir(dir)?.count(), 1);
        Ok(())
    }

    #[test]
    fn refuses_symlinked_recordings() -> io::Result<()> {
        let data = history()?;
        let path = attempt(data.path(), 1)?.join("bep.binpb.zst");
        let target = data.path().join("other");
        let original = zstd::encode_all(&recording("demo")[..], 0)?;
        write_private(&target, &original)?;
        symlink(&target, &path)?;
        assert_eq!(run(data.path(), Mode::Apply, &mut io::sink())?.failed, 1);
        assert!(path.is_symlink());
        assert_eq!(fs::read(target)?, original);
        Ok(())
    }
}
