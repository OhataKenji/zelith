import { COMMANDS } from "./commands.ts";
import {
  DEFAULT_INVOCATION_FILTER,
  type AnalyticsFilter,
  type DailyAnalytics,
} from "./analytics.ts";
import type { InvocationRow, InvocationTab } from "./invocation.ts";
import { createModules } from "./modules.ts";
import type { Page } from "./pages.ts";
import { targetError } from "./target.ts";
import type {
  AppState,
  BazelCommand,
  ExplorerSelection,
  InvocationDetail,
  InvocationHistory,
  InvocationRecord,
  OpenWorkspaceResult,
  OwnedInvocation,
  ProcessDiagnostic,
  ConfigSummary,
  ConfiguredTarget,
  TargetActions,
  TargetDetail,
  TargetIndex,
  TargetLoad,
  TargetOutputs,
  TargetPhaseData,
  TargetReadStep,
  TargetScope,
  TargetTab,
  WorkspaceInfo,
  WorkspaceState,
} from "./types.ts";

/** IPC boundary used by a session to call the core and subscribe to events. */
export interface Transport {
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
  listen<T>(event: string, callback: (payload: T) => void): Promise<() => void>;
}

type ReadState<T> =
  | { phase: "empty"; value: null }
  | { phase: "ready"; value: T }
  | { phase: "loading"; value: T | null }
  | { phase: "failed"; value: T | null; error: string };

interface Reader<T> {
  state: ReadState<T>;
}

interface SavedReader extends Reader<InvocationDetail> {
  refreshQueued: boolean;
}

interface TargetSelection {
  selection: ExplorerSelection;
  /** Static detail: fetched once per selection, independent of tab/flags. */
  detail: Reader<TargetDetail>;
  /** The active non-Definition phase's tagged result; replaced whenever its
   * tab (re)activates or the applied flags change. */
  phase: Reader<TargetPhaseData>;
}

type HistoryCriteria = { filter: AnalyticsFilter; day: string | null };
type HistoryRead = { kind: "idle" } | { kind: "reading" | "queued"; criteria: HistoryCriteria };
/** The selected record's owner, or null until an off-list UUID resolves. */
type InvocationSelection = { kind: "automatic" | "explicit"; id: string; workspace: string | null };

interface Workspace {
  path: string;
  info: Reader<WorkspaceInfo>;
  snapshot: TargetIndex | null;
  snapshotError: string | null;
  refresh: object | null;
  target: TargetSelection;
  targetBusy: boolean;
  /** Inspector tab for the selected target; workspace-scoped so it survives
   * refresh and reselection but resets on an actual workspace switch. */
  targetTab: TargetTab;
  /** Applied build flags for the configured/actions reads; "" is default. */
  targetFlags: string;
  modules: ReturnType<typeof createModules>;
  /** Active sub-tab in InvocationView; workspace-scoped, resets on workspace switch. */
  invocationTab: InvocationTab;
  criteria: HistoryCriteria;
  historyWorkspaces: DailyAnalytics["workspaces"];
  history: InvocationRecord[];
  historyError: string | null;
  historyRead: HistoryRead;
  /** This workspace's local diagnostics from the last history reply. */
  diagnostics: ProcessDiagnostic[];
}

interface Initialization {
  phase:
    | "new"
    | "registeringHistory"
    | "registeringState"
    | "fetchingSnapshot"
    | "ready"
    | "failed";
  promise: Promise<void>;
  unlistens: Array<() => void>;
}

/** Maximum number of `(workspace, invocationId) -> baselineId` entries retained per session. */
export const MAX_COMPARE_BASELINES = 64;

function compareKey(workspace: string, invocationId: string): string {
  return `${workspace}\0${invocationId}`;
}

interface SessionState {
  core: AppState | null;
  workspace: Workspace | null;
  page: Page;
  invocationSelection: InvocationSelection | null;
  /** The pending start that may still open its Console in the current view. */
  startFeedback: object | null;
  error: string | null;
  /** Saved detail for the selected history invocation; its identity is the
   * race token that orphans in-flight reads on scope changes. */
  saved: SavedReader;
  /** Session-scoped LRU cache of manually chosen Compare baselines keyed by
   * `(workspace, invocationId)` so tab/page/invocation/workspace round trips
   * preserve the active comparison. */
  compareTargets: Map<string, string>;
}

function cachedState<T>(value: T | null): ReadState<T> {
  return value === null ? { phase: "empty", value: null } : { phase: "ready", value };
}

function reader<T>(value: T | null = null): Reader<T> {
  return { state: cachedState(value) };
}

function readError<T>(state?: ReadState<T>): string | null {
  return state?.phase === "failed" ? state.error : null;
}

function targetSelection(selection: ExplorerSelection = null): TargetSelection {
  return {
    selection,
    detail: reader(),
    phase: reader(),
  };
}

function savedReader(): SavedReader {
  return { ...reader<InvocationDetail>(), refreshQueued: false };
}

function initialState(page: Page): SessionState {
  return {
    core: null,
    workspace: null,
    page,
    invocationSelection: null,
    startFeedback: null,
    error: null,
    saved: savedReader(),
    compareTargets: new Map(),
  };
}

function wsEntry(core: AppState | null, path: string | null): WorkspaceState | null {
  if (!core || path === null) return null;
  return core.workspaces.find((entry) => entry.workspace === path) ?? null;
}

function matchesOwner(record: InvocationRecord, execution: OwnedInvocation): boolean {
  return record.id === execution.id && record.workspace === execution.workspace;
}

function invocationWorkspace(row: InvocationRow, fallback: string): string {
  return row.execution?.workspace ?? row.diagnostic?.workspace ?? row.record.workspace ?? fallback;
}

function invocationKey(id: string, workspace: string): string {
  return `${workspace}\0${id}`;
}

function rowKey(row: InvocationRow, fallback: string): string {
  return invocationKey(row.record.id, invocationWorkspace(row, fallback));
}

function visibleExecution(state: SessionState, id: string): OwnedInvocation | undefined {
  const selection = state.invocationSelection;
  return selectedRow(
    state,
    selection?.id === id
      ? selection
      : { kind: "explicit", id, workspace: state.workspace?.path ?? "" },
  )?.execution;
}

function selectedInvocationId(state: SessionState): string | null {
  return state.page === "history" ? (state.invocationSelection?.id ?? null) : null;
}

function savedEligible(state: SessionState): boolean {
  if (selectedInvocationId(state) === null || state.core === null || state.workspace === null)
    return false;
  const row = selectedRow(state, state.invocationSelection);
  return (
    !row?.diagnostic &&
    (!row?.execution || (!row.execution.console && row.execution !== row.record))
  );
}

function sameScope(left: WorkspaceState, right: WorkspaceState): boolean {
  return JSON.stringify(left.scope.include) === JSON.stringify(right.scope.include);
}

function sameSelection(left: ExplorerSelection, right: ExplorerSelection): boolean {
  if (left?.kind !== right?.kind) return false;
  if (left?.kind === "target" && right?.kind === "target") return left.label === right.label;
  if (left?.kind === "package" && right?.kind === "package") return left.path === right.path;
  return left === null && right === null;
}

function historyRows(state: SessionState): InvocationRow[] {
  return (state.workspace?.history ?? []).map((record) => ({
    record,
    execution: state.core?.invocations.find((entry) => matchesOwner(record, entry)),
  }));
}

function displayedHistoryRows(state: SessionState): InvocationRow[] {
  return state.workspace?.criteria.day === null ? invocationRows(state) : historyRows(state);
}

/** Live executions in the current repository, even before BEP registration. */
function pinnedInvocations(state: SessionState): OwnedInvocation[] {
  const core = state.core;
  const ws = state.workspace;
  if (!core?.invocations.length || !ws) return [];
  const path = ws.path;
  const group = wsEntry(core, path)?.repositoryGroup;
  const owners = new Set<string>();
  if (group !== undefined) {
    for (const entry of core.workspaces) {
      if (entry.repositoryGroup === group) owners.add(entry.workspace);
    }
  }
  // Sharing history does not transfer ownership. A sibling with a reused
  // id cannot hide a local saved record or diagnostic behind its console.
  const localRows = new Set(
    [...ws.history, ...ws.diagnostics]
      .filter((entry) => entry.workspace === path)
      .map((entry) => invocationKey(entry.id, path)),
  );
  return core.invocations
    .filter(
      (entry) =>
        entry.workspace === path ||
        (owners.has(entry.workspace) && !localRows.has(invocationKey(entry.id, entry.workspace))),
    )
    .sort((a, b) => b.startedAt - a.startedAt);
}

/** Saved records join the projection in history order: they upgrade a
 * pinned row only when the execution owns them, and attach a live
 * execution of any workspace the record matches. */
function addSavedRows(state: SessionState, ws: Workspace, rows: Map<string, InvocationRow>) {
  const executions = state.core?.invocations ?? [];
  for (const record of ws.history) {
    const key = invocationKey(record.id, record.workspace ?? ws.path);
    const pinned = rows.get(key)?.execution;
    if (pinned && !matchesOwner(record, pinned)) continue;
    rows.set(key, {
      record,
      execution: pinned ?? executions.find((entry) => matchesOwner(record, entry)),
    });
  }
}

/** Local diagnostics fill a gap only when no row exists for the same owner. */
function addDiagnosticRows(ws: Workspace, rows: Map<string, InvocationRow>) {
  for (const diagnostic of ws.diagnostics) {
    if (diagnostic.workspace !== ws.path) continue;
    const key = invocationKey(diagnostic.id, diagnostic.workspace);
    if (rows.has(key)) continue;
    rows.set(key, { record: diagnostic, diagnostic });
  }
}

/** Owner-scoped projection of saved rows, live executions and diagnostics.
 * Live rows keep the head; the rest sort newest first with undated rows last. */
function invocationRows(state: SessionState): InvocationRow[] {
  const ws = state.workspace;
  if (!ws) return [];
  const rows = new Map<string, InvocationRow>();
  for (const execution of pinnedInvocations(state)) {
    rows.set(invocationKey(execution.id, execution.workspace), { record: execution, execution });
  }
  const pinnedCount = rows.size;
  addSavedRows(state, ws, rows);
  addDiagnosticRows(ws, rows);
  const ordered = [...rows.values()];
  return [
    ...ordered.slice(0, pinnedCount),
    ...ordered
      .slice(pinnedCount)
      .sort((a, b) => (b.record.startedAt ?? -1) - (a.record.startedAt ?? -1)),
  ];
}

function selectedRow(
  state: SessionState,
  selection: InvocationSelection | null,
): InvocationRow | null {
  if (selection === null) return null;
  const rows = invocationRows(state).filter((entry) => entry.record.id === selection.id);
  const row =
    selection.workspace === null
      ? rows.length === 1
        ? rows[0]
        : null
      : rows.find(
          (entry) =>
            rowKey(entry, selection.workspace!) ===
            invocationKey(selection.id, selection.workspace!),
        );
  const record = state.saved.state.value?.record;
  return (
    row ??
    (record?.id === selection.id &&
    (selection.workspace === null || record.workspace === selection.workspace)
      ? { record }
      : null)
  );
}

/** Flat projection of session state consumed by the Svelte views. */
export type SessionView = ReturnType<typeof sessionView>;

function sessionView(state: SessionState) {
  const eligible = savedEligible(state);
  const core = state.core;
  const ws = state.workspace;
  const history = ws?.history ?? [];
  const rows = invocationRows(state);
  const selectedId = state.invocationSelection?.id ?? null;
  const selected = selectedRow(state, state.invocationSelection);
  const selectedWorkspace =
    state.invocationSelection?.workspace ??
    (selected ? invocationWorkspace(selected, ws?.path ?? "") : null);
  const target = ws?.target ?? null;
  const saved = state.saved;
  return {
    page: state.page,
    selectedInvocationId: selectedId,
    selectedInvocationWorkspace: selectedWorkspace,
    invocation: state.page === "history" ? (selected ?? null) : null,
    core,
    state: wsEntry(core, ws?.path ?? null),
    workspaceInfo: ws?.info.state.value ?? null,
    workspaceInfoLoading: ws?.info.state.phase === "loading",
    workspaceInfoError: readError(ws?.info.state),
    invocationRows: rows,
    historyRows: displayedHistoryRows(state),
    filter: ws?.criteria.filter ?? DEFAULT_INVOCATION_FILTER,
    historyDay: ws?.criteria.day ?? null,
    historyWorkspaces: ws?.historyWorkspaces ?? [],
    snapshot: ws?.snapshot ?? null,
    snapshotLoading: ws !== null && ws.refresh !== null,
    snapshotError: ws?.snapshotError ?? null,
    selection: target?.selection ?? null,
    targetDetail: target?.detail.state.value ?? null,
    targetDetailError: readError(target?.detail.state),
    targetTab: ws?.targetTab ?? "definition",
    targetFlags: ws?.targetFlags ?? "",
    targetPhase: target?.phase.state.value ?? null,
    targetPhaseError: readError(target?.phase.state),
    modules: ws?.modules.state ?? null,
    invocationTab: ws?.invocationTab ?? "All",
    compareTargetId:
      state.invocationSelection !== null && selectedWorkspace !== null
        ? (state.compareTargets.get(compareKey(selectedWorkspace, state.invocationSelection.id)) ??
          null)
        : null,
    starting: state.startFeedback !== null,
    error: state.error,
    invocations: history,
    invocationsError: ws?.historyError ?? null,
    historyLoading: ws !== null && ws.historyRead.kind !== "idle",
    detail: saved.state.value,
    detailError: readError(saved.state),
    detailLoading: eligible && saved.state.phase === "loading",
  };
}

/** Whether the composer may send: connected, scoped workspace, Bazel and BES up. */
export function canSend(view: SessionView, target: string): boolean {
  return !!(
    view.state &&
    view.core?.bazel &&
    view.core.besEndpoint &&
    !view.starting &&
    targetError(target) === null
  );
}

export function emptyView(page: Page = "targets"): SessionView {
  return sessionView(initialState(page));
}

export function createSession(
  transport: Transport,
  changed: (view: SessionView) => void,
  page: Page = "targets",
) {
  const state = initialState(page);
  let disposed = false;
  // After an explicit open, saved preferences no longer choose the workspace.
  let workspaceRequest: object | null = null;
  const initialization: Initialization = {
    phase: "new",
    promise: Promise.resolve(),
    unlistens: [],
  };
  // A superseded reader can still hold Bazel's lock, even after A → B → A.
  // Track process lifetimes by canonical path, separately from UI ownership.
  const discovery = new Map<string, Promise<void>>();

  function trackDiscovery(path: string, operation: Promise<unknown>) {
    const idle: Promise<void> = Promise.allSettled([discovery.get(path), operation]).then(() => {
      if (discovery.get(path) === idle) discovery.delete(path);
    });
    discovery.set(path, idle);
  }

  async function dispatchStart(
    workspace: string,
    cmd: BazelCommand,
    pattern: string,
    args: string,
  ) {
    // Recheck after each wait: a reload may have started in the meantime.
    while (discovery.has(workspace)) await discovery.get(workspace);
    if (disposed) return;
    return transport.invoke<{ id: string; state: AppState }>(COMMANDS.startInvocation, {
      workspace,
      cmd,
      pattern,
      arguments: args,
    });
  }

  function publish() {
    changed(sessionView(state));
  }

  /** Runs one read into a reader slot unless it is busy or already stale. */
  async function read<T>(
    slot: Reader<T>,
    operation: () => Promise<T>,
    current: () => boolean,
    repeat?: () => boolean,
  ): Promise<boolean> {
    if (disposed || slot.state.phase === "loading" || !current()) return false;
    const cached = slot.state.value;
    slot.state = { phase: "loading", value: cached };
    publish();
    while (true) {
      let next: ReadState<T>;
      try {
        next = { phase: "ready", value: await operation() };
      } catch (error) {
        next = { phase: "failed", value: cached, error: String(error) };
      }
      if (!current()) {
        slot.state = cachedState(cached);
        return false;
      }
      if (repeat?.()) continue;
      slot.state = next;
      publish();
      return current() && next.phase === "ready";
    }
  }

  /** The active non-Definition phase read; a no-op on Definition or away.
   * Configured stages its three `read_target` steps so a stale context
   * stops between them; leaving the targets page aborts without recording
   * an error and the next visit restarts the read. */
  async function readPhase(
    ws: Workspace,
    target: TargetSelection,
    args: { workspace: string; label: string },
    current: () => boolean,
  ) {
    const phase = ws.targetTab;
    if (state.page !== "targets" || phase === "definition") return;
    const slot = target.phase;
    if (slot.state.phase !== "empty") return;
    const active = () => current() && state.page === "targets";
    const flags = ws.targetFlags;
    const load = <T>(step: TargetReadStep) => {
      if (!active()) throw new Error("Target selection changed");
      return transport.invoke<T>(COMMANDS.readTarget, { ...args, flags, step });
    };
    await read(
      slot,
      async (): Promise<TargetPhaseData> => {
        if (phase === "actions") {
          return { actions: await load<TargetActions>("actions") };
        }
        const configuration = await load<ConfigSummary | null>("configuration");
        const edges = await load<Pick<ConfiguredTarget, "deps" | "depsTruncated">>("transitions");
        const outputs = await load<TargetOutputs>("outputs");
        return { configured: { configuration, outputs, ...edges } };
      },
      active,
    );
  }

  /**
   * The selected target's reads: static detail once per selection, then only
   * the active non-Definition phase while the targets page is showing. Tab
   * and flag changes replace `ws.target`, so every awaited step re-checks
   * that its reader is still current before scheduling another read.
   */
  function loadTarget() {
    const ws = state.workspace;
    const target = ws?.target;
    const selection = target?.selection;
    if (
      !ws ||
      !target ||
      ws.targetBusy ||
      ws.refresh !== null ||
      !state.core?.bazel ||
      selection?.kind !== "target" ||
      !wsEntry(state.core, ws.path) ||
      !ws.snapshot?.targets.some((item) => item.label === selection.label)
    )
      return;
    const args = { workspace: ws.path, label: selection.label };
    const current = () =>
      !disposed && state.workspace === ws && ws.target === target && ws.refresh === null;
    ws.targetBusy = true;
    trackDiscovery(ws.path, readSelection(ws, target, args, current));
  }

  async function readSelection(
    ws: Workspace,
    target: TargetSelection,
    args: { workspace: string; label: string },
    current: () => boolean,
  ) {
    try {
      if (target.detail.state.value === null) {
        const loaded = await read(
          target.detail,
          async () => {
            const value = await transport.invoke<TargetDetail>(COMMANDS.getTargetDetail, args);
            if (value.target.label !== args.label) {
              throw new Error("Target detail does not match the selected label");
            }
            return value;
          },
          current,
        );
        if (!loaded) return;
      }
      await readPhase(ws, target, args, current);
    } finally {
      ws.targetBusy = false;
      if (!disposed && state.workspace === ws && ws.target !== target) loadTarget();
    }
  }

  function acceptSnapshot(ws: Workspace, snapshot: TargetIndex | null) {
    const selection = ws.target.selection;
    let present = false;
    if (snapshot && selection?.kind === "target") {
      present = snapshot.targets.some(({ label }) => label === selection.label);
    } else if (snapshot && selection?.kind === "package") {
      // The tree also contains directories whose only rules are in subpackages.
      present =
        selection.path === "" ||
        snapshot.targets.some(
          ({ pkg }) => pkg === selection.path || pkg.startsWith(`${selection.path}/`),
        );
    }
    ws.snapshot = snapshot;
    ws.snapshotError = null;
    ws.target = targetSelection(present ? selection : null);
  }

  function discoveryReady(core: AppState | null): boolean {
    return Boolean(core?.bazel && core.besEndpoint);
  }

  function refreshSnapshot() {
    const ws = state.workspace;
    if (disposed || !ws) return;
    const entry = wsEntry(state.core, ws.path);
    if (!entry || !discoveryReady(state.core)) return;
    trackDiscovery(ws.path, fetchSnapshot(ws, entry.scope));
  }

  async function fetchSnapshot(ws: Workspace, scope: TargetScope) {
    const token = {};
    ws.refresh = token;
    ws.snapshotError = null;
    // The old target context is dropped up front; the snapshot decides what
    // selection survives once it lands.
    ws.target = targetSelection(ws.target.selection);
    publish();
    const current = () => !disposed && state.workspace === ws && ws.refresh === token;
    try {
      const load = await transport.invoke<TargetLoad>(COMMANDS.refresh, {
        workspace: ws.path,
        scope,
      });
      if (!current()) return;
      ws.refresh = null;
      if (load.snapshot !== null) acceptSnapshot(ws, load.snapshot);
      ws.snapshotError = load.error?.summary ?? null;
    } catch (error) {
      if (!current()) return;
      ws.refresh = null;
      ws.snapshotError = `Could not load the workspace snapshot: ${String(error)}`;
    }
    publish();
    loadTarget();
  }

  function updateTargetsForWorkspace(
    before: WorkspaceState | null,
    after: WorkspaceState | null,
    discoveryBecameReady: boolean,
  ) {
    const ws = state.workspace;
    if (!ws) return;
    if (before !== null && after !== null && sameScope(before, after)) {
      if (discoveryBecameReady && ws.snapshot === null && ws.refresh === null) refreshSnapshot();
      return;
    }
    // A different workspace entry or scope discards the target context; the
    // next refresh belongs to the new scope.
    ws.refresh = null;
    acceptSnapshot(ws, null);
    if (after !== null) refreshSnapshot();
  }

  function setHistorySelection(ws: Workspace, selection: InvocationSelection | null): boolean {
    const previous = state.invocationSelection;
    const unchanged =
      previous?.id === selection?.id && previous?.workspace === selection?.workspace;
    if (unchanged) {
      if (previous && selection) previous.kind = selection.kind;
      return false;
    }
    state.invocationSelection = selection;
    ws.invocationTab = "All";
    state.saved = savedReader();
    return true;
  }

  function reconcileHistorySelection(): boolean {
    const ws = state.workspace;
    if (!ws || state.page !== "history") return false;
    const selection = state.invocationSelection;
    const rows = displayedHistoryRows(state);
    if (selection?.kind === "explicit") {
      if (selection.workspace === null) {
        const matches = rows.filter((row) => row.record.id === selection.id);
        if (matches.length === 1) selection.workspace = invocationWorkspace(matches[0]!, ws.path);
      }
      return false;
    }
    if (
      selection !== null &&
      rows.some(
        (row) =>
          selection.workspace !== null &&
          rowKey(row, ws.path) === invocationKey(selection.id, selection.workspace),
      )
    ) {
      return false;
    }
    const first = rows[0];
    return setHistorySelection(
      ws,
      first
        ? {
            kind: "automatic",
            id: first.record.id,
            workspace: invocationWorkspace(first, ws.path),
          }
        : null,
    );
  }

  function changeHistoryCriteria(ws: Workspace, criteria: HistoryCriteria) {
    ws.criteria = criteria;
    ws.history = [];
    ws.historyError = null;
    setHistorySelection(ws, null);
    requestHistory();
    publish();
  }

  function openHistoryDay(day: string) {
    const ws = state.workspace;
    if (disposed || !ws) return;
    state.page = "history";
    state.startFeedback = null;
    changeHistoryCriteria(ws, { ...ws.criteria, day });
  }

  function clearHistoryDay() {
    const ws = state.workspace;
    if (disposed || !ws || ws.criteria.day === null) return;
    changeHistoryCriteria(ws, { ...ws.criteria, day: null });
  }

  function setInvocationFilter(patch: Partial<AnalyticsFilter>) {
    const ws = state.workspace;
    if (disposed || !ws) return;
    changeHistoryCriteria(ws, { filter: { ...ws.criteria.filter, ...patch }, day: null });
  }

  function acceptHistory(ws: Workspace, result: InvocationHistory) {
    const wasEligible = savedEligible(state);
    if ("Err" in result.saved) {
      // A store failure keeps the last good saved history; this workspace's
      // diagnostics still refresh and saved readers reconcile once.
      ws.diagnostics = result.diagnostics;
      ws.historyError = result.saved.Err;
      reconcileHistorySelection();
      reconcileSaved(wasEligible);
      return;
    }
    const records = result.saved.Ok;
    const selection = state.invocationSelection;
    if (selection?.workspace === null) {
      const matches = records.filter((record) => record.id === selection.id);
      if (matches.length === 1) selection.workspace = matches[0]!.workspace ?? ws.path;
    }
    const next = records.find(
      (record) =>
        record.id === selection?.id && (record.workspace ?? ws.path) === selection?.workspace,
    );
    const previous = ws.history.find(
      (record) =>
        record.id === selection?.id && (record.workspace ?? ws.path) === selection?.workspace,
    );
    const changed = JSON.stringify(previous ?? null) !== JSON.stringify(next ?? null);
    const detail = state.saved.state;
    const detailMismatch =
      next !== undefined &&
      detail.phase === "ready" &&
      JSON.stringify(next) !== JSON.stringify(detail.value.record);
    // Log and BEP share one receipt; unlike BEP, the log's incomplete status
    // is not raised by the display-size cap, so pending or incomplete logs
    // — and an in-flight first read — can still gain events.
    const awaitingEvents =
      detail.value?.log.status === "pending" || detail.value?.log.status === "incomplete";
    ws.diagnostics = result.diagnostics;
    ws.history = records;
    ws.historyWorkspaces = result.workspaces;
    ws.historyError = null;
    const selectionChanged = reconcileHistorySelection();
    const refresh =
      !selectionChanged &&
      (changed || detailMismatch || (detail.phase !== "failed" && awaitingEvents));
    reconcileSaved(wasEligible, refresh ? "refresh" : "update");
  }

  function requestHistory() {
    const ws = state.workspace;
    if (disposed || !ws) return;
    const request = ws.historyRead;
    if (request.kind === "idle") void readHistory(ws);
    else if (request.kind === "reading") ws.historyRead = { ...request, kind: "queued" };
  }

  async function readHistory(ws: Workspace) {
    const criteria = ws.criteria;
    ws.historyRead = { kind: "reading", criteria };
    ws.historyError = null;
    publish();
    const current = () => !disposed && state.workspace === ws;
    const acceptsReply = () =>
      current() &&
      ws.historyRead.kind !== "idle" &&
      ws.historyRead.criteria === criteria &&
      ws.criteria === criteria;
    try {
      const result = await transport.invoke<InvocationHistory>(COMMANDS.listInvocations, {
        workspace: ws.path,
        ...criteria,
      });
      if (acceptsReply()) acceptHistory(ws, result);
    } catch (error) {
      if (acceptsReply()) ws.historyError = String(error);
    } finally {
      if (current()) finishHistory(ws);
    }
  }

  function finishHistory(ws: Workspace) {
    if (ws.historyRead.kind === "queued") void readHistory(ws);
    else {
      ws.historyRead = { kind: "idle" };
      publish();
    }
  }

  function savedContext() {
    const ws = state.workspace;
    const saved = state.saved;
    const selection = state.invocationSelection;
    if (disposed || !ws || !selection || !savedEligible(state)) return null;
    const current = () =>
      !disposed &&
      state.workspace === ws &&
      state.saved === saved &&
      state.invocationSelection === selection &&
      savedEligible(state);
    return { ws, readWorkspace: ws.path, saved, selection, current };
  }

  function readSavedDetail() {
    const ctx = savedContext();
    if (!ctx) return;
    void read(
      ctx.saved,
      async () => {
        const detail = await transport.invoke<InvocationDetail>(COMMANDS.getInvocation, {
          workspace: ctx.readWorkspace,
          id: ctx.selection.id,
        });
        if (ctx.current() && ctx.selection.workspace === null)
          ctx.selection.workspace = detail.record.workspace ?? null;
        return detail;
      },
      ctx.current,
      () => {
        const queued = ctx.saved.refreshQueued;
        ctx.saved.refreshQueued = false;
        return queued;
      },
    );
  }

  /** Explicitly opening a detail may retry a failed read. */
  function ensureSaved(retryFailed = false) {
    const ctx = savedContext();
    if (!ctx) return;
    if (ctx.saved.state.phase === "empty" || (retryFailed && ctx.saved.state.phase === "failed"))
      readSavedDetail();
  }

  function reconcileSaved(wasEligible: boolean, event: "update" | "refresh" = "update") {
    const eligible = savedEligible(state);
    if ((wasEligible && !eligible) || (event === "refresh" && state.page !== "history")) {
      state.saved = savedReader();
    } else if (event === "refresh") {
      state.saved = { ...reader(state.saved.state.value), refreshQueued: false };
      if (eligible) readSavedDetail();
    } else if (eligible) {
      ensureSaved();
    }
  }

  function loadWorkspaceInfo() {
    const ws = state.workspace;
    if (disposed || !ws || !state.core?.bazel || !wsEntry(state.core, ws.path)) return;
    const current = () => !disposed && state.workspace === ws;
    trackDiscovery(
      ws.path,
      read(
        ws.info,
        () => transport.invoke<WorkspaceInfo>(COMMANDS.getWorkspaceInfo, { workspace: ws.path }),
        current,
      ),
    );
  }

  function selectWorkspace(path: string) {
    if (disposed || state.workspace?.path === path) return;
    state.workspace?.modules.dispose();
    state.workspace = {
      path,
      info: reader(),
      snapshot: null,
      snapshotError: null,
      refresh: null,
      target: targetSelection(),
      targetBusy: false,
      targetTab: "definition",
      targetFlags: "",
      modules: createModules(path, transport, () => state.core?.bazel != null, publish),
      invocationTab: "All",
      criteria: { filter: DEFAULT_INVOCATION_FILTER, day: null },
      historyWorkspaces: [],
      history: [],
      historyError: null,
      historyRead: { kind: "idle" },
      diagnostics: [],
    };
    state.invocationSelection = null;
    state.startFeedback = null;
    state.saved = savedReader();
    publish();
    requestHistory();
    refreshSnapshot();
    if (state.page === "workspace") loadWorkspaceInfo();
  }

  function openInvocation(id: string, owner?: string) {
    const ws = state.workspace;
    if (disposed || !ws) return;
    const rows = invocationRows(state).filter((row) => row.record.id === id);
    const row =
      owner === undefined
        ? rows.length === 1
          ? rows[0]
          : null
        : rows.find((candidate) => invocationWorkspace(candidate, ws.path) === owner);
    const workspace =
      owner ??
      (row
        ? invocationWorkspace(row, ws.path)
        : state.invocationSelection?.id === id
          ? state.invocationSelection.workspace
          : null);
    state.page = "history";
    state.startFeedback = null;
    setHistorySelection(ws, { kind: "explicit", id, workspace });
    publish();
    ensureSaved(true);
  }

  function selectInvocation(id: string, workspace?: string) {
    openInvocation(id, workspace);
  }

  function maybeLoadWorkspaceInfo() {
    const ws = state.workspace;
    if (ws?.info.state.phase === "empty") loadWorkspaceInfo();
  }

  function setInvocationTab(tab: InvocationTab) {
    if (disposed) return;
    const ws = state.workspace;
    if (!ws || ws.invocationTab === tab) return;
    ws.invocationTab = tab;
    publish();
  }

  function setCompareTarget(workspace: string, invocationId: string, targetId: string) {
    if (
      disposed ||
      !targetId ||
      state.invocationSelection?.workspace !== workspace ||
      state.invocationSelection.id !== invocationId
    ) {
      return;
    }
    const key = compareKey(workspace, invocationId);
    const previous = state.compareTargets.get(key);
    state.compareTargets.delete(key);
    state.compareTargets.set(key, targetId);
    if (state.compareTargets.size > MAX_COMPARE_BASELINES) {
      const oldest = state.compareTargets.keys().next().value;
      if (oldest !== undefined) state.compareTargets.delete(oldest);
    }
    if (previous !== targetId) publish();
  }

  function showPage(page: Page) {
    if (disposed) return;
    const changed = state.page !== page || state.startFeedback !== null;
    state.page = page;
    state.startFeedback = null;
    if (changed) {
      // Claim History's first row before the frame so it never flashes empty.
      reconcileHistorySelection();
      publish();
      if (page === "history") ensureSaved();
    }
    if (page === "workspace") maybeLoadWorkspaceInfo();
    // Returning to Targets kicks any phase read deferred while away.
    if (page === "targets") loadTarget();
  }

  /** Replaces the phase reader; loadTarget reloads only the active one. */
  function reloadTargetPhase(ws: Workspace) {
    ws.target = { ...ws.target, phase: reader() };
    publish();
    loadTarget();
  }

  /** Switches the inspector tab; phase readers restart, detail is kept. */
  function setTargetTab(tab: TargetTab) {
    if (disposed) return;
    const ws = state.workspace;
    if (!ws || ws.targetTab === tab) return;
    state.startFeedback = null;
    ws.targetTab = tab;
    reloadTargetPhase(ws);
  }

  /** Applies build flags; the active non-Definition phase reloads, even
   * for unchanged flags. Definition keeps its static read. Malformed or
   * reserved flags are rejected by the backend before any Bazel process
   * spawns and surface as the phase error. */
  function applyTargetFlags(flags: string) {
    const ws = state.workspace;
    if (disposed || !ws) return;
    ws.targetFlags = flags;
    reloadTargetPhase(ws);
  }

  function select(selection: ExplorerSelection) {
    if (disposed) return;
    state.page = "targets";
    state.startFeedback = null;
    const ws = state.workspace;
    if (!ws) {
      publish();
      return;
    }
    const target = ws.target;
    // A new selection always replaces the target context; reselecting the
    // same target only retries a failed detail read. Either way the shared
    // tail publishes and lets loadTarget kick any deferred phase read.
    if (
      !sameSelection(target.selection, selection) ||
      (selection?.kind === "target" && target.detail.state.phase === "failed")
    ) {
      ws.target = targetSelection(selection);
    } else {
      // Same pick again: hand the view a fresh selection object so its
      // effects observe the re-pick while the readers stay cached.
      target.selection = selection;
    }
    publish();
    loadTarget();
  }

  function restorableWorkspace(snapshot: AppState): string | null {
    if (
      workspaceRequest !== null ||
      state.workspace !== null ||
      snapshot.lastWorkspace === null ||
      !snapshot.workspaces.some((entry) => entry.workspace === snapshot.lastWorkspace)
    )
      return null;
    return snapshot.lastWorkspace;
  }

  function applyState(snapshot: AppState) {
    if (disposed) return;
    const before = state.core;
    if (before !== null && snapshot.revision <= before.revision) return;
    const wasEligible = savedEligible(state);
    const wsBefore = state.workspace;
    state.core = snapshot;
    if (before === null) state.error = null;

    const restore = restorableWorkspace(snapshot);
    if (restore !== null) selectWorkspace(restore);
    // A workspace selected above already reset its readers; only an unchanged
    // selection needs its target context reconciled against the new snapshot.
    if (state.workspace !== null && state.workspace === wsBefore) {
      updateTargetsForWorkspace(
        wsEntry(before, state.workspace.path),
        wsEntry(snapshot, state.workspace.path),
        !discoveryReady(before) && discoveryReady(snapshot),
      );
    }
    reconcileHistorySelection();
    reconcileSaved(wasEligible);
    publish();
  }

  async function start(cmd: BazelCommand, pattern: string, argumentsText: string) {
    const ws = state.workspace;
    if (disposed || !ws || !canSend(sessionView(state), pattern)) return;
    const token = {};
    state.startFeedback = token;
    state.error = null;
    publish();
    try {
      const result = await dispatchStart(ws.path, cmd, pattern, argumentsText);
      if (!result) return;
      applyState(result.state);
      if (state.startFeedback === token) openInvocation(result.id);
    } catch (error) {
      if (disposed) return;
      if (state.startFeedback === token) state.startFeedback = null;
      state.error = `Could not start bazel ${cmd} ${pattern} in ${ws.path}: ${String(error)}`;
      publish();
    }
  }

  async function stop(id: string) {
    if (disposed) return;
    const ws = state.workspace;
    const selection = state.invocationSelection;
    const execution = visibleExecution(state, id);
    if (!execution?.stoppable || execution.stopping) return;
    try {
      await transport.invoke<void>(COMMANDS.stopInvocation, {
        workspace: execution.workspace,
        id: execution.id,
      });
    } catch (error) {
      if (disposed) return;
      if (
        state.workspace === ws &&
        state.invocationSelection?.id === id &&
        state.invocationSelection.workspace === selection?.workspace
      ) {
        state.error = String(error);
        publish();
      }
    }
  }

  /**
   * Opens a workspace. Resolves true when this request selected the canonical
   * workspace, false when a newer request or disposal superseded it, and
   * rejects only when the current request itself failed.
   */
  async function openWorkspace(path: string, scope: TargetScope): Promise<boolean> {
    if (disposed) return false;
    const request = {};
    workspaceRequest = request;
    if (state.startFeedback !== null || state.error !== null) {
      state.startFeedback = null;
      state.error = null;
      publish();
    }
    try {
      const result = await transport.invoke<OpenWorkspaceResult>(COMMANDS.openWorkspace, {
        path,
        scope,
      });
      if (disposed) return false;
      // The embedded aggregate is revision-guarded, so even a stale reply may
      // apply; only the latest request owns the selection.
      applyState(result.state);
      if (workspaceRequest !== request) return false;
      selectWorkspace(result.workspace);
      publish();
      return true;
    } catch (error) {
      if (disposed || workspaceRequest !== request) return false;
      throw error;
    }
  }

  function failInitialization(error: unknown) {
    initialization.phase = "failed";
    state.error = `Could not connect: ${String(error)}`;
    publish();
  }

  async function subscribe(): Promise<boolean> {
    try {
      initialization.phase = "registeringHistory";
      const removeHistory = await transport.listen<void>("invocations-changed", () => {
        if (disposed) return;
        if (savedEligible(state) && state.saved.state.phase === "loading") {
          state.saved.refreshQueued = true;
        }
        requestHistory();
      });
      if (disposed) {
        removeHistory();
        return false;
      }
      initialization.unlistens.push(removeHistory);
      initialization.phase = "registeringState";
      const removeState = await transport.listen<AppState>("app-state", (snapshot) => {
        if (!disposed && initialization.phase === "failed") initialization.phase = "ready";
        applyState(snapshot);
      });
      if (disposed) {
        removeState();
        return false;
      }
      initialization.unlistens.push(removeState);
      return true;
    } catch (error) {
      initialization.unlistens.splice(0).forEach((remove) => remove());
      if (!disposed) failInitialization(error);
      return false;
    }
  }

  async function initialize() {
    const subscribed = initialization.unlistens.length > 0 || (await subscribe());
    if (!subscribed || disposed) return;
    initialization.phase = "fetchingSnapshot";
    try {
      const snapshot = await transport.invoke<AppState>(COMMANDS.getState);
      if (disposed) return;
      applyState(snapshot);
      initialization.phase = "ready";
    } catch (error) {
      if (disposed) return;
      if (state.core !== null) {
        initialization.phase = "ready";
        return;
      }
      failInitialization(error);
    }
  }

  function init(): Promise<void> {
    if (disposed) return Promise.resolve();
    if (initialization.phase !== "new" && initialization.phase !== "failed") {
      return initialization.promise;
    }
    // Install the shared promise before the transport can call back into init.
    let start!: (work: Promise<void>) => void;
    const promise = new Promise<void>((resolve) => {
      start = resolve;
    });
    initialization.promise = promise;
    start(initialize());
    return promise;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    state.workspace?.modules.dispose();
    initialization.unlistens.splice(0).forEach((remove) => remove());
  }

  return {
    init,
    dispose,
    start: (cmd: BazelCommand, pattern: string, argumentsText = "") =>
      void start(cmd, pattern, argumentsText),
    stop: (id: string) => void stop(id),
    openWorkspace,
    loadWorkspaceInfo,
    refresh: refreshSnapshot,
    loadModules: () => state.workspace?.modules.load(),
    selectModule: (key: string | null) => state.workspace?.modules.select(key),
    explainModule: () => state.workspace?.modules.explain(),
    selectInvocation,
    setInvocationFilter,
    openHistoryDay,
    clearHistoryDay,
    setInvocationTab,
    setCompareTarget,
    showPage,
    loadDetail: readSavedDetail,
    loadInvocations: requestHistory,
    select,
    setTargetTab,
    applyTargetFlags,
  };
}
