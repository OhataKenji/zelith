//! Keep BEP file sets shared. Expanding references here would charge a file
//! once for every target and output group reaching it.

use super::{TargetResult, push};
use crate::protocol::bep as wire;
use serde::Serialize;

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Artifacts {
    targets: Vec<Target>,
    named_set_of_files: Vec<NamedSetOfFiles>,
    #[serde(skip)]
    pub truncated: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Target {
    #[serde(flatten)]
    result: TargetResult,
    output_group: Vec<OutputGroup>,
    directory_output: Vec<File>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct OutputGroup {
    name: String,
    incomplete: bool,
    file_sets: Vec<FileSetId>,
    inline_files: Vec<File>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct NamedSetOfFiles {
    id: String,
    files: Vec<File>,
    file_sets: Vec<FileSetId>,
}

#[derive(Debug, Serialize)]
struct FileSetId {
    id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct File {
    path_prefix: Vec<String>,
    name: String,
}

impl Artifacts {
    pub(super) fn add_target(
        &mut self,
        target: &TargetResult,
        result: wire::TargetComplete,
        size: &mut usize,
    ) {
        if result.output_group.is_empty() && result.directory_output.is_empty() {
            return;
        }
        let value = Target {
            result: target.clone(),
            output_group: result
                .output_group
                .into_iter()
                .map(|group| OutputGroup {
                    name: group.name,
                    incomplete: group.incomplete,
                    file_sets: file_sets(group.file_sets),
                    inline_files: files(group.inline_files),
                })
                .collect(),
            directory_output: files(result.directory_output),
        };
        self.truncated |= !push(&mut self.targets, value, size);
    }

    pub(super) fn add_set(&mut self, id: String, set: wire::NamedSetOfFiles, size: &mut usize) {
        let value = NamedSetOfFiles {
            id,
            files: files(set.files),
            file_sets: file_sets(set.file_sets),
        };
        self.truncated |= !push(&mut self.named_set_of_files, value, size);
    }
}

fn file_sets(ids: Vec<wire::build_event_id::NamedSetOfFilesId>) -> Vec<FileSetId> {
    ids.into_iter().map(|id| FileSetId { id: id.id }).collect()
}

fn files(files: Vec<wire::File>) -> Vec<File> {
    files
        .into_iter()
        .map(|file| File {
            path_prefix: file.path_prefix,
            name: file.name,
        })
        .collect()
}
