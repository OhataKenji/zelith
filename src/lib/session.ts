import { COMMANDS } from "./commands.ts";
import {
  DEFAULT_FILTER,
  localDay,
  filterInvocations,
  nextHistorySelection,
  matchesInvocationFilter,
  type InvocationFilter,
  type InvocationRow,
  type InvocationTab,
} from "./invocation.ts";
import { createModules, type Modules } from "./modules.ts";
import type { Page } from "./pages.ts";
import { isExternalTarget, targetError } from "./target.ts";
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
  ConfiguredRule,
  ConfiguredDep,
  ActionPage,
  TargetDetail,
  TargetIndex,
  TargetLoad,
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
  dirty: boolean;
}

const EXPLORER_CAPACITY = 101; // Current selection plus 100 history entries.
type Destination = NonNullable<ExplorerSelection>;

function createExplorerHistory() {
  const entries: ExplorerSelection[] = Array.from({ length: EXPLORER_CAPACITY }, () => null);
  // Logical positions in [start, end). Only array access wraps.
  // With no selection, cursor is the gap before the next forward entry.
  let start = 0;
  let cursor = 0;
  let end = 0;
  let current: ExplorerSelection = null;

  function next() {
    return current ? cursor + 1 : cursor;
  }

  return {
    get canGoBack() {
      return cursor > start;
    },
    get canGoForward() {
      return next() < end;
    },
    visit(selection: ExplorerSelection) {
      if (sameSelection(current, selection)) return;
      cursor = next();
      current = selection;
      if (selection) entries[cursor % EXPLORER_CAPACITY] = selection;
      end = next();
      start = Math.max(start, cursor - EXPLORER_CAPACITY + 1);
    },
    move(direction: "back" | "forward") {
      const position = direction === "back" ? cursor - 1 : next();
      if (position < start || position >= end) return null;
      cursor = position;
      current = entries[cursor % EXPLORER_CAPACITY];
      return current;
    },
    retain(present: (item: Destination) => boolean) {
      // Compact in logical order so writes never overtake unread entries.
      let write = start;
      let keptBefore = 0;
      for (let read = start; read < end; read++) {
        const item = entries[read % EXPLORER_CAPACITY];
        if (!item || !present(item)) continue;
        if (read < cursor) keptBefore++;
        entries[write++ % EXPLORER_CAPACITY] = item;
      }
      cursor = start + keptBefore;
      end = write;
      if (current && !present(current)) current = null;
      return current;
    },
  };
}

interface TargetSelection {
  selection: ExplorerSelection;
  /** Static detail: fetched once per selection, independent of tab/flags. */
  detail: Reader<TargetDetail>;
  /** The active non-Definition phase's tagged result; replaced whenever its
   * tab (re)activates or the applied flags change. */
  phase: Reader<TargetPhaseData>;
}

interface Workspace {
  path: string;
  info: Reader<WorkspaceInfo>;
  snapshot: TargetIndex | null;
  snapshotError: string | null;
  refresh: object | null;
  target: TargetSelection;
  explorer: ReturnType<typeof createExplorerHistory>;
  targetBusy: boolean;
  /** Inspector tab for the selected target; workspace-scoped so it survives
   * refresh and reselection but resets on an actual workspace switch. */
  targetTab: TargetTab;
  /** Applied build flags for the configured/actions reads; "" is default. */
  targetFlags: string;
  modules: Modules;
  /** Active sub-tab in InvocationView; workspace-scoped, resets on workspace switch. */
  invocationTab: InvocationTab;
  invocationFilter: InvocationFilter;
  history: InvocationRecord[];
  historyError: string | null;
  historyRead: "idle" | "reading" | "queued";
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
  selectedInvocationId: string | null;
  /** The pending start that may still open its Console in the current view. */
  startFeedback: object | null;
  error: string | null;
  /** Saved detail for the selected history invocation; its identity is the
   * race token that orphans in-flight reads on scope changes. */
  saved: SavedReader | null;
  /** Session-scoped LRU cache of manually chosen Compare baselines keyed by
   * `(workspace, invocationId)` so tab/page/invocation/workspace round trips
   * preserve the active comparison. */
  compareTargets: Map<string, string>;
}

function cachedState<T>(value: T | null): ReadState<T> {
  return value === null ? { phase: "empty", value: null } : { phase: "ready", value };
}

async function readResult<T>(operation: () => Promise<T>, cached: T | null): Promise<ReadState<T>> {
  try {
    return { phase: "ready", value: await operation() };
  } catch (error) {
    return { phase: "failed", value: cached, error: String(error) };
  }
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

function initialState(page: Page = "workspace"): SessionState {
  return {
    core: null,
    workspace: null,
    page,
    selectedInvocationId: null,
    startFeedback: null,
    error: null,
    saved: null,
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

function visibleExecution(state: SessionState, id: string): OwnedInvocation | undefined {
  return invocationRows(state).find((row) => row.record.id === id)?.execution;
}

function selectedInvocationId(state: SessionState): string | null {
  return state.page === "history" ? state.selectedInvocationId : null;
}

function savedEligible(state: SessionState): boolean {
  const id = state.selectedInvocationId;
  if (id === null || state.core === null || state.workspace === null) return false;
  const row = invocationRows(state).find((entry) => entry.record.id === id);
  return !!(
    row &&
    !row.execution?.console &&
    !row.diagnostic &&
    state.workspace.history.includes(row.record)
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
  const localIds = new Set(
    [...ws.history, ...ws.diagnostics]
      .filter((entry) => entry.workspace === path)
      .map((entry) => entry.id),
  );
  return core.invocations
    .filter(
      (entry) =>
        entry.workspace === path || (owners.has(entry.workspace) && !localIds.has(entry.id)),
    )
    .sort((a, b) => b.startedAt - a.startedAt);
}

/** Saved records join the projection in history order: they upgrade a
 * pinned row only when the execution owns them, and attach a live
 * execution of any workspace the record matches. */
function addSavedRows(state: SessionState, ws: Workspace, rows: Map<string, InvocationRow>) {
  const executions = state.core?.invocations ?? [];
  for (const record of ws.history) {
    const pinned = rows.get(record.id)?.execution;
    if (pinned && !matchesOwner(record, pinned)) continue;
    rows.set(record.id, {
      record,
      execution: pinned ?? executions.find((entry) => matchesOwner(record, entry)),
    });
  }
}

/** This workspace's diagnostics fill ids no same-owner row claims; a
 * foreign same-id record yields to the local diagnostic. */
function addDiagnosticRows(ws: Workspace, rows: Map<string, InvocationRow>) {
  for (const diagnostic of ws.diagnostics) {
    if (diagnostic.workspace !== ws.path) continue;
    if (rows.get(diagnostic.id)?.record.workspace === ws.path) continue;
    rows.set(diagnostic.id, { record: diagnostic, diagnostic });
  }
}

/** The single row projection shared by the view, first-row claiming, and
 * saved-reader eligibility. Pinned live executions keep the head — their
 * local start time can differ from the timestamp a record later reports —
 * and the rest sort newest first with undated rows last. A saved record
 * replaces its pinned row only when the execution owns it; a diagnostic
 * yields to any same-owner row — live or saved — and takes the place of a
 * foreign same-id record, which is a different build that stays in saved
 * history only. */
function invocationRows(state: SessionState): InvocationRow[] {
  const ws = state.workspace;
  if (!ws) return [];
  const rows = new Map<string, InvocationRow>();
  for (const execution of pinnedInvocations(state)) {
    rows.set(execution.id, { record: execution, execution });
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

/** Flat projection of session state consumed by the Svelte views. */
export type SessionView = ReturnType<typeof sessionView>;

function sessionView(state: SessionState) {
  const core = state.core;
  const ws = state.workspace;
  const history = ws?.history ?? [];
  const rows = invocationRows(state);
  const selected = rows.find((row) => row.record.id === state.selectedInvocationId);
  const target = ws?.target ?? null;
  const saved = state.saved?.state;
  return {
    page: state.page,
    selectedInvocationId: state.selectedInvocationId,
    invocation: state.page === "history" ? (selected ?? null) : null,
    core,
    state: wsEntry(core, ws?.path ?? null),
    workspaceInfo: ws?.info.state.value ?? null,
    workspaceInfoLoading: ws?.info.state.phase === "loading",
    workspaceInfoError: readError(ws?.info.state),
    invocationRows: rows,
    invocationFilter: ws?.invocationFilter ?? DEFAULT_FILTER,
    snapshot: ws?.snapshot ?? null,
    snapshotLoading: ws !== null && ws.refresh !== null,
    snapshotError: ws?.snapshotError ?? null,
    selection: target?.selection ?? null,
    canGoBack: ws?.explorer.canGoBack ?? false,
    canGoForward: ws?.explorer.canGoForward ?? false,
    targetDetail: target?.detail.state.value ?? null,
    targetDetailError: readError(target?.detail.state),
    targetTab: ws?.targetTab ?? "definition",
    targetFlags: ws?.targetFlags ?? "",
    targetPhase: target?.phase.state.value ?? null,
    targetPhaseError: readError(target?.phase.state),
    modules: ws?.modules.state ?? null,
    invocationTab: ws?.invocationTab ?? "All",
    compareTargetId:
      ws !== null && state.selectedInvocationId !== null
        ? (state.compareTargets.get(compareKey(ws.path, state.selectedInvocationId)) ?? null)
        : null,
    starting: state.startFeedback !== null,
    error: state.error,
    invocations: history,
    invocationsError: ws?.historyError ?? null,
    historyLoading: ws !== null && ws.historyRead !== "idle",
    detail: saved?.value ?? null,
    detailError: readError(saved),
    detailLoading: state.page === "history" && saved?.phase === "loading",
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

export function emptyView(page?: Page): SessionView {
  return sessionView(initialState(page));
}

export interface Session {
  init: () => Promise<void>;
  dispose: () => void;
  start: (cmd: BazelCommand, pattern: string, argumentsText?: string) => void;
  stop: (id: string) => void;
  openWorkspace: (path: string, scope: TargetScope) => Promise<boolean>;
  loadWorkspaceInfo: () => void;
  refresh: () => void;
  loadModules: () => Promise<void> | undefined;
  selectModule: (key: string | null) => void;
  explainModule: () => Promise<void> | undefined;
  selectInvocation: (id: string) => void;
  setInvocationFilter: (filter: InvocationFilter) => void;
  openHistoryDay: (day: string) => void;
  setInvocationTab: (tab: InvocationTab) => void;
  setCompareTarget: (workspace: string, invocationId: string, targetId: string) => void;
  showPage: (page: Page) => void;
  loadDetail: () => void;
  loadInvocations: () => void;
  select: (selection: ExplorerSelection) => void;
  navigateExplorer: (direction: "back" | "forward") => void;
  setTargetTab: (tab: TargetTab) => void;
  applyTargetFlags: (flags: string) => void;
}

export function createSession(
  transport: Transport,
  changed: (view: SessionView) => void,
  page?: Page,
): Session {
  const state = initialState(page);
  let disposed = false;
  // After an explicit open, saved preferences no longer choose the workspace.
  let workspaceRequest: object | null = null;
  const initialization: Initialization = {
    phase: "new",
    promise: Promise.resolve(),
    unlistens: [],
  };

  let graphId: number | undefined;

  function release(id: number) {
    void transport.invoke(COMMANDS.releaseActions, { id }).catch(console.error);
  }

  function publish() {
    const phase = state.workspace?.target.phase.state.value;
    const id = phase && "actions" in phase ? phase.actions.id : undefined;
    if (graphId !== undefined && graphId !== id) release(graphId);
    graphId = id;
    changed(sessionView(state));
  }

  /** Runs one read into a reader slot unless it is busy or already stale. */
  async function read<T>(
    slot: Reader<T>,
    operation: () => Promise<T>,
    current: () => boolean,
    discard?: (value: T) => void,
  ): Promise<boolean> {
    if (disposed || slot.state.phase === "loading" || !current()) return false;
    const cached = slot.state.value;
    slot.state = { phase: "loading", value: cached };
    publish();
    const next = await readResult(operation, cached);
    if (!current()) {
      if (next.phase === "ready") discard?.(next.value);
      slot.state = cachedState(cached);
      return false;
    }
    slot.state = next;
    publish();
    return current() && next.phase === "ready";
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
          return { actions: await load<ActionPage>("actions") };
        }
        const rule = await load<ConfiguredRule>("configuration");
        const deps = await load<ConfiguredDep[]>("transitions");
        const outputs = await load<string[]>("outputs");
        return { configured: { ...rule, outputs, deps } };
      },
      active,
      (data) => {
        if ("actions" in data) release(data.actions.id);
      },
    );
  }

  function canInspect(snapshot: TargetIndex, label: string): boolean {
    return isExternalTarget(label) || snapshot.targets.some((item) => item.label === label);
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
      !ws.snapshot ||
      !canInspect(ws.snapshot, selection.label)
    )
      return;
    const args = { workspace: ws.path, label: selection.label };
    const current = () =>
      !disposed && state.workspace === ws && ws.target === target && ws.refresh === null;
    ws.targetBusy = true;
    void readSelection(ws, target, args, current);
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
    function present(item: Destination) {
      if (!snapshot) return false;
      if (item.kind === "target") return canInspect(snapshot, item.label);
      // A directory may contain only subpackages.
      return snapshot.targets.some(
        ({ pkg }) => pkg === item.path || pkg.startsWith(`${item.path}/`),
      );
    }
    ws.snapshot = snapshot;
    ws.snapshotError = null;
    ws.target = targetSelection(ws.explorer.retain(present));
  }

  function discoveryReady(core: AppState | null): boolean {
    return Boolean(core?.bazel && core.besEndpoint);
  }

  function refreshSnapshot() {
    const ws = state.workspace;
    if (disposed || !ws) return;
    const entry = wsEntry(state.core, ws.path);
    if (!entry || !discoveryReady(state.core)) return;
    void fetchSnapshot(ws, entry.scope);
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

  function setHistorySelection(ws: Workspace, id: string | null) {
    if (id === state.selectedInvocationId) return;
    state.selectedInvocationId = id;
    ws.invocationTab = "All";
    state.saved = null;
  }

  function reconcileHistorySelection(keepLookup = true) {
    const ws = state.workspace;
    if (!ws || state.page !== "history") return;
    const rows = invocationRows(state);
    setHistorySelection(
      ws,
      nextHistorySelection(rows, ws.invocationFilter, state.selectedInvocationId, keepLookup),
    );
  }

  function openHistoryDay(day: string) {
    const ws = state.workspace;
    if (disposed || !ws) return;
    const filter: InvocationFilter = {
      ...ws.invocationFilter,
      start: day,
      end: day,
      status: "all",
    };
    ws.invocationFilter = filter;
    setPage("history");
    setHistorySelection(ws, filterInvocations(invocationRows(state), filter)[0]?.record.id ?? null);
    publish();
    ensureSaved(true);
  }

  function setInvocationFilter(filter: InvocationFilter) {
    const ws = state.workspace;
    if (disposed || !ws) return;
    ws.invocationFilter = filter;
    reconcileHistorySelection(false);
    publish();
    ensureSaved();
  }

  function acceptHistory(ws: Workspace, result: InvocationHistory, selectedId: string | null) {
    if ("Err" in result.saved) {
      // A store failure keeps the last good saved history; this workspace's
      // diagnostics still refresh.
      ws.historyError = result.saved.Err;
    } else {
      const records = result.saved.Ok;
      const id = state.selectedInvocationId;
      // Retry with the new selection pinned before replacing its history row.
      if (id !== null && id !== selectedId && !records.some((record) => record.id === id)) {
        ws.historyRead = "queued";
        return;
      }
      ws.history = records;
      ws.historyError = null;
    }
    ws.diagnostics = result.diagnostics;
    reconcileHistorySelection();
    ensureSaved();
  }

  function requestHistory() {
    const ws = state.workspace;
    if (disposed || !ws) return;
    if (ws.historyRead === "idle") void readHistory(ws);
    else ws.historyRead = "queued";
  }

  async function readHistory(ws: Workspace) {
    ws.historyRead = "reading";
    ws.historyError = null;
    const selectedId = state.selectedInvocationId;
    publish();
    const current = () => !disposed && state.workspace === ws;
    try {
      const result = await transport.invoke<InvocationHistory>(COMMANDS.listInvocations, {
        workspace: ws.path,
        selectedId,
      });
      if (current()) acceptHistory(ws, result, selectedId);
    } catch (error) {
      if (current()) ws.historyError = String(error);
    } finally {
      if (current()) finishHistory(ws);
    }
  }

  function finishHistory(ws: Workspace) {
    if (ws.historyRead === "queued") void readHistory(ws);
    else {
      ws.historyRead = "idle";
      publish();
    }
  }

  function readSavedDetail() {
    const ws = state.workspace;
    const saved = state.saved;
    const id = selectedInvocationId(state);
    if (disposed || !ws || !id || !saved || saved.state.phase === "loading") return;
    void drainSavedDetail(ws.path, id, saved);
  }

  async function drainSavedDetail(workspace: string, id: string, saved: SavedReader) {
    const current = () => !disposed && state.saved === saved;
    const cached = saved.state.value;
    saved.state = { phase: "loading", value: cached };
    publish();
    let next: ReadState<InvocationDetail>;
    do {
      if (!current()) return;
      saved.dirty = false;
      next = await readResult(
        () =>
          transport.invoke<InvocationDetail>(COMMANDS.getInvocation, {
            workspace,
            id,
          }),
        cached,
      );
      if (!current()) return;
    } while (saved.dirty && state.page === "history");
    saved.state = saved.dirty ? cachedState(cached) : next;
    if (state.page === "history") publish();
  }

  /** Explicitly opening a detail may retry a failed read. */
  function ensureSaved(retryFailed = false) {
    if (!savedEligible(state)) {
      state.saved = null;
      return;
    }
    state.saved ??= { ...reader<InvocationDetail>(), dirty: false };
    const {
      dirty,
      state: { phase },
    } = state.saved;
    if (dirty || phase === "empty" || (retryFailed && phase === "failed")) readSavedDetail();
  }

  function loadWorkspaceInfo() {
    const ws = state.workspace;
    if (disposed || !ws || !state.core?.bazel || !wsEntry(state.core, ws.path)) return;
    const current = () => !disposed && state.workspace === ws;
    void read(
      ws.info,
      () => transport.invoke<WorkspaceInfo>(COMMANDS.getWorkspaceInfo, { workspace: ws.path }),
      current,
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
      explorer: createExplorerHistory(),
      targetBusy: false,
      targetTab: "definition",
      targetFlags: "",
      modules: createModules(path, transport, () => state.core?.bazel != null, publish),
      invocationTab: "All",
      invocationFilter: DEFAULT_FILTER,
      history: [],
      historyError: null,
      historyRead: "idle",
      diagnostics: [],
    };
    state.selectedInvocationId = null;
    state.startFeedback = null;
    state.saved = null;
    publish();
    requestHistory();
    refreshSnapshot();
    if (state.page === "workspace") loadWorkspaceInfo();
  }

  function revealInvocation(
    ws: Workspace,
    row: InvocationRow | undefined,
    launchedCommand?: BazelCommand,
  ) {
    const filter = ws.invocationFilter;
    const matchesLaunch =
      launchedCommand !== undefined &&
      !filter.start &&
      !filter.end &&
      !filter.workspace &&
      !filter.pattern &&
      !filter.outcome &&
      filter.status !== "failed" &&
      (!filter.cmd || filter.cmd === "*" || filter.cmd === launchedCommand);
    if (
      (row && matchesInvocationFilter(row, filter)) ||
      (matchesLaunch && (!row || filter.status === "running"))
    )
      return;
    ws.invocationFilter = launchedCommand ? DEFAULT_FILTER : { ...DEFAULT_FILTER, cmd: "*" };
    if (row && !matchesInvocationFilter(row, ws.invocationFilter)) {
      const day = localDay(row.record.startedAt);
      ws.invocationFilter = { ...ws.invocationFilter, start: day, end: day };
    }
  }

  function openInvocation(id: string, launchedCommand?: BazelCommand) {
    const ws = state.workspace;
    if (disposed || !ws) return;
    const rows = invocationRows(state);
    const row = rows.find((entry) => entry.record.id === id);
    revealInvocation(ws, row, launchedCommand);
    setPage("history");
    const selected =
      launchedCommand && ws.invocationFilter.status === "running"
        ? nextHistorySelection(rows, ws.invocationFilter, id, false)
        : id;
    setHistorySelection(ws, selected);
    publish();
    ensureSaved(true);
    // Explicit lookup may pin a saved record beyond the current window.
    if (!launchedCommand && !row?.execution && !ws.history.some((record) => record.id === id))
      requestHistory();
  }

  function selectInvocation(id: string) {
    openInvocation(id);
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
      state.workspace?.path !== workspace ||
      state.selectedInvocationId !== invocationId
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

  function setPage(page: Page) {
    // A save notification may have been lost since the last visit.
    if (page === "history" && state.page !== page && state.saved) state.saved.dirty = true;
    state.page = page;
    state.startFeedback = null;
  }

  function showPage(page: Page) {
    if (disposed) return;
    const changed = state.page !== page || state.startFeedback !== null;
    setPage(page);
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

  function navigateExplorer(direction: "back" | "forward") {
    const ws = state.workspace;
    if (disposed || !ws) return;
    const destination = ws.explorer.move(direction);
    if (destination) showSelection(destination);
  }

  function select(selection: ExplorerSelection) {
    if (disposed) return;
    state.workspace?.explorer.visit(selection);
    showSelection(selection);
  }

  function showSelection(selection: ExplorerSelection) {
    setPage("targets");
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
    ensureSaved();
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
      const result = await transport.invoke<{ id: string; state: AppState }>(
        COMMANDS.startInvocation,
        {
          workspace: ws.path,
          cmd,
          pattern,
          arguments: argumentsText,
        },
      );
      if (disposed) return;
      applyState(result.state);
      if (state.startFeedback === token) openInvocation(result.id, cmd);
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
    const execution = visibleExecution(state, id);
    if (!execution?.stoppable || execution.stopping) return;
    try {
      await transport.invoke<void>(COMMANDS.stopInvocation, {
        workspace: execution.workspace,
        id: execution.id,
      });
    } catch (error) {
      if (disposed) return;
      if (state.workspace === ws && selectedInvocationId(state) === id) {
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
      const removeHistory = await transport.listen<{ id: string } | null>(
        "invocations-changed",
        (publication) => {
          if (disposed) return;
          const saved = state.saved;
          if (saved && publication?.id === state.selectedInvocationId) {
            saved.dirty = true;
            readSavedDetail();
          }
          requestHistory();
        },
      );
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
    if (graphId !== undefined) release(graphId);
    state.workspace?.modules.dispose();
    initialization.unlistens.splice(0).forEach((remove) => remove());
  }

  return {
    init,
    dispose,
    start: (cmd: BazelCommand, pattern: string, argumentsText = ""): void =>
      void start(cmd, pattern, argumentsText),
    stop: (id: string): void => void stop(id),
    openWorkspace,
    loadWorkspaceInfo,
    refresh: refreshSnapshot,
    loadModules: (): Promise<void> | undefined => state.workspace?.modules.load(),
    selectModule: (key: string | null): void => state.workspace?.modules.select(key),
    explainModule: (): Promise<void> | undefined => state.workspace?.modules.explain(),
    selectInvocation,
    setInvocationFilter,
    openHistoryDay,
    setInvocationTab,
    setCompareTarget,
    showPage,
    loadDetail: readSavedDetail,
    loadInvocations: requestHistory,
    select,
    navigateExplorer,
    setTargetTab,
    applyTargetFlags,
  };
}
