//! Fast target-list ingestion and on-demand reads for packages and rules.
//!
//! Triggers: workspace open and manual refresh. Each refresh runs its own
//! scoped query as an owned invocation; Bazel's own lock decides whether
//! queries can run alongside other commands, and the caller's request id
//! decides which reply is current.

use crate::actions;
use crate::configured;
use crate::query_proto::{self, ParsedQuery};
use crate::runner;
use crate::snapshot::{self, Status, Target, TargetIndex};
use crate::state::Core;
use serde::{Deserialize, Serialize};
use std::io::{BufReader, ErrorKind, Read};
use std::process::{Child, Stdio};
use std::sync::Arc;
use std::thread;
use tauri::AppHandle;
use tempfile::NamedTempFile;

/// Maximum retained stderr diagnostic payload. Read storage, allocation
/// capacity, UTF-8 conversion, and total process memory are separate.
const STDERR_TAIL_BYTES: usize = 8 * 1024;

enum Outcome<T> {
    Ok(T),
    /// exit != 0 but some query data was parsed.
    Partial(T, IngestError),
    Failed(IngestError),
}

impl<T> Outcome<T> {
    /// Inspector tabs require a successful Bazel exit.
    fn complete(self) -> Result<T, String> {
        match self {
            Self::Ok(value) => Ok(value),
            Self::Failed(error) | Self::Partial(_, error) => Err(error.summary),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestError {
    /// Exit code of the query process, if it ran to an exit.
    pub exit_code: Option<i32>,
    /// Short human-readable summary (tail of stderr, timeout, spawn error).
    pub summary: String,
}

/// The result of one target-list refresh: the parsed index, or the error
/// that prevented it. A partial fetch carries both.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetLoad {
    pub snapshot: Option<TargetIndex>,
    pub error: Option<IngestError>,
}

/// Run the scoped target-list query for `ws` and return its result. Every
/// call is an independent owned invocation; nothing is cached in the core.
pub fn request(
    app: AppHandle,
    core: Arc<Core>,
    ws: &str,
    scope: crate::scope::Scope,
) -> Result<TargetLoad, String> {
    let query = scope.validated()?.rules_query();
    let outcome = fetch(
        &core,
        spawn_read(&core, ws, "query", &query, query_args(&query, "label_kind")),
        || core.emit(&app),
        snapshot::parse_label_kind,
        |targets: &Vec<Target>| !targets.is_empty(),
    );
    Ok(target_load(outcome))
}

fn target_load(outcome: Outcome<Vec<Target>>) -> TargetLoad {
    let (snapshot, error) = match outcome {
        Outcome::Ok(targets) => (Some(snapshot::build_index(targets, Status::Ok)), None),
        Outcome::Partial(targets, error) => (
            Some(snapshot::build_index(targets, Status::Partial)),
            Some(error),
        ),
        Outcome::Failed(error) => (None, Some(error)),
    };
    TargetLoad { snapshot, error }
}

#[tracing::instrument(target = "zelith::operations", name = "package.targets", skip_all)]
pub fn package_targets(
    app: AppHandle,
    core: Arc<Core>,
    ws: &str,
    path: &str,
) -> Result<Vec<Box<serde_json::value::RawValue>>, String> {
    let query = crate::scope::package_query(path)?;
    let args = vec![query.clone(), "--output=streamed_jsonproto".into()];
    fetch(
        &core,
        spawn_read(&core, ws, "query", &query, args),
        || core.emit(&app),
        |input| {
            serde_json::Deserializer::from_reader(input)
                .into_iter()
                .collect::<Result<_, _>>()
                .map_err(|e| format!("invalid query JSON: {e}"))
        },
        |_| false,
    )
    .complete()
}

/// Query the selected target in `ws`. External rules need not be in the workspace index.
#[tracing::instrument(target = "zelith::operations", name = "target.detail", skip_all)]
pub fn target_detail(
    app: AppHandle,
    core: Arc<Core>,
    ws: &str,
    label: &str,
) -> Result<snapshot::TargetDetail, String> {
    let query = crate::scope::target_query(label)?;
    let (query, status) = match fetch(
        &core,
        spawn_read(&core, ws, "query", &query, query_args(&query, "proto")),
        || core.emit(&app),
        query_proto::parse_query,
        has_rules,
    ) {
        Outcome::Ok(query) => (query, Status::Ok),
        Outcome::Partial(query, _) => (query, Status::Partial),
        Outcome::Failed(error) => return Err(error.summary),
    };
    snapshot::select_detail(query, status, label).ok_or_else(|| "target rule not found".to_string())
}

fn has_rules(query: &ParsedQuery) -> bool {
    !query.rules.is_empty()
}

#[derive(Debug, Deserialize)]
pub struct TargetContext {
    pub root: String,
    pub checksum: String,
}

impl TargetContext {
    fn validate(&self) -> Result<(), String> {
        crate::scope::cquery_target(&self.root)?;
        // --universe_scope treats commas as separators between patterns.
        if self.root.contains(',')
            || self.checksum.len() != 64
            || !self.checksum.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err("Invalid configured target context".into());
        }
        Ok(())
    }
}

pub struct TargetRequest {
    pub workspace: String,
    pub label: String,
    pub flags: String,
    pub context: Option<TargetContext>,
    pub tab: TargetTab,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TargetTab {
    Configured,
    Actions,
}

impl TargetTab {
    /// Keep the original universe on every hop. Only cquery supports config(),
    /// so Actions filters the returned graph by checksum.
    fn command(
        self,
        label: &str,
        flags: &str,
        context: Option<&TargetContext>,
    ) -> Result<(Vec<String>, &'static str, String), String> {
        let (kind, managed): (crate::query::QueryKind, &[&str]) = match self {
            Self::Actions => (
                crate::query::QueryKind::Aquery,
                &[
                    "--output=proto",
                    "--include_commandline",
                    "--include_artifacts",
                    "--include_param_files",
                    "--include_file_write_contents",
                ],
            ),
            Self::Configured => (
                crate::query::QueryKind::Cquery,
                &[
                    "--output=proto",
                    "--proto:include_configurations",
                    "--transitions=lite",
                ],
            ),
        };
        let label = crate::scope::cquery_target(label)?;
        let mut args = crate::query::build_flags(kind, flags)?;
        if args
            .iter()
            .any(|arg| arg.starts_with("--universe_scope=") || arg.starts_with("-u="))
        {
            return Err("Target inspection sets --universe_scope automatically".into());
        }
        if let Some(context) = context {
            context.validate()?;
            args.push(format!("--universe_scope={}", context.root));
        }
        let expr = match self {
            Self::Configured => {
                let config = context.map_or("target", |c| c.checksum.as_str());
                format!(r#"config("{label}", {config})"#)
            }
            Self::Actions => format!(r#""{label}""#),
        };
        args.extend(managed.iter().map(|s| (*s).to_owned()));
        args.extend(["--".into(), expr.clone()]);
        Ok((args, kind.as_str(), expr))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TargetTabData {
    Configured(configured::ConfiguredTarget),
    Actions(actions::Page),
}

#[tracing::instrument(target = "zelith::operations", name = "target.read", skip_all)]
pub fn read_target(
    app: AppHandle,
    request: Option<actions::Request>,
    core: Arc<Core>,
    target: TargetRequest,
) -> Result<TargetTabData, String> {
    let TargetRequest {
        workspace,
        label,
        flags,
        context,
        tab,
    } = target;
    let (args, cmd, expr) = tab.command(&label, &flags, context.as_ref())?;
    let process = spawn_read(&core, &workspace, cmd, &expr, args);
    let emit = || core.emit(&app);
    match tab {
        TargetTab::Configured => fetch(
            &core,
            process,
            emit,
            configured::parse_configuration,
            |_| false,
        )
        .complete()
        .map(TargetTabData::Configured),
        TargetTab::Actions => {
            let data = fetch(&core, process, emit, actions::parse, |_| false).complete()?;
            let checksum = context.as_ref().map(|c| c.checksum.as_str());
            request
                .ok_or("Missing action request")?
                .open_target(data, checksum)
                .map(TargetTabData::Actions)
        }
    }
}

fn query_args(query: &str, output: &str) -> Vec<String> {
    let mut args = vec![
        query.into(),
        format!("--output={output}"),
        "--keep_going".into(),
    ];
    if output == "proto" {
        args.push("--proto:rule_classes=true".into());
    } else {
        args.push("--noimplicit_deps".into());
    }
    args
}

#[derive(Debug)]
struct ReadProcess {
    child: Child,
    id: String,
    output: NamedTempFile,
}

fn spawn_read(
    core: &Core,
    ws: &str,
    cmd: &str,
    expr: &str,
    mut args: Vec<String>,
) -> Result<ReadProcess, String> {
    let output = route_output(&mut args)?;
    let (child, id) = runner::spawn_query(core, ws, cmd, expr, &args, Stdio::null())?;
    Ok(ReadProcess { child, id, output })
}

/// Keep target lists and binary results out of BEP progress logs.
fn route_output(args: &mut Vec<String>) -> Result<NamedTempFile, String> {
    let end = args
        .iter()
        .position(|arg| arg == "--")
        .unwrap_or(args.len());
    let file = NamedTempFile::new().map_err(|e| format!("cannot create query output: {e}"))?;
    let path = file
        .path()
        .to_str()
        .ok_or("query output path is not UTF-8")?;
    args.insert(end, format!("--output_file={path}"));
    Ok(file)
}

#[tracing::instrument(target = "zelith::operations", name = "bazel.query", skip_all)]
fn fetch<T>(
    core: &Core,
    spawned: Result<ReadProcess, String>,
    emit: impl Fn(),
    parse: impl FnOnce(BufReader<NamedTempFile>) -> Result<T, String>,
    has_data: impl Fn(&T) -> bool,
) -> Outcome<T> {
    let ReadProcess {
        mut child,
        id,
        output,
    } = match spawned {
        Ok(spawned) => spawned,
        Err(summary) => {
            return Outcome::Failed(IngestError {
                exit_code: None,
                summary,
            });
        }
    };
    let _slot = runner::InvocationGuard {
        core,
        id: &id,
        emit: &emit,
    };
    emit();
    let mut stderr = child.stderr.take().expect("stderr piped");
    let stderr_handle = thread::spawn(move || capture_stderr_tail(&mut stderr));
    let exit = match runner::wait_query(core, &id, &mut child) {
        Ok(result) => result,
        Err(summary) => {
            return Outcome::Failed(IngestError {
                exit_code: None,
                summary,
            });
        }
    };
    let stderr = drain_stderr(stderr_handle);
    let parsed = parse(BufReader::new(output));
    classify_output(exit, parsed, &stderr, has_data)
}

fn classify_output<T>(
    exit: i32,
    parsed: Result<T, String>,
    stderr: &[u8],
    has_data: impl Fn(&T) -> bool,
) -> Outcome<T> {
    let code = (exit >= 0).then_some(exit);
    let stderr_tail = String::from_utf8_lossy(stderr);
    let data = match parsed {
        Ok(data) => data,
        Err(parse_error) => {
            // A nonzero Bazel exit can truncate output, so the parser error
            // alone misleads; keep the real stderr diagnostic alongside it.
            let summary = if code != Some(0) && !stderr_tail.trim().is_empty() {
                format!("{} ({})", summarize(&stderr_tail), parse_error)
            } else {
                parse_error
            };
            return Outcome::Failed(IngestError {
                exit_code: code,
                summary,
            });
        }
    };
    match code {
        Some(0) => Outcome::Ok(data),
        _ if has_data(&data) => Outcome::Partial(
            data,
            IngestError {
                exit_code: code,
                summary: summarize(&stderr_tail),
            },
        ),
        _ => Outcome::Failed(IngestError {
            exit_code: code,
            summary: summarize(&stderr_tail),
        }),
    }
}

#[tracing::instrument(target = "zelith::operations", name = "bazel.drain", skip_all)]
fn drain_stderr(reader: thread::JoinHandle<Vec<u8>>) -> Vec<u8> {
    reader.join().unwrap_or_default()
}

/// Drain stderr while retaining at most its final diagnostic bytes.
fn capture_stderr_tail(stderr: &mut impl Read) -> Vec<u8> {
    let mut tail = Vec::with_capacity(STDERR_TAIL_BYTES);
    let mut chunk = [0u8; 8 * 1024];
    loop {
        match stderr.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                let kept = n.min(STDERR_TAIL_BYTES);
                let dropped = (tail.len() + kept).saturating_sub(STDERR_TAIL_BYTES);
                tail.drain(..dropped);
                tail.extend_from_slice(&chunk[n - kept..n]);
                debug_assert!(tail.len() <= STDERR_TAIL_BYTES);
            }
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    tail
}

/// Last non-empty stderr lines, truncated; bazel writes its errors there.
fn summarize(stderr_tail: &str) -> String {
    let lines: Vec<&str> = stderr_tail
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    let s = lines[lines.len().saturating_sub(3)..].join(" | ");
    let s = if s.is_empty() {
        "query failed".to_string()
    } else {
        s
    };
    s.chars().take(300).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::query as query_schema;
    use prost::Message;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;

    #[test]
    fn stderr_tail_is_bounded_independently_of_total_output() {
        let mut output = vec![b'x'; 300_000];
        output.extend_from_slice(b"\nfinal diagnostic marker\n");
        let mut reader = output.as_slice();
        let tail = capture_stderr_tail(&mut reader);
        assert!(reader.is_empty(), "stderr was not fully drained");
        assert_eq!(tail.len(), STDERR_TAIL_BYTES);
        assert_eq!(tail, output[output.len() - STDERR_TAIL_BYTES..]);
    }

    #[test]
    fn stderr_tail_handles_split_utf8_and_keeps_a_valid_summary() {
        let marker = b"\ncontext one\ncontext two\nfinal diagnostic marker\n";
        let mut output = "界".as_bytes().to_vec();
        output.extend(vec![b'x'; STDERR_TAIL_BYTES - marker.len() - 1]);
        output.extend_from_slice(marker);
        let mut reader = (&output[..2]).chain(&output[2..]);
        let tail = capture_stderr_tail(&mut reader);
        assert_eq!(tail.len(), STDERR_TAIL_BYTES);
        assert_eq!(tail[0], "界".as_bytes()[2]);
        let text = String::from_utf8_lossy(&tail);
        assert!(text.starts_with('\u{fffd}'));
        assert_eq!(
            summarize(&text),
            "context one | context two | final diagnostic marker"
        );
    }

    struct QueryFixture {
        workspace: PathBuf,
        core: Core,
    }

    impl QueryFixture {
        fn new() -> Self {
            let workspace =
                std::env::temp_dir().join(format!("zelith-ingest-stderr-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&workspace).unwrap();
            let workspace = workspace.canonicalize().unwrap();
            let result = query_schema::QueryResult {
                target: vec![query_schema::Target {
                    r#type: query_schema::target::Discriminator::Rule as i32,
                    rule: Some(query_schema::Rule {
                        name: "//app:chosen".to_string(),
                        rule_class: "cc_library".to_string(),
                        ..Default::default()
                    }),
                    ..Default::default()
                }],
            };
            fs::write(workspace.join("query.pb"), result.encode_to_vec()).unwrap();
            fs::write(workspace.join("bad.pb"), [0x0a, 0x80]).unwrap();
            let bazel = workspace.join("bazel");
            fs::write(
                &bazel,
                r#"#!/bin/sh
i=0
while [ "$i" -lt 40 ]; do
  printf '%8192s' '' >&2
  i=$((i + 1))
done
printf 'final diagnostic marker\n' >&2
while [ "$#" -gt 0 ] && [ "$1" != query ]; do shift; done
[ "$1" = query ] || exit 99
shift
for arg do
  case "$arg" in
    --output=*) output=$arg ;;
    --output_file=*) file=${arg#--output_file=} ; printf %s "$file" > output-path ;;
    -*) ;;
    *) scenario=$arg ;;
  esac
done
case "$scenario" in
  success) code=0 ;;
  partial | malformed-partial) code=9 ;;
  empty-failure) : > "$file"; exit 7 ;;
  *) exit 99 ;;
esac
case "$output" in
  --output=label_kind)
    printf "wrapper output"
    printf 'cc_library rule //app:chosen\n' > "$file" ;;
  --output=proto)
    printf "wrapper output"
    case "$scenario" in
      malformed-partial) cat bad.pb > "$file" ;;
      *) cat query.pb > "$file" ;;
    esac
    ;;
  *) exit 99 ;;
esac
exit "$code"
"#,
            )
            .unwrap();
            fs::set_permissions(&bazel, fs::Permissions::from_mode(0o700)).unwrap();
            let core = Core::new();
            let mut st = core.state.lock().unwrap();
            st.workspaces.insert(workspace.clone(), Default::default());
            st.bazel = Some(bazel);
            st.receiver = crate::state::ReceiverState::Listening {
                endpoint: "grpc://127.0.0.1:1".into(),
                warning: None,
            };
            drop(st);
            Self { workspace, core }
        }

        fn assert_output_removed(&self) {
            let path = fs::read_to_string(self.workspace.join("output-path")).unwrap();
            assert!(!std::path::Path::new(&path).exists());
        }
    }

    impl Drop for QueryFixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.workspace);
        }
    }

    fn fetch_list(fixture: &QueryFixture, scenario: &str) -> Outcome<Vec<Target>> {
        fetch(
            &fixture.core,
            spawn_read(
                &fixture.core,
                fixture.workspace.to_str().unwrap(),
                "query",
                scenario,
                query_args(scenario, "label_kind"),
            ),
            || (),
            snapshot::parse_label_kind,
            |targets: &Vec<Target>| !targets.is_empty(),
        )
    }

    fn fetch_detail(fixture: &QueryFixture, scenario: &str) -> Outcome<ParsedQuery> {
        let result = fetch(
            &fixture.core,
            spawn_read(
                &fixture.core,
                fixture.workspace.to_str().unwrap(),
                "query",
                scenario,
                query_args(scenario, "proto"),
            ),
            || (),
            query_proto::parse_query,
            has_rules,
        );
        fixture.assert_output_removed();
        result
    }

    #[test]
    fn heavy_stderr_does_not_block_target_list_success() {
        let fixture = QueryFixture::new();
        let load = target_load(fetch_list(&fixture, "success"));
        fixture.assert_output_removed();
        let snapshot = load.snapshot.expect("success carries an index");
        assert!(load.error.is_none());
        assert!(matches!(snapshot.meta.status, Status::Ok));
        assert_eq!(snapshot.targets.len(), 1);
        assert_eq!(snapshot.targets[0].label, "//app:chosen");
        assert_eq!(snapshot.targets[0].rule_class, "cc_library");
    }

    #[test]
    fn empty_target_list_with_a_nonzero_exit_reports_failure() {
        let fixture = QueryFixture::new();
        let load = target_load(fetch_list(&fixture, "empty-failure"));
        assert!(load.snapshot.is_none());
        let error = load.error.expect("failure retains the Bazel diagnostic");
        assert_eq!(error.exit_code, Some(7));
        assert_eq!(error.summary, "final diagnostic marker");
        fixture.assert_output_removed();
    }

    #[test]
    fn heavy_stderr_allows_successful_selected_target_detail() {
        let fixture = QueryFixture::new();
        assert!(
            matches!(fetch_detail(&fixture, "success"), Outcome::Ok(query)
            if query.rules.len() == 1 && query.rules[0].label == "//app:chosen")
        );
    }

    #[test]
    fn heavy_stderr_preserves_partial_selected_target_detail() {
        let fixture = QueryFixture::new();
        assert!(
            matches!(fetch_detail(&fixture, "partial"), Outcome::Partial(query, error)
            if query.rules.len() == 1 && query.rules[0].label == "//app:chosen"
                && error.exit_code == Some(9) && error.summary == "final diagnostic marker")
        );
    }

    #[test]
    fn malformed_proto_fails_partial_output() {
        let fixture = QueryFixture::new();
        // A nonzero exit with stderr keeps Bazel's diagnostic next to the
        // parser detail instead of surfacing only the misleading parse error.
        assert!(
            matches!(fetch_detail(&fixture, "malformed-partial"), Outcome::Failed(error)
            if error.exit_code == Some(9)
                && error.summary.contains("final diagnostic marker")
                && error.summary.contains("protobuf"))
        );
    }

    #[test]
    fn spawn_query_rejects_an_unregistered_workspace_without_a_child() {
        let core = Core::new();
        let spawned = spawn_read(
            &core,
            "/missing",
            "query",
            "//app:chosen",
            query_args("//app:chosen", "label_kind"),
        );
        assert_eq!(spawned.unwrap_err(), "workspace is not open");
        assert!(core.state.lock().unwrap().invocations.is_empty());
    }

    #[test]
    fn fetch_rejects_missing_bazel() {
        let core = Core::new();
        {
            let mut state = core.state.lock().unwrap();
            state
                .workspaces
                .insert("/workspace".into(), Default::default());
            state.bazel = None;
        }
        let spawned = spawn_read(
            &core,
            "/workspace",
            "query",
            "//app:chosen",
            query_args("//app:chosen", "label_kind"),
        );
        let outcome = fetch(
            &core,
            spawned,
            || (),
            snapshot::parse_label_kind,
            |targets| !targets.is_empty(),
        );
        assert!(matches!(outcome, Outcome::Failed(error)
            if error.exit_code.is_none() && error.summary.contains("no bazel")));
    }

    #[test]
    fn successful_query_can_return_no_targets() {
        let outcome = classify_output(0, Ok(Vec::<Target>::new()), b"warning", |targets| {
            !targets.is_empty()
        });
        let load = target_load(outcome);
        let index = load.snapshot.expect("success retains an empty index");
        assert!(matches!(index.meta.status, Status::Ok));
        assert!(index.targets.is_empty());
        assert!(load.error.is_none());
    }

    #[test]
    fn nonzero_exit_with_targets_returns_a_partial_index_and_diagnostic() {
        let parsed = snapshot::parse_label_kind(b"cc_library rule //app:chosen\n".as_slice());
        let outcome = classify_output(9, parsed, b"final diagnostic marker", |targets| {
            !targets.is_empty()
        });
        let load = target_load(outcome);
        let index = load.snapshot.expect("partial result retains targets");
        assert!(matches!(index.meta.status, Status::Partial));
        assert_eq!(index.targets[0].label, "//app:chosen");
        let error = load.error.expect("partial result retains a diagnostic");
        assert_eq!(error.exit_code, Some(9));
        assert_eq!(error.summary, "final diagnostic marker");
    }

    #[test]
    fn nonzero_exit_without_targets_returns_only_a_diagnostic() {
        let outcome = classify_output(7, Ok(Vec::<Target>::new()), b"query error", |targets| {
            !targets.is_empty()
        });
        let load = target_load(outcome);
        assert!(load.snapshot.is_none());
        let error = load.error.expect("failure carries a diagnostic");
        assert_eq!(error.exit_code, Some(7));
        assert_eq!(error.summary, "query error");
    }

    #[test]
    fn parse_failure_after_success_reports_the_parser_error() {
        let parsed = Err::<(), _>("invalid query protobuf".into());
        let outcome = classify_output(0, parsed, b"Bazel warning", |_| true);
        assert!(matches!(outcome, Outcome::Failed(error)
            if error.exit_code == Some(0) && error.summary == "invalid query protobuf"));
    }

    #[test]
    fn parse_failure_after_error_adds_the_bazel_diagnostic() {
        let parsed = Err::<(), _>("invalid query protobuf".into());
        let outcome = classify_output(9, parsed, b"Bazel error", |_| true);
        assert!(matches!(outcome, Outcome::Failed(error)
            if error.exit_code == Some(9) && error.summary == "Bazel error (invalid query protobuf)"));
    }

    #[test]
    fn interrupted_query_retains_partial_data_without_an_exit_code() {
        let outcome = classify_output(-1, Ok("data"), b"", |_| true);
        assert!(matches!(outcome, Outcome::Partial("data", error)
            if error.exit_code.is_none() && error.summary == "query failed"));
    }

    #[test]
    fn detail_query_uses_bazel_implicit_dependency_defaults() {
        assert_eq!(
            query_args("//app:chosen", "proto"),
            [
                "//app:chosen",
                "--output=proto",
                "--keep_going",
                "--proto:rule_classes=true"
            ]
        );
        assert_eq!(
            query_args("//...", "label_kind"),
            [
                "//...",
                "--output=label_kind",
                "--keep_going",
                "--noimplicit_deps"
            ]
        );
    }

    #[test]
    fn inspector_reads_write_to_a_file_before_the_expression() {
        for tab in [TargetTab::Configured, TargetTab::Actions] {
            let (mut args, _, expr) = tab.command("//app:t", "--config=opt", None).unwrap();
            let file = route_output(&mut args).unwrap();
            let flag = format!("--output_file={}", file.path().display());
            assert!(args.ends_with(&[flag, "--".into(), expr]));
        }
    }

    #[test]
    fn configured_reads_target_and_inputs_in_one_cquery() {
        let (args, kind, expr) = TargetTab::Configured
            .command("//app:t", "--config=opt", None)
            .unwrap();
        assert_eq!(kind, "cquery");
        assert_eq!(expr, r#"config("//app:t", target)"#);
        assert_eq!(
            args,
            [
                "--config=opt",
                "--output=proto",
                "--proto:include_configurations",
                "--transitions=lite",
                "--",
                &expr,
            ]
        );
    }

    #[test]
    fn dependency_reads_keep_the_root_and_cquery_selects_the_exact_configuration() {
        let context = TargetContext {
            root: "//:app".into(),
            checksum: "a".repeat(64),
        };
        let expression = |tab: TargetTab| {
            let (args, _, expr) = tab
                .command("//:tool", "--config=opt", Some(&context))
                .unwrap();
            assert!(args.contains(&"--universe_scope=//:app".into()));
            expr
        };
        assert_eq!(
            expression(TargetTab::Configured),
            format!(r#"config("//:tool", {})"#, context.checksum)
        );
        assert_eq!(expression(TargetTab::Actions), r#""//:tool""#);
    }

    #[test]
    fn rejects_ambiguous_or_malformed_target_context_before_spawn() {
        let mut context = TargetContext {
            root: "//:app".into(),
            checksum: "abc1234".into(),
        };
        let tab = TargetTab::Configured;
        assert!(tab.command("//:tool", "", Some(&context)).is_err());
        context.checksum = ")".repeat(64);
        assert!(tab.command("//:tool", "", Some(&context)).is_err());
        context.checksum = "a".repeat(64);
        assert!(
            tab.command("//:tool", "--universe_scope=//...", Some(&context))
                .is_err()
        );
        context.root = "//:app,//...".into();
        assert!(tab.command("//:tool", "", Some(&context)).is_err());
    }

    #[test]
    fn read_command_quotes_the_label_for_aquery() {
        let (args, kind, expr) = TargetTab::Actions
            .command("//app:t", "--config=opt", None)
            .unwrap();
        assert_eq!(kind, "aquery");
        assert_eq!(expr, "\"//app:t\"");
        assert_eq!(
            args,
            [
                "--config=opt",
                "--output=proto",
                "--include_commandline",
                "--include_artifacts",
                "--include_param_files",
                "--include_file_write_contents",
                "--",
                "\"//app:t\"",
            ]
        );
    }

    #[test]
    fn read_command_rejects_managed_flag_overrides_before_launching() {
        for tab in [TargetTab::Configured, TargetTab::Actions] {
            assert!(tab.command("//app:t", "--output=files", None).is_err());
        }
    }

    #[test]
    fn configured_result_uses_the_configured_tab_as_the_key() {
        let data = TargetTabData::Configured(configured::ConfiguredTarget {
            configuration: None,
            inputs: vec![],
            attributes: vec![],
        });
        assert_eq!(
            serde_json::to_value(data).unwrap(),
            serde_json::json!({"configured": {
                "configuration": null, "inputs": [], "attributes": []
            }})
        );
    }

    #[test]
    fn actions_result_uses_the_actions_tab_as_the_key() {
        let graphs = actions::Graphs::default();
        let page = graphs
            .editor
            .begin()
            .open(actions::ActionGraphContainer::default())
            .unwrap();
        let expected = serde_json::json!({"actions": &page});
        assert_eq!(
            serde_json::to_value(TargetTabData::Actions(page)).unwrap(),
            expected
        );
    }
}
