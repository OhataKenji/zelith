import { COMMANDS } from "./commands.ts";
import {
  current as currentDestination,
  createNavigation,
  DEFAULT_DETAIL,
  move,
  openHistoryDetail,
  push,
  replace,
  sameSelection,
  type Breakdown,
  type CliDestination,
  type Destination,
  type Navigation,
} from "./navigation.ts";
import {
  DEFAULT_FILTER,
  localDay,
  analyticsQuery,
  matchesInvocationFilter,
  matchesRoot,
  type InvocationFilter,
  type InvocationRow,
  type InvocationTab,
} from "./invocation.ts";
import type { PackageContents } from "./model.ts";
import { createModules, type ModuleDetail, type Modules } from "./modules.ts";
import type { QueryKind, QueryOutput } from "./query.ts";
import type { Page } from "./pages.ts";
import { isExternalTarget, targetError } from "./target.ts";
import { startSpan, type Span, type SpanContext } from "./tracing.ts";
import type {
  AppState,
  BazelCommand,
  ExplorerSelection,
  InvocationDetail,
  InvocationHistory,
  InvocationRecord,
  OpenWorkspaceResult,
  ZelithOwnedInvocation,
  ProcessDiagnostic,
  PackageTarget,
  TargetDetail,
  TargetIndex,
  TargetLoad,
  TargetTabData,
  TargetScope,
  TargetTab,
  TestKey,
  WorkspaceInfo,
  WorkspaceState,
} from "./types.ts";

/** IPC boundary used by a session to call the core and subscribe to events. */
export interface Transport {
  invoke<T>(
    command: string,
    args?: Record<string, unknown>,
    parent?: SpanContext | null,
  ): Promise<T>;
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
  /** Static detail: fetched once per selection, independent of tab/options. */
  detail: Reader<TargetDetail>;
  packageTargets: Reader<PackageTarget[]>;
  build: Reader<string>;
  /** The Configured or Actions result; replaced whenever its
   * tab (re)activates or the applied options change. */
  tabData: Reader<TargetTabData>;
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
  /** A saved destination needs discovery only after the user opens Targets or refreshes. */
  deferDiscovery: boolean;
  target: TargetReaders;
  targetBusy: boolean;
  modules: Modules;
  /** A new panel on travel, even when Back restores the same pair. */
  compareOwner: symbol;
  nav: Navigation;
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

interface SessionState {
  core: AppState | null;
  workspace: Workspace | null;
  pendingPage: Page;
  readonly page: Page;
  readonly selectedInvocationId: string | null;
  /** The pending start that may still open its Console in the current view. */
  startFeedback: object | null;
  error: string | null;
  cliVisit: number;
  /** Saved detail for the selected history invocation; its identity is the
   * race token that orphans in-flight reads on scope changes. */
  saved: SavedReader | null;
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
    packageTargets: reader(),
    build: reader(),
    tabData: reader(),
  };
}

function initialState(page: Page = "workspace"): SessionState {
  return {
    core: null,
    workspace: null,
    pendingPage: page,
    get page() {
      return this.workspace?.nav.page ?? this.pendingPage;
    },
    get selectedInvocationId() {
      return this.workspace?.nav.pages.history.invocation?.id ?? null;
    },
    startFeedback: null,
    error: null,
    cliVisit: 0,
    saved: null,
  };
}

function wsEntry(core: AppState | null, path: string | null): WorkspaceState | null {
  if (!core || path === null) return null;
  return core.workspaces.find((entry) => entry.workspace === path) ?? null;
}

function matchesOwner(
  record: InvocationRecord,
  zelithOwnedInvocation: ZelithOwnedInvocation,
): boolean {
  return (
    record.id === zelithOwnedInvocation.id && record.workspace === zelithOwnedInvocation.workspace
  );
}

function selectedRow(state: SessionState, rows: InvocationRow[]): InvocationRow | undefined {
  const owner = state.workspace?.nav.pages.history.invocation?.workspace;
  return rows.find(
    ({ record }) =>
      record.id === state.selectedInvocationId &&
      (owner === undefined || record.workspace === owner),
  );
}

function visibleZelithOwnedInvocation(
  state: SessionState,
  id: string,
): ZelithOwnedInvocation | undefined {
  const rows = invocationRows(state);
  if (selectedInvocationId(state) === id) return selectedRow(state, rows)?.zelithOwnedInvocation;
  return rows.find((row) => row.record.id === id)?.zelithOwnedInvocation;
}

function selectedInvocationId(state: SessionState): string | null {
  return state.page === "history" ? state.selectedInvocationId : null;
}

function savedRecord(row?: InvocationRow): InvocationRecord | undefined {
  return row && !row.diagnostic && row.record !== row.zelithOwnedInvocation
    ? row.record
    : undefined;
}

function showsSavedDetail(row?: InvocationRow): boolean {
  return !!savedRecord(row) && !row?.zelithOwnedInvocation?.console;
}

function sameScope(left: WorkspaceState, right: WorkspaceState): boolean {
  return JSON.stringify(left.scope.include) === JSON.stringify(right.scope.include);
}

/** Match live invocations before BEP registration. Recent stays repository-scoped. */
function pinnedInvocations(
  state: SessionState,
  records: InvocationRecord[],
  diagnostics: ProcessDiagnostic[],
  scope: InvocationFilter["workspace"],
): ZelithOwnedInvocation[] {
  const core = state.core;
  const ws = state.workspace;
  if (!core?.invocations.length || !ws) return [];
  const path = ws.path;
  const group = wsEntry(core, path)?.repositoryGroup;
  function includes(owner: string) {
    if (scope) return scope.id === "*" || owner === scope.path;
    return (
      owner === path || (group !== undefined && wsEntry(core, owner)?.repositoryGroup === group)
    );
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
      (entry) => includes(entry.workspace) && (entry.workspace === path || !localIds.has(entry.id)),
    )
    .sort((a, b) => b.startedAt - a.startedAt);
}

/** Saved records join the projection in history order: they replace a
 * pinned row and attach a live invocation only when both the invocation ID
 * and workspace match. */
function addSavedRows(
  state: SessionState,
  records: InvocationRecord[],
  rows: Map<string, InvocationRow>,
) {
  const zelithOwnedInvocations = state.core?.invocations ?? [];
  for (const record of records) {
    const pinned = rows.get(record.id)?.zelithOwnedInvocation;
    if (pinned && !matchesOwner(record, pinned)) continue;
    rows.set(record.id, {
      record,
      zelithOwnedInvocation:
        pinned ?? zelithOwnedInvocations.find((entry) => matchesOwner(record, entry)),
    });
  }
}

// Before a saved record exists, the launch workspace supplies the root.
function withWorkspaceRoot<T extends ZelithOwnedInvocation | ProcessDiagnostic>(
  core: AppState | null,
  entry: T,
) {
  const rootRelpath = wsEntry(core, entry.workspace)?.rootRelpath;
  return rootRelpath == null ? entry : { ...entry, rootRelpath };
}

/** This workspace's diagnostics fill ids no same-owner row claims; a
 * foreign same-id record yields to the local diagnostic. */
function addDiagnosticRows(
  ws: Workspace,
  core: AppState | null,
  diagnostics: ProcessDiagnostic[],
  rows: Map<string, InvocationRow>,
) {
  for (const diagnostic of diagnostics) {
    if (diagnostic.workspace !== ws.path) continue;
    if (rows.get(diagnostic.id)?.record.workspace === ws.path) continue;
    rows.set(diagnostic.id, { record: withWorkspaceRoot(core, diagnostic), diagnostic });
  }
}

/** The single row projection shared by the view, selection, and
 * saved-reader eligibility. Pinned live invocations keep the head — their
 * local start time can differ from the timestamp a record later reports —
 * and the rest sort newest first with undated rows last. A saved record
 * replaces its pinned row only when both ID and workspace match; a diagnostic
 * yields to any same-owner row — live or saved — and takes the place of a
 * foreign same-id record, which is a different invocation that stays in saved
 * history only. */
function invocationRows(
  state: SessionState,
  source: "history" | "recent" = state.page === "history" ? "history" : "recent",
): InvocationRow[] {
  const ws = state.workspace;
  if (!ws) return [];
  const { records, diagnostics, pin } = ws[source];
  const scope = source === "history" ? ws.nav.pages.history.filter.workspace : null;
  // Overlay one explicit selection until its list arrives. Live state comes from core.
  const record = savedRecord(pin);
  const savedRows = record ? [...records, record] : records;
  const visibleDiagnostics = pin?.diagnostic ? [pin.diagnostic, ...diagnostics] : diagnostics;
  const local = scope?.path && scope.path !== ws.path ? [] : visibleDiagnostics;
  const rows = new Map<string, InvocationRow>();
  for (const owner of pinnedInvocations(state, savedRows, local, scope)) {
    const zelithOwnedInvocation = withWorkspaceRoot(state.core, owner);
    rows.set(zelithOwnedInvocation.id, { record: zelithOwnedInvocation, zelithOwnedInvocation });
  }
  const pinnedCount = rows.size;
  addSavedRows(state, savedRows, rows);
  addDiagnosticRows(ws, state.core, local, rows);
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
  const ws = state.workspace;
  const modules = ws?.modules.state;
  return ws?.nav.page === "modules" && modules?.snapshot && !modules.selected
    ? ws.nav.pages.modules.key
    : null;
}

function sessionView(state: SessionState) {
  const core = state.core;
  const ws = state.workspace;
  const rows = invocationRows(state);
  const selected = selectedRow(state, rows);
  const target = ws?.target ?? null;
  const pages = ws?.nav.pages;
  const destination = pages?.targets;
  const saved = showsSavedDetail(selected) ? state.saved?.state : undefined;
  return {
    page: state.page,
    selectedInvocationId: state.selectedInvocationId,
    invocation: state.page === "history" ? (selected ?? null) : null,
    core,
    workspacePath: ws?.path ?? null,
    cliVisit: state.cliVisit,
    state: wsEntry(core, ws?.path ?? null),
    workspaceInfo: ws?.info.state.value ?? null,
    workspaceInfoLoading: ws?.info.state.phase === "loading",
    workspaceInfoError: readError(ws?.info.state),
    invocationRows: rows,
    invocationFilter: pages?.history.filter ?? DEFAULT_FILTER,
    queryKind: pages?.query.kind ?? "query",
    breakdown: pages?.analytics.breakdown ?? "result",
    analyticsFilter: pages?.analytics.filter ?? DEFAULT_FILTER,
    snapshot: ws?.snapshot ?? null,
    snapshotLoading: ws !== null && ws.refresh !== null,
    snapshotError: ws?.snapshotError ?? null,
    selection: destination?.selection ?? null,
    canGoBack: !!ws?.nav.back.length,
    canGoForward: !!ws?.nav.forward.length,
    packageTargets: target?.packageTargets.state.value ?? null,
    packageError: readError(target?.packageTargets.state),
    targetDetail: target?.detail.state.value ?? null,
    targetDetailError: readError(target?.detail.state),
    targetTab: destination?.tab ?? "definition",
    targetBuild: destination?.showBuild && target ? target.build.state : null,
    targetFlags: destination?.flags ?? "",
    targetTabData: target?.tabData.state.value ?? null,
    targetTabError: readError(target?.tabData.state),
    modules: ws?.modules.state ?? null,
    missingModule: missingModule(state),
    invocationTab: pages?.history.tab ?? "All",
    testLog: pages?.history.testLog ?? null,
    compareTargetId: pages?.history.compareTargetId ?? null,
    compareOwner: ws?.compareOwner,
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

/** Whether Zelith can start an invocation: connected, scoped workspace, Bazel and BES up. */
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
  init: (startupSpan?: Span | null) => Promise<void>;
  dispose: () => void;
  start: (cmd: BazelCommand, pattern: string, argumentsText?: string) => void;
  stop: (id: string) => void;
  openWorkspace: (path: string, scope: TargetScope) => Promise<boolean>;
  openCliDestination: (destination: CliDestination) => void;
  loadWorkspaceInfo: () => void;
  refresh: () => void;
  loadModules: () => Promise<void> | undefined;
  selectModule: (key: string | null) => void;
  readModuleDetail: (kind: ModuleDetail) => Promise<void> | undefined;
  paletteInvocations: (workspace: string, query: string | null) => Promise<InvocationRecord[]>;
  selectInvocation: (id: string) => void;
  openPaletteInvocation: (row: InvocationRow) => void;
  setInvocationFilter: (filter: InvocationFilter) => void;
  setQueryKind: (kind: QueryKind) => void;
  setBreakdown: (breakdown: Breakdown) => void;
  setAnalyticsFilter: (filter: InvocationFilter) => void;
  openHistoryDay: (day: string) => void;
  setTestLog: (test: TestKey | null) => void;
  setInvocationTab: (tab: InvocationTab) => void;
  setCompareTarget: (owner: symbol | undefined, targetId: string) => void;
  showPage: (page: Page) => void;
  loadDetail: () => void;
  loadInvocations: () => void;
  select: (selection: ExplorerSelection) => void;
  navigate: (direction: "back" | "forward") => void;
  setTargetTab: (tab: TargetTab) => void;
  setShowBuild: (showBuild: boolean) => void;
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
    const tabData = state.workspace?.target.tabData.state.value;
    const id = tabData && "actions" in tabData ? tabData.actions.id : undefined;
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

  async function readTabData(
    ws: Workspace,
    slot: Reader<TargetTabData>,
    args: { workspace: string; label: string },
    current: () => boolean,
  ) {
    if (slot.state.phase !== "empty") return;
    const { tab, flags, selection } = ws.nav.pages.targets;
    await read(
      slot,
      () =>
        transport.invoke<TargetTabData>(COMMANDS.readTarget, {
          ...args,
          tab,
          flags,
          context: selection?.kind === "target" ? selection.context : undefined,
        }),
      () => current() && state.page === "targets",
      (data) => {
        if ("actions" in data) release(data.actions.id);
      },
    );
  }

  function canInspect(snapshot: TargetIndex, selection: ExplorerSelection): boolean {
    if (selection.kind === "package")
      return snapshot.targets.some((item) => item.pkg === selection.path);
    return (
      selection.fromPackage ||
      isExternalTarget(selection.label) ||
      snapshot.targets.some((item) => item.label === selection.label)
    );
  }

  /**
   * Start reads only while Targets is visible. A detail read already
   * in flight still belongs to the selection when the user leaves.
   */
  function loadTarget() {
    const ws = state.workspace;
    const target = ws?.target;
    const selection = ws?.nav.pages.targets.selection;
    if (
      !ws ||
      !target ||
      state.page !== "targets" ||
      ws.targetBusy ||
      ws.refresh !== null ||
      !state.core?.bazel ||
      !selection ||
      !wsEntry(state.core, ws.path) ||
      !ws.snapshot ||
      !canInspect(ws.snapshot, selection)
    )
      return;
    if (selection.kind === "package" && target.packageTargets.state.value !== null) return;
    const current = () =>
      !disposed && state.workspace === ws && ws.target === target && ws.refresh === null;
    ws.targetBusy = true;
    void readSelection(ws, target, selection, current);
  }

  async function readSelection(
    ws: Workspace,
    target: TargetReaders,
    selection: ExplorerSelection,
    current: () => boolean,
  ) {
    try {
      if (selection.kind === "package") {
        const args = { workspace: ws.path, path: selection.path };
        await read(
          target.packageTargets,
          () => transport.invoke<PackageTarget[]>(COMMANDS.getPackageTargets, args),
          current,
        );
        return;
      }
      const args = { workspace: ws.path, label: selection.label };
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
      const { tab, showBuild } = ws.nav.pages.targets;
      if (state.page !== "targets" || tab === "ruleClass") return;
      if (tab !== "definition") await readTabData(ws, target.tabData, args, current);
      else if (showBuild) await readBuild(ws, target.build, args.label);
    } finally {
      ws.targetBusy = false;
      if (!disposed && state.workspace === ws && ws.target !== target) loadTarget();
    }
  }

  // The BUILD result belongs to the selection, even across tab and option changes.
  async function readBuild(ws: Workspace, slot: Reader<string>, label: string) {
    if (slot.state.phase !== "empty") return;
    await read(
      slot,
      async () => {
        const request = {
          workspace: ws.path,
          kind: "query",
          expr: JSON.stringify(label),
          output: "build",
        };
        const result = await transport.invoke<QueryOutput>(COMMANDS.runQuery, { request });
        if (result.exitCode !== 0 || !result.stdout.trim()) {
          throw new Error(result.stderrTail.trim() || "Bazel returned no BUILD output.");
        }
        if (result.stdoutTruncated) throw new Error("BUILD output exceeds the display limit.");
        return result.stdout;
      },
      () => state.workspace === ws && ws.target.build === slot,
    );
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
    ws.deferDiscovery = false;
    const entry = wsEntry(state.core, ws.path);
    if (!entry || !discoveryReady(state.core)) return;
    void fetchSnapshot(ws, entry.scope);
  }

  async function fetchSnapshot(ws: Workspace, scope: TargetScope) {
    const span = startSpan("ui.refresh");
    const token = {};
    ws.refresh = token;
    ws.snapshotError = null;
    // The old target context is dropped up front; the snapshot decides what
    // selection survives once it lands.
    ws.target = targetReaders();
    publish();
    const current = () => !disposed && state.workspace === ws && ws.refresh === token;
    let failed = false;
    try {
      const load = await transport.invoke<TargetLoad>(
        COMMANDS.refresh,
        {
          workspace: ws.path,
          scope,
        },
        span,
      );
      if (!current()) {
        span?.end();
        return;
      }
      ws.refresh = null;
      if (load.snapshot !== null) acceptSnapshot(ws, load.snapshot);
      ws.snapshotError = load.error?.summary ?? null;
      failed = load.error !== null;
    } catch (error) {
      span?.end(true);
      if (!current()) return;
      ws.refresh = null;
      ws.snapshotError = `Could not load the workspace snapshot: ${String(error)}`;
    }
    publish();
    span?.end(failed);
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

  // A run can leave the filtered list while its detail is still open.
  function syncHistory({ retryFailed = false } = {}) {
    if (state.page !== "history" || !state.selectedInvocationId) return;
    const selected = selectedRow(state, invocationRows(state));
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
    if (disposed || !ws || state.page !== "query" || kind === ws.nav.pages.query.kind) return;
    ws.nav = replace(ws.nav, { ...ws.nav.pages.query, kind });
    state.startFeedback = null;
    publish();
  }

  function setAnalyticsFilter(
    filter: InvocationFilter,
    breakdown = state.workspace?.nav.pages.analytics.breakdown,
  ) {
    const ws = state.workspace;
    if (disposed || !ws || !breakdown) return;
    ws.nav = replace(ws.nav, { ...ws.nav.pages.analytics, filter, breakdown });
    if (state.page === "analytics") state.startFeedback = null;
    publish();
  }

  function setBreakdown(breakdown: Breakdown) {
    const ws = state.workspace;
    if (ws) setAnalyticsFilter(ws.nav.pages.analytics.filter, breakdown);
  }

  function openHistoryDay(day: string) {
    const ws = state.workspace;
    if (disposed || !ws) return;
    const { analytics, history } = ws.nav.pages;
    const filter = { ...analytics.filter, start: day, end: day, status: "all" } as const;
    visit(ws, { ...history, filter, ...DEFAULT_DETAIL });
  }

  function setInvocationFilter(filter: InvocationFilter) {
    const ws = state.workspace;
    if (disposed || !ws) return;
    const history = ws.nav.pages.history;
    const selected = history.invocation && selectedRow(state, invocationRows(state, "history"));
    const sameWorkspace = history.filter.workspace?.id === filter.workspace?.id;
    const keep = sameWorkspace && selected && matchesInvocationFilter(selected, filter);
    if (!keep) state.saved = null;
    ws.nav = replace(
      ws.nav,
      keep ? { ...history, filter } : { ...history, filter, ...DEFAULT_DETAIL },
    );
    if (state.page === "history") state.startFeedback = null;
    reloadHistory(ws, sameWorkspace, keep ? ws.history.pin : undefined);
  }

  function reloadHistory(ws: Workspace, sameWorkspace: boolean, pin?: InvocationRow) {
    ws.history = {
      records: sameWorkspace ? ws.history.records : [],
      diagnostics: ws.history.diagnostics,
      pin,
    };
    if (state.page === "history") void loadList("history");
    else publish();
  }

  // Each list publishes complete replies and coalesces notifications into one follow-up.
  async function loadList(source: "history" | "recent") {
    const ws = state.workspace;
    if (disposed || !ws) return;
    const list = ws[source];
    if (list.loading) {
      list.queued = true;
      return;
    }
    const history = source === "history";
    const current = () => !disposed && state.workspace?.[source] === list;
    const { path } = ws;
    const { filter } = ws.nav.pages.history;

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
      if (history) syncHistory();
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
    if (wsEntry(state.core, state.workspace?.path ?? null)) void loadList("recent");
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

  function visitWorkspace(path: string) {
    const ws = state.workspace;
    if (ws?.path === path) {
      if (ws.deferDiscovery) {
        loadInvocations();
        refreshSnapshot();
      }
      return;
    }
    const initial = createNavigation(path, state.page);
    selectWorkspace(ws ? push(ws.nav, currentDestination(initial)) : initial);
  }

  function selectWorkspace(nav: Navigation, deferDiscovery = false) {
    const path = currentDestination(nav).workspace;
    state.workspace?.modules.dispose();

    state.workspace = {
      path,
      info: reader(),
      snapshot: null,
      snapshotError: null,
      refresh: null,
      deferDiscovery,
      target: targetReaders(),
      targetBusy: false,
      modules: createModules(path, transport, () => state.core?.bazel != null, publish),
      compareOwner: Symbol(),
      nav,
      recent: { records: [], diagnostics: [] },
      history: { records: [], diagnostics: [] },
    };
    state.startFeedback = null;
    state.saved = null;
    publish();
    if (deferDiscovery) {
      if (state.page === "history") void loadList("history");
    } else {
      loadInvocations();
      refreshSnapshot();
      if (state.page === "workspace") loadWorkspaceInfo();
    }
  }

  function openCliDestination(destination: CliDestination) {
    if (disposed) return;
    const ws = state.workspace;
    workspaceRequest = null;
    state.error = null;
    state.cliVisit += 1;
    const nav = ws
      ? push(ws.nav, destination)
      : replace(createNavigation(destination.workspace, destination.page), destination);
    if (ws?.path === destination.workspace) {
      ws.compareOwner = Symbol();
      present(ws, nav);
    } else {
      selectWorkspace(nav, true);
    }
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
      matchesRoot(
        filter.rootRelpath,
        wsEntry(state.core, state.workspace?.path ?? null)?.rootRelpath,
      ) &&
      (!filter.workspace?.path || filter.workspace.path === state.workspace?.path) &&
      !filter.commandArguments &&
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

  function openInvocation(
    target: string | InvocationRow,
    preserveTab: boolean,
    launchedCommand?: BazelCommand,
  ) {
    const ws = state.workspace;
    if (disposed || !ws) return;
    const id = typeof target === "string" ? target : target.record.id;
    const rows = invocationRows(state);
    const row = typeof target === "string" ? rows.find((entry) => entry.record.id === id) : target;
    const filter = filterForInvocation(ws.nav.pages.history.filter, row, launchedCommand);
    // The process may have exited before the launch reply reached us.
    if (launchedCommand && filter.status === "running" && !row?.zelithOwnedInvocation)
      return showPage("history");
    const invocation = {
      id,
      workspace: row?.record.workspace ?? (launchedCommand ? ws.path : undefined),
    };
    present(ws, openHistoryDetail(ws.nav, filter, invocation, preserveTab), row);
  }

  function maybeLoadWorkspaceInfo() {
    const ws = state.workspace;
    if (ws?.info.state.phase === "empty") loadWorkspaceInfo();
  }

  function updateDetail(change: { tab: InvocationTab } | { testLog: TestKey | null }) {
    const ws = state.workspace;
    if (disposed || !ws || state.page !== "history") return;
    const history = ws.nav.pages.history;
    const id = state.selectedInvocationId;
    if (!id) return;
    if ("tab" in change) {
      if (history.tab === change.tab) return;
      ws.compareOwner = Symbol();
    } else if (history.tab !== "All" && history.tab !== "Targets") return;
    const workspace =
      selectedRow(state, invocationRows(state))?.record.workspace ?? history.invocation?.workspace;
    ws.nav = replace(ws.nav, { ...history, invocation: { id, workspace }, ...change });
    state.startFeedback = null;
    publish();
  }

  function setCompareTarget(owner: symbol | undefined, targetId: string) {
    const ws = state.workspace;
    if (disposed || !ws || state.page !== "history" || owner !== ws.compareOwner || !targetId)
      return;
    const history = ws.nav.pages.history;
    if (history.tab !== "Compare" || history.compareTargetId === targetId) return;
    const destination = { ...history, compareTargetId: targetId };
    if (history.compareTargetId === null) {
      ws.nav = replace(ws.nav, destination);
      publish();
    } else {
      visit(ws, destination);
    }
  }

  function showPage(page: Page) {
    const ws = state.workspace;
    if (disposed) return;
    if (page === "history" && ws?.nav.pages.history.invocation) {
      return visit(ws, { ...ws.nav.pages.history, ...DEFAULT_DETAIL });
    }
    if (!ws || state.page === page) {
      if (!ws) state.pendingPage = page;
      state.startFeedback = null;
      publish();
      return;
    }
    // Keep a pending key until a graph confirms whether the module exists.
    const destination = ws.nav.pages[page];
    visit(
      ws,
      destination.page === "modules" && ws.modules.state.snapshot
        ? { ...destination, key: ws.modules.state.selected?.key ?? null }
        : destination,
    );
  }

  function visit(ws: Workspace, destination: Destination, pin?: InvocationRow) {
    if (!canVisit(destination)) return;
    present(ws, push(ws.nav, destination), pin);
  }

  function present(ws: Workspace, next: Navigation, pin?: InvocationRow) {
    const previous = ws.nav;
    const destination = currentDestination(next);
    ws.nav = next;
    state.startFeedback = null;
    if (destination.page !== "history") ws.compareOwner = Symbol();
    if (destination.page !== "history" && ws.history.loading) {
      ws.history = { ...ws.history, loading: false, queued: false };
    }
    // A save notification may have been lost since the last visit.
    if (destination.page === "history" && previous.page !== "history" && state.saved)
      state.saved.dirty = true;
    switch (destination.page) {
      case "workspace":
        maybeLoadWorkspaceInfo();
        break;
      case "targets":
        presentTargets(ws, previous);
        return;
      case "modules":
        ws.modules.select(destination.key);
        break;
      case "history":
        presentHistory(ws, previous, pin);
        break;
    }
    publish();
  }

  function presentTargets(ws: Workspace, previous: Navigation) {
    if (
      previous.pages.targets !== ws.nav.pages.targets ||
      ws.target.detail.state.phase === "failed"
    )
      ws.target = targetReaders();
    if (ws.deferDiscovery) refreshSnapshot();
    publish();
    loadTarget();
  }

  function presentHistory(ws: Workspace, previous: Navigation, pin?: InvocationRow) {
    const { invocation, filter } = ws.nav.pages.history;
    const before = previous.pages.history;
    const id = invocation?.id ?? null;
    const sameList = previous.page === "history" && before.filter === filter;
    const sameWorkspace = before.filter.workspace?.id === filter.workspace?.id;
    if (
      !sameWorkspace ||
      before.invocation?.id !== invocation?.id ||
      before.invocation?.workspace !== invocation?.workspace
    ) {
      state.saved = null;
      ws.compareOwner = Symbol();
    }
    if (!sameList || (id && !selectedRow(state, invocationRows(state)))) {
      const pinned = sameWorkspace && ws.history.pin?.record.id === id ? ws.history.pin : undefined;
      reloadHistory(ws, sameWorkspace, pin ?? pinned);
    }
    syncHistory({ retryFailed: true });
  }

  function loadModules() {
    const ws = state.workspace;
    return ws?.modules.load(() => ws.nav.pages.modules.key);
  }

  function selectModule(key: string | null) {
    const ws = state.workspace;
    if (disposed || !ws || ws.nav.page !== "modules" || ws.nav.pages.modules.key === key) return;
    visit(ws, { ...ws.nav.pages.modules, key });
  }

  /** Replaces the tab reader; loadTarget reloads only the active one. */
  function reloadTargetTab(ws: Workspace) {
    // An in-flight detail read will load the latest tab using the current options.
    if (ws.target.detail.state.phase !== "loading") ws.target = { ...ws.target, tabData: reader() };
    publish();
    loadTarget();
  }

  /** Switches the inspector tab; tab readers restart, detail is kept. */
  function setTargetTab(tab: TargetTab) {
    if (disposed) return;
    const ws = state.workspace;
    if (!ws || state.page !== "targets" || ws.nav.pages.targets.tab === tab) return;
    state.startFeedback = null;
    ws.nav = replace(ws.nav, { ...ws.nav.pages.targets, tab });
    reloadTargetTab(ws);
  }

  function setShowBuild(showBuild: boolean) {
    const ws = state.workspace;
    if (
      disposed ||
      state.page !== "targets" ||
      ws?.nav.pages.targets.selection?.kind !== "target" ||
      ws.nav.pages.targets.showBuild === showBuild
    )
      return;
    state.startFeedback = null;
    ws.nav = replace(ws.nav, { ...ws.nav.pages.targets, showBuild });
    if (showBuild && ws.target.build.state.phase === "failed") ws.target.build = reader();
    publish();
    if (showBuild) loadTarget();
  }

  /** Applies build options. Configured or Actions reloads even for
   * unchanged options. Static detail stays available. Malformed or
   * reserved options are rejected by the backend before any Bazel process
   * spawns and surface as the tab error. */
  function applyTargetFlags(flags: string) {
    const ws = state.workspace;
    if (disposed || !ws) return;
    const destination = ws.nav.pages.targets;
    const { selection } = destination;
    // A checksum names one set of options and cannot follow edits to it.
    const unpin = flags !== destination.flags && selection?.kind === "target" && selection.context;
    ws.nav = replace(ws.nav, {
      ...destination,
      flags,
      selection: unpin ? { kind: "target", label: selection.label } : selection,
    });
    reloadTargetTab(ws);
  }

  function navigate(direction: "back" | "forward") {
    const ws = state.workspace;
    if (disposed || !ws) return;
    const next = move(ws.nav, direction);
    if (next === ws.nav) return;
    const destination = currentDestination(next);
    if (!canVisit(destination)) {
      state.error = `Workspace Not Found — ${destination.workspace}`;
      publish();
      return;
    }
    workspaceRequest = null;
    state.error = null;
    ws.compareOwner = Symbol();
    if (destination.workspace === ws.path) present(ws, next);
    else selectWorkspace(next, !wsEntry(state.core, destination.workspace));
  }

  function canVisit(destination: Destination): boolean {
    return (
      destination.page === "history" ||
      destination.page === "analytics" ||
      wsEntry(state.core, destination.workspace) !== null
    );
  }

  function select(selection: ExplorerSelection) {
    const ws = state.workspace;
    if (disposed || !ws) return;
    const { targets } = ws.nav.pages;
    const repeat = targets.selection && sameSelection(targets.selection, selection);
    if (repeat && state.page === "targets") {
      // A fresh selection reopens collapsed ancestors in the tree.
      ws.nav = replace(ws.nav, { ...targets, selection });
      present(ws, ws.nav);
      return;
    }
    const tab = selection.kind === "target" && selection.context ? "configured" : "definition";
    visit(ws, repeat ? targets : { ...targets, selection, tab, showBuild: false });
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
    if (restore !== null) visitWorkspace(restore);
    // A workspace selected above already reset its readers; only an unchanged
    // selection needs its target context reconciled against the new snapshot.
    if (
      state.workspace !== null &&
      state.workspace === wsBefore &&
      !state.workspace.deferDiscovery
    ) {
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
      if (state.startFeedback === token) openInvocation(result.id, false, cmd);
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
    const zelithOwnedInvocation = visibleZelithOwnedInvocation(state, id);
    if (!zelithOwnedInvocation?.stoppable || zelithOwnedInvocation.stopping) return;
    try {
      await transport.invoke<void>(COMMANDS.stopInvocation, {
        workspace: zelithOwnedInvocation.workspace,
        id: zelithOwnedInvocation.id,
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
      visitWorkspace(result.workspace);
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

  async function initialize(startupSpan?: Span | null) {
    const subscribed = initialization.unlistens.length > 0 || (await subscribe());
    if (!subscribed || disposed) return;
    initialization.phase = "fetchingSnapshot";
    try {
      const snapshot = await transport.invoke<AppState>(COMMANDS.getState, undefined, startupSpan);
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

  function init(startupSpan?: Span | null): Promise<void> {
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
    start(
      initialize(startupSpan).then(
        () => startupSpan?.end(initialization.phase === "failed"),
        (error: unknown) => {
          startupSpan?.end(true);
          throw error;
        },
      ),
    );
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
    openCliDestination,
    loadWorkspaceInfo,
    refresh: refreshSnapshot,
    loadModules,
    selectModule,
    readModuleDetail: (kind) => state.workspace?.modules.readDetail(kind),
    paletteInvocations: (workspace, query) =>
      transport.invoke<InvocationRecord[]>(COMMANDS.paletteInvocations, { workspace, query }),
    selectInvocation: (id) => openInvocation(id, true),
    openPaletteInvocation: (row) => openInvocation(row, false),
    setInvocationFilter,
    setAnalyticsFilter,
    setQueryKind,
    setBreakdown,
    openHistoryDay,
    setInvocationTab: (tab) => updateDetail({ tab }),
    setTestLog: (testLog) => updateDetail({ testLog }),
    setCompareTarget,
    showPage,
    loadDetail: readSavedDetail,
    loadInvocations,
    select,
    navigate,
    setTargetTab,
    setShowBuild,
    applyTargetFlags,
  };
}
