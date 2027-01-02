mod actions;
mod bazel_output;
mod bep;
mod bes;
mod configured;
mod console;
mod detail;
mod ingest;
mod label;
mod modules;
mod perfetto;
mod profile;
mod protocol;
mod query;
mod query_proto;
mod runargs;
mod runner;
mod scope;
mod snapshot;
mod state;
mod store;
mod telemetry;
mod terminal;
mod workspace;

// Public boundaries used by external clients and integration tests.
pub use bes::serve as serve_build_events;
pub use protocol::{bep as build_event_protocol, bes as build_event_service_protocol};
pub use store::{
    ErrorKind, InvocationRecord, StoreError, artifact as open_invocation_artifact,
    list as list_invocation_records, read_record as read_invocation_record,
};

use detail::InvocationDetail;
use query::QueryOutput;
use state::{AppStateDto, Core, OpenWorkspaceResult, RegisteredWorkspace, StartInvocationResult};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};

/// Validate the invocation UUID, registered workspace, and app data directory
/// that every saved-invocation read command must pass identically.
fn saved_invocation_scope(
    app: &AppHandle,
    core: &Arc<Core>,
    workspace: &str,
    id: &str,
) -> Result<(PathBuf, PathBuf, String), String> {
    let id = uuid::Uuid::parse_str(id)
        .map_err(|_| "invalid invocation id".to_string())?
        .to_string();
    let ws = registered_workspace(core, workspace)?;
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok((data, ws, id))
}

/// Run blocking work inside `span` so worker spans report under the request
/// that spawned them.
fn spawn_in_span<T: Send + 'static>(
    span: tracing::Span,
    f: impl FnOnce() -> T + Send + 'static,
) -> tauri::async_runtime::JoinHandle<T> {
    tauri::async_runtime::spawn_blocking(move || span.in_scope(f))
}

#[tauri::command]
#[tracing::instrument(target = "zelith::operations", name = "state.get", skip_all)]
fn get_state(core: State<Arc<Core>>, traceparent: Option<String>) -> AppStateDto {
    telemetry::ipc_span(traceparent);
    core.dto()
}

/// Fetch `bazel info` paths for a registered workspace.
#[tauri::command]
#[tracing::instrument(target = "zelith::operations", name = "workspace.info", skip_all)]
async fn get_workspace_info(
    core: State<'_, Arc<Core>>,
    workspace: String,
    traceparent: Option<String>,
) -> Result<workspace::WorkspaceInfo, String> {
    let span = telemetry::ipc_span(traceparent);
    let core = core.inner().clone();
    spawn_in_span(span, move || workspace::fetch_info(&core, &workspace))
        .await
        .map_err(|_| "workspace info worker failed".to_string())?
}

/// `bazel mod graph` for a registered workspace, under one per-workspace
/// fail-fast guard.
#[tauri::command]
#[tracing::instrument(target = "zelith::operations", name = "modules.get", skip_all)]
async fn get_modules(
    core: State<'_, Arc<Core>>,
    workspace: String,
    traceparent: Option<String>,
) -> Result<modules::ModulesSnapshot, String> {
    let span = telemetry::ipc_span(traceparent);
    let op = modules::ModulesOperation::acquire(core.inner(), &workspace)?;
    spawn_in_span(span, move || op.snapshot())
        .await
        .map_err(|_| "modules worker failed".to_string())?
}

#[tauri::command]
#[tracing::instrument(target = "zelith::operations", name = "modules.explain", skip_all)]
async fn explain_module(
    core: State<'_, Arc<Core>>,
    workspace: String,
    module_key: String,
    traceparent: Option<String>,
) -> Result<modules::ModuleExplanation, String> {
    let span = telemetry::ipc_span(traceparent);
    let op = modules::ModulesOperation::acquire(core.inner(), &workspace)?;
    spawn_in_span(span, move || op.explain(&module_key))
        .await
        .map_err(|_| "module explanation worker failed".to_string())?
}

#[tauri::command]
#[tracing::instrument(
    target = "zelith::operations",
    name = "modules.show_extension",
    skip_all
)]
async fn show_module_extension(
    core: State<'_, Arc<Core>>,
    workspace: String,
    extension_key: String,
    traceparent: Option<String>,
) -> Result<String, String> {
    let span = telemetry::ipc_span(traceparent);
    let op = modules::ModulesOperation::acquire(core.inner(), &workspace)?;
    spawn_in_span(span, move || op.show_extension(&extension_key))
        .await
        .map_err(|_| "module extension worker failed".to_string())?
}

/// Repositories visible to a single module.
#[tauri::command]
#[tracing::instrument(target = "zelith::operations", name = "modules.repos", skip_all)]
async fn get_module_repos(
    core: State<'_, Arc<Core>>,
    workspace: String,
    module_key: String,
    traceparent: Option<String>,
) -> Result<Vec<modules::ModuleRepo>, String> {
    let span = telemetry::ipc_span(traceparent);
    let op = modules::ModulesOperation::acquire(core.inner(), &workspace)?;
    spawn_in_span(span, move || op.repos(&module_key))
        .await
        .map_err(|_| "module repositories worker failed".to_string())?
}

#[tauri::command]
#[tracing::instrument(
    target = "zelith::operations",
    name = "package.targets.request",
    skip_all
)]
async fn get_package_targets(
    app: AppHandle,
    core: State<'_, Arc<Core>>,
    workspace: String,
    path: String,
    traceparent: Option<String>,
) -> Result<Vec<Box<serde_json::value::RawValue>>, String> {
    let span = telemetry::ipc_span(traceparent);
    let core = core.inner().clone();
    spawn_in_span(span, move || {
        ingest::package_targets(app, core, &workspace, &path)
    })
    .await
    .map_err(|_| "package targets worker failed".to_string())?
}

/// Load relationships for one target in `workspace`.
#[tauri::command]
#[tracing::instrument(
    target = "zelith::operations",
    name = "target.detail.request",
    skip_all
)]
async fn get_target_detail(
    app: AppHandle,
    core: State<'_, Arc<Core>>,
    workspace: String,
    label: String,
    traceparent: Option<String>,
) -> Result<snapshot::TargetDetail, String> {
    let span = telemetry::ipc_span(traceparent);
    let core = core.inner().clone();
    let emit_core = core.clone();
    let emit_app = app.clone();
    match spawn_in_span(span, move || {
        ingest::target_detail(app, core, &workspace, &label)
    })
    .await
    {
        Ok(result) => result,
        Err(_) => {
            emit_core.emit(&emit_app);
            Err("target detail worker failed".to_string())
        }
    }
}

/// Each inspector tab runs one Bazel process.
#[tauri::command]
#[tracing::instrument(target = "zelith::operations", name = "target.read.request", skip_all)]
async fn read_target(
    app: AppHandle,
    workspace: String,
    label: String,
    flags: String,
    context: Option<ingest::TargetContext>,
    tab: ingest::TargetTab,
    traceparent: Option<String>,
) -> Result<ingest::TargetTabData, String> {
    let span = telemetry::ipc_span(traceparent);
    let core = app.state::<Arc<Core>>().inner().clone();
    let emit_core = core.clone();
    let emit_app = app.clone();
    let request = matches!(tab, ingest::TargetTab::Actions)
        .then(|| app.state::<actions::Graphs>().target.begin());
    let target = ingest::TargetRequest {
        workspace,
        label,
        flags,
        context,
        tab,
    };
    match spawn_in_span(span, move || {
        ingest::read_target(app, request, core, target)
    })
    .await
    {
        Ok(result) => result,
        Err(_) => {
            emit_core.emit(&emit_app);
            Err("target read worker failed".to_string())
        }
    }
}

/// Register a directory as a Bazel workspace: validate it, canonicalize it,
/// reuse or create its state entry, and save it as the last-workspace
/// preference. It does not query; the caller refreshes explicitly. Running
/// invocations in any workspace are unaffected.
#[tauri::command]
#[tracing::instrument(target = "zelith::operations", name = "workspace.open", skip_all)]
fn open_workspace(
    app: AppHandle,
    core: State<Arc<Core>>,
    path: String,
    scope: scope::Scope,
    traceparent: Option<String>,
) -> Result<OpenWorkspaceResult, String> {
    telemetry::ipc_span(traceparent);
    let scope = scope.validated()?;
    let ws = expand_home(path.trim());
    if !ws.is_dir() {
        return Err(format!("not a directory: {}", ws.display()));
    }
    if !workspace::is_workspace(&ws) {
        return Err(
            "no MODULE.bazel, REPO.bazel, WORKSPACE or WORKSPACE.bazel at this path".to_string(),
        );
    }
    let ws = canonical_workspace_path(&ws)?;
    let bazel = workspace::resolve_bazel();
    let data = app.path().app_data_dir().ok();
    let registration = workspace_registration(&ws, scope.clone(), data.as_deref());
    {
        let mut st = core.state.lock().expect("application state lock poisoned");
        store::analytics::refresh_timezone();
        st.workspaces.insert(ws.clone(), registration);
        st.bazel = bazel;
        st.last_workspace = Some(ws.clone());
    }
    if let Some(dir) = data {
        workspace::save(&dir, &ws, &scope);
    }
    core.emit(&app);
    Ok(OpenWorkspaceResult {
        workspace: ws.to_string_lossy().into_owned(),
        state: core.dto(),
    })
}

/// Manual refresh: run the target-list query for `workspace` under `scope`
/// and return its result. Every call is an independent owned invocation.
#[tauri::command]
#[tracing::instrument(target = "zelith::operations", name = "workspace.refresh", skip_all)]
async fn refresh(
    app: AppHandle,
    core: State<'_, Arc<Core>>,
    workspace: String,
    scope: scope::Scope,
    traceparent: Option<String>,
) -> Result<ingest::TargetLoad, String> {
    let span = telemetry::ipc_span(traceparent);
    let core = core.inner().clone();
    let emit_core = core.clone();
    let emit_app = app.clone();
    match spawn_in_span(span, move || ingest::request(app, core, &workspace, scope)).await {
        Ok(result) => result,
        Err(_) => {
            emit_core.emit(&emit_app);
            Err("target list worker failed".to_string())
        }
    }
}

#[tauri::command]
async fn list_workspaces(app: AppHandle) -> Result<Vec<PathBuf>, String> {
    let data = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        store::frequent_workspaces(&data).map_err(|error| error.to_string())
    })
    .await
    .map_err(|_| "workspace list worker failed".to_string())?
}

/// Start `bazel build|test|run <target>` in `workspace`.
#[tauri::command]
#[tracing::instrument(target = "zelith::operations", name = "invocation.start", skip_all)]
fn start_invocation(
    app: AppHandle,
    core: State<Arc<Core>>,
    workspace: String,
    cmd: String,
    pattern: String,
    arguments: Option<String>,
    traceparent: Option<String>,
) -> Result<StartInvocationResult, String> {
    telemetry::ipc_span(traceparent);
    let ws = registered_workspace(&core, &workspace)?;
    let id = runner::start(
        app,
        core.inner().clone(),
        &ws,
        &cmd,
        &pattern,
        arguments.as_deref().unwrap_or_default(),
    )?;
    Ok(StartInvocationResult {
        id,
        state: core.dto(),
    })
}

/// Stop the owned invocation `id` in `workspace`.
#[tauri::command]
#[tracing::instrument(target = "zelith::operations", name = "invocation.stop", skip_all)]
fn stop_invocation(
    app: AppHandle,
    core: State<Arc<Core>>,
    workspace: String,
    id: String,
    traceparent: Option<String>,
) -> Result<(), String> {
    telemetry::ipc_span(traceparent);
    let ws = registered_workspace(&core, &workspace)?;
    runner::stop(app, core.inner().clone(), &ws, &id)
}

/// Run a query for the editor or target BUILD view as its own owned
/// invocation. The blocking work is spawned so this command does not hold
/// the main thread for the whole query.
#[tauri::command]
#[tracing::instrument(target = "zelith::operations", name = "query.request", skip_all)]
async fn run_query(
    app: AppHandle,
    core: State<'_, Arc<Core>>,
    request: query::QueryRequest,
    traceparent: Option<String>,
) -> Result<QueryOutput, String> {
    let span = telemetry::ipc_span(traceparent);
    let core = core.inner().clone();
    let emit_core = core.clone();
    let emit_app = app.clone();
    // A target BUILD query must leave the editor's action graph available.
    let graph = (request.kind == query::QueryKind::Aquery)
        .then(|| app.state::<actions::Graphs>().editor.begin());
    match spawn_in_span(span, move || query::run(app, core, &request, graph)).await {
        Ok(result) => result,
        // A panicked worker released its slot without emitting (Drop skips
        // emit while unwinding); tell the UI the query state changed here.
        Err(_) => {
            emit_core.emit(&emit_app);
            Err("query worker failed".to_string())
        }
    }
}

#[tauri::command]
fn write_console(
    core: State<Arc<Core>>,
    workspace: String,
    id: String,
    data: Vec<u8>,
) -> Result<usize, String> {
    terminal::write(&core, &workspace, &id, &data)
}

#[tauri::command]
fn resize_console(
    core: State<Arc<Core>>,
    workspace: String,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    terminal::resize(&core, &workspace, &id, cols, rows)
}

#[tauri::command]
async fn read_console(
    core: State<'_, Arc<Core>>,
    workspace: String,
    id: String,
    offset: u64,
) -> Result<console::Output, String> {
    let core = core.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        console::read(&core, &workspace, &id, offset).map_err(|e| e.to_string())
    })
    .await
    .map_err(|_| "terminal read worker failed".to_string())?
}

/// The saved build-event history for one workspace plus the workspace's
/// bounded in-memory diagnostics for terminal completions that never
/// produced a readable record. A store failure stays visible in `saved`
/// without hiding the local diagnostics.
#[derive(serde::Serialize)]
struct InvocationHistory {
    saved: Result<Vec<InvocationRecord>, String>,
    diagnostics: Vec<state::ProcessDiagnostic>,
}

#[tauri::command]
#[tracing::instrument(target = "zelith::operations", name = "invocations.list", skip_all)]
async fn list_invocations(
    app: AppHandle,
    core: State<'_, Arc<Core>>,
    workspace: String,
    selected_id: Option<String>,
    traceparent: Option<String>,
) -> Result<InvocationHistory, String> {
    let span = telemetry::ipc_span(traceparent);
    invocation_history(app, core, workspace, selected_id, None, span).await
}

#[tauri::command]
#[tracing::instrument(target = "zelith::operations", name = "history.list", skip_all)]
async fn list_history(
    app: AppHandle,
    core: State<'_, Arc<Core>>,
    workspace: String,
    filter: store::analytics::Filter,
    selected_id: Option<String>,
    status: String,
    traceparent: Option<String>,
) -> Result<InvocationHistory, String> {
    let span = telemetry::ipc_span(traceparent);
    invocation_history(
        app,
        core,
        workspace,
        selected_id,
        Some((filter, status)),
        span,
    )
    .await
}

async fn invocation_history(
    app: AppHandle,
    core: State<'_, Arc<Core>>,
    workspace: String,
    selected_id: Option<String>,
    filter: Option<(store::analytics::Filter, String)>,
    span: tracing::Span,
) -> Result<InvocationHistory, String> {
    let ws = registered_workspace(&core, &workspace)?;
    let core = core.inner().clone();
    let data = app.path().app_data_dir().map_err(|error| error.to_string());
    spawn_in_span(span, move || {
        load_invocation_history(&core, &ws, selected_id, data, filter)
    })
    .await
    .map_err(|_| "history list worker failed".to_string())
}

/// Both lists return their own workspace diagnostics, including on store errors.
/// Never hold the application lock while reading SQLite.
fn load_invocation_history(
    core: &Core,
    ws: &Path,
    selected_id: Option<String>,
    data: Result<PathBuf, String>,
    filter: Option<(store::analytics::Filter, String)>,
) -> InvocationHistory {
    let (live, diagnostics) = {
        let state = core.state.lock().expect("application state lock poisoned");
        let live: Vec<_> = state.invocations.keys().cloned().collect();
        let ids: Vec<_> = state
            .diagnostics
            .iter()
            .filter(|d| Path::new(&d.workspace) == ws)
            .map(|d| d.id.clone())
            .collect();
        (live, ids)
    };
    let result = data.and_then(|dir| {
        store::list_history(&dir, ws, &live, selected_id, filter.as_ref(), &diagnostics)
            .map_err(|error| error.to_string())
    });
    let mut state = core.state.lock().expect("application state lock poisoned");
    let saved = result.map(|(records, recorded)| {
        state
            .diagnostics
            .retain(|d| Path::new(&d.workspace) != ws || !recorded.contains(&d.id));
        records
    });
    InvocationHistory {
        saved,
        diagnostics: state.diagnostics_for(ws),
    }
}

#[tauri::command]
async fn palette_invocations(
    app: AppHandle,
    core: State<'_, Arc<Core>>,
    workspace: String,
    query: Option<String>,
) -> Result<Vec<InvocationRecord>, String> {
    let ws = registered_workspace(&core, &workspace)?;
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        store::palette_invocations(&data, &ws, query.as_deref()).map_err(|e| e.to_string())
    })
    .await
    .map_err(|_| "invocation search worker failed".to_string())?
}

#[tauri::command]
#[tracing::instrument(
    target = "zelith::operations",
    name = "invocations.workspaces",
    skip_all
)]
async fn list_invocation_workspaces(
    app: AppHandle,
    core: State<'_, Arc<Core>>,
    workspace: String,
    traceparent: Option<String>,
) -> Result<Vec<store::analytics::Workspace>, String> {
    let span = telemetry::ipc_span(traceparent);
    let ws = registered_workspace(&core, &workspace)?;
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    spawn_in_span(span, move || {
        store::analytics::invocation_workspaces(&data, &ws).map_err(|e| e.to_string())
    })
    .await
    .map_err(|_| "workspace list worker failed".to_string())?
}

#[tauri::command]
#[tracing::instrument(target = "zelith::operations", name = "invocations.metrics", skip_all)]
async fn get_invocation_metrics(
    app: AppHandle,
    core: State<'_, Arc<Core>>,
    workspace: String,
    filter: store::analytics::Filter,
    traceparent: Option<String>,
) -> Result<store::analytics::PeriodComparison, String> {
    let span = telemetry::ipc_span(traceparent);
    let ws = registered_workspace(&core, &workspace)?;
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    spawn_in_span(span, move || {
        store::analytics::invocation_metrics(&data, &ws, &filter).map_err(|e| e.to_string())
    })
    .await
    .map_err(|_| "invocation metrics worker failed".to_string())?
}

/// A registered workspace anchors the query. The app supplies the database.
#[tauri::command]
#[tracing::instrument(target = "zelith::operations", name = "analytics.request", skip_all)]
async fn get_analytics(
    app: AppHandle,
    core: State<'_, Arc<Core>>,
    workspace: String,
    filter: store::analytics::Filter,
    traceparent: Option<String>,
) -> Result<store::analytics::Analytics, String> {
    let span = telemetry::ipc_span(traceparent);
    let ws = registered_workspace(&core, &workspace)?;
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    spawn_in_span(span, move || {
        store::analytics::query(&data, &ws, filter).map_err(|e| e.to_string())
    })
    .await
    .map_err(|_| "analytics worker failed".to_string())?
}

/// Return the saved record, log, build results and artifacts.
#[tauri::command]
#[tracing::instrument(
    target = "zelith::operations",
    name = "invocation.detail.request",
    skip_all
)]
async fn get_invocation(
    app: AppHandle,
    core: State<'_, Arc<Core>>,
    workspace: String,
    id: String,
    traceparent: Option<String>,
) -> Result<InvocationDetail, String> {
    let span = telemetry::ipc_span(traceparent);
    let (data, ws, id) = saved_invocation_scope(&app, core.inner(), &workspace, &id)?;
    spawn_in_span(span, move || {
        let ws = store::invocation_workspace(&data, &ws, &id).map_err(|e| e.to_string())?;
        detail::invocation_detail(&data, &ws, &id).map_err(|e| e.to_string())
    })
    .await
    .map_err(|_| "invocation detail worker failed".to_string())?
}

#[tauri::command]
#[tracing::instrument(target = "zelith::operations", name = "invocation.compare", skip_all)]
async fn get_comparison(
    app: AppHandle,
    core: State<'_, Arc<Core>>,
    workspace: String,
    left_id: String,
    right_id: Option<String>,
    traceparent: Option<String>,
) -> Result<Option<detail::ComparisonInvocation>, String> {
    let span = telemetry::ipc_span(traceparent);
    let (data, ws, left_id) = saved_invocation_scope(&app, core.inner(), &workspace, &left_id)?;
    let live: Vec<_> = {
        let state = core.state.lock().expect("application state lock poisoned");
        state.invocations.keys().cloned().collect()
    };
    spawn_in_span(span, move || {
        let ws = store::invocation_workspace(&data, &ws, &left_id).map_err(|e| e.to_string())?;
        store::comparison_invocation(&data, &ws, &left_id, right_id.as_deref(), &live)
            .map(|record| record.map(|r| detail::record_detail(r).into_comparison()))
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|_| "comparison worker failed".to_string())?
}

/// Timing-tab entry point: validate the saved artifact, confirm the bundled
/// viewer is installed, then issue a one-shot grant and return the viewer URL
/// carrying only its random token.
#[tauri::command]
#[tracing::instrument(
    target = "zelith::operations",
    name = "invocation.timing.request",
    skip_all
)]
async fn prepare_invocation_timing(
    app: AppHandle,
    core: State<'_, Arc<Core>>,
    pending: State<'_, perfetto::PendingTrace>,
    workspace: String,
    id: String,
    traceparent: Option<String>,
) -> Result<String, String> {
    let span = telemetry::ipc_span(traceparent);
    let (data, ws, id) = saved_invocation_scope(&app, core.inner(), &workspace, &id)?;
    perfetto::asset_root(&app)?;
    // Reserve the grant before the first await so a newer selection can
    // supersede this one while the artifact is still opening.
    let token = pending.begin();
    let file = spawn_in_span(span, move || {
        let ws = store::invocation_workspace(&data, &ws, &id).map_err(|e| e.to_string())?;
        profile::open(&data, &ws, &id).map_err(|e| match e.kind() {
            io::ErrorKind::NotFound => {
                "No saved timing profile is available for this invocation.".to_string()
            }
            _ => e.to_string(),
        })
    })
    .await
    .map_err(|_| "profile worker failed".to_string())??;
    if !pending.finish(token, file) {
        return Err("Timing selection changed.".into());
    }
    Ok(format!(
        "{}/embed.html#trace/{token}/profile.json.gz",
        perfetto::VIEWER_ORIGIN
    ))
}

/// Return the test log referenced by BEP for one test label and configuration.
#[tauri::command]
#[tracing::instrument(
    target = "zelith::operations",
    name = "invocation.test_log.request",
    skip_all
)]
async fn get_test_log(
    app: AppHandle,
    core: State<'_, Arc<Core>>,
    workspace: String,
    id: String,
    label: String,
    configuration: Option<String>,
    traceparent: Option<String>,
) -> Result<detail::Section<String>, String> {
    let span = telemetry::ipc_span(traceparent);
    let (data, ws, id) = saved_invocation_scope(&app, core.inner(), &workspace, &id)?;
    spawn_in_span(span, move || {
        let ws = store::invocation_workspace(&data, &ws, &id).map_err(|e| e.to_string())?;
        detail::invocation_test_log(
            &data,
            &ws,
            &id,
            store::TestKey {
                label: &label,
                configuration: configuration.as_deref(),
            },
        )
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|_| "test log worker failed".to_string())?
}

/// `~/...` in a typed path expands to the user's home directory.
fn expand_home(path: &str) -> PathBuf {
    if let Some(rest) = path.strip_prefix("~/")
        && let Some(home) = std::env::var_os("HOME")
    {
        return Path::new(&home).join(rest);
    }
    PathBuf::from(path)
}

/// Canonicalize a workspace root and reject one the String path API cannot
/// represent, before it is registered or persisted.
fn canonical_workspace_path(path: &Path) -> Result<PathBuf, String> {
    let path = path
        .canonicalize()
        .map_err(|e| format!("cannot resolve {}: {e}", path.display()))?;
    path.to_str().ok_or("workspace path must be valid UTF-8")?;
    Ok(path)
}

fn registered_workspace(core: &Core, workspace: &str) -> Result<PathBuf, String> {
    core.state
        .lock()
        .expect("application state lock poisoned")
        .workspace_path(workspace)
}

/// Sample the origin at open/restore, outside the core lock. Use the same
/// URL in the workspace table and the in-memory workspace registry.
fn workspace_registration(
    ws: &Path,
    scope: scope::Scope,
    data: Option<&Path>,
) -> RegisteredWorkspace {
    let git = tracing::info_span!(target: "zelith::operations", "workspace.git_metadata")
        .in_scope(|| workspace::GitMetadata::read(ws));
    if let Some(data) = data {
        let _ = store::refresh_workspace(data, ws, &git);
    }
    RegisteredWorkspace { scope, git }
}

#[tracing::instrument(target = "zelith::operations", name = "workspace.restore", skip_all)]
fn restore_workspace(app: &tauri::App, core: Arc<Core>) {
    // Re-register the last workspace, if it is still a workspace. Its saved
    // scope restores with it; the caller refreshes explicitly.
    if let Ok(dir) = app.path().app_data_dir()
        && let Some(saved) =
            workspace::load_saved(&dir).filter(|w| workspace::is_workspace(&w.path))
        && let Ok(ws) = canonical_workspace_path(&saved.path)
    {
        let registration = workspace_registration(&ws, saved.scope, Some(&dir));
        {
            let mut st = core.state.lock().expect("application state lock poisoned");
            store::analytics::refresh_timezone();
            st.workspaces.insert(ws.clone(), registration);
            st.last_workspace = Some(ws);
        }
    }
}

fn emit_invocations_changed(app: &AppHandle, publication: Option<store::events::Publication>) {
    if let Err(error) = app.emit("invocations-changed", publication) {
        log::warn!("emit invocations-changed failed: {error}");
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(actions::Graphs::default())
        .on_page_load(|webview, payload| {
            if webview.label() == "main"
                && payload.event() == tauri::webview::PageLoadEvent::Started
            {
                webview.state::<actions::Graphs>().reset();
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol("perfetto", |context, request, responder| {
            let app = context.app_handle().clone();
            let main_webview = context.webview_label() == "main";
            tauri::async_runtime::spawn(async move {
                responder.respond(perfetto::handle(&app, main_webview, &request).await);
            });
        })
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            telemetry::init(app);
            let core = Arc::new(Core::new());
            app.manage(core.clone());
            app.manage(perfetto::PendingTrace::default());
            let data = app.path().app_data_dir().map_err(|error| error.to_string());
            let receiver_core = core.clone();
            let handle = app.handle().clone();
            let invocations_handle = handle.clone();
            let invocations_changed =
                move |publication| emit_invocations_changed(&invocations_handle, Some(publication));
            tauri::async_runtime::spawn(async move {
                bes::start(
                    data,
                    receiver_core.clone(),
                    || receiver_core.emit(&handle),
                    invocations_changed,
                )
                .await;
            });
            restore_workspace(app, core);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_state,
            get_workspace_info,
            get_modules,
            explain_module,
            show_module_extension,
            get_module_repos,
            get_package_targets,
            get_target_detail,
            read_target,
            actions::action_page,
            actions::action_detail,
            actions::release_actions,
            read_console,
            write_console,
            resize_console,
            open_workspace,
            refresh,
            list_workspaces,
            start_invocation,
            stop_invocation,
            run_query,
            list_invocations,
            list_invocation_workspaces,
            list_history,
            palette_invocations,
            get_invocation_metrics,
            get_analytics,
            get_invocation,
            get_comparison,
            prepare_invocation_timing,
            get_test_log,
            telemetry::tracing_enabled,
            telemetry::record_frontend_span
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|handle, event| {
            // Bound stopping a live child; finish saving one already reaped.
            // `Exit` always precedes application termination.
            if let RunEvent::Exit = event {
                let core = handle.state::<Arc<Core>>().inner().clone();
                runner::exit_stop(&core);
                telemetry::shutdown(handle);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::canonical_workspace_path;

    #[cfg(unix)]
    #[test]
    fn canonical_workspace_path_resolves_a_symlink() {
        use std::os::unix::fs::symlink;

        let dir = std::env::temp_dir().join(format!("zelith-ws-path-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let child = dir.join("child");
        std::fs::create_dir(&child).unwrap();
        let alias = dir.join("alias");
        symlink(&child, &alias).unwrap();
        let resolved = canonical_workspace_path(&alias).unwrap();
        assert_eq!(resolved, child.canonicalize().unwrap());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn canonical_workspace_path_rejects_non_utf8_roots() {
        use std::ffi::OsString;
        use std::os::unix::ffi::OsStringExt;
        use std::os::unix::fs::symlink;

        let dir = std::env::temp_dir().join(format!("zelith-ws-path-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let bad = dir.join(OsString::from_vec(b"bad\xff".to_vec()));
        std::fs::create_dir(&bad).unwrap();
        let alias = dir.join("alias");
        symlink(&bad, &alias).unwrap();
        let error = canonical_workspace_path(&alias).unwrap_err();
        assert_eq!(error, "workspace path must be valid UTF-8");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
