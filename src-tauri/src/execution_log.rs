//! Compare the spawn fields recorded in two Bazel compact execution logs.
use crate::protocol::generated::tools::protos::{
    ExecLogEntry,
    exec_log_entry::{InputSet, Spawn, Type, output},
};
use prost::Message;
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Read;

// Allow for the per-row cost of rendering the result, even for tiny strings.
const DISPLAY_BUDGET: usize = 8 * 1024 * 1024;
const INVALID: &str = "Invalid or unsupported compact execution log.";
const TOO_LARGE: &str = "Execution logs are too large to compare.";

#[derive(Default, Serialize)]
pub struct Comparison {
    pub changes: Vec<SpawnChange>,
    pub skipped: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnChange {
    pub target: String,
    pub mnemonic: String,
    pub output: String,
    pub left_hit: Option<bool>,
    pub right_hit: Option<bool>,
    pub inputs: Vec<InputChange>,
    pub left_args: Vec<String>,
    pub right_args: Vec<String>,
}

#[derive(Serialize)]
pub struct InputChange {
    pub path: String,
    pub left: Option<String>,
    pub right: Option<String>,
}

#[derive(Default)]
struct Log {
    // Only regular files have a digest. Other artifacts can identify outputs.
    artifacts: HashMap<u32, (String, Option<String>)>,
    sets: HashMap<u32, InputSet>,
    spawns: Vec<Spawn>,
}

fn read_log(input: impl Read) -> Result<Log, &'static str> {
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
    let mut log = Log::default();
    let mut data = bytes.as_slice();
    let mut ids = HashSet::new();
    let mut items = 500_000usize;
    if data.is_empty() {
        return Err(INVALID);
    }
    while !data.is_empty() {
        let size = prost::decode_length_delimiter(&mut data).map_err(|_| INVALID)?;
        if size > 4 * 1024 * 1024 {
            return Err(TOO_LARGE);
        }
        let frame = data.split_off(..size).ok_or(INVALID)?;
        let entry = ExecLogEntry::decode(frame).map_err(|_| INVALID)?;
        items = items.checked_sub(1).ok_or(TOO_LARGE)?;
        let id = entry.id;
        if id != 0 && !ids.insert(id) {
            return Err(INVALID);
        }
        log.record(id, entry.r#type.ok_or(INVALID)?, &mut items)?;
    }
    Ok(log)
}

impl Log {
    fn record(&mut self, id: u32, entry: Type, items: &mut usize) -> Result<(), &'static str> {
        match entry {
            Type::File(file) => {
                let hash = file
                    .digest
                    .map_or_else(|| "empty".into(), |digest| digest.hash);
                self.artifacts.insert(id, (file.path, Some(hash)));
            }
            Type::Directory(dir) => {
                self.artifacts.insert(id, (dir.path, None));
            }
            Type::UnresolvedSymlink(link) => {
                self.artifacts.insert(id, (link.path, None));
            }
            Type::RunfilesTree(tree) => {
                self.artifacts.insert(id, (tree.path, None));
            }
            Type::InputSet(set) => {
                self.sets.insert(id, set);
            }
            Type::Spawn(spawn) => {
                *items = items
                    .checked_sub(spawn.args.len() + spawn.outputs.len())
                    .ok_or(TOO_LARGE)?;
                self.spawns.push(Spawn {
                    target_label: spawn.target_label,
                    mnemonic: spawn.mnemonic,
                    outputs: spawn.outputs,
                    input_set_id: spawn.input_set_id,
                    args: spawn.args,
                    cache_hit: spawn.cache_hit,
                    ..Default::default()
                });
            }
            _ => {}
        }
        Ok(())
    }
}

// Bazel does not guarantee an output order. Use the first path in lexical order.
fn first_output<'a>(log: &'a Log, spawn: &'a Spawn) -> Result<Option<&'a str>, &'static str> {
    let mut first = None;
    for out in &spawn.outputs {
        let path = match out.r#type.as_ref().ok_or(INVALID)? {
            output::Type::OutputId(id) => &log.artifacts.get(id).ok_or(INVALID)?.0,
            output::Type::InvalidOutputPath(path) => path,
        };
        if first.is_none_or(|other| path.as_str() < other) {
            first = Some(path.as_str());
        }
    }
    Ok(first)
}

fn add_files<'a>(
    log: &'a Log,
    root: u32,
    side: usize,
    files: &mut BTreeMap<&'a str, [Option<&'a str>; 2]>,
    budget: &mut usize,
) -> Result<(), &'static str> {
    let mut seen = HashSet::new();
    let mut pending = vec![root];
    while let Some(id) = pending.pop() {
        if id == 0 || !seen.insert(id) {
            continue;
        }
        let set = log.sets.get(&id).ok_or(INVALID)?;
        // A compact log can reuse a large input set in thousands of spawns.
        *budget = budget
            .checked_sub(set.input_ids.len() + set.transitive_set_ids.len())
            .ok_or(TOO_LARGE)?;
        pending.extend(&set.transitive_set_ids);
        for input in &set.input_ids {
            let (path, hash) = log.artifacts.get(input).ok_or(INVALID)?;
            files.entry(path).or_default()[side] = hash.as_deref();
        }
    }
    Ok(())
}

type SpawnPairs<'a> = BTreeMap<(&'a str, &'a str, &'a str), [Vec<&'a Spawn>; 2]>;

fn index<'a>(log: &'a Log, side: usize, pairs: &mut SpawnPairs<'a>) -> Result<usize, &'static str> {
    let mut skipped = 0;
    for spawn in &log.spawns {
        if let Some(output) = first_output(log, spawn)? {
            let key = (spawn.target_label.as_str(), spawn.mnemonic.as_str(), output);
            pairs.entry(key).or_default()[side].push(spawn);
        } else {
            skipped += 1;
        }
    }
    Ok(skipped)
}

fn input_changes(
    logs: &[Log; 2],
    a: &Spawn,
    b: &Spawn,
    visits: &mut usize,
    display: &mut usize,
) -> Result<Vec<InputChange>, &'static str> {
    let mut files = BTreeMap::new();
    add_files(&logs[0], a.input_set_id, 0, &mut files, visits)?;
    add_files(&logs[1], b.input_set_id, 1, &mut files, visits)?;
    let mut inputs = Vec::new();
    for (path, [left, right]) in files {
        if left == right {
            continue;
        }
        let cost = 256 + path.len() + left.map_or(0, str::len) + right.map_or(0, str::len);
        *display = display.checked_sub(cost).ok_or(TOO_LARGE)?;
        inputs.push(InputChange {
            path: path.into(),
            left: left.map(String::from),
            right: right.map(String::from),
        });
    }
    Ok(inputs)
}

pub(crate) fn compare(left: impl Read, right: impl Read) -> Result<Comparison, String> {
    let logs = [read_log(left)?, read_log(right)?];
    let mut result = Comparison::default();
    let mut pairs = SpawnPairs::new();
    result.skipped = index(&logs[0], 0, &mut pairs)? + index(&logs[1], 1, &mut pairs)?;

    let mut visits = 5_000_000;
    let mut display = DISPLAY_BUDGET;
    for ((target, mnemonic, output), [left, right]) in pairs {
        if left.len() > 1 || right.len() > 1 {
            result.skipped += left.len() + right.len();
            continue;
        }
        let left_hit = left.first().map(|s| s.cache_hit);
        let right_hit = right.first().map(|s| s.cache_hit);
        let inputs = match (left.first(), right.first()) {
            (Some(a), Some(b)) => input_changes(&logs, a, b, &mut visits, &mut display)?,
            _ => Vec::new(),
        };
        let (left_args, right_args) = match (left.first(), right.first()) {
            (Some(a), Some(b)) if a.args != b.args => (a.args.as_slice(), b.args.as_slice()),
            _ if inputs.is_empty() && left_hit == right_hit => continue,
            _ => (&[][..], &[][..]),
        };
        let args_size: usize = left_args
            .iter()
            .chain(right_args)
            .map(|arg| arg.len() + 24)
            .sum();
        display = display
            .checked_sub(1024 + target.len() + mnemonic.len() + output.len() + args_size)
            .ok_or(TOO_LARGE)?;
        result.changes.push(SpawnChange {
            target: target.into(),
            mnemonic: mnemonic.into(),
            output: output.into(),
            left_hit,
            right_hit,
            inputs,
            left_args: left_args.to_vec(),
            right_args: right_args.to_vec(),
        });
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::generated::tools::protos::{
        Digest,
        exec_log_entry::{File, Output},
    };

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

    fn file(path: &str, hash: &str) -> Type {
        Type::File(File {
            path: path.into(),
            digest: Some(Digest {
                hash: hash.into(),
                ..Default::default()
            }),
        })
    }

    fn spawn(output: u32, inputs: u32, cache_hit: bool) -> (u32, Type) {
        (
            0,
            Type::Spawn(Spawn {
                outputs: vec![Output {
                    r#type: Some(output::Type::OutputId(output)),
                }],
                input_set_id: inputs,
                cache_hit,
                ..Default::default()
            }),
        )
    }

    #[test]
    fn compares_paths_across_different_ids_and_nested_input_sets() {
        let left = log([
            (1, file("out", "a")),
            (2, file("src", "new")),
            (
                3,
                Type::InputSet(InputSet {
                    input_ids: vec![2],
                    ..Default::default()
                }),
            ),
            (
                4,
                Type::InputSet(InputSet {
                    transitive_set_ids: vec![3],
                    ..Default::default()
                }),
            ),
            spawn(1, 4, false),
        ]);
        let right = log([
            (1, file("src", "old")),
            (2, file("out", "b")),
            (
                3,
                Type::InputSet(InputSet {
                    input_ids: vec![1],
                    ..Default::default()
                }),
            ),
            spawn(2, 3, true),
        ]);
        let result = compare(&left[..], &right[..]).unwrap();
        let [change] = &result.changes[..] else {
            panic!("expected one change")
        };
        assert_eq!(
            (change.left_hit, change.right_hit),
            (Some(false), Some(true))
        );
        let [input] = &change.inputs[..] else {
            panic!("expected one changed input")
        };
        assert_eq!(input.path, "src");
        assert_eq!(input.left.as_deref(), Some("new"));
        assert_eq!(input.right.as_deref(), Some("old"));
    }

    #[test]
    fn separates_unmatched_spawns_from_ambiguous_and_unchanged_ones() {
        let left = log([
            (1, file("unique", "")),
            spawn(1, 0, false),
            (2, file("ambiguous", "")),
            spawn(2, 0, false),
            spawn(2, 0, false),
            (3, file("same", "")),
            spawn(3, 0, true),
            (0, Type::Spawn(Spawn::default())),
        ]);
        let right = log([
            (1, file("same", "")),
            spawn(1, 0, true),
            (2, file("ambiguous", "")),
            spawn(2, 0, true),
        ]);
        let result = compare(&left[..], &right[..]).unwrap();
        assert_eq!(result.skipped, 4);
        assert_eq!(result.changes.len(), 1);
        assert_eq!(result.changes[0].output, "unique");
        assert_eq!(result.changes[0].right_hit, None);
    }

    #[test]
    fn comparison_rejects_a_saved_right_log_outside_the_workspace() {
        use crate::store::{compare_saved_execution_logs, events::test_support::Fixture};

        let left = Fixture::new();
        let mut right = Fixture::new();
        right.data = left.data.clone();
        let bytes = log([(1, file("out", "a")), spawn(1, 0, true)]);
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
        let bad = log([spawn(99, 0, false)]);
        assert!(compare(&bad[..], &bad[..]).is_err());
        let truncated = zstd::encode_all(&[8, 1, 2][..], 1).unwrap();
        assert!(compare(&truncated[..], &truncated[..]).is_err());
    }
}
