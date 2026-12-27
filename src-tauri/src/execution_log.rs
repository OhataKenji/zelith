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
fn normalize_entry(
    entry: ExecLogEntry,
    ids: &mut HashMap<u32, u32>,
    shared: &mut HashMap<Vec<u8>, u32>,
) -> Result<Record, &'static str> {
    let mut payload = entry.r#type.ok_or(INVALID)?;
    let resolve = |id: &mut u32| -> Result<(), &'static str> {
        *id = *ids.get(id).ok_or(INVALID)?;
        Ok(())
    };
    match &mut payload {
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
    }?;

    // Assign one ID per distinct payload across both logs.
    if entry.id == 0 {
        return Ok(Record { payload, id: 0 });
    }
    let next = u32::try_from(shared.len() + 1).map_err(|_| TOO_LARGE)?;
    let key = serde_json::to_vec(&payload).map_err(|_| INVALID)?;
    let id = *shared.entry(key).or_insert(next);
    if ids.insert(entry.id, id).is_some() {
        return Err(INVALID);
    }
    Ok(Record { payload, id })
}

fn normalize(
    input: impl Read,
    shared: &mut HashMap<Vec<u8>, u32>,
) -> Result<Vec<String>, &'static str> {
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

    // Zero always means no reference. Other IDs are local to this log.
    let mut ids = HashMap::from([(0, 0)]);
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
        let record = normalize_entry(entry, &mut ids, shared)?;
        let line = serde_json::to_string(&record).map_err(|_| INVALID)?;
        remaining = remaining.checked_sub(line.len() + 1).ok_or(TOO_LARGE)?;
        lines.push(line);
    }
    lines.sort_unstable();
    Ok(lines)
}

// Both inputs are sorted, so a single merge finds the unchanged runs even
// when a line was added or removed on just one side.
fn context(left: &[String], right: &[String]) -> [String; 2] {
    const CONTEXT: usize = 3;
    if left == right {
        return Default::default();
    }
    let mut a = left.iter().map(String::as_str).peekable();
    let mut b = right.iter().map(String::as_str).peekable();
    let (mut left_out, mut right_out) = (Vec::new(), Vec::new());
    let mut common = Vec::new();
    let mut after_change = 0;
    loop {
        while a.peek().is_some() && a.peek() == b.peek() {
            common.extend(a.next());
            b.next();
        }
        // Omit only the gap between the two context windows.
        let before_change = if a.peek().is_none() && b.peek().is_none() {
            0
        } else {
            CONTEXT
        };
        if common.len() > after_change + before_change {
            common.splice(after_change..common.len() - before_change, ["…"]);
        }
        left_out.extend_from_slice(&common);
        right_out.append(&mut common);
        match (a.peek(), b.peek()) {
            (Some(x), Some(y)) if x < y => left_out.extend(a.next()),
            (Some(_), Some(_)) => right_out.extend(b.next()),
            _ => break,
        }
        after_change = CONTEXT;
    }
    left_out.extend(a);
    right_out.extend(b);
    [left_out.join("\n"), right_out.join("\n")]
}

pub(crate) fn compare(left: impl Read, right: impl Read) -> Result<[String; 2], String> {
    let mut shared = HashMap::new();
    let left = normalize(left, &mut shared)?;
    let right = normalize(right, &mut shared)?;
    Ok(context(&left, &right))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::execution::tools::protos::{
        EnvironmentVariable, SpawnMetrics,
        exec_log_entry::{
            File, InputSet, Invocation, Output, RunfilesTree, Spawn, SymlinkEntrySet,
        },
    };

    #[test]
    fn keeps_three_lines_around_changes_and_marks_gaps_on_both_sides() {
        let lines = |s: &str| s.split_whitespace().map(String::from).collect::<Vec<_>>();
        let left = lines("a b c d e f g h i j k l m n o p q");
        let right = lines("a b c d f g h i j k l mm n o p q");
        let [a, b] = context(&left, &right);
        assert_eq!(a, "…\nb\nc\nd\ne\nf\ng\nh\n…\nj\nk\nl\nm\nn\no\np\n…");
        assert_eq!(b, "…\nb\nc\nd\nf\ng\nh\n…\nj\nk\nl\nmm\nn\no\np\n…");
    }

    #[test]
    fn touching_contexts_share_lines_and_keep_duplicate_additions() {
        let left = ["a", "b", "c", "d", "e", "f", "g", "g"].map(String::from);
        let right = &left[1..7];
        assert_eq!(context(&left, right), [left.join("\n"), right.join("\n")]);
        assert_eq!(context(&[], right), [String::new(), right.join("\n")]);
        assert_eq!(context(&left, &left), ["", ""]);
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
            digest: None,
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
    fn ignores_record_order_but_preserves_arguments_and_duplicates() {
        let a = spawn(0, &["a b", "c"]);
        let b = spawn(0, &["c", "a b"]);
        let entries = [
            (1, file("a")),
            (2, file("a")),
            (3, file("b")),
            (0, a.clone()),
            (0, a),
            (0, b),
        ];
        let left = log(entries.clone());
        let right = log(entries.into_iter().rev());
        assert_eq!(compare(&left[..], &right[..]).unwrap(), ["", ""]);
        let result = normalize(&right[..], &mut HashMap::new()).unwrap();
        assert_eq!(result.len(), 6);
        assert!(result.iter().any(|line| line.contains(r#"["a b","c"]"#)));
        assert!(result.iter().any(|line| line.contains(r#"["c","a b"]"#)));
    }

    #[test]
    fn compares_all_entry_kinds_and_remaps_references_by_content() {
        let sample = |id, input| {
            let invocation = Invocation {
                id: "run".into(),
                ..Default::default()
            };
            let inputs = InputSet {
                input_ids: vec![input],
                ..Default::default()
            };
            let links = SymlinkEntrySet {
                direct_entries: [("link".into(), id)].into(),
                ..Default::default()
            };
            let tree = RunfilesTree {
                input_set_id: id + 3,
                symlinks_id: id + 4,
                root_symlinks_id: id + 4,
                ..Default::default()
            };
            let spawn = Spawn {
                input_set_id: id + 3,
                tool_set_id: id + 3,
                outputs: vec![Output {
                    r#type: Some(output::Type::OutputId(id + 1)),
                }],
                ..Default::default()
            };
            log([
                (0, Type::Invocation(invocation)),
                (id, file("a")),
                (id + 1, Type::Directory(Default::default())),
                (id + 2, Type::UnresolvedSymlink(Default::default())),
                (id + 3, Type::InputSet(inputs)),
                (id + 4, Type::SymlinkEntrySet(links)),
                (id + 5, Type::RunfilesTree(tree)),
                (0, Type::SymlinkAction(Default::default())),
                (0, Type::Spawn(spawn)),
            ])
        };
        let left = sample(1, 1);
        let result = normalize(&left[..], &mut HashMap::new()).unwrap();
        assert_eq!(result.len(), 9);
        assert_eq!(compare(&left[..], &sample(11, 11)[..]).unwrap(), ["", ""]);
        let [a, b] = compare(&left[..], &sample(11, 13)[..]).unwrap();
        assert_ne!(a, b);
        assert!(a.contains(r#""input_ids":[1]"#));
        assert!(b.contains(r#""input_ids":[3]"#));
    }

    #[test]
    fn detects_changes_in_environment_or_metrics_alone() {
        let sample = |value: &str, input_bytes| {
            let spawn = Spawn {
                env_vars: vec![EnvironmentVariable {
                    name: "MODE".into(),
                    value: value.into(),
                }],
                metrics: Some(SpawnMetrics {
                    input_bytes,
                    ..Default::default()
                }),
                ..Default::default()
            };
            log([(0, Type::Spawn(spawn))])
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
        assert_eq!(result.len(), 3502);
    }

    #[test]
    fn comparison_uses_the_left_invocations_repository_even_from_another_workspace() {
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
        assert!(compare_saved_execution_logs(&left.data, &left.ws, b, b).is_ok());
        assert!(compare_saved_execution_logs(&left.data, &left.ws, b, a).is_err());
        assert!(compare_saved_execution_logs(&left.data, &left.ws, a, b).is_err());
    }

    #[test]
    fn invalid_data_never_looks_like_an_empty_diff() {
        let truncated = zstd::encode_all(&[8, 1, 2][..], 1).unwrap();
        for bytes in [
            truncated,
            log([]),
            log([(0, spawn(9, &[]))]),
            log([(1, file("a")), (1, file("b"))]),
        ] {
            assert_eq!(normalize(&bytes[..], &mut HashMap::new()), Err(INVALID));
        }
    }
}
