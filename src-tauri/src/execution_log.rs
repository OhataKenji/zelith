//! Render compact execution logs as stable text for the ordinary comparison rows.
use crate::protocol::generated::tools::protos::{ExecLogEntry, exec_log_entry::Type};
use prost::Message;
use serde::Serialize;
use std::io::Read;

const INVALID: &str = "Invalid or unsupported compact execution log.";
const TOO_LARGE: &str = "Execution log is too large to compare.";

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct NormalizedLog {
    pub spawns: String,
    pub files: String,
}

fn normalize(input: impl Read) -> Result<NormalizedLog, &'static str> {
    const LIMIT: u64 = 64 * 1024 * 1024;
    let mut decoder = zstd::Decoder::new(input).map_err(|_| INVALID)?;
    decoder.window_log_max(23).map_err(|_| INVALID)?;
    let mut bytes = Vec::new();
    decoder
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| INVALID)?;
    if bytes.len() as u64 > LIMIT {
        return Err(TOO_LARGE);
    }
    if bytes.is_empty() {
        return Err(INVALID);
    }

    // IDs and input sets describe storage within one log. Compare flat records
    // independently, without expanding a shared input set for every spawn.
    let mut spawns = Vec::new();
    let mut files = Vec::new();
    let mut remaining = 4 * 1024 * 1024usize;
    let mut data = bytes.as_slice();
    while !data.is_empty() {
        let size = prost::decode_length_delimiter(&mut data).map_err(|_| INVALID)?;
        if size > 4 * 1024 * 1024 {
            return Err(TOO_LARGE);
        }
        let frame = data.split_off(..size).ok_or(INVALID)?;
        let entry = ExecLogEntry::decode(frame).map_err(|_| INVALID)?;
        let (lines, line) = match entry.r#type.ok_or(INVALID)? {
            Type::Spawn(s) => (
                &mut spawns,
                format!(
                    "{:?} {:?}  cache_hit={} exit_code={}  {:?}",
                    s.mnemonic, s.target_label, s.cache_hit, s.exit_code, s.args
                ),
            ),
            Type::File(f) => {
                let hash = f.digest.map_or_else(|| "empty".into(), |d| d.hash);
                (&mut files, format!("{:?}  {}", f.path, hash.escape_debug()))
            }
            _ => continue,
        };
        remaining = remaining.checked_sub(line.len() + 1).ok_or(TOO_LARGE)?;
        lines.push(line);
    }
    spawns.sort_unstable();
    files.sort_unstable();
    // Bazel may record the same file under multiple IDs. Repeated spawns count.
    files.dedup();
    Ok(NormalizedLog {
        spawns: spawns.join("\n"),
        files: files.join("\n"),
    })
}

// Both inputs are sorted, so a single merge finds the unchanged runs even
// when a line was added or removed on just one side.
fn context(left: &str, right: &str) -> (String, String) {
    const CONTEXT: usize = 3;
    if left == right {
        return (String::new(), String::new());
    }
    let mut a = left.lines().peekable();
    let mut b = right.lines().peekable();
    let (mut left_out, mut right_out) = (Vec::new(), Vec::new());
    let mut common = Vec::new();
    loop {
        while a.peek().is_some() && a.peek() == b.peek() {
            common.extend(a.next());
            b.next();
        }
        let head = if left_out.is_empty() && right_out.is_empty() {
            0
        } else {
            CONTEXT
        };
        let tail = if a.peek().is_none() && b.peek().is_none() {
            0
        } else {
            CONTEXT
        };
        if common.len() > head + tail {
            common.splice(head..common.len() - tail, ["…"]);
        }
        left_out.extend_from_slice(&common);
        right_out.append(&mut common);
        match (a.peek(), b.peek()) {
            (Some(x), Some(y)) if x < y => left_out.extend(a.next()),
            (Some(_), Some(_)) => right_out.extend(b.next()),
            _ => break,
        }
    }
    left_out.extend(a);
    right_out.extend(b);
    (left_out.join("\n"), right_out.join("\n"))
}

pub(crate) fn compare(left: impl Read, right: impl Read) -> Result<[NormalizedLog; 2], String> {
    let mut left = normalize(left)?;
    let mut right = normalize(right)?;
    (left.spawns, right.spawns) = context(&left.spawns, &right.spawns);
    (left.files, right.files) = context(&left.files, &right.files);
    Ok([left, right])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::generated::tools::protos::{
        Digest,
        exec_log_entry::{File, InputSet, Spawn},
    };

    #[test]
    fn keeps_three_lines_around_changes_and_marks_gaps_on_both_sides() {
        let (left, right) = context(
            "a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl\nm\nn\no\np\nq",
            "a\nb\nc\nd\nf\ng\nh\ni\nj\nk\nl\nmm\nn\no\np\nq",
        );
        assert_eq!(left, "…\nb\nc\nd\ne\nf\ng\nh\n…\nj\nk\nl\nm\nn\no\np\n…");
        assert_eq!(right, "…\nb\nc\nd\nf\ng\nh\n…\nj\nk\nl\nmm\nn\no\np\n…");
    }

    #[test]
    fn touching_contexts_share_lines_and_keep_duplicate_additions() {
        let left = "a\nb\nc\nd\ne\nf\ng\ng";
        let right = "b\nc\nd\ne\nf\ng";
        assert_eq!(context(left, right), (left.into(), right.into()));
        assert_eq!(context("", right), (String::new(), right.into()));
        assert_eq!(context(left, left), (String::new(), String::new()));
    }

    fn log(entries: impl IntoIterator<Item = (u32, Type)>) -> Vec<u8> {
        let mut bytes = Vec::new();
        for (id, entry) in entries {
            ExecLogEntry {
                id,
                r#type: Some(entry),
            }
            .encode_length_delimited(&mut bytes)
            .unwrap();
        }
        zstd::encode_all(bytes.as_slice(), 1).unwrap()
    }

    fn file(path: &str) -> Type {
        Type::File(File {
            path: path.into(),
            digest: Some(Digest {
                hash: "abc".into(),
                ..Default::default()
            }),
        })
    }

    fn spawn(inputs: u32, args: &[&str]) -> Type {
        Type::Spawn(Spawn {
            input_set_id: inputs,
            args: args.iter().map(|s| s.to_string()).collect(),
            ..Default::default()
        })
    }

    #[test]
    fn ignores_ids_and_record_order_but_preserves_arguments_and_repeated_spawns() {
        let a = spawn(0, &["a b", "c"]);
        let b = spawn(0, &["c", "a b"]);
        let left = log([
            (1, file("a")),
            (2, file("b")),
            (0, a.clone()),
            (0, b.clone()),
            (0, a.clone()),
        ]);
        let right = log([
            (1, file("b")),
            (0, a.clone()),
            (3, file("a")),
            (0, a),
            (0, b),
            (4, file("a")),
        ]);
        let result = normalize(&left[..]).unwrap();
        assert_eq!(result, normalize(&right[..]).unwrap());
        assert_eq!(result.files, "\"a\"  abc\n\"b\"  abc");
        assert_eq!(result.spawns.lines().count(), 3);
        assert!(result.spawns.contains(r#"["a b", "c"]"#));
        assert!(result.spawns.contains(r#"["c", "a b"]"#));
    }

    #[test]
    fn shared_inputs_are_not_expanded_per_spawn() {
        let files = (1..=1000).map(|id| (id, file(&format!("src/{id}"))));
        let set = Type::InputSet(InputSet {
            input_ids: (1..=1000).collect(),
            ..Default::default()
        });
        let bytes = log(files
            .chain([(1001, set)])
            .chain((0..2501).map(|_| (0, spawn(1001, &["cc"])))));
        let result = normalize(&bytes[..]).unwrap();
        assert_eq!(result.files.lines().count(), 1000);
        assert_eq!(result.spawns.lines().count(), 2501);
    }

    #[test]
    fn comparison_rejects_a_saved_right_log_outside_the_workspace() {
        use crate::store::{compare_saved_execution_logs, events::test_support::Fixture};

        let left = Fixture::new();
        let mut right = Fixture::new();
        right.data = left.data.clone();
        let bytes = log([(1, file("out"))]);
        for run in [&left, &right] {
            run.complete();
            std::fs::write(run.dir().join("attempt/1/execution_log.binpb.zst"), &bytes).unwrap();
        }
        let a = &left.stream.invocation_id;
        let b = &right.stream.invocation_id;
        assert!(compare_saved_execution_logs(&left.data, &left.ws, a, a).is_ok());
        assert!(compare_saved_execution_logs(&left.data, &right.ws, b, b).is_ok());
        assert!(compare_saved_execution_logs(&left.data, &left.ws, a, b).is_err());
    }

    #[test]
    fn incomplete_data_never_looks_like_an_empty_diff() {
        let truncated = zstd::encode_all(&[8, 1, 2][..], 1).unwrap();
        assert_eq!(normalize(&truncated[..]), Err(INVALID));
        assert_eq!(normalize(&log([])[..]), Err(INVALID));
    }
}
