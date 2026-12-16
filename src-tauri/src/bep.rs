//! Bounded parse of Bazel's length-delimited protobuf BEP file.
//!
//! Target and test results, parsed options, and reported command lines form
//! the display model. The source file remains intact, including fields this
//! projection does not know about.

use crate::protocol::bep::build_event::Payload;
use crate::protocol::bep::build_event_id::Id;
use crate::protocol::bep::{BuildEvent, BuildMetrics};
use crate::protocol::generated::blaze::action_cache_statistics::MissReason;
use crate::protocol::generated::command_line::command_line_section::SectionType;
use crate::protocol::generated::command_line::{
    CommandLine, CommandLineSection, Option as CommandLineOption,
};
use prost::Message;
use serde::{Deserialize, Serialize};
use std::io::{self, Read};

const MAX_FRAME_SIZE: u32 = 16 * 1024 * 1024;
// Bound decompression memory: the decoder may reference 8 MiB of history.
const MAX_WINDOW_LOG: u32 = 23;
// Bound distinct miss reasons per frame (Bazel defines ~14 known variants).
const MAX_MISS_REASONS: usize = 32;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NamedCount {
    pub name: String,
    pub count: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalActionCache {
    pub hits: u32,
    pub misses: u32,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub miss_reasons: Vec<NamedCount>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReusedArtifacts {
    pub files: u32,
    pub bytes: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CounterPair {
    pub hits: u64,
    pub misses: u64,
}

/// Bazel-reported cache counters from BEP `BuildMetrics`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheMetrics {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_action_cache: Option<LocalActionCache>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reused_artifacts: Option<ReusedArtifacts>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote_analysis_cache: Option<CounterPair>,
}

impl CacheMetrics {
    fn is_empty(&self) -> bool {
        self.local_action_cache.is_none()
            && self.reused_artifacts.is_none()
            && self.remote_analysis_cache.is_none()
    }

    fn merge_from(&mut self, other: Self) {
        if let Some(v) = other.local_action_cache {
            self.local_action_cache = Some(v);
        }
        if let Some(v) = other.reused_artifacts {
            self.reused_artifacts = Some(v);
        }
        if let Some(v) = other.remote_analysis_cache {
            self.remote_analysis_cache = Some(v);
        }
    }
}

/// Only execution paths and sizes cross IPC. Never open or forward BEP
/// file URIs, symlink destinations or inline content.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct ReportedFile {
    pub path: String,
    pub bytes: i64,
}

fn reported_files(files: Vec<crate::protocol::bep::File>) -> Vec<ReportedFile> {
    files
        .into_iter()
        .filter(|file| !file.name.is_empty())
        .map(|file| {
            let mut parts = file.path_prefix;
            parts.push(file.name);
            ReportedFile {
                path: parts.join("/"),
                bytes: file.length,
            }
        })
        .collect()
}

/// Keep references shared. Expanding them for every target could turn
/// a small set of events into a quadratic display model.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct FileSet {
    pub id: String,
    pub files: Vec<ReportedFile>,
    pub children: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct OutputGroup {
    /// Index in Bep.targets, identifying the exact configuration and aspect.
    pub target: usize,
    pub name: String,
    pub incomplete: bool,
    pub files: Vec<ReportedFile>,
    pub children: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bep {
    pub targets: Vec<TargetResult>,
    #[serde(default)]
    pub file_sets: Vec<FileSet>,
    #[serde(default)]
    pub output_groups: Vec<OutputGroup>,
    pub tests: Vec<TestSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub options: Option<BuildOptions>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub original_command_line: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub canonical_command_line: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runner_counts: Option<Vec<NamedCount>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_metrics: Option<CacheMetrics>,
    pub truncated: bool,
}

/// Project Bazel's reported original or canonical command line in section order.
pub(crate) fn project_command_line(command_line: &CommandLine, bep: &mut Bep) {
    let destination = match command_line.command_line_label.as_str() {
        "original" => &mut bep.original_command_line,
        "canonical" => &mut bep.canonical_command_line,
        _ => return,
    };
    let mut parts = Vec::new();
    for section in &command_line.sections {
        append_command_line_section(section, &mut parts);
    }
    *destination = Some(parts.join(" "));
}

fn append_command_line_section(section: &CommandLineSection, parts: &mut Vec<String>) {
    match &section.section_type {
        Some(SectionType::ChunkList(chunks)) => {
            // Bazel reports residue separately from its options. A dash
            // argument needs this boundary when rendered as a command.
            if section.section_label == "residual"
                && chunks.chunk.first().is_some_and(|chunk| chunk != "--")
                && chunks.chunk.iter().any(|chunk| chunk.starts_with('-'))
            {
                parts.push("--".into());
            }
            parts.extend(chunks.chunk.iter().map(|value| quote_argument(value)));
        }
        Some(SectionType::OptionList(options)) => {
            parts.extend(options.option.iter().map(format_option));
        }
        None => {}
    }
}

/// Quote one shell argument while keeping ordinary labels and paths readable.
fn quote_argument(argument: &str) -> String {
    if !argument.is_empty()
        && argument
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_:-,.%@/=".contains(&byte))
    {
        argument.to_string()
    } else {
        format!("'{}'", argument.replace('\'', "'\\''"))
    }
}

fn format_option(option: &CommandLineOption) -> String {
    if let Some(prefix) = option.combined_form.strip_suffix(&option.option_value) {
        // Only Bazel flag names and a separator may remain unquoted. Treat an
        // unexpected combined form as one argument instead of shell syntax.
        let name = prefix.strip_suffix('=').or_else(|| {
            let trimmed = prefix.trim_end_matches([' ', '\t']);
            (trimmed.len() < prefix.len()).then_some(trimmed)
        });
        let name = name.and_then(|name| name.strip_prefix("--").or_else(|| name.strip_prefix('-')));
        if name.is_some_and(|name| {
            !name.is_empty()
                && name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"_:-,.%@/".contains(&byte))
        }) {
            return format!("{prefix}{}", quote_argument(&option.option_value));
        }
    }
    quote_argument(&option.combined_form)
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildOptions {
    pub startup_options: Vec<String>,
    pub explicit_startup_options: Vec<String>,
    pub cmd_line: Vec<String>,
    pub explicit_cmd_line: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct TargetResult {
    pub label: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub aspect: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub configuration: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestSummary {
    pub label: String,
    /// `overall_status` as Bazel names it, e.g. `PASSED` or `FAILED`.
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_num_cached: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_run_count: Option<u32>,
}

pub const DISPLAY_LIMIT: usize = 8 * 1024 * 1024;
pub const LOG_LIMIT: usize = 2 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EventFailure {
    Parse,
    Read,
}

#[derive(Default)]
pub struct Parsed {
    pub bep: Bep,
    pub log: String,
    pub failure: Option<EventFailure>,
    pub events: usize,
}

/// Decode only the saved snapshot into the bounded BEP display.
pub fn parse_zstd<R: Read>(input: R, length: u64) -> Parsed {
    let mut compressed = CountingRead {
        inner: input.take(length),
        count: 0,
        failed: false,
    };
    let decoder = zstd::stream::read::Decoder::new(&mut compressed).and_then(|mut decoder| {
        decoder.window_log_max(MAX_WINDOW_LOG)?;
        Ok(decoder)
    });
    let mut parsed = match decoder {
        Ok(decoder) => parse_detail(decoder, u64::MAX),
        Err(_) => Parsed {
            bep: Bep {
                truncated: true,
                ..Bep::default()
            },
            failure: Some(EventFailure::Parse),
            ..Parsed::default()
        },
    };
    // A zstd checksum/frame failure is invalid data, not a disk read failure.
    if compressed.failed {
        parsed.failure = Some(EventFailure::Read);
    } else if parsed.failure == Some(EventFailure::Read) {
        parsed.failure = Some(EventFailure::Parse);
    }
    parsed
}

/// One bounded pass builds both display sections. No event collection survives
/// a frame, and reaching the BEP display limit does not stop log extraction.
#[tracing::instrument(target = "zelith::operations", name = "detail.bep_parse", skip_all)]
pub fn parse_detail<R: Read>(mut input: R, mut remaining: u64) -> Parsed {
    let mut parsed = Parsed::default();
    let mut display_size = json_size(&parsed.bep);
    while let Some(event) = next_event(&mut input, &mut remaining, &mut parsed) {
        parsed.events += 1;
        if let Some(Payload::Progress(progress)) = &event.payload {
            append_tail(&mut parsed.log, &progress.stderr);
            append_tail(&mut parsed.log, &progress.stdout);
        }
        let mut delta = Bep::default();
        project(event, &mut delta);
        merge_bounded(&mut parsed.bep, delta, &mut display_size);
    }
    parsed.bep.truncated |= parsed.failure.is_some();
    parsed
}

/// The next frame's event. `None` ends the scan: a clean end of stream
/// leaves `failure` empty; a malformed frame or an I/O error records its cause.
fn next_event<R: Read>(
    input: &mut R,
    remaining: &mut u64,
    parsed: &mut Parsed,
) -> Option<BuildEvent> {
    let length = declared_len(input, remaining, parsed)?;
    if length > u64::from(MAX_FRAME_SIZE) || length > *remaining {
        parsed.failure = Some(EventFailure::Parse);
        return None;
    }
    let mut bytes = vec![0; length as usize];
    if let Err(error) = input.read_exact(&mut bytes) {
        parsed.failure = Some(if error.kind() == io::ErrorKind::UnexpectedEof {
            EventFailure::Parse
        } else {
            EventFailure::Read
        });
        return None;
    }
    *remaining -= length;
    if let Ok(event) = BuildEvent::decode(bytes.as_slice()) {
        Some(event)
    } else {
        parsed.failure = Some(EventFailure::Parse);
        None
    }
}

/// The next frame's declared length, its bytes charged to `remaining`.
/// `None` ends the scan as in [`next_event`].
fn declared_len<R: Read>(input: &mut R, remaining: &mut u64, parsed: &mut Parsed) -> Option<u64> {
    let mut first = [0];
    loop {
        match input.read(&mut first) {
            Ok(0) => return None,
            Ok(_) => break,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => {
                parsed.failure = Some(EventFailure::Read);
                return None;
            }
        }
    }
    let Some(rest) = remaining.checked_sub(1) else {
        parsed.failure = Some(EventFailure::Parse);
        return None;
    };
    *remaining = rest;
    let mut delimiter = CountingRead {
        inner: &mut *input,
        count: 0,
        failed: false,
    };
    let length = frame_length(&mut delimiter, first[0]);
    let valid_length = remaining.checked_sub(delimiter.count).and_then(|rest| {
        *remaining = rest;
        length
    });
    if valid_length.is_none() {
        parsed.failure = Some(if delimiter.failed {
            EventFailure::Read
        } else {
            EventFailure::Parse
        });
    }
    valid_length
}

struct CountingRead<R> {
    inner: R,
    count: u64,
    failed: bool,
}
impl<R: Read> Read for CountingRead<R> {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        let count = self.inner.read(bytes).inspect_err(|error| {
            self.failed |= error.kind() != io::ErrorKind::Interrupted;
        })?;
        self.count += count as u64;
        Ok(count)
    }
}
struct Size(usize);
impl io::Write for Size {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0 = self.0.saturating_add(bytes.len());
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
fn json_size(value: &impl Serialize) -> usize {
    let mut size = Size(0);
    serde_json::to_writer(&mut size, value).expect("BEP display data serializes");
    size.0
}
fn merge_bounded(bep: &mut Bep, delta: Bep, size: &mut usize) {
    // Keep one byte for the longer `false` spelling if truncated changes.
    fn room(size: &mut usize, old: usize, new: usize) -> bool {
        let candidate = size.saturating_sub(old).saturating_add(new);
        if candidate <= DISPLAY_LIMIT {
            *size = candidate;
            true
        } else {
            false
        }
    }
    // Push within the budget; the separator byte travels with every entry
    // after the first. `false` marks the merge truncated.
    fn push<T: Serialize>(list: &mut Vec<T>, value: T, size: &mut usize, limit: usize) -> bool {
        let bytes = json_size(&value) + usize::from(!list.is_empty());
        let fits = size.saturating_add(bytes) <= limit;
        if fits {
            *size += bytes;
            list.push(value);
        }
        fits
    }
    // Swap in an optional field within the budget; `key_bytes` is its
    // encoded `"name":` size. `false` marks the merge truncated.
    fn replace<T: Serialize>(
        field: &mut Option<T>,
        value: Option<T>,
        key_bytes: usize,
        size: &mut usize,
    ) -> bool {
        let Some(value) = value else {
            return true;
        };
        let old = field.as_ref().map_or(0, |v| json_size(v) + key_bytes);
        let fits = room(size, old, json_size(&value) + key_bytes);
        if fits {
            *field = Some(value);
        }
        fits
    }
    fn merge_results(
        bep: &mut Bep,
        size: &mut usize,
        targets: Vec<TargetResult>,
        sets: Vec<FileSet>,
        groups: Vec<OutputGroup>,
    ) {
        // Reserve at least half the budget for results, tests and metadata.
        for value in sets {
            bep.truncated |= !push(&mut bep.file_sets, value, size, DISPLAY_LIMIT / 2);
        }
        let target = bep.targets.len();
        for value in targets {
            bep.truncated |= !push(&mut bep.targets, value, size, DISPLAY_LIMIT);
        }
        if bep.targets.len() == target {
            return;
        }
        for mut group in groups {
            group.target = target;
            bep.truncated |= !push(&mut bep.output_groups, group, size, DISPLAY_LIMIT / 2);
        }
    }
    merge_results(
        bep,
        size,
        delta.targets,
        delta.file_sets,
        delta.output_groups,
    );
    for value in delta.tests {
        bep.truncated |= !push(&mut bep.tests, value, size, DISPLAY_LIMIT);
    }
    bep.truncated |= !replace(&mut bep.options, delta.options, 11, size);
    bep.truncated |= !replace(
        &mut bep.original_command_line,
        delta.original_command_line,
        23,
        size,
    );
    bep.truncated |= !replace(
        &mut bep.canonical_command_line,
        delta.canonical_command_line,
        24,
        size,
    );
    let keep_existing_runners = matches!(&delta.runner_counts, Some(counts) if counts.is_empty())
        && bep.runner_counts.as_ref().is_some_and(|c| !c.is_empty());
    if !keep_existing_runners {
        bep.truncated |= !replace(&mut bep.runner_counts, delta.runner_counts, 16, size);
    }
    if let Some(incoming) = delta.cache_metrics {
        let mut merged = bep.cache_metrics.clone().unwrap_or_default();
        merged.merge_from(incoming);
        bep.truncated |= !replace(&mut bep.cache_metrics, Some(merged), 16, size);
    }
}
fn append_tail(log: &mut String, value: &str) {
    if value.len() >= LOG_LIMIT {
        let mut start = value.len() - LOG_LIMIT;
        while !value.is_char_boundary(start) {
            start += 1;
        }
        log.clear();
        log.push_str(&value[start..]);
    } else {
        log.push_str(value);
        let mut start = log.len().saturating_sub(LOG_LIMIT);
        while !log.is_char_boundary(start) {
            start += 1;
        }
        if start > 0 {
            log.drain(..start);
        }
    }
}
#[cfg(test)]
pub fn parse<R: Read>(input: R) -> Bep {
    parse_detail(input, u64::MAX).bep
}

/// Read a protobuf uint64 delimiter. `None` means incomplete or malformed.
fn frame_length<R: Read>(input: &mut R, first: u8) -> Option<u64> {
    let mut value = u64::from(first & 0x7f);
    if first & 0x80 == 0 {
        return Some(value);
    }
    for index in 1..10 {
        let mut byte = [0];
        input.read_exact(&mut byte).ok()?;
        let byte = byte[0];
        if index == 9 && byte & 0xfe != 0 {
            return None;
        }
        value |= u64::from(byte & 0x7f) << (index * 7);
        if byte & 0x80 == 0 {
            return Some(value);
        }
    }
    None
}

pub(crate) fn test_status(status: i32) -> &'static str {
    match status {
        1 => "PASSED",
        2 => "FLAKY",
        3 => "TIMEOUT",
        4 => "FAILED",
        5 => "INCOMPLETE",
        6 => "REMOTE_FAILURE",
        7 => "FAILED_TO_BUILD",
        8 => "TOOL_HALTED_BEFORE_TESTING",
        _ => "NO_STATUS",
    }
}

fn project_miss_reasons(
    details: &[crate::protocol::generated::blaze::action_cache_statistics::MissDetail],
) -> Vec<NamedCount> {
    let mut aggregated: Vec<(i32, u32)> = Vec::new();
    for detail in details {
        let Ok(count) = u32::try_from(detail.count) else {
            continue;
        };
        if count == 0 {
            continue;
        }
        if let Some((_, existing)) = aggregated.iter_mut().find(|(r, _)| *r == detail.reason) {
            *existing = existing.saturating_add(count);
        } else if aggregated.len() < MAX_MISS_REASONS {
            aggregated.push((detail.reason, count));
        }
    }
    aggregated
        .into_iter()
        .map(|(reason, count)| {
            let name = MissReason::try_from(reason)
                .map(|variant| variant.as_str_name().to_string())
                .unwrap_or_else(|_| format!("Unknown ({reason})"));
            NamedCount { name, count }
        })
        .collect()
}

fn project_cache_metrics(metrics: &BuildMetrics) -> Option<CacheMetrics> {
    let mut out = CacheMetrics::default();
    if let Some(stats) = metrics
        .action_summary
        .as_ref()
        .and_then(|s| s.action_cache_statistics.as_ref())
        && let (Ok(hits), Ok(misses)) = (u32::try_from(stats.hits), u32::try_from(stats.misses))
    {
        out.local_action_cache = Some(LocalActionCache {
            hits,
            misses,
            miss_reasons: project_miss_reasons(&stats.miss_details),
        });
    }
    if let Some(files) = metrics
        .artifact_metrics
        .as_ref()
        .and_then(|a| a.output_artifacts_from_action_cache.as_ref())
        && let (Ok(count), Ok(bytes)) = (
            u32::try_from(files.count),
            u64::try_from(files.size_in_bytes),
        )
    {
        out.reused_artifacts = Some(ReusedArtifacts {
            files: count,
            bytes,
        });
    }
    if let Some(remote) = &metrics.remote_analysis_cache_statistics
        && let (Ok(hits), Ok(misses)) = (
            u64::try_from(remote.cache_hits),
            u64::try_from(remote.cache_misses),
        )
    {
        out.remote_analysis_cache = Some(CounterPair { hits, misses });
    }
    (!out.is_empty()).then_some(out)
}

fn project_build_metrics(metrics: &BuildMetrics, bep: &mut Bep) {
    if let Some(summary) = &metrics.action_summary {
        bep.runner_counts = Some(
            summary
                .runner_count
                .iter()
                .filter_map(|rc| {
                    let count = u32::try_from(rc.count).ok()?;
                    (!rc.name.is_empty()).then(|| NamedCount {
                        name: rc.name.clone(),
                        count,
                    })
                })
                .collect(),
        );
    }
    bep.cache_metrics = project_cache_metrics(metrics);
}

fn project(event: BuildEvent, bep: &mut Bep) {
    if let Some(Payload::StructuredCommandLine(command_line)) = &event.payload {
        project_command_line(command_line, bep);
    }
    if let Some(Payload::OptionsParsed(options)) = &event.payload {
        bep.options = Some(BuildOptions {
            startup_options: options.startup_options.clone(),
            explicit_startup_options: options.explicit_startup_options.clone(),
            cmd_line: options.cmd_line.clone(),
            explicit_cmd_line: options.explicit_cmd_line.clone(),
        });
    }
    if let Some(Payload::BuildMetrics(metrics)) = &event.payload {
        project_build_metrics(metrics, bep);
    }
    let Some(id) = event.id.and_then(|id| id.id) else {
        return;
    };
    match (id, event.payload) {
        (Id::NamedSet(id), Some(Payload::NamedSetOfFiles(set))) => {
            bep.file_sets.push(FileSet {
                id: id.id,
                files: reported_files(set.files),
                children: set.file_sets.into_iter().map(|child| child.id).collect(),
            });
        }
        (Id::TargetCompleted(id), Some(Payload::Completed(result))) => {
            for group in result.output_group {
                bep.output_groups.push(OutputGroup {
                    target: bep.targets.len(),
                    name: group.name,
                    incomplete: group.incomplete,
                    files: reported_files(group.inline_files),
                    children: group.file_sets.into_iter().map(|set| set.id).collect(),
                });
            }
            bep.targets.push(TargetResult {
                label: id.label,
                ok: result.success,
                aspect: (!id.aspect.is_empty()).then_some(id.aspect),
                configuration: id
                    .configuration
                    .map(|configuration| configuration.id)
                    .filter(|id| !id.is_empty()),
            });
        }
        (Id::TargetConfigured(id), Some(Payload::Aborted(_))) => {
            bep.targets.push(TargetResult {
                label: id.label,
                ok: false,
                aspect: (!id.aspect.is_empty()).then_some(id.aspect),
                configuration: None,
            });
        }
        (Id::TestSummary(id), Some(Payload::TestSummary(summary))) => {
            bep.tests.push(TestSummary {
                label: id.label,
                status: test_status(summary.overall_status).to_string(),
                total_num_cached: u32::try_from(summary.total_num_cached).ok(),
                total_run_count: u32::try_from(summary.total_run_count).ok(),
            });
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::bep::build_event::Payload;
    use crate::protocol::bep::build_event_id::{
        ConfigurationId, Id, TargetCompletedId, TargetConfiguredId, TestSummaryId,
    };
    use crate::protocol::bep::{
        Aborted, BuildEventId, TargetComplete, TestSummary as ProtoTestSummary,
    };
    use crate::protocol::generated::command_line::{ChunkList, CommandLineSection, OptionList};
    use prost::Message;

    fn event(event: BuildEvent) -> Vec<u8> {
        let mut bytes = Vec::new();
        event.encode_length_delimited(&mut bytes).unwrap();
        bytes
    }

    fn fixture(case: &str) -> Bep {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/invocation")
            .join(case)
            .join("bep.binpb");
        parse(std::fs::File::open(path).unwrap())
    }

    fn target(label: &str, success: bool) -> BuildEvent {
        BuildEvent {
            id: Some(BuildEventId {
                id: Some(Id::TargetCompleted(TargetCompletedId {
                    label: label.into(),
                    ..Default::default()
                })),
            }),
            payload: Some(Payload::Completed(TargetComplete {
                success,
                ..Default::default()
            })),
            ..Default::default()
        }
    }

    #[test]
    fn reported_files_keep_group_identity_and_ignore_file_payloads() {
        use crate::protocol::bep::build_event_id::NamedSetOfFilesId;
        use crate::protocol::bep::{File, NamedSetOfFiles, file};

        let id = NamedSetOfFilesId { id: "42".into() };
        let file = File {
            path_prefix: vec!["bazel-out".into(), "opt".into(), "bin".into()],
            name: "app/tool".into(),
            length: 36,
            file: Some(file::File::Uri("file:///private/ignored".into())),
            ..Default::default()
        };
        let set = BuildEvent {
            id: Some(BuildEventId {
                id: Some(Id::NamedSet(id.clone())),
            }),
            payload: Some(Payload::NamedSetOfFiles(NamedSetOfFiles {
                files: vec![file.clone()],
                file_sets: Vec::new(),
            })),
            ..Default::default()
        };
        let mut second = completed("//app:tool", "", "opt", true);
        let Some(Payload::Completed(result)) = &mut second.payload else {
            unreachable!()
        };
        result.output_group.push(crate::protocol::bep::OutputGroup {
            name: "default".into(),
            incomplete: true,
            inline_files: vec![file],
            file_sets: vec![id],
        });
        let bytes = [
            event(completed("//app:tool", "", "dbg", true)),
            event(second),
            event(set),
        ]
        .concat();
        let parsed = parse(&bytes[..]);
        let group = &parsed.output_groups[0];
        assert_eq!(group.target, 1);
        assert!(group.incomplete);
        assert_eq!(group.children, ["42"]);
        assert_eq!(parsed.file_sets[0].files, group.files);
        assert_eq!(group.files[0].path, "bazel-out/opt/bin/app/tool");
        assert_eq!(group.files[0].bytes, 36);
        assert!(!serde_json::to_string(&parsed).unwrap().contains("private"));
    }

    fn completed(label: &str, aspect: &str, configuration: &str, success: bool) -> BuildEvent {
        BuildEvent {
            id: Some(BuildEventId {
                id: Some(Id::TargetCompleted(TargetCompletedId {
                    label: label.into(),
                    aspect: aspect.into(),
                    configuration: Some(ConfigurationId {
                        id: configuration.into(),
                    }),
                })),
            }),
            payload: Some(Payload::Completed(TargetComplete {
                success,
                ..Default::default()
            })),
            ..Default::default()
        }
    }

    #[test]
    fn same_label_results_keep_their_aspect_and_configuration_identity() {
        let mut stream = event(completed("//pkg:lib", "", "cfg-a", true));
        stream.extend(event(completed("//pkg:lib", "rustfmt", "cfg-a", true)));
        stream.extend(event(completed("//pkg:lib", "clippy", "cfg-a", false)));
        stream.extend(event(completed("//pkg:lib", "", "cfg-b", true)));
        let parsed = parse(stream.as_slice());
        assert_eq!(
            parsed.targets,
            [
                TargetResult {
                    label: "//pkg:lib".into(),
                    ok: true,
                    aspect: None,
                    configuration: Some("cfg-a".into()),
                },
                TargetResult {
                    label: "//pkg:lib".into(),
                    ok: true,
                    aspect: Some("rustfmt".into()),
                    configuration: Some("cfg-a".into()),
                },
                TargetResult {
                    label: "//pkg:lib".into(),
                    ok: false,
                    aspect: Some("clippy".into()),
                    configuration: Some("cfg-a".into()),
                },
                TargetResult {
                    label: "//pkg:lib".into(),
                    ok: true,
                    aspect: None,
                    configuration: Some("cfg-b".into()),
                },
            ]
        );
        let json = serde_json::to_value(&parsed.targets).unwrap();
        assert_eq!(json[0]["configuration"], "cfg-a");
        assert!(json[0].get("aspect").is_none());
        assert_eq!(json[1]["aspect"], "rustfmt");
        assert_eq!(json[2]["aspect"], "clippy");
        assert_eq!(json[3]["configuration"], "cfg-b");
        assert!(!parsed.truncated);
    }

    #[test]
    fn projects_target_results_and_test_statuses() {
        let mut stream = event(target("//pkg:ok", true));
        stream.extend(event(target("//pkg:bad", false)));
        stream.extend(event(BuildEvent {
            id: Some(BuildEventId {
                id: Some(Id::TestSummary(TestSummaryId {
                    label: "//pkg:test".into(),
                    ..Default::default()
                })),
            }),
            payload: Some(Payload::TestSummary(ProtoTestSummary {
                overall_status: 4,
                ..Default::default()
            })),
            ..Default::default()
        }));
        let parsed = parse(stream.as_slice());
        assert_eq!(
            parsed.targets,
            [
                TargetResult {
                    label: "//pkg:ok".into(),
                    ok: true,
                    aspect: None,
                    configuration: None,
                },
                TargetResult {
                    label: "//pkg:bad".into(),
                    ok: false,
                    aspect: None,
                    configuration: None,
                },
            ]
        );
        assert_eq!(
            parsed.tests,
            [TestSummary {
                label: "//pkg:test".into(),
                status: "FAILED".into(),
                total_num_cached: Some(0),
                total_run_count: Some(0),
            }]
        );
        assert!(!parsed.truncated);
    }

    #[test]
    fn projects_all_options_parsed_groups_and_keeps_empty_distinct_from_missing() {
        let parsed = parse(
            event(BuildEvent {
                payload: Some(Payload::OptionsParsed(
                    crate::protocol::bep::OptionsParsed {
                        startup_options: vec!["--batch".into(), "--output_base=/tmp/base".into()],
                        explicit_startup_options: vec!["--batch".into()],
                        cmd_line: vec!["--color=yes".into(), "--jobs=8".into()],
                        explicit_cmd_line: vec!["--jobs=8".into()],
                        ..Default::default()
                    },
                )),
                ..Default::default()
            })
            .as_slice(),
        );
        assert_eq!(
            parsed.options,
            Some(BuildOptions {
                startup_options: vec!["--batch", "--output_base=/tmp/base"]
                    .into_iter()
                    .map(str::to_string)
                    .collect(),
                explicit_startup_options: vec!["--batch".into()],
                cmd_line: vec!["--color=yes".into(), "--jobs=8".into()],
                explicit_cmd_line: vec!["--jobs=8".into()],
            })
        );
        assert_eq!(parse(event(BuildEvent::default()).as_slice()).options, None);
        assert_eq!(
            parse(
                event(BuildEvent {
                    payload: Some(Payload::OptionsParsed(Default::default())),
                    ..Default::default()
                })
                .as_slice()
            )
            .options,
            Some(BuildOptions::default())
        );
    }

    #[test]
    fn optional_display_fields_are_omitted_when_unreported() {
        let parsed: Bep =
            serde_json::from_str(r#"{"targets":[],"tests":[],"truncated":false}"#).unwrap();
        assert_eq!(parsed.options, None);
        assert_eq!(parsed.original_command_line, None);
        assert_eq!(parsed.canonical_command_line, None);
    }

    fn command_line(label: &str, sections: Vec<CommandLineSection>) -> BuildEvent {
        BuildEvent {
            payload: Some(Payload::StructuredCommandLine(CommandLine {
                command_line_label: label.into(),
                sections,
            })),
            ..Default::default()
        }
    }

    fn chunks(label: &str, values: &[&str]) -> CommandLineSection {
        CommandLineSection {
            section_label: label.into(),
            section_type: Some(SectionType::ChunkList(ChunkList {
                chunk: values.iter().map(|value| (*value).into()).collect(),
            })),
        }
    }

    fn options(values: &[(&str, &str)]) -> CommandLineSection {
        CommandLineSection {
            section_label: "command options".into(),
            section_type: Some(SectionType::OptionList(OptionList {
                option: values
                    .iter()
                    .map(|(form, value)| CommandLineOption {
                        combined_form: (*form).into(),
                        option_value: (*value).into(),
                        ..Default::default()
                    })
                    .collect(),
            })),
        }
    }

    #[test]
    fn structured_command_lines_keep_order_spelling_repeats_and_argument_boundaries() {
        let mut stream = event(command_line(
            "original",
            vec![
                chunks("executable", &["bazel"]),
                options(&[("--batch", "true")]),
                chunks("command", &["test"]),
                options(&[("--define=a=b c", "a=b c"), ("--define d=e", "d=e")]),
                CommandLineSection::default(),
                chunks("residual", &["//pkg:test", ""]),
            ],
        ));
        stream.extend(event(command_line(
            "canonical",
            vec![chunks("executable", &["bazel", "test", "//pkg:test"])],
        )));
        stream.extend(event(command_line("tool", vec![])));
        let parsed = parse(stream.as_slice());
        assert_eq!(
            parsed.original_command_line.as_deref(),
            Some("bazel --batch test --define='a=b c' --define d=e //pkg:test ''")
        );
        assert_eq!(
            parsed.canonical_command_line.as_deref(),
            Some("bazel test //pkg:test")
        );
        let json = serde_json::to_value(&parsed).unwrap();
        assert_eq!(json["canonicalCommandLine"], "bazel test //pkg:test");
        assert_eq!(serde_json::from_value::<Bep>(json).unwrap(), parsed);
    }

    #[test]
    fn command_line_quoting_handles_quotes_empty_values_and_shell_syntax() {
        let parsed = parse(
            event(command_line(
                "original",
                vec![
                    chunks(
                        "executable",
                        &["/path with space/bazel", "//pkg:$(id);`whoami`"],
                    ),
                    options(&[
                        ("--run_under echo it's ready", "echo it's ready"),
                        ("-c\topt", "opt"),
                        ("--define=", ""),
                        ("--define=key=$HOME $(id)", "key=$HOME $(id)"),
                        ("--foo=$(id)=value", "value"),
                        ("--foo;echo value", "value"),
                        ("--foo\nvalue", "value"),
                        ("--foo\u{2028}value", "value"),
                        ("--foo unusual value", "different"),
                    ]),
                ],
            ))
            .as_slice(),
        );
        assert_eq!(
            parsed.original_command_line.as_deref(),
            Some(concat!(
                "'/path with space/bazel' '//pkg:$(id);`whoami`' ",
                "--run_under 'echo it'\\''s ready' -c\topt --define='' ",
                "--define='key=$HOME $(id)' '--foo=$(id)=value' '--foo;echo value' ",
                "'--foo\nvalue' '--foo\u{2028}value' '--foo unusual value'"
            ))
        );
    }

    #[test]
    fn structured_command_line_missing_empty_and_unknown_are_distinct() {
        let empty = parse(event(command_line("original", vec![])).as_slice());
        assert_eq!(empty.original_command_line.as_deref(), Some(""));
        assert_eq!(empty.canonical_command_line, None);
        let unknown = parse(event(command_line("tool", vec![])).as_slice());
        assert_eq!(unknown.original_command_line, None);
        assert_eq!(unknown.canonical_command_line, None);
        let json = serde_json::to_value(unknown).unwrap();
        assert!(json.get("originalCommandLine").is_none());
        assert!(json.get("canonicalCommandLine").is_none());
    }

    #[test]
    fn dash_residue_has_one_option_boundary() {
        let parsed = parse(
            event(command_line(
                "original",
                vec![
                    chunks("command", &["run"]),
                    chunks("residual", &["//pkg:tool", "--help"]),
                ],
            ))
            .as_slice(),
        );
        assert_eq!(
            parsed.original_command_line.as_deref(),
            Some("run -- //pkg:tool --help")
        );
        let explicit = parse(
            event(command_line(
                "original",
                vec![chunks("residual", &["--", "--help"])],
            ))
            .as_slice(),
        );
        assert_eq!(explicit.original_command_line.as_deref(), Some("-- --help"));
    }

    #[test]
    fn ok_fixture_has_all_expected_targets_and_test() {
        let parsed = fixture("ok");
        assert_eq!(
            parsed.targets,
            [
                "//pkg:tool",
                "//pkg:a",
                "//pkg:c",
                "//pkg:b",
                "//pkg:d",
                "//pkg:t"
            ]
            .map(|label| TargetResult {
                label: label.into(),
                ok: true,
                aspect: None,
                configuration: None,
            })
        );
        assert_eq!(
            parsed.tests,
            [TestSummary {
                label: "//pkg:t".into(),
                status: "PASSED".into(),
                total_num_cached: Some(0),
                total_run_count: Some(0),
            }]
        );
        assert!(!parsed.truncated);
    }

    #[test]
    fn failed_and_aborted_fixtures_keep_the_failed_target() {
        assert_eq!(
            fixture("action_failed").targets,
            [TargetResult {
                label: "//fail:x".into(),
                ok: false,
                aspect: None,
                configuration: None,
            }]
        );
        assert_eq!(
            fixture("analysis_failed").targets,
            [TargetResult {
                label: "//dep:x".into(),
                ok: false,
                aspect: None,
                configuration: None,
            }]
        );
    }

    #[test]
    fn empty_and_cached_fixtures_are_complete() {
        assert_eq!(fixture("loading_failed"), Bep::default());
        assert_eq!(
            fixture("disk_cache_hit").targets,
            [TargetResult {
                label: "//pkg:cached".into(),
                ok: true,
                aspect: None,
                configuration: None,
            }]
        );
    }

    #[test]
    fn truncated_fixture_retains_completed_targets_and_test() {
        let parsed = fixture("bep_truncated");
        let complete = fixture("ok");
        assert_eq!(parsed.targets, complete.targets);
        assert_eq!(parsed.tests, complete.tests);
        assert!(parsed.truncated);
    }

    #[test]
    fn aborted_configuration_is_a_failed_target() {
        let parsed = parse(
            event(BuildEvent {
                id: Some(BuildEventId {
                    id: Some(Id::TargetConfigured(TargetConfiguredId {
                        label: "//dep:x".into(),
                        aspect: "ObjcProtoAspect".into(),
                    })),
                }),
                payload: Some(Payload::Aborted(Aborted::default())),
                ..Default::default()
            })
            .as_slice(),
        );
        assert_eq!(
            parsed.targets,
            [TargetResult {
                label: "//dep:x".into(),
                ok: false,
                aspect: Some("ObjcProtoAspect".into()),
                configuration: None,
            }]
        );
        let json = serde_json::to_value(&parsed.targets).unwrap();
        assert_eq!(json[0]["aspect"], "ObjcProtoAspect");
        assert!(json[0].get("configuration").is_none());
    }

    #[test]
    fn clean_boundary_eof_is_complete() {
        assert_eq!(parse([].as_slice()), Bep::default());
        assert!(!parse(event(target("//pkg:x", true)).as_slice()).truncated);
        assert!(!parse([0x80, 0].as_slice()).truncated);
    }

    #[test]
    fn partial_varint_keeps_previous_events_and_marks_incomplete() {
        let mut stream = event(target("//pkg:x", true));
        stream.push(0x80);
        assert_eq!(parse(stream.as_slice()).targets.len(), 1);
        assert!(parse(stream.as_slice()).truncated);
    }

    #[test]
    fn partial_body_keeps_previous_events_and_marks_incomplete() {
        let mut stream = event(target("//pkg:x", true));
        stream.extend([0x03, 0x0a]);
        assert_eq!(parse(stream.as_slice()).targets.len(), 1);
        assert!(parse(stream.as_slice()).truncated);
    }

    #[test]
    fn malformed_frame_keeps_previous_events_and_marks_incomplete() {
        let mut stream = event(target("//pkg:x", true));
        stream.extend([0x01, 0xff]);
        assert_eq!(parse(stream.as_slice()).targets.len(), 1);
        assert!(parse(stream.as_slice()).truncated);
    }

    #[test]
    fn rejects_overflowing_and_oversize_frame_lengths() {
        for prefix in [
            vec![0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x02],
            vec![0x82, 0x80, 0x80, 0x08],
        ] {
            let parsed = parse(prefix.as_slice());
            assert!(parsed.truncated);
            assert!(parsed.targets.is_empty());
        }
    }

    /// A stream that overflows the display budget, then keeps logging.
    fn over_limit_stream() -> Vec<u8> {
        let mut stream = Vec::new();
        for _ in 0..10 {
            stream.extend(event(target(&"x".repeat(1024 * 1024), true)));
        }
        stream.extend(event(BuildEvent {
            payload: Some(Payload::OptionsParsed(
                crate::protocol::bep::OptionsParsed {
                    cmd_line: vec!["x".repeat(DISPLAY_LIMIT)],
                    ..Default::default()
                },
            )),
            ..Default::default()
        }));
        stream.extend(event(BuildEvent {
            payload: Some(Payload::Progress(crate::protocol::bep::Progress {
                stderr: "界".repeat(LOG_LIMIT),
                stdout: "tail".into(),
            })),
            ..Default::default()
        }));
        stream
    }

    #[test]
    fn one_scan_bounds_the_bep_display_and_marks_it_truncated() {
        let stream = over_limit_stream();
        let parsed = parse_detail(stream.as_slice(), stream.len() as u64);
        assert_eq!(parsed.failure, None);
        assert!(parsed.bep.truncated);
        assert!(serde_json::to_vec(&parsed.bep).unwrap().len() <= DISPLAY_LIMIT);
        assert!(parsed.bep.options.is_none());
    }

    #[test]
    fn the_unicode_log_tail_survives_the_display_limit() {
        let stream = over_limit_stream();
        let parsed = parse_detail(stream.as_slice(), stream.len() as u64);
        assert!(parsed.log.len() <= LOG_LIMIT);
        assert!(parsed.log.ends_with("tail"));
        assert!(parsed.log.starts_with('界'));
    }

    #[test]
    fn frame_length_cannot_allocate_past_the_file_snapshot() {
        let parsed = parse_detail([0x80, 0x80, 0x80, 0x04].as_slice(), 4);
        assert_eq!(parsed.failure, Some(EventFailure::Parse));
        assert_eq!(parsed.events, 0);
    }

    #[test]
    fn test_status_names_match_bazel() {
        assert_eq!(
            (0..=8).map(test_status).collect::<Vec<_>>(),
            [
                "NO_STATUS",
                "PASSED",
                "FLAKY",
                "TIMEOUT",
                "FAILED",
                "INCOMPLETE",
                "REMOTE_FAILURE",
                "FAILED_TO_BUILD",
                "TOOL_HALTED_BEFORE_TESTING",
            ]
        );
    }

    fn metrics_frame(metrics: BuildMetrics) -> Vec<u8> {
        event(BuildEvent {
            payload: Some(Payload::BuildMetrics(metrics)),
            ..Default::default()
        })
    }

    #[test]
    fn projects_and_merges_cache_metrics() {
        use crate::protocol::bep::build_metrics::artifact_metrics::FilesMetric;
        use crate::protocol::bep::build_metrics::{
            ActionSummary, ArtifactMetrics, RemoteAnalysisCacheStatistics,
        };
        use crate::protocol::generated::blaze::ActionCacheStatistics;
        use crate::protocol::generated::blaze::action_cache_statistics::MissDetail;

        let mut stream = metrics_frame(BuildMetrics {
            action_summary: Some(ActionSummary {
                action_cache_statistics: Some(ActionCacheStatistics {
                    hits: 3,
                    misses: 1,
                    miss_details: vec![
                        MissDetail {
                            reason: MissReason::DigestMismatch as i32,
                            count: 1,
                        },
                        MissDetail {
                            reason: MissReason::NotCached as i32,
                            count: 0,
                        },
                        MissDetail {
                            reason: 99,
                            count: 2,
                        },
                        MissDetail {
                            reason: MissReason::NotCached as i32,
                            count: -1,
                        },
                    ],
                    ..Default::default()
                }),
                runner_count: vec![
                    crate::protocol::bep::build_metrics::action_summary::RunnerCount {
                        name: "darwin-sandbox".into(),
                        count: 4,
                        exec_kind: String::new(),
                    },
                ],
                ..Default::default()
            }),
            ..Default::default()
        });
        stream.extend(metrics_frame(BuildMetrics {
            action_summary: Some(ActionSummary::default()),
            artifact_metrics: Some(ArtifactMetrics {
                output_artifacts_from_action_cache: Some(FilesMetric {
                    count: 7,
                    size_in_bytes: 1_024,
                }),
                ..Default::default()
            }),
            remote_analysis_cache_statistics: Some(RemoteAnalysisCacheStatistics {
                cache_hits: 5,
                cache_misses: 0,
                ..Default::default()
            }),
            ..Default::default()
        }));

        let parsed = parse(stream.as_slice());
        assert_eq!(
            parsed.runner_counts,
            Some(vec![NamedCount {
                name: "darwin-sandbox".into(),
                count: 4,
            }])
        );
        assert_eq!(
            parsed.cache_metrics,
            Some(CacheMetrics {
                local_action_cache: Some(LocalActionCache {
                    hits: 3,
                    misses: 1,
                    miss_reasons: vec![
                        NamedCount {
                            name: "DIGEST_MISMATCH".into(),
                            count: 1,
                        },
                        NamedCount {
                            name: "Unknown (99)".into(),
                            count: 2,
                        },
                    ],
                }),
                reused_artifacts: Some(ReusedArtifacts {
                    files: 7,
                    bytes: 1_024,
                }),
                remote_analysis_cache: Some(CounterPair { hits: 5, misses: 0 }),
            })
        );
    }

    #[test]
    fn miss_reasons_deduplicate_saturate_and_respect_cap() {
        use crate::protocol::bep::build_metrics::ActionSummary;
        use crate::protocol::generated::blaze::ActionCacheStatistics;
        use crate::protocol::generated::blaze::action_cache_statistics::MissDetail;

        let mut details = vec![
            MissDetail {
                reason: MissReason::DigestMismatch as i32,
                count: i32::MAX,
            },
            MissDetail {
                reason: MissReason::DigestMismatch as i32,
                count: 5,
            },
        ];
        for i in 100..(100 + MAX_MISS_REASONS as i32 + 10) {
            details.push(MissDetail {
                reason: i,
                count: 1,
            });
        }
        let parsed = parse(
            metrics_frame(BuildMetrics {
                action_summary: Some(ActionSummary {
                    action_cache_statistics: Some(ActionCacheStatistics {
                        hits: 1,
                        misses: 2,
                        miss_details: details,
                        ..Default::default()
                    }),
                    ..Default::default()
                }),
                ..Default::default()
            })
            .as_slice(),
        );
        let reasons = &parsed
            .cache_metrics
            .unwrap()
            .local_action_cache
            .unwrap()
            .miss_reasons;
        assert_eq!(reasons.len(), MAX_MISS_REASONS);
        assert_eq!(reasons[0].name, "DIGEST_MISMATCH");
        assert_eq!(reasons[0].count, (i32::MAX as u32).saturating_add(5));
    }

    #[test]
    fn cache_metrics_budget_exhaustion_keeps_previous_and_marks_truncated() {
        let mut bep = Bep::default();
        let mut size = json_size(&bep);
        let initial = CacheMetrics {
            local_action_cache: Some(LocalActionCache {
                hits: 1,
                misses: 0,
                miss_reasons: vec![],
            }),
            ..Default::default()
        };
        merge_bounded(
            &mut bep,
            Bep {
                cache_metrics: Some(initial.clone()),
                ..Default::default()
            },
            &mut size,
        );
        assert!(!bep.truncated);

        // Exhaust remaining budget so adding reused_artifacts does not fit.
        size = DISPLAY_LIMIT;
        merge_bounded(
            &mut bep,
            Bep {
                cache_metrics: Some(CacheMetrics {
                    reused_artifacts: Some(ReusedArtifacts {
                        files: 9,
                        bytes: 4096,
                    }),
                    ..Default::default()
                }),
                ..Default::default()
            },
            &mut size,
        );
        assert!(bep.truncated);
        assert_eq!(bep.cache_metrics, Some(initial));
    }

    #[test]
    fn runner_counts_transition_none_empty_nonempty_empty() {
        use crate::protocol::bep::build_metrics::ActionSummary;
        use crate::protocol::bep::build_metrics::action_summary::RunnerCount as ProtoRunner;

        let mut stream = Vec::new();
        stream.extend(metrics_frame(BuildMetrics {
            action_summary: Some(ActionSummary::default()),
            ..Default::default()
        }));
        assert_eq!(parse(stream.as_slice()).runner_counts, Some(vec![]));

        stream.extend(metrics_frame(BuildMetrics {
            action_summary: Some(ActionSummary {
                runner_count: vec![ProtoRunner {
                    name: "local".into(),
                    count: 2,
                    exec_kind: String::new(),
                }],
                ..Default::default()
            }),
            ..Default::default()
        }));
        stream.extend(metrics_frame(BuildMetrics {
            action_summary: Some(ActionSummary::default()),
            ..Default::default()
        }));
        assert_eq!(
            parse(stream.as_slice()).runner_counts,
            Some(vec![NamedCount {
                name: "local".into(),
                count: 2,
            }])
        );
    }

    #[test]
    fn cache_metrics_drop_negative_or_empty_values() {
        use crate::protocol::bep::build_metrics::artifact_metrics::FilesMetric;
        use crate::protocol::bep::build_metrics::{
            ActionSummary, ArtifactMetrics, RemoteAnalysisCacheStatistics,
        };
        use crate::protocol::generated::blaze::ActionCacheStatistics;

        let negative = parse(
            metrics_frame(BuildMetrics {
                action_summary: Some(ActionSummary {
                    action_cache_statistics: Some(ActionCacheStatistics {
                        hits: -1,
                        misses: 0,
                        ..Default::default()
                    }),
                    ..Default::default()
                }),
                artifact_metrics: Some(ArtifactMetrics {
                    output_artifacts_from_action_cache: Some(FilesMetric {
                        count: 1,
                        size_in_bytes: -1,
                    }),
                    ..Default::default()
                }),
                remote_analysis_cache_statistics: Some(RemoteAnalysisCacheStatistics {
                    cache_hits: -1,
                    cache_misses: 0,
                    ..Default::default()
                }),
                ..Default::default()
            })
            .as_slice(),
        );
        assert_eq!(negative.cache_metrics, None);
        assert_eq!(
            parse(metrics_frame(BuildMetrics::default()).as_slice()).cache_metrics,
            None
        );
    }

    #[test]
    fn test_summary_projects_cached_and_run_counts() {
        let parsed = parse(
            event(BuildEvent {
                id: Some(BuildEventId {
                    id: Some(Id::TestSummary(TestSummaryId {
                        label: "//pkg:t".into(),
                        ..Default::default()
                    })),
                }),
                payload: Some(Payload::TestSummary(ProtoTestSummary {
                    overall_status: 1,
                    total_num_cached: 2,
                    total_run_count: 4,
                    ..Default::default()
                })),
                ..Default::default()
            })
            .as_slice(),
        );
        assert_eq!(
            parsed.tests,
            [TestSummary {
                label: "//pkg:t".into(),
                status: "PASSED".into(),
                total_num_cached: Some(2),
                total_run_count: Some(4),
            }]
        );
    }
}

#[cfg(test)]
mod zstd_tests {
    use super::*;
    use std::io::Write;

    struct FailingRead(io::ErrorKind);

    impl Read for FailingRead {
        fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
            Err(io::Error::new(self.0, "input read failed"))
        }
    }

    fn frame() -> Vec<u8> {
        BuildEvent {
            payload: Some(Payload::Progress(crate::protocol::bep::Progress {
                stdout: "output".into(),
                stderr: String::new(),
            })),
            ..Default::default()
        }
        .encode_length_delimited_to_vec()
    }

    /// A complete checksummed frame, matching what the receiver writes.
    fn zstd(bytes: &[u8]) -> Vec<u8> {
        let mut encoder = zstd::stream::write::Encoder::new(Vec::new(), 0).unwrap();
        encoder.include_checksum(true).unwrap();
        encoder.write_all(bytes).unwrap();
        encoder.finish().unwrap()
    }

    #[test]
    fn zstd_progress_is_decoded() {
        let encoded = zstd(&frame());
        let parsed = parse_zstd(encoded.as_slice(), encoded.len() as u64);
        assert_eq!(parsed.log, "output");
        assert_eq!(parsed.events, 1);
        assert_eq!(parsed.failure, None);
    }

    #[test]
    fn snapshot_excludes_later_appends() {
        let mut encoded = zstd(&frame());
        let length = encoded.len() as u64;
        encoded.extend(b"later invalid zstd");
        let parsed = parse_zstd(encoded.as_slice(), length);
        assert_eq!(parsed.log, "output");
        assert_eq!(parsed.failure, None);
    }

    #[test]
    fn truncated_checksum_preserves_prefix_as_invalid() {
        let frame = frame();
        let mut encoded = zstd(&frame);
        encoded.truncate(encoded.len() - 1);
        let parsed = parse_zstd(encoded.as_slice(), encoded.len() as u64);
        assert_eq!(parsed.log, "output");
        assert_eq!(parsed.failure, Some(EventFailure::Parse));
    }

    #[test]
    fn corrupt_checksum_preserves_prefix_as_invalid() {
        let frame = frame();
        let mut encoded = zstd(&frame);
        let last = encoded.len() - 1;
        encoded[last] ^= 1;
        let parsed = parse_zstd(encoded.as_slice(), encoded.len() as u64);
        assert_eq!(parsed.log, "output");
        assert_eq!(parsed.failure, Some(EventFailure::Parse));
    }

    #[test]
    fn physical_input_failure_is_a_read_error() {
        for kind in [io::ErrorKind::Other, io::ErrorKind::UnexpectedEof] {
            let parsed = parse_zstd(FailingRead(kind), 1);
            assert_eq!(parsed.failure, Some(EventFailure::Read));
            let encoded = zstd(&frame());
            let input = encoded.as_slice().chain(FailingRead(kind));
            let parsed = parse_zstd(input, encoded.len() as u64 + 1);
            assert_eq!(parsed.log, "output");
            assert_eq!(parsed.failure, Some(EventFailure::Read));
        }
    }

    #[test]
    fn projects_build_metrics_runner_counts_and_drops_negatives() {
        use crate::protocol::bep::BuildMetrics;
        use crate::protocol::bep::build_metrics::ActionSummary;
        use crate::protocol::bep::build_metrics::action_summary::RunnerCount as ProtoRunner;

        let event = BuildEvent {
            payload: Some(Payload::BuildMetrics(BuildMetrics {
                action_summary: Some(ActionSummary {
                    runner_count: vec![
                        ProtoRunner {
                            name: "disk cache hit".into(),
                            count: 12,
                            exec_kind: String::new(),
                        },
                        ProtoRunner {
                            name: "darwin-sandbox".into(),
                            count: 4,
                            exec_kind: String::new(),
                        },
                        ProtoRunner {
                            name: "negative".into(),
                            count: -3,
                            exec_kind: String::new(),
                        },
                        ProtoRunner {
                            name: String::new(),
                            count: 5,
                            exec_kind: String::new(),
                        },
                    ],
                    ..Default::default()
                }),
                ..Default::default()
            })),
            ..Default::default()
        };
        let mut raw = Vec::new();
        event.encode_length_delimited(&mut raw).unwrap();
        let parsed = parse(raw.as_slice());
        assert_eq!(
            parsed.runner_counts,
            Some(vec![
                NamedCount {
                    name: "disk cache hit".into(),
                    count: 12,
                },
                NamedCount {
                    name: "darwin-sandbox".into(),
                    count: 4,
                },
            ])
        );

        let empty_event = BuildEvent {
            payload: Some(Payload::BuildMetrics(BuildMetrics {
                action_summary: Some(ActionSummary::default()),
                ..Default::default()
            })),
            ..Default::default()
        };
        let mut empty_raw = Vec::new();
        empty_event.encode_length_delimited(&mut empty_raw).unwrap();
        assert_eq!(parse(empty_raw.as_slice()).runner_counts, Some(vec![]));
    }
}
