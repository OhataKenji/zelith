import { COMMANDS } from "./commands.ts";
import {
  current as currentDestination,
  EMPTY_NAVIGATION,
  move,
  push,
  replace,
  sameSelection,
  type Breakdown,
  type Destination,
  type HistoryDestination,
  type TargetsDestination,
  type Navigation,
} from "./navigation.ts";
import {
  DEFAULT_FILTER,
  localDay,
  analyticsQuery,
  nextHistorySelection,
  matchesInvocationFilter,
  type InvocationFilter,
  type InvocationRow,
  type InvocationTab,
} from "./invocation.ts";
import type { PackageContents } from "./model.ts";
import { createModules, type Modules } from "./modules.ts";
import type { QueryKind } from "./query.ts";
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

interface TargetReaders {
  /** Static detail: fetched once per selection, independent of tab/flags. */
  detail: Reader<TargetDetail>;
  /** The active non-Definition phase's tagged result; replaced whenever its
   * tab (re)activates or the applied flags change. */
  phase: Reader<TargetPhaseData>;
}

interface InvocationList {
  records: InvocationRecord[];
  diagnostics: ProcessDiagnostic[];
  error?: string;
  loading?: boolean;
  pin?: InvocationRow;
  queued?: boolean;
}

interface Workspace {
  path: string;
  info: Reader<WorkspaceInfo>;
  snapshot: TargetIndex | null;
  snapshotError: string | null;
  refresh: object | null;
  target: TargetReaders;
  targetBusy: boolean;
  /** Applied build flags for the configured/actions reads; "" is default. */
  targetFlags: string;
  modules: Modules;
  /** Active sub-tab in InvocationView; workspace-scoped, resets on workspace switch. */
  invocationTab: InvocationTab;
  targets: TargetsDestination;
  queryKind: QueryKind;
  historyVisit: HistoryDestination;
  breakdown: Breakdown;
  analyticsFilter: InvocationFilter;
  recent: InvocationList;
  history: InvocationList;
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
  navigation: Navigation;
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

function targetReaders(): TargetReaders {
  return {
    detail: reader(),
    phase: reader(),
  };
}

function initialState(page: Page = "workspace"): SessionState {
  return {
    core: null,
    workspace: null,
    navigation: EMPTY_NAVIGATION,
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

function selectedRow(state: SessionState, rows: InvocationRow[]): InvocationRow | undefined {
  const owner = state.workspace?.historyVisit.invocation?.workspace;
  return rows.find(
    ({ record }) =>
      record.id === state.selectedInvocationId &&
      (owner === undefined || record.workspace === owner),
  );
}

function visibleExecution(state: SessionState, id: string): OwnedInvocation | undefined {
  const rows = invocationRows(state);
  if (selectedInvocationId(state) === id) return selectedRow(state, rows)?.execution;
  return rows.find((row) => row.record.id === id)?.execution;
}

function selectedInvocationId(state: SessionState): string | null {
  return state.page === "history" ? state.selectedInvocationId : null;
}

function savedRecord(row?: InvocationRow): InvocationRecord | undefined {
  return row && !row.diagnostic && row.record !== row.execution ? row.record : undefined;
}

function showsSavedDetail(row?: InvocationRow): boolean {
  return !!savedRecord(row) && !row?.execution?.console;
}

function sameScope(left: WorkspaceState, right: WorkspaceState): boolean {
  return JSON.stringify(left.scope.include) === JSON.stringify(right.scope.include);
}

/** Live executions in the current repository, even before BEP registration. */
function pinnedInvocations(
  state: SessionState,
  records: InvocationRecord[],
  diagnostics: ProcessDiagnostic[],
): OwnedInvocation[] {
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
    [...records, ...diagnostics]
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
function addSavedRows(
  state: SessionState,
  records: InvocationRecord[],
  rows: Map<string, InvocationRow>,
) {
  const executions = state.core?.invocations ?? [];
  for (const record of records) {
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
function addDiagnosticRows(
  ws: Workspace,
  diagnostics: ProcessDiagnostic[],
  rows: Map<string, InvocationRow>,
) {
  for (const diagnostic of diagnostics) {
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
function invocationRows(
  state: SessionState,
  source: "history" | "recent" = state.page === "history" ? "history" : "recent",
): InvocationRow[] {
  const ws = state.workspace;
  if (!ws) return [];
  const { records, diagnostics, pin } = ws[source];
  // Overlay one explicit selection until its list arrives. Live state comes from core.
  const record = savedRecord(pin);
  const savedRows = record ? [...records, record] : records;
  const local = pin?.diagnostic ? [pin.diagnostic, ...diagnostics] : diagnostics;
  const rows = new Map<string, InvocationRow>();
  for (const execution of pinnedInvocations(state, savedRows, local)) {
    rows.set(execution.id, { record: execution, execution });
  }
  const pinnedCount = rows.size;
  addSavedRows(state, savedRows, rows);
  addDiagnosticRows(ws, local, rows);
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

function missingModule(state: SessionState) {
  const visit = currentDestination(state.navigation);
  const modules = state.workspace?.modules.state;
  return visit?.page === "modules" && modules?.snapshot && !modules.selectedKey ? visit.key : null;
}

function sessionView(state: SessionState) {
  const core = state.core;
  const ws = state.workspace;
  const rows = invocationRows(state);
  const selected = selectedRow(state, rows);
  const target = ws?.target ?? null;
  const { navigation } = state;
  const destination = ws?.targets;
  const saved = showsSavedDetail(selected) ? state.saved?.state : undefined;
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
    invocationFilter: ws?.historyVisit.filter ?? DEFAULT_FILTER,
    queryKind: ws?.queryKind ?? "query",
    breakdown: ws?.breakdown ?? "result",
    analyticsFilter: ws?.analyticsFilter ?? DEFAULT_FILTER,
    snapshot: ws?.snapshot ?? null,
    snapshotLoading: ws !== null && ws.refresh !== null,
    snapshotError: ws?.snapshotError ?? null,
    selection: destination?.selection ?? null,
    canGoBack: navigation.cursor > 0,
    canGoForward: navigation.cursor + 1 < navigation.entries.length,
    targetDetail: target?.detail.state.value ?? null,
    targetDetailError: readError(target?.detail.state),
    targetTab: destination?.tab ?? "definition",
    showSource: destination?.showSource ?? false,
    targetFlags: ws?.targetFlags ?? "",
    targetPhase: target?.phase.state.value ?? null,
    targetPhaseError: readError(target?.phase.state),
    modules: ws?.modules.state ?? null,
    missingModule: missingModule(state),
    invocationTab: ws?.invocationTab ?? "All",
    compareTargetId:
      ws !== null && state.selectedInvocationId !== null
        ? (state.compareTargets.get(compareKey(ws.path, state.selectedInvocationId)) ?? null)
        : null,
    starting: state.startFeedback !== null,
    error: state.error,
    invocations: ws?.recent.records ?? [],
    paletteRows: state.page === "history" ? invocationRows(state, "recent") : rows,
    invocationsError: (state.page === "history" ? ws?.history : ws?.recent)?.error ?? null,
    historyLoading: !!(ws?.history.loading || ws?.history.queued),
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

export function canRunPackage(view: SessionView, pkg: PackageContents): boolean {
  return pkg.targets.length > 0 && canSend(view, pkg.pattern);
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
  searchInvocationIds: (workspace: string, query: string) => Promise<InvocationRecord[]>;
  selectInvocation: (target: string | InvocationRow) => void;
  setInvocationFilter: (filter: InvocationFilter) => void;
  setQueryKind: (kind: QueryKind) => void;
  setBreakdown: (breakdown: Breakdown) => void;
  setAnalyticsFilter: (filter: InvocationFilter) => void;
  openHistoryDay: (day: string) => void;
  setInvocationTab: (tab: InvocationTab) => void;
  setCompareTarget: (workspace: string, invocationId: string, targetId: string) => void;
  showPage: (page: Page) => void;
  loadDetail: () => void;
  loadInvocations: () => void;
  select: (selection: ExplorerSelection) => void;
  navigate: (direction: "back" | "forward") => void;
  setTargetTab: (tab: TargetTab) => void;
  setShowSource: (showSource: boolean) => void;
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
    if (disposed || !current()) {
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
    target: TargetReaders,
    args: { workspace: string; label: string },
    current: () => boolean,
  ) {
    const phase = ws.targets.tab;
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
    const selection = ws?.targets.selection;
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
    target: TargetReaders,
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
    ws.snapshot = snapshot;
    ws.snapshotError = null;
    ws.target = targetReaders();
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
    ws.target = targetReaders();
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

  /** Select and load detail from the same projected rows. Only Running can
   * choose a new default before the saved matches arrive. */
  function syncHistory({ keepLookup = true, retryFailed = false } = {}) {
    const ws = state.workspace;
    if (!ws || state.page !== "history") return;
    const rows = invocationRows(state);
    if (!ws.history.loading || ws.historyVisit.filter.status === "running") {
      setHistorySelection(
        ws,
        nextHistorySelection(rows, ws.historyVisit.filter, state.selectedInvocationId, keepLookup),
      );
    }
    if (
      ws.historyVisit.invocation &&
      ws.historyVisit.invocation.id !== state.selectedInvocationId
    ) {
      ws.historyVisit = { ...ws.historyVisit, invocation: null };
      state.navigation = replace(state.navigation, ws.historyVisit);
    }
    const selected = selectedRow(state, rows);
    if (!showsSavedDetail(selected)) {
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

  function setQueryKind(kind: QueryKind) {
    const ws = state.workspace;
    if (disposed || !ws || state.page !== "query" || kind === ws.queryKind) return;
    ws.queryKind = kind;
    state.navigation = replace(state.navigation, menuDestination(ws, "query"));
    state.startFeedback = null;
    publish();
  }

  function setAnalyticsFilter(filter: InvocationFilter, breakdown = state.workspace?.breakdown) {
    const ws = state.workspace;
    if (disposed || !ws || !breakdown) return;
    ws.analyticsFilter = filter;
    ws.breakdown = breakdown;
    if (state.page === "analytics") {
      state.navigation = replace(state.navigation, menuDestination(ws, "analytics"));
      state.startFeedback = null;
    }
    publish();
  }

  function setBreakdown(breakdown: Breakdown) {
    const ws = state.workspace;
    if (ws) setAnalyticsFilter(ws.analyticsFilter, breakdown);
  }

  function openHistoryDay(day: string) {
    const ws = state.workspace;
    if (disposed || !ws) return;
    const filter = { ...ws.analyticsFilter, start: day, end: day, status: "all" } as const;
    visit(ws, { ...ws.historyVisit, filter, invocation: null });
  }

  function setInvocationFilter(filter: InvocationFilter) {
    const ws = state.workspace;
    if (disposed || !ws) return;
    const selected = selectedRow(state, invocationRows(state, "history"));
    const keep = selected && matchesInvocationFilter(selected, filter);
    if (!keep) setHistorySelection(ws, null);
    ws.historyVisit = {
      ...ws.historyVisit,
      filter,
      invocation: keep ? ws.historyVisit.invocation : null,
    };
    if (state.page === "history") {
      state.navigation = replace(state.navigation, ws.historyVisit);
      state.startFeedback = null;
    }
    reloadHistory(ws, false, keep ? ws.history.pin : undefined);
  }

  function reloadHistory(ws: Workspace, keepLookup: boolean, pin?: InvocationRow) {
    ws.history = {
      records: ws.history.records,
      diagnostics: ws.history.diagnostics,
      pin,
    };
    if (ws.historyVisit.filter.status === "running") syncHistory({ keepLookup: false });
    if (state.page === "history") void loadList("history", keepLookup);
    else publish();
  }

  // Each list publishes complete replies and coalesces notifications into one follow-up.
  async function loadList(source: "history" | "recent", keepLookup = true) {
    const ws = state.workspace;
    if (disposed || !ws) return;
    const list = ws[source];
    if (list.loading) {
      list.queued = true;
      return;
    }
    const history = source === "history";
    const current = () => !disposed && state.workspace?.[source] === list;
    const {
      path,
      historyVisit: { filter },
    } = ws;

    async function fetchList(selectedId: string | null): Promise<InvocationHistory> {
      const args = { workspace: path, selectedId };
      try {
        if (!history) return await transport.invoke(COMMANDS.listInvocations, args);
        return await transport.invoke(COMMANDS.listHistory, {
          ...args,
          filter: analyticsQuery(filter),
          status: filter.status,
        });
      } catch (error) {
        return { saved: { Err: String(error) }, diagnostics: list.diagnostics };
      }
    }

    function accept({ saved, diagnostics }: InvocationHistory, selectedId: string | null) {
      if (!current()) return false;
      if ("Err" in saved) {
        list.error = saved.Err;
      } else {
        // Retry with the new selection pinned before dropping its row.
        const id = state.selectedInvocationId;
        if (history && id && id !== selectedId && !saved.Ok.some((record) => record.id === id))
          return false;
        list.records = saved.Ok;
        list.pin = undefined;
      }
      list.diagnostics = diagnostics;
      if (history) syncHistory({ keepLookup });
      return true;
    }

    while (current()) {
      const selectedId = state.selectedInvocationId;
      list.queued = false;
      list.loading = true;
      list.error = undefined;
      publish();
      const reply = await fetchList(selectedId);
      list.loading = false;
      if (!accept(reply, selectedId)) continue;
      publish();
      if (!list.queued) return;
    }
  }

  function loadInvocations() {
    void loadList("recent");
    if (state.page === "history") void loadList("history");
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
      target: targetReaders(),
      targetBusy: false,
      targetFlags: "",
      modules: createModules(path, transport, () => state.core?.bazel != null, publish),
      invocationTab: "All",
      targets: {
        workspace: path,
        page: "targets",
        selection: null,
        tab: "definition",
        showSource: false,
      },
      queryKind: "query",
      historyVisit: { workspace: path, page: "history", filter: DEFAULT_FILTER, invocation: null },
      breakdown: "result",
      analyticsFilter: DEFAULT_FILTER,
      recent: { records: [], diagnostics: [] },
      history: { records: [], diagnostics: [] },
    };
    state.navigation = push(EMPTY_NAVIGATION, menuDestination(state.workspace, state.page));
    state.selectedInvocationId = null;
    state.startFeedback = null;
    state.saved = null;
    publish();
    loadInvocations();
    refreshSnapshot();
    if (state.page === "workspace") loadWorkspaceInfo();
  }

  function filterForInvocation(
    filter: InvocationFilter,
    row: InvocationRow | undefined,
    launchedCommand?: BazelCommand,
  ): InvocationFilter {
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
      return filter;
    const fallback = launchedCommand ? DEFAULT_FILTER : { ...DEFAULT_FILTER, cmd: "*" };
    if (!row || matchesInvocationFilter(row, fallback)) return fallback;
    const day = localDay(row.record.startedAt);
    return { ...fallback, start: day, end: day };
  }

  function openInvocation(target: string | InvocationRow, launchedCommand?: BazelCommand) {
    const ws = state.workspace;
    if (disposed || !ws) return;
    const id = typeof target === "string" ? target : target.record.id;
    const rows = invocationRows(state);
    const row = typeof target === "string" ? rows.find((entry) => entry.record.id === id) : target;
    const filter = filterForInvocation(ws.historyVisit.filter, row, launchedCommand);
    const invocation = {
      id,
      workspace: row?.record.workspace ?? (launchedCommand ? ws.path : undefined),
    };
    const destination = { ...ws.historyVisit, filter, invocation };
    // Confirming the automatic selection records its identity in this visit.
    const current = ws.historyVisit.invocation ?? selectedRow(state, rows)?.record;
    if (
      state.page === "history" &&
      current?.id === id &&
      current.workspace === invocation.workspace
    ) {
      state.navigation = replace(state.navigation, destination);
      present(ws, destination, row);
    } else {
      visit(ws, destination, row);
    }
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
    const ws = state.workspace;
    if (page !== "history" && ws?.history.loading) {
      ws.history = { ...ws.history, loading: false, queued: false };
    }
    state.page = page;
    state.startFeedback = null;
  }

  function menuDestination(ws: Workspace, page: Page): Destination {
    const workspace = ws.path;
    switch (page) {
      case "workspace":
        return { workspace, page };
      case "targets":
        return ws.targets;
      case "modules":
        return { workspace, page, key: ws.modules.state.selectedKey };
      case "query":
        return { workspace, page, kind: ws.queryKind };
      case "history":
        return ws.historyVisit;
      case "analytics":
        return { workspace, page, filter: ws.analyticsFilter, breakdown: ws.breakdown };
    }
  }

  function showPage(page: Page) {
    const ws = state.workspace;
    if (disposed) return;
    if (!ws || state.page === page) {
      setPage(page);
      publish();
      return;
    }
    visit(ws, menuDestination(ws, page));
  }

  function visit(ws: Workspace, destination: Destination, pin?: InvocationRow) {
    state.navigation = push(state.navigation, destination);
    present(ws, destination, pin);
  }

  function present(ws: Workspace, destination: Destination, pin?: InvocationRow) {
    const previous = state.page;
    setPage(destination.page);
    switch (destination.page) {
      case "workspace":
        maybeLoadWorkspaceInfo();
        break;
      case "targets":
        if (ws.targets !== destination || ws.target.detail.state.phase === "failed")
          ws.target = targetReaders();
        ws.targets = destination;
        publish();
        loadTarget();
        return;
      case "modules":
        ws.modules.select(
          ws.modules.state.snapshot?.modules.some((node) => node.key === destination.key)
            ? destination.key
            : null,
        );
        break;
      case "query":
        ws.queryKind = destination.kind;
        break;
      case "analytics":
        ws.analyticsFilter = destination.filter;
        ws.breakdown = destination.breakdown;
        break;
      case "history":
        presentHistory(ws, destination, previous, pin);
        break;
    }
    publish();
  }

  function presentHistory(
    ws: Workspace,
    destination: HistoryDestination,
    previous: Page,
    pin?: InvocationRow,
  ) {
    const id = destination.invocation?.id ?? null;
    const sameList = previous === "history" && ws.historyVisit.filter === destination.filter;
    if (
      ws.historyVisit.invocation?.workspace !== destination.invocation?.workspace &&
      ws.historyVisit.invocation
    )
      state.saved = null;
    ws.historyVisit = destination;
    setHistorySelection(ws, id);
    if (!sameList || (id && !selectedRow(state, invocationRows(state)))) {
      reloadHistory(
        ws,
        true,
        pin ?? (ws.history.pin?.record.id === id ? ws.history.pin : undefined),
      );
    }
    syncHistory({ retryFailed: true });
  }

  function selectModule(key: string | null) {
    const ws = state.workspace;
    const current = currentDestination(state.navigation);
    if (disposed || !ws || current?.page !== "modules" || current.key === key) return;
    visit(ws, { workspace: ws.path, page: "modules", key });
  }

  /** Replaces the phase reader; loadTarget reloads only the active one. */
  function reloadTargetPhase(ws: Workspace) {
    // An in-flight detail read will start the phase with the latest tab and flags.
    if (ws.target.detail.state.phase !== "loading") ws.target = { ...ws.target, phase: reader() };
    publish();
    loadTarget();
  }

  /** Switches the inspector tab; phase readers restart, detail is kept. */
  function setTargetTab(tab: TargetTab) {
    if (disposed) return;
    const ws = state.workspace;
    if (!ws || state.page !== "targets" || ws.targets.tab === tab) return;
    state.startFeedback = null;
    ws.targets = { ...ws.targets, tab };
    state.navigation = replace(state.navigation, ws.targets);
    reloadTargetPhase(ws);
  }

  function setShowSource(showSource: boolean) {
    const ws = state.workspace;
    if (
      disposed ||
      state.page !== "targets" ||
      ws?.targets.selection?.kind !== "target" ||
      ws.targets.showSource === showSource
    )
      return;
    state.startFeedback = null;
    ws.targets = { ...ws.targets, showSource };
    state.navigation = replace(state.navigation, ws.targets);
    publish();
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

  function navigate(direction: "back" | "forward") {
    const ws = state.workspace;
    if (disposed || !ws) return;
    const next = move(state.navigation, direction);
    const destination = currentDestination(next);
    if (next === state.navigation || !destination) return;
    state.navigation = next;
    present(ws, destination);
  }

  function select(selection: ExplorerSelection) {
    const ws = state.workspace;
    if (disposed || !ws) return;
    const repeat = ws.targets.selection && sameSelection(ws.targets.selection, selection);
    if (repeat && state.page === "targets") {
      // A fresh selection reopens collapsed ancestors in the tree.
      ws.targets = { ...ws.targets, selection };
      state.navigation = replace(state.navigation, ws.targets);
      present(ws, ws.targets);
      return;
    }
    visit(ws, repeat ? ws.targets : { ...ws.targets, selection, showSource: false });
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
    syncHistory();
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
          loadInvocations();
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
    selectModule,
    explainModule: (): Promise<void> | undefined => state.workspace?.modules.explain(),
    searchInvocationIds: (workspace, query) =>
      transport.invoke<InvocationRecord[]>(COMMANDS.searchInvocationIds, { workspace, query }),
    selectInvocation: openInvocation,
    setInvocationFilter,
    setAnalyticsFilter,
    setQueryKind,
    setBreakdown,
    openHistoryDay,
    setInvocationTab,
    setCompareTarget,
    showPage,
    loadDetail: readSavedDetail,
    loadInvocations,
    select,
    navigate,
    setTargetTab,
    setShowSource,
    applyTargetFlags,
  };
}
