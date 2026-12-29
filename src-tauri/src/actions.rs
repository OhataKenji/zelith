//! Share graph resolution between Targets and Query Editor. Expand inputs on demand.
pub use crate::protocol::generated::analysis::ActionGraphContainer;
use crate::protocol::generated::analysis::{
    Action, Artifact, AspectDescriptor, Configuration, DepSetOfFiles, PathFragment, Target,
};
use prost::Message;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicU64, Ordering},
};
use tauri::State;

#[tracing::instrument(target = "zelith::operations", name = "actions.parse", skip_all)]
pub fn parse(mut input: impl Read) -> Result<ActionGraphContainer, String> {
    let mut bytes = Vec::new();
    input
        .read_to_end(&mut bytes)
        .map_err(|e| format!("failed to read aquery output: {e}"))?;
    ActionGraphContainer::decode(bytes.as_slice())
        .map_err(|e| format!("invalid aquery protobuf: {e}"))
}

/// Query Editor also shows the raw JSON, so it requests JSON encoding.
#[tracing::instrument(target = "zelith::operations", name = "actions.parse_json", skip_all)]
pub fn parse_json(input: &[u8]) -> Result<ActionGraphContainer, String> {
    serde_json::from_slice(input).map_err(|e| format!("invalid aquery jsonproto: {e}"))
}

const PAGE_SIZE: usize = 100;

#[derive(Debug, Clone, Serialize)]
pub struct Page {
    id: u64,
    total: usize,
    rows: Vec<Summary>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    mnemonic: String,
    output: String,
    extra_outputs: usize,
    is_tool: bool,
}

#[derive(Serialize)]
struct ArtifactPath {
    path: String,
    tree: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    producer: Option<usize>,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Inputs {
    Paths { paths: Vec<ArtifactPath> },
    Error { error: String },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Detail {
    action: Action,
    owner: String,
    rule_class: Option<String>,
    configuration: Option<Configuration>,
    aspects: Vec<AspectDescriptor>,
    outputs: Vec<ArtifactPath>,
    inputs: Inputs,
}

// Move the shared tables into indexes once. Action positions are stable within
// this result, even when two actions have identical keys.
struct Graph {
    actions: Vec<Action>,
    producers: HashMap<u32, usize>,
    artifacts: HashMap<u32, Artifact>,
    fragments: HashMap<u32, PathFragment>,
    sets: HashMap<u32, DepSetOfFiles>,
    configurations: HashMap<u32, Configuration>,
    targets: HashMap<u32, Target>,
    rules: HashMap<u32, String>,
    aspects: HashMap<u32, AspectDescriptor>,
}

impl From<ActionGraphContainer> for Graph {
    #[tracing::instrument(target = "zelith::operations", name = "actions.graph_index", skip_all)]
    fn from(data: ActionGraphContainer) -> Self {
        // When multiple actions declare an output, trace to the first one.
        let producers = data
            .actions
            .iter()
            .enumerate()
            .rev()
            .flat_map(|(index, action)| action.output_ids.iter().map(move |&id| (id, index)))
            .collect();
        Self {
            producers,
            actions: data.actions,
            artifacts: data.artifacts.into_iter().map(|v| (v.id, v)).collect(),
            fragments: data.path_fragments.into_iter().map(|v| (v.id, v)).collect(),
            sets: data
                .dep_set_of_files
                .into_iter()
                .map(|v| (v.id, v))
                .collect(),
            configurations: data.configuration.into_iter().map(|v| (v.id, v)).collect(),
            targets: data.targets.into_iter().map(|v| (v.id, v)).collect(),
            rules: data
                .rule_classes
                .into_iter()
                .map(|v| (v.id, v.name))
                .collect(),
            aspects: data
                .aspect_descriptors
                .into_iter()
                .map(|v| (v.id, v))
                .collect(),
        }
    }
}

fn path(graph: &Graph, id: u32) -> Result<ArtifactPath, String> {
    let artifact = graph
        .artifacts
        .get(&id)
        .ok_or_else(|| format!("Unknown artifact {id}"))?;
    let mut next = artifact.path_fragment_id;
    let mut parts = Vec::new();
    let mut seen = HashSet::new();
    while next != 0 {
        if !seen.insert(next) {
            return Err("Cycle in artifact path".into());
        }
        let fragment = graph
            .fragments
            .get(&next)
            .ok_or_else(|| format!("Unknown path fragment {next}"))?;
        if !fragment.label.is_empty() {
            parts.push(fragment.label.as_str());
        }
        next = fragment.parent_id;
    }
    if parts.is_empty() {
        return Err(format!("Empty path for artifact {id}"));
    }
    parts.reverse();
    Ok(ArtifactPath {
        path: parts.join("/"),
        tree: artifact.is_tree_artifact,
        producer: None,
    })
}

// Iterative DFS preserves the first occurrence across shared depsets.
fn inputs(graph: &Graph, roots: &[u32]) -> Result<Vec<ArtifactPath>, String> {
    let mut stack: Vec<_> = roots.iter().rev().map(|&id| (id, false)).collect();
    let mut active = HashSet::new();
    let mut visited = HashSet::new();
    let mut artifacts = HashSet::new();
    let mut paths = Vec::new();
    while let Some((id, exit)) = stack.pop() {
        if exit {
            active.remove(&id);
            continue;
        }
        if active.contains(&id) {
            return Err("Cycle in input depsets".into());
        }
        if !visited.insert(id) {
            continue;
        }
        active.insert(id);
        let set = graph
            .sets
            .get(&id)
            .ok_or_else(|| format!("Unknown input depset {id}"))?;
        for &artifact in set
            .direct_artifact_ids
            .iter()
            .filter(|&&id| artifacts.insert(id))
        {
            let mut input = path(graph, artifact)?;
            input.producer = graph.producers.get(&artifact).copied();
            paths.push(input);
        }
        stack.push((id, true));
        stack.extend(
            set.transitive_dep_set_ids
                .iter()
                .rev()
                .map(|&child| (child, false)),
        );
    }
    Ok(paths)
}

impl Graph {
    fn summary(&self, action: &Action) -> Result<Summary, String> {
        let primary = match action.primary_output_id {
            0 => action.output_ids.first().copied(),
            id => Some(id),
        };
        let output = primary.map(|id| path(self, id)).transpose()?;
        Ok(Summary {
            mnemonic: action.mnemonic.clone(),
            output: output.map_or_else(|| "—".to_owned(), |p| p.path),
            extra_outputs: action.output_ids.len()
                - usize::from(primary.is_some_and(|id| action.output_ids.contains(&id))),
            is_tool: self
                .configurations
                .get(&action.configuration_id)
                .is_some_and(|c| c.is_tool),
        })
    }

    fn rows(&self, offset: usize) -> Result<Vec<Summary>, String> {
        self.actions
            .get(offset..)
            .ok_or("Invalid action offset")?
            .iter()
            .take(PAGE_SIZE)
            .map(|a| self.summary(a))
            .collect()
    }

    fn detail(&self, index: usize) -> Result<Detail, String> {
        let action = self.actions.get(index).ok_or("Invalid action index")?;
        let target = self
            .targets
            .get(&action.target_id)
            .ok_or_else(|| format!("Unknown target {}", action.target_id))?;
        let configuration = match action.configuration_id {
            0 => None,
            id => Some(
                self.configurations
                    .get(&id)
                    .ok_or_else(|| format!("Unknown configuration {id}"))?
                    .clone(),
            ),
        };
        Ok(Detail {
            owner: target.label.clone(),
            rule_class: self.rules.get(&target.rule_class_id).cloned(),
            action: action.clone(),
            configuration,
            aspects: action
                .aspect_descriptor_ids
                .iter()
                .filter_map(|id| self.aspects.get(id).cloned())
                .collect(),
            outputs: action
                .output_ids
                .iter()
                .map(|&id| path(self, id))
                .collect::<Result<_, _>>()?,
            inputs: match inputs(self, &action.input_dep_set_ids) {
                Ok(paths) => Inputs::Paths { paths },
                Err(error) => Inputs::Error { error },
            },
        })
    }
}

// The inspector can stay selected while the query editor is open. Each owns
// one graph. Reserve the slot before spawning Bazel so late replies cannot
// reinstall a graph after navigation or replace a newer result.
#[derive(Default)]
pub struct Graphs {
    pub target: Arc<Slot>,
    pub editor: Arc<Slot>,
}

#[derive(Default)]
pub struct Slot(Mutex<Entry>);

#[derive(Default)]
struct Entry {
    id: u64,
    graph: Option<Arc<Graph>>,
}

pub struct Request {
    slot: Arc<Slot>,
    id: u64,
}

impl Slot {
    pub fn begin(self: &Arc<Self>) -> Request {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let mut entry = self.0.lock().unwrap();
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        *entry = Entry { id, graph: None };
        Request {
            slot: self.clone(),
            id,
        }
    }
}

impl Request {
    /// A scoped aquery can return the same label in several configurations.
    /// Filter before indexing producers so links refer to the visible rows.
    pub fn open_target(
        self,
        mut data: ActionGraphContainer,
        checksum: Option<&str>,
    ) -> Result<Page, String> {
        if let Some(checksum) = checksum {
            let selected = data
                .configuration
                .iter()
                .find(|config| config.checksum == checksum)
                .map(|config| config.id);
            // Configurations without actions can be absent from the dump.
            data.actions
                .retain(|action| Some(action.configuration_id) == selected);
        }
        self.open(data)
    }

    pub fn open(self, data: ActionGraphContainer) -> Result<Page, String> {
        let graph = Graph::from(data);
        let total = graph.actions.len();
        let rows = graph.rows(0)?;
        let mut entry = self.slot.0.lock().unwrap();
        if entry.id != self.id {
            return Err("Action request expired".into());
        }
        entry.graph = Some(Arc::new(graph));
        Ok(Page {
            id: self.id,
            total,
            rows,
        })
    }
}

impl Graphs {
    pub fn reset(&self) {
        for slot in [&self.target, &self.editor] {
            *slot.0.lock().unwrap() = Entry::default();
        }
    }

    fn entry(&self, id: u64) -> Option<std::sync::MutexGuard<'_, Entry>> {
        [&self.target, &self.editor]
            .into_iter()
            .map(|slot| slot.0.lock().unwrap())
            .find(|entry| entry.id == id)
    }

    fn get(&self, id: u64) -> Result<Arc<Graph>, String> {
        self.entry(id)
            .and_then(|entry| entry.graph.clone())
            .ok_or("Action graph expired".into())
    }

    fn release(&self, id: u64) {
        if let Some(mut entry) = self.entry(id) {
            *entry = Entry::default();
        }
    }
}

#[tauri::command]
pub async fn action_page(
    graphs: State<'_, Graphs>,
    id: u64,
    offset: usize,
) -> Result<Vec<Summary>, String> {
    graphs.get(id)?.rows(offset)
}

#[tauri::command]
pub async fn action_detail(
    graphs: State<'_, Graphs>,
    id: u64,
    index: usize,
) -> Result<Detail, String> {
    graphs.get(id)?.detail(index)
}

#[tauri::command]
pub async fn release_actions(graphs: State<'_, Graphs>, id: u64) -> Result<(), String> {
    graphs.release(id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn both_formats_preserve_shared_inputs_and_all_actions() {
        let actions = vec![
            json!({
                "targetId": 1, "mnemonic": "Compile", "inputDepSetIds": [5],
                "actionKey": "key", "executionInfo": [{"key":"no-remote","value":"1"}],
                "arguments":["cc","-c"], "paramFiles":[{"execPath":"cmd.params","arguments":["src.cc"]}],
                "discoversInputs":true, "configurationId":3, "outputIds":[2],
                "aspectDescriptorIds":[7], "primaryOutputId":2
            });
            101
        ];
        let raw = json!({
            "actions": actions, "targets":[{"id":1,"label":"//app:bin","ruleClassId":8}],
            "depSetOfFiles":[{"id":5,"directArtifactIds":(1..=501).collect::<Vec<_>>()}],
            "configuration":[{"id":3,"platformName":"arm64"}],
            "aspectDescriptors":[{"id":7,"name":"aspect"}],
            "ruleClasses":[{"id":8,"name":"cc_binary"}]
        });
        let graph = parse_json(&serde_json::to_vec(&raw).unwrap()).unwrap();
        let decoded = parse(graph.encode_to_vec().as_slice()).unwrap();
        assert_eq!(decoded, graph);
        let mut graph = Graph::from(decoded);
        for id in 1..=501 {
            graph.artifacts.insert(
                id,
                Artifact {
                    id,
                    path_fragment_id: id,
                    ..Default::default()
                },
            );
            graph.fragments.insert(
                id,
                PathFragment {
                    id,
                    label: format!("file-{id}"),
                    parent_id: 0,
                },
            );
        }
        for index in [0, 100] {
            let detail = serde_json::to_value(graph.detail(index).unwrap()).unwrap();
            assert_eq!(detail["inputs"]["paths"].as_array().unwrap().len(), 501);
            assert_eq!(detail["action"]["executionInfo"][0]["key"], "no-remote");
            assert_eq!(detail["action"]["paramFiles"][0]["execPath"], "cmd.params");
            assert_eq!(detail["owner"], "//app:bin");
        }
    }

    fn fixture() -> Graph {
        let raw = json!({
            "actions": vec![json!({
                "targetId": 1, "mnemonic":"Write","arguments":["secret"],"outputIds":[2,1],
                "primaryOutputId":1,"inputDepSetIds":[5],"configurationId":3
            }); 201],
            "targets":[{"id":1,"label":"//app:bin"}],
            "configuration":[{"id":3,"isTool":true}],
            "artifacts":[{"id":1,"pathFragmentId":9},{"id":2,"pathFragmentId":8,"isTreeArtifact":true}],
            "pathFragments":[{"id":9,"label":"out","parentId":8},{"id":8,"label":"pkg"}],
            "depSetOfFiles":[{"id":5,"directArtifactIds":[2],"transitiveDepSetIds":[6,6]},
                {"id":6,"directArtifactIds":[1,2]}]
        });
        Graph::from(serde_json::from_value::<ActionGraphContainer>(raw).unwrap())
    }

    #[test]
    fn pages_send_only_summaries() {
        let graph = fixture();
        let first = Page {
            id: 4,
            total: graph.actions.len(),
            rows: graph.rows(0).unwrap(),
        };
        let wire = serde_json::to_value(first).unwrap();
        assert_eq!(wire["total"], 201);
        assert_eq!(wire["rows"].as_array().unwrap().len(), 100);
        assert_eq!(
            wire["rows"][0],
            json!({"mnemonic":"Write","output":"pkg/out","extraOutputs":1,"isTool":true})
        );
    }

    #[test]
    fn rows_start_at_the_requested_offset() {
        let mut graph = fixture();
        graph.actions[100].mnemonic = "Second page starts here".into();
        graph.actions[199].mnemonic = "Second page ends here".into();
        graph.actions[200].mnemonic = "Last".into();

        let middle = graph.rows(100).unwrap();
        assert_eq!(middle.len(), 100);
        assert_eq!(middle[0].mnemonic, "Second page starts here");
        assert_eq!(middle[99].mnemonic, "Second page ends here");
        let last = graph.rows(200).unwrap();
        assert_eq!(last.len(), 1);
        assert_eq!(last[0].mnemonic, "Last");
    }

    #[test]
    fn rows_reject_offsets_past_the_end() {
        let graph = fixture();
        assert!(graph.rows(201).unwrap().is_empty());
        assert!(graph.rows(202).is_err());
    }

    #[test]
    fn details_keep_input_order() {
        let graph = fixture();
        let detail = serde_json::to_value(graph.detail(200).unwrap()).unwrap();
        assert_eq!(detail["action"]["arguments"], json!(["secret"]));
        assert_eq!(
            detail["inputs"]["paths"],
            json!([{"path":"pkg","tree":true,"producer":0},{"path":"pkg/out","tree":false,"producer":0}])
        );
    }

    #[test]
    fn detail_rejects_indices_outside_the_graph() {
        let graph = fixture();
        assert!(graph.detail(201).is_err());
    }

    #[test]
    fn configured_actions_keep_only_selected_rows_and_reindex_producers() {
        let graphs = Graphs::default();
        let data = serde_json::from_value(json!({
            "targets": [{"id": 1, "label": "//:tool"}],
            "configuration": [
                {"id": 9, "checksum": "def12345"},
                {"id": 2, "checksum": "abc12345", "isTool": true}
            ],
            "actions": [
                {"targetId": 1, "configurationId": 9, "mnemonic": "Target"},
                {"targetId": 1, "configurationId": 2, "mnemonic": "Write", "outputIds": [4]},
                {"targetId": 1, "configurationId": 2, "mnemonic": "Link", "inputDepSetIds": [5]}
            ],
            "artifacts": [{"id": 4, "pathFragmentId": 8}],
            "pathFragments": [{"id": 8, "label": "tool.o"}],
            "depSetOfFiles": [{"id": 5, "directArtifactIds": [4]}]
        }))
        .unwrap();
        let page = graphs
            .target
            .begin()
            .open_target(data, Some("abc12345"))
            .unwrap();
        assert_eq!(page.total, 2);
        assert_eq!(page.rows[0].mnemonic, "Write");
        assert!(page.rows[0].is_tool);
        let graph = graphs.get(page.id).unwrap();
        let detail = serde_json::to_value(graph.detail(1).unwrap()).unwrap();
        assert_eq!(detail["configuration"]["checksum"], "abc12345");
        assert_eq!(detail["inputs"]["paths"][0]["producer"], 0);
    }

    #[test]
    fn missing_exact_checksum_never_shows_another_configurations_actions() {
        let graphs = Graphs::default();
        let data = serde_json::from_value(json!({
            "configuration": [{"id": 1, "checksum": "abcd"}],
            "actions": [{"configurationId": 1}]
        }))
        .unwrap();
        let page = graphs
            .target
            .begin()
            .open_target(data, Some("abc"))
            .unwrap();
        assert_eq!(page.total, 0);
    }

    #[test]
    fn bad_inputs_do_not_block_pages_or_command_details() {
        let mut graph = fixture();
        graph
            .sets
            .get_mut(&6)
            .unwrap()
            .transitive_dep_set_ids
            .push(5);
        assert_eq!(graph.rows(0).unwrap().len(), 100);
        let detail = graph.detail(0).unwrap();
        assert!(matches!(detail.inputs, Inputs::Error{error} if error.contains("Cycle")));
        graph.fragments.get_mut(&8).unwrap().parent_id = 9;
        assert!(graph.rows(0).is_err());
    }

    #[test]
    fn missing_inputs_are_local_to_details_and_primary_output_is_optional() {
        let mut graph = fixture();
        let first = &mut graph.actions[0];
        first.input_dep_set_ids = vec![999];
        first.primary_output_id = 0;
        graph.actions[1].primary_output_id = 0;
        graph.actions[1].output_ids.clear();
        let rows = graph.rows(0).unwrap();
        assert_eq!(rows[0].output, "pkg");
        assert_eq!(rows[1].output, "—");
        assert!(matches!(
            graph.detail(0).unwrap().inputs,
            Inputs::Error { .. }
        ));
        assert!(matches!(
            graph.detail(1).unwrap().inputs,
            Inputs::Paths { .. }
        ));
    }

    #[test]
    fn reload_discards_both_graphs_and_pending_reads() {
        let graphs = Graphs::default();
        let old = graphs.target.begin();
        let target = graphs
            .target
            .begin()
            .open(ActionGraphContainer::default())
            .unwrap();
        let editor = graphs
            .editor
            .begin()
            .open(ActionGraphContainer::default())
            .unwrap();
        assert!(old.open(ActionGraphContainer::default()).is_err());
        assert!(graphs.get(target.id).is_ok());
        graphs.release(editor.id);
        assert!(graphs.get(editor.id).is_err());
        let pending = graphs.editor.begin();
        graphs.reset();
        assert!(graphs.get(target.id).is_err());
        assert!(pending.open(ActionGraphContainer::default()).is_err());
    }

    #[test]
    fn rejects_corrupt_graphs() {
        assert!(parse(&[0xff][..]).is_err());
        assert!(parse_json(b"not JSON").is_err());
    }
}
