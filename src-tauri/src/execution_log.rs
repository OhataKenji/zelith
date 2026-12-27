//! Render compact execution logs as stable text for the ordinary comparison rows.
use crate::protocol::execution::tools::protos::{
    ExecLogEntry,
    exec_log_entry::{Type, output},
};
use prost::Message;
use serde::Serialize;
use std::{collections::HashMap, io::Read};

const INVALID: &str = "Invalid or unsupported compact execution log.";
const TOO_LARGE: &str = "Execution log is too large to compare.";

#[derive(Serialize)]
struct Record {
    #[serde(flatten)]
    payload: Type,
    id: u32,
}

// Bazel only references earlier entries. Keep shared inputs as references
// instead of expanding the same tree once per spawn.
fn remap_references(payload: &mut Type, ids: &HashMap<u32, u32>) -> Result<(), &'static str> {
    let resolve = |id: &mut u32| {
        if *id != 0 {
            *id = *ids.get(id).ok_or(INVALID)?;
        }
        Ok(())
    };
    match payload {
        Type::InputSet(set) => set
            .input_ids
            .iter_mut()
            .chain(&mut set.transitive_set_ids)
            .try_for_each(resolve),
        Type::SymlinkEntrySet(set) => set
            .direct_entries
            .values_mut()
            .chain(&mut set.transitive_set_ids)
            .try_for_each(resolve),
        Type::RunfilesTree(tree) => {
            resolve(&mut tree.input_set_id)?;
            resolve(&mut tree.symlinks_id)?;
            resolve(&mut tree.root_symlinks_id)
        }
        Type::Spawn(spawn) => {
            resolve(&mut spawn.input_set_id)?;
            resolve(&mut spawn.tool_set_id)?;
            spawn
                .outputs
                .iter_mut()
                .try_for_each(|item| match &mut item.r#type {
                    Some(output::Type::OutputId(id)) => resolve(id),
                    _ => Ok(()),
                })
        }
        _ => Ok(()),
    }
}

fn normalize(input: impl Read, shared: &mut HashMap<Vec<u8>, u32>) -> Result<String, &'static str> {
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

    let mut ids = HashMap::new();
    let mut lines = Vec::new();
    let mut remaining = 4 * 1024 * 1024usize;
    let mut data = bytes.as_slice();
    while !data.is_empty() {
        let size = prost::decode_length_delimiter(&mut data).map_err(|_| INVALID)?;
        if size > 4 * 1024 * 1024 {
            return Err(TOO_LARGE);
        }
        let frame = data.split_off(..size).ok_or(INVALID)?;
        let entry = ExecLogEntry::decode(frame).map_err(|_| INVALID)?;
        let mut payload = entry.r#type.ok_or(INVALID)?;
        remap_references(&mut payload, &ids)?;

        // Give identical payloads the same number across both logs.
        // Zero denotes an entry without an ID.
        let id = if entry.id == 0 {
            0
        } else {
            let next = u32::try_from(shared.len() + 1).map_err(|_| TOO_LARGE)?;
            let key = serde_json::to_vec(&payload).map_err(|_| INVALID)?;
            *shared.entry(key).or_insert(next)
        };
        if entry.id != 0 && ids.insert(entry.id, id).is_some() {
            return Err(INVALID);
        }
        let line = serde_json::to_string(&Record { payload, id }).map_err(|_| INVALID)?;
        remaining = remaining.checked_sub(line.len() + 1).ok_or(TOO_LARGE)?;
        lines.push(line);
    }
    lines.sort_unstable();
    Ok(lines.join("\n"))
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

pub(crate) fn compare(left: impl Read, right: impl Read) -> Result<[String; 2], String> {
    let mut shared = HashMap::new();
    let left = normalize(left, &mut shared)?;
    let right = normalize(right, &mut shared)?;
    let (left, right) = context(&left, &right);
    Ok([left, right])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::execution::tools::protos::{
        Digest, EnvironmentVariable, SpawnMetrics,
        exec_log_entry::{
            Directory, File, InputSet, Invocation, Output, RunfilesTree, Spawn, SymlinkAction,
            SymlinkEntrySet, UnresolvedSymlink,
        },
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
            (3, file("a")),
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
        assert_eq!(compare(&left[..], &right[..]).unwrap(), ["", ""]);
        let result = normalize(&right[..], &mut HashMap::new()).unwrap();
        assert_eq!(result.lines().count(), 6);
        assert!(result.contains(r#"["a b","c"]"#));
        assert!(result.contains(r#"["c","a b"]"#));
    }

    #[test]
    fn compares_all_entry_kinds_and_remaps_references_by_content() {
        let sample = |id, input| {
            log([
                (
                    0,
                    Type::Invocation(Invocation {
                        id: "run".into(),
                        ..Default::default()
                    }),
                ),
                (id, file("a")),
                (id + 1, Type::Directory(Directory::default())),
                (
                    id + 2,
                    Type::UnresolvedSymlink(UnresolvedSymlink::default()),
                ),
                (
                    id + 3,
                    Type::InputSet(InputSet {
                        input_ids: vec![input],
                        ..Default::default()
                    }),
                ),
                (
                    id + 4,
                    Type::SymlinkEntrySet(SymlinkEntrySet {
                        direct_entries: [("link".into(), id)].into(),
                        ..Default::default()
                    }),
                ),
                (
                    id + 5,
                    Type::RunfilesTree(RunfilesTree {
                        input_set_id: id + 3,
                        symlinks_id: id + 4,
                        root_symlinks_id: id + 4,
                        ..Default::default()
                    }),
                ),
                (0, Type::SymlinkAction(SymlinkAction::default())),
                (
                    0,
                    Type::Spawn(Spawn {
                        input_set_id: id + 3,
                        tool_set_id: id + 3,
                        outputs: vec![Output {
                            r#type: Some(output::Type::OutputId(id + 1)),
                        }],
                        ..Default::default()
                    }),
                ),
            ])
        };
        let left = sample(1, 1);
        assert_eq!(
            normalize(&left[..], &mut HashMap::new())
                .unwrap()
                .lines()
                .count(),
            9
        );
        assert_eq!(compare(&left[..], &sample(11, 11)[..]).unwrap(), ["", ""]);
        let [a, b] = compare(&left[..], &sample(11, 13)[..]).unwrap();
        assert_ne!(a, b);
        assert!(a.contains(r#""input_ids":[1]"#));
        assert!(b.contains(r#""input_ids":[3]"#));
    }

    #[test]
    fn detects_changes_in_environment_or_metrics_alone() {
        let sample = |value: &str, input_bytes| {
            log([(
                0,
                Type::Spawn(Spawn {
                    env_vars: vec![EnvironmentVariable {
                        name: "MODE".into(),
                        value: value.into(),
                    }],
                    metrics: Some(SpawnMetrics {
                        input_bytes,
                        ..Default::default()
                    }),
                    ..Default::default()
                }),
            )])
        };
        let left = sample("dev", 1);
        for right in [sample("prod", 1), sample("dev", 2)] {
            let [a, b] = compare(&left[..], &right[..]).unwrap();
            assert_ne!(a, b);
            assert!(a.contains(r#""env_vars":[{"name":"MODE","value":"dev"}]"#));
            assert!(a.contains(r#""input_bytes":1"#));
        }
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
        let result = normalize(&bytes[..], &mut HashMap::new()).unwrap();
        assert_eq!(result.lines().count(), 3502);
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
        for bytes in [truncated, log([]), log([(0, spawn(9, &[]))])] {
            assert_eq!(normalize(&bytes[..], &mut HashMap::new()), Err(INVALID));
        }
    }
}
