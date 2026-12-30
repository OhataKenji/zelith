import { ALL_WORKSPACES, DEFAULT_FILTER, filterInvocations } from "../src/lib/invocation.ts";
import { afterEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { canSend, createSession, emptyView, type Transport } from "../src/lib/session.ts";
import type { Page } from "../src/lib/pages.ts";
import type { Span, SpanContext } from "../src/lib/tracing.ts";
import type {
  AppState,
  InvocationDetail,
  InvocationHistory,
  InvocationRecord,
  ModulesSnapshot,
  OpenWorkspaceResult,
  ZelithOwnedInvocation,
  ProcessDiagnostic,
  TargetDetail,
  TargetIndex,
  TargetTabData,
  WorkspaceState,
} from "../src/lib/types.ts";

// Keep the dated fixtures inside the default 30-day window.
mock.method(Date, "now", () => 86400000);

const WS = "/workspace";
const OTHER = "/other";

function wsEntry(workspace: string, over: Partial<WorkspaceState> = {}): WorkspaceState {
  return {
    workspace,
    scope: { include: ["//app/..."] },
    ...over,
  };
}

function owned(
  id: string,
  workspace: string,
  over: Partial<ZelithOwnedInvocation> = {},
): ZelithOwnedInvocation {
  return {
    id,
    workspace,
    cmd: "build",
    commandArguments: "//:app",
    startedAt: 1,
    stoppable: true,
    stopping: false,
    console: true,
    ...over,
  };
}

function coreState(over: Partial<AppState> = {}): AppState {
  return {
    revision: 1,
    besError: null,
    besEndpoint: "grpc://127.0.0.1:4718",
    bazel: "/bin/bazel",
    lastWorkspace: WS,
    workspaces: [wsEntry(WS)],
    invocations: [],
    ...over,
  };
}

const SNAPSHOT: TargetIndex = {
  meta: { fetchedAt: 1, status: "ok" },
  targets: ["//app:first", "//app:second"].map((label) => ({
    label,
    pkg: "app",
    name: label.split(":")[1],
    ruleClass: "cc_library",
    location: null,
  })),
};
const READY = coreState({
  workspaces: [wsEntry(WS)],
});
const RECORD: InvocationRecord = {
  id: "run-a",
  workspace: WS,
  cmd: "build",
  commandArguments: "//:app",
  startedAt: 1,
};
const COMPLETED: InvocationDetail = {
  record: { ...RECORD, finishedAt: 2, exitCode: 0 },
  log: { status: "ok", data: "same\nsame\n" },
  bep: { status: "missing" },
  artifacts: { status: "missing" },
};
const OTHER_RECORD: InvocationRecord = { ...RECORD, id: "b-run", workspace: OTHER };
const COMPLETED_RECORD: InvocationRecord = { ...RECORD, finishedAt: 2, exitCode: 0 };
const PENDING_DETAIL: InvocationDetail = {
  record: RECORD,
  log: { status: "pending" },
  bep: { status: "pending" },
  artifacts: { status: "pending" },
};
const PARTIAL_DETAIL: InvocationDetail = {
  record: RECORD,
  log: { status: "incomplete", data: "partial output\n", note: "stream ended early" },
  artifacts: {
    status: "incomplete",
    data: { targets: [], namedSetOfFiles: [] },
    note: "stream ended early",
  },
  bep: {
    status: "incomplete",
    data: { targets: [], tests: [], truncated: false },
    note: "stream ended early",
  },
};

function diagnostic(id: string, workspace = WS): ProcessDiagnostic {
  return {
    id,
    workspace,
    cmd: "build",
    commandArguments: "//:app",
    startedAt: 2,
    processExitCode: 9,
    output: "Another command is running. Exiting immediately.\n",
  };
}

/** The workspace-scoped history reply: saved records plus local diagnostics. */
function history(
  records: InvocationRecord[],
  diagnostics: ProcessDiagnostic[] = [],
): InvocationHistory {
  return { saved: { Ok: records }, diagnostics };
}
const MODULES_SNAPSHOT: ModulesSnapshot = {
  root: {
    key: "<root>",
    name: "workspace",
    version: "1",
    dependencies: [],
  },
  warning: null,
};
const THIRD = "/third";
const OFF_WINDOW_ID = "123e4567-e89b-42d3-a456-426614174000";

function offWindowRecord(id = OFF_WINDOW_ID): InvocationRecord {
  return { ...RECORD, id, finishedAt: 2, exitCode: 0 };
}

function targetDetail(label: string): TargetDetail {
  const target = SNAPSHOT.targets.find((item) => item.label === label);
  assert.ok(target);
  return { target, ruleClassInfo: null, attributes: [], ruleOutput: [], status: "ok" };
}

const CONFIGURATION = {
  mnemonic: "k8-fastbuild",
  checksum: "0123456789abcdef".repeat(4),
  isTool: false,
};
const CONFIGURED_DATA = {
  configured: {
    inputs: [{ label: "//lib:input", ...CONFIGURATION }],
    configuration: {
      ...CONFIGURATION,
      id: 1,
      platformName: "k8",
      fragments: [],
      fragmentOptions: [],
    },
    attributes: [{ name: "stamp", value: -1 }],
  },
} satisfies TargetTabData;
const ACTIONS_DATA = { actions: { id: 12, total: 0, rows: [] } } satisfies TargetTabData;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** A Span that records its effective outcome once, like the real one. */
function fakeSpan() {
  const ends: boolean[] = [];
  let ended = false;
  const span: Span = {
    traceId: "0".repeat(32),
    spanId: "1".repeat(16),
    end(failed = false) {
      if (ended) return;
      ended = true;
      ends.push(failed);
    },
  };
  return { span, ends };
}

const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup.splice(0).forEach((dispose) => dispose());
});

function harness(initial = Promise.resolve(READY), page: Page = "targets") {
  return sessionHarness(initial, page);
}

function sessionHarness(initial: Promise<AppState>, page?: Page) {
  let view = emptyView(page);
  const selections: Array<typeof view.selection> = [];
  const historyLoading: boolean[] = [];
  const detailStatuses: Array<string | undefined> = [];
  let coreState = READY;
  let initialRequested = false;
  let stateReads = 0;
  let stateParent: SpanContext | null | undefined;
  const listeners = new Map<string, (payload: unknown) => void>();
  const unlistened: string[] = [];
  const pending: Array<{
    command: string;
    args?: Record<string, unknown>;
    parent?: SpanContext | null;
    reply: ReturnType<typeof deferred<unknown>>;
  }> = [];
  const stateRequested = deferred<void>();
  function readState(): Promise<AppState> {
    stateReads += 1;
    stateRequested.resolve();
    if (!initialRequested) {
      initialRequested = true;
      return initial;
    }
    return Promise.resolve(coreState);
  }
  const transport: Transport = {
    invoke: <T>(command: string, args?: Record<string, unknown>, parent?: SpanContext | null) => {
      if (command === "get_state") {
        stateParent = parent;
        return readState() as Promise<T>;
      }
      const reply = deferred<unknown>();
      pending.push({ command, args, parent, reply });
      return reply.promise as Promise<T>;
    },
    listen: async <T>(name: string, callback: (payload: T) => void) => {
      listeners.set(name, callback as (payload: unknown) => void);
      return () => {
        unlistened.push(name);
        listeners.delete(name);
      };
    },
  };
  const session = createSession(
    transport,
    (next) => {
      view = next;
      selections.push(next.selection);
      historyLoading.push(next.historyLoading);
      detailStatuses.push(next.detail?.log.status);
    },
    page,
  );
  cleanup.push(session.dispose);
  return {
    session,
    selections,
    historyLoading,
    detailStatuses,
    get view() {
      return view;
    },
    get stateParent() {
      return stateParent;
    },
    listeners,
    unlistened,
    pending,
    stateRequested: stateRequested.promise,
    stateReads: () => stateReads,
    emit: (name: string, payload: unknown) => {
      if (name === "app-state") coreState = payload as AppState;
      listeners.get(name)?.(payload);
    },
  };
}

function pendingRequest(h: ReturnType<typeof harness>, command: string) {
  const request = h.pending.find((call) => call.command === command);
  assert.ok(request, `No ${command} request is pending.`);
  return request;
}

function lastPendingRequest(h: ReturnType<typeof harness>, command: string) {
  const request = h.pending.filter((call) => call.command === command).at(-1);
  assert.ok(request, `No ${command} request is pending.`);
  return request;
}

function requestCount(h: ReturnType<typeof harness>, command: string) {
  return h.pending.filter((call) => call.command === command).length;
}

function lastRead(h: ReturnType<typeof harness>, tab: "configured" | "actions") {
  const request = lastPendingRequest(h, "read_target");
  assert.equal(request.args?.tab, tab);
  return request;
}

async function resolveActions(h: ReturnType<typeof harness>, id = ACTIONS_DATA.actions.id) {
  lastRead(h, "actions").reply.resolve({ actions: { ...ACTIONS_DATA.actions, id } });
  await settle();
}

async function resolveConfigured(h: ReturnType<typeof harness>) {
  lastRead(h, "configured").reply.resolve(CONFIGURED_DATA);
  await settle();
}

async function applyFlags(h: ReturnType<typeof harness>, flags: string) {
  h.session.applyTargetFlags(flags);
  await settle();
}

async function settle() {
  await setImmediate();
}

async function initReady(h: ReturnType<typeof harness>) {
  await h.session.init();
  await h.stateRequested;
  await settle();
}

async function loadSnapshot(h: ReturnType<typeof harness>) {
  lastPendingRequest(h, "refresh").reply.resolve({ snapshot: SNAPSHOT, error: null });
  await settle();
}

async function loadHistory(
  h: ReturnType<typeof harness>,
  records: InvocationRecord[],
  diagnostics: ProcessDiagnostic[] = [],
) {
  lastPendingRequest(h, "list_invocations").reply.resolve(history(records, diagnostics));
  await settle();
  if (h.view.page === "history") await loadMatches(h, records, diagnostics);
}

async function loadMatches(
  h: ReturnType<typeof harness>,
  records: InvocationRecord[],
  diagnostics: ProcessDiagnostic[] = [],
) {
  lastPendingRequest(h, "list_history").reply.resolve(history(records, diagnostics));
  await settle();
}

test("initial page survives the initial state fetch", async () => {
  const h = harness(Promise.resolve(READY), "query");
  await h.session.init();
  assert.equal(h.view.page, "query");
});

test("a startup CLI destination opens saved history without registering the workspace", async () => {
  const h = harness();
  const workspace = { id: "other-id", path: OTHER, rootRelpath: null };
  const filter = { ...DEFAULT_FILTER, workspace, cmd: "build", outcome: "ok" } as const;

  h.session.openCliDestination({
    workspace: OTHER,
    page: "history",
    filter,
    invocation: { id: OTHER_RECORD.id, workspace: OTHER },
    tab: "Logs",
    testLog: null,
    compareTargetId: null,
  });
  await initReady(h);

  assert.equal(h.view.workspacePath, OTHER);
  assert.equal(h.view.state, null);
  assert.equal(h.view.page, "history");
  assert.equal(h.view.invocationTab, "Logs");
  assert.equal(h.view.invocationFilter, filter);
  assert.equal(h.view.selectedInvocationId, OTHER_RECORD.id);
  assert.equal(h.view.canGoBack, false);
  assert.equal(canSend(h.view, "//:app"), false);
  assert.deepEqual(
    h.pending.map(({ command }) => command),
    ["list_history"],
  );
  const list = lastPendingRequest(h, "list_history");
  assert.deepEqual(list.args, {
    workspace: OTHER,
    selectedId: OTHER_RECORD.id,
    filter: {
      workspaceId: workspace.id,
      cmd: "build",
      outcome: "ok",
      start: null,
      end: null,
      rootRelpath: null,
      commandArguments: null,
    },
    status: "all",
  });
  await loadMatches(h, [OTHER_RECORD]);
  const detail = lastPendingRequest(h, "get_invocation");
  assert.deepEqual(detail.args, { workspace: OTHER, id: OTHER_RECORD.id });
  detail.reply.resolve({ ...COMPLETED, record: OTHER_RECORD });
  await settle();
  assert.equal(h.view.detail?.log, COMPLETED.log);

  h.session.showPage("targets");
  h.session.start("build", "//:app");
  assert.equal(h.view.page, "history");
  assert.equal(requestCount(h, "start_invocation"), 0);
});

test("a cross-workspace CLI analytics destination is one navigation entry", async () => {
  const h = harness();
  await initReady(h);
  const refreshes = requestCount(h, "refresh");
  const filter = {
    ...DEFAULT_FILTER,
    workspace: { id: "other-id", path: OTHER, rootRelpath: null },
  };
  h.session.openCliDestination({
    workspace: OTHER,
    page: "analytics",
    filter,
    breakdown: "workspace",
  });
  assert.equal(h.view.workspacePath, OTHER);
  assert.equal(h.view.page, "analytics");
  assert.equal(h.view.analyticsFilter, filter);
  assert.equal(h.view.breakdown, "workspace");
  assert.equal(requestCount(h, "open_workspace"), 0);
  assert.equal(requestCount(h, "refresh"), refreshes);

  h.session.navigate("back");
  assert.equal(h.view.workspacePath, WS);
  assert.equal(h.view.page, "targets");
  assert.equal(h.view.canGoBack, false);
  h.session.navigate("forward");
  assert.equal(h.view.workspacePath, OTHER);
  assert.equal(h.view.page, "analytics");
  assert.equal(h.view.analyticsFilter, filter);
});

test("the startup span parents the initial get_state and ends successfully", async () => {
  const { span: startup, ends } = fakeSpan();
  const h = harness();
  await h.session.init(startup);
  assert.equal(h.stateParent, startup);
  assert.deepEqual(ends, [false]);
});

test("the startup span ends failed when a listener cannot register", async () => {
  const { span, ends } = fakeSpan();
  const session = createSession(
    {
      listen: async (name: string) => {
        if (name === "app-state") throw new Error("listener unavailable");
        return () => {};
      },
      invoke: async <T>() => coreState() as T,
    },
    () => {},
  );
  cleanup.push(session.dispose);
  await session.init(span);
  assert.deepEqual(ends, [true]);
});

test("the startup span ends failed when the snapshot fails and stays failed on retry", async () => {
  const initial = deferred<AppState>();
  const h = harness(initial.promise);
  const { span, ends } = fakeSpan();
  const initialized = h.session.init(span);
  await h.stateRequested;
  initial.reject(new Error("snapshot unavailable"));
  await initialized;
  assert.deepEqual(ends, [true]);
  await h.session.init(span);
  assert.equal(h.stateReads(), 2);
  assert.deepEqual(ends, [true]);
});

test("unmount waits for the pending snapshot before ending the startup span", async () => {
  const initial = deferred<AppState>();
  const h = harness(initial.promise);
  const { span, ends } = fakeSpan();
  const initialized = h.session.init(span);
  await h.stateRequested;
  h.session.dispose();
  assert.equal(h.listeners.size, 0);
  assert.deepEqual(ends, []);
  initial.reject(new Error("late snapshot failure"));
  await initialized;
  assert.deepEqual(ends, [false]);
});

test("the startup span stays successful when a push beats a rejected snapshot", async () => {
  const initial = deferred<AppState>();
  const h = harness(initial.promise);
  const { span, ends } = fakeSpan();
  const initialized = h.session.init(span);
  await h.stateRequested;
  h.emit("app-state", coreState({ revision: 7 }));
  await settle();
  initial.reject(new Error("ipc down"));
  await initialized;
  assert.deepEqual(ends, [false]);
});

test("concurrent and subsequent init calls share one mounted subscription", async () => {
  const h = harness();
  const first = h.session.init();
  assert.deepEqual([...h.listeners.keys()], ["invocations-changed"]);
  assert.equal(h.session.init(), first);
  await first;
  await h.session.init();
  assert.equal(h.stateReads(), 1);
  h.session.dispose();
  await h.session.init();
  assert.equal(h.listeners.size, 0);
  assert.deepEqual(h.unlistened, ["invocations-changed", "app-state"]);
});

test("retry after a failed initial snapshot reuses the listeners", async () => {
  const initial = deferred<AppState>();
  const h = harness(initial.promise);
  const first = h.session.init();
  await h.stateRequested;
  initial.reject(new Error("snapshot unavailable"));
  await first;
  assert.match(h.view.error ?? "", /snapshot unavailable/);
  await h.session.init();
  assert.equal(h.view.core, READY);
  assert.equal(h.view.error, null);
  assert.equal(h.stateReads(), 2);
  h.session.dispose();
  assert.deepEqual(h.unlistened, ["invocations-changed", "app-state"]);
});

test("a push restores readiness after the initial snapshot failed", async () => {
  const initial = deferred<AppState>();
  const h = harness(initial.promise);
  const first = h.session.init();
  await h.stateRequested;
  initial.reject(new Error("snapshot unavailable"));
  await first;
  h.emit("app-state", READY);
  await h.session.init();
  assert.equal(h.view.error, null);
  assert.equal(h.view.core, READY);
  assert.equal(h.stateReads(), 1);
});

test("initial restore selects lastWorkspace and loads its readers", async () => {
  const h = harness(
    Promise.resolve(coreState({ revision: 1, workspaces: [], lastWorkspace: null })),
  );
  await initReady(h);
  const noSelection = h.view.state;
  assert.equal(noSelection, null);
  h.emit("app-state", coreState({ revision: 2, workspaces: [wsEntry(WS)], lastWorkspace: WS }));
  await settle();
  assert.equal(h.view.state?.workspace, WS);
  assert.equal(pendingRequest(h, "list_invocations").args?.workspace, WS);
  assert.equal(pendingRequest(h, "refresh").args?.workspace, WS);
});

test("a restored workspace waits for BES before refreshing targets", async () => {
  const h = harness(Promise.resolve(coreState({ besEndpoint: null })));
  await initReady(h);
  assert.equal(h.view.state?.workspace, WS);
  assert.equal(requestCount(h, "refresh"), 0);

  h.emit("app-state", coreState({ revision: 2 }));
  await settle();
  assert.equal(requestCount(h, "refresh"), 1);
});

test("late app-state with an older revision is ignored", async () => {
  const h = harness();
  await initReady(h);
  h.emit("app-state", coreState({ revision: 1 }));
  await settle();
  h.emit("app-state", coreState({ revision: 0, besError: "stale" }));
  await settle();
  assert.equal(h.view.core?.revision, 1);
  assert.equal(h.view.core?.besError, null);
});

test("an immediate build dispatches without waiting for in-flight discovery reads", async () => {
  const h = harness(Promise.resolve(READY), "workspace");
  await initReady(h);
  assert.equal(requestCount(h, "refresh"), 1);
  assert.equal(requestCount(h, "get_workspace_info"), 1);
  h.session.start("build", "//app:first", "--config=dev");
  assert.equal(h.view.starting, true);
  assert.equal(requestCount(h, "start_invocation"), 1);
  assert.deepEqual(pendingRequest(h, "start_invocation").args, {
    workspace: WS,
    cmd: "build",
    pattern: "//app:first",
    arguments: "--config=dev",
  });
});

test("a workspace switch sends both starts and only the current reply routes", async () => {
  const h = harness();
  await initReady(h);
  h.session.start("build", "//app:first", "--config=a-only");
  const firstStart = pendingRequest(h, "start_invocation");
  const opened = h.session.openWorkspace(OTHER, { include: ["//..."] });
  pendingRequest(h, "open_workspace").reply.resolve({
    workspace: OTHER,
    state: coreState({ revision: 2, workspaces: [wsEntry(WS), wsEntry(OTHER)] }),
  });
  await opened;
  h.session.start("test", "//app:second", "--config=b-only");
  const secondStart = lastPendingRequest(h, "start_invocation");
  secondStart.reply.resolve({ id: "b-inv", state: READY });
  await settle();
  assert.deepEqual(
    h.pending.filter((call) => call.command === "start_invocation").map((call) => call.args),
    [
      {
        workspace: WS,
        cmd: "build",
        pattern: "//app:first",
        arguments: "--config=a-only",
      },
      {
        workspace: OTHER,
        cmd: "test",
        pattern: "//app:second",
        arguments: "--config=b-only",
      },
    ],
  );
  firstStart.reply.resolve({ id: "a-inv", state: READY });
  await settle();
  assert.equal(h.view.page, "history");
  assert.equal(h.view.selectedInvocationId, "b-inv");
  assert.equal(h.view.state?.workspace, OTHER);
});

test("navigation keeps an accepted start but drops its reply's routing", async () => {
  const h = harness();
  await initReady(h);
  await loadHistory(h, [RECORD]);
  h.session.start("build", "//app:first");
  h.session.showPage("history");
  h.session.selectInvocation(RECORD.id);
  assert.equal(requestCount(h, "start_invocation"), 1);
  pendingRequest(h, "start_invocation").reply.resolve({ id: "late-inv", state: READY });
  await settle();
  assert.equal(h.view.page, "history");
  assert.equal(h.view.selectedInvocationId, RECORD.id);
  assert.equal(h.view.starting, false);
  assert.equal(h.view.error, null);
});

test("tab navigation keeps an accepted start but drops its reply's routing", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.select({ kind: "target", label: "//app:first" });
  await settle();
  pendingRequest(h, "get_target_detail").reply.resolve(targetDetail("//app:first"));
  await settle();
  h.session.setTargetTab("configured");
  await settle();
  h.session.start("build", "//app:first");
  h.session.setTargetTab("definition");
  assert.equal(requestCount(h, "start_invocation"), 1);
  assert.deepEqual(pendingRequest(h, "start_invocation").args, {
    workspace: WS,
    cmd: "build",
    pattern: "//app:first",
    arguments: "",
  });
  pendingRequest(h, "start_invocation").reply.resolve({ id: "tab-inv", state: READY });
  await settle();
  assert.equal(h.view.page, "targets");
  assert.equal(h.view.targetTab, "definition");
  assert.equal(h.view.selectedInvocationId, null);
  assert.equal(h.view.error, null);
});

test("switching to BUILD cancels a delayed Console transition", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.select({ kind: "target", label: "//app:first" });
  h.session.start("build", "//app:first");
  h.session.setShowBuild(true);
  pendingRequest(h, "start_invocation").reply.resolve({ id: "source-inv", state: READY });
  await settle();
  assert.equal(h.view.page, "targets");
  assert.ok(h.view.targetBuild);
  assert.equal(h.view.selectedInvocationId, null);
});

test("disposal ignores a start reply after unmount", async () => {
  const h = harness();
  await initReady(h);
  h.session.start("build", "//app:first");
  const start = pendingRequest(h, "start_invocation");
  h.session.dispose();
  start.reply.resolve({ id: "late-inv", state: READY });
  await settle();
  assert.equal(h.view.page, "targets");
  assert.equal(h.view.selectedInvocationId, null);
});

test("startup opens Workspace and requests Bazel info by default", async () => {
  const h = sessionHarness(Promise.resolve(READY));
  assert.equal(h.view.page, "workspace");
  await initReady(h);
  assert.equal(h.view.page, "workspace");
  assert.equal(requestCount(h, "get_workspace_info"), 1);
});

test("opening B succeeds while A runs; B requests name B and A stays in core", async () => {
  const running = owned("a-run", WS);
  const h = harness(
    Promise.resolve(
      coreState({
        revision: 2,
        workspaces: [wsEntry(WS), wsEntry(OTHER)],
        invocations: [running],
      }),
    ),
  );
  await initReady(h);
  void h.session.openWorkspace("/alias/other", { include: ["//..."] });
  const open = pendingRequest(h, "open_workspace");
  assert.deepEqual(open.args, {
    path: "/alias/other",
    scope: { include: ["//..."] },
  });
  const result: OpenWorkspaceResult = {
    workspace: OTHER,
    state: coreState({
      revision: 3,
      workspaces: [wsEntry(WS), wsEntry(OTHER)],
      invocations: [running],
    }),
  };
  open.reply.resolve(result);
  await settle();
  assert.equal(h.view.state?.workspace, OTHER);
  // B's reads start while A's are still in flight; A's late replies cannot
  // populate B.
  assert.ok(
    h.pending.some((call) => call.command === "list_invocations" && call.args?.workspace === OTHER),
  );
  pendingRequest(h, "list_invocations").reply.resolve(history([{ ...RECORD, id: "a-done" }]));
  await settle();
  assert.deepEqual(h.view.invocations, []);
  lastPendingRequest(h, "list_invocations").reply.resolve(history([OTHER_RECORD]));
  await settle();
  assert.deepEqual(h.view.invocations, [OTHER_RECORD]);
  assert.equal(lastPendingRequest(h, "refresh").args?.workspace, OTHER);
  // A remains owned in the aggregate.
  assert.equal(h.view.core?.invocations[0]?.id, "a-run");
  // B's own start names B.
  await loadSnapshot(h);
  h.session.start("build", "//app:first");
  await settle();
  assert.equal(lastPendingRequest(h, "start_invocation").args?.workspace, OTHER);
  // An app-state reporting A's completion does not navigate away from B.
  h.emit(
    "app-state",
    coreState({ revision: 4, workspaces: result.state.workspaces, invocations: [] }),
  );
  await settle();
  assert.equal(h.view.state?.workspace, OTHER);
  assert.equal(h.view.page, "targets");
});

test("a delayed successful A start reply cannot route to A's console in B", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.start("build", "//app:first");
  await settle();
  const aStart = pendingRequest(h, "start_invocation");
  assert.equal(aStart.args?.workspace, WS);
  // User explicitly switches to B before the reply lands.
  void h.session.openWorkspace(OTHER, { include: ["//..."] });
  pendingRequest(h, "open_workspace").reply.resolve({
    workspace: OTHER,
    state: coreState({
      revision: 2,
      workspaces: [wsEntry(WS), wsEntry(OTHER)],
    }),
  });
  await settle();
  assert.equal(h.view.state?.workspace, OTHER);
  aStart.reply.resolve({ id: "a-inv", state: READY });
  await settle();
  assert.equal(h.view.page, "targets");
  assert.equal(h.view.error, null);
  // No fresh get_state follows the start; app-state events carry the entry.
  assert.equal(h.stateReads(), 1);
  // B can start independently while A's reply already landed.
  await loadSnapshot(h);
  h.session.start("test", "//app:second");
  await settle();
  assert.equal(lastPendingRequest(h, "start_invocation").args?.workspace, OTHER);
});

test("a start error survives the delayed completion of a workspace open", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.start("build", "//app:first");
  await settle();
  const aStart = pendingRequest(h, "start_invocation");
  const opened = h.session.openWorkspace(OTHER, { include: ["//..."] });
  aStart.reply.reject(new Error("spawn failed"));
  await settle();
  pendingRequest(h, "open_workspace").reply.resolve({
    workspace: OTHER,
    state: coreState({ revision: 2, workspaces: [wsEntry(WS), wsEntry(OTHER)] }),
  });
  await opened;
  await settle();
  assert.equal(h.view.state?.workspace, OTHER);
  assert.equal(
    h.view.error,
    `Could not start bazel build //app:first in ${WS}: Error: spawn failed`,
  );
});

test("same-workspace navigation after start is not overridden by the reply", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.start("build", "//app:first");
  await settle();
  const start = pendingRequest(h, "start_invocation");
  h.session.showPage("query");
  start.reply.resolve({ id: "a-inv", state: READY });
  await settle();
  assert.equal(h.view.page, "query");
  // A rejected reply after navigation is still reported with its origin.
  h.session.start("build", "//app:second");
  await settle();
  const second = lastPendingRequest(h, "start_invocation");
  h.session.showPage("analytics");
  second.reply.reject(new Error("spawn failed"));
  await settle();
  assert.equal(
    h.view.error,
    `Could not start bazel build //app:second in ${WS}: Error: spawn failed`,
  );
  assert.equal(h.view.page, "analytics");
});

test("a rejected start reports its origin without echoing arguments", async () => {
  const h = harness();
  await initReady(h);
  await loadHistory(h, [RECORD]);
  h.session.start("build", "//app:first", "--config='debug");
  h.session.showPage("history");
  await loadMatches(h, [RECORD]);
  assert.equal(requestCount(h, "start_invocation"), 1);
  pendingRequest(h, "start_invocation").reply.reject(
    new Error("Unclosed quote or trailing escape in arguments"),
  );
  await settle();
  assert.equal(h.view.page, "history");
  assert.equal(h.view.selectedInvocationId, null);
  assert.equal(h.view.invocationRows.length, 1);
  assert.equal(
    h.view.error,
    `Could not start bazel build //app:first in ${WS}: Error: Unclosed quote or trailing escape in arguments`,
  );
});

test("a start reply after browsing away and back does not navigate", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.start("build", "//app:first");
  await settle();
  const start = pendingRequest(h, "start_invocation");
  h.session.showPage("query");
  h.session.showPage("targets");
  start.reply.resolve({ id: "a-inv", state: READY });
  await settle();
  assert.equal(h.view.page, "targets");
  assert.equal(h.view.error, null);
});

test("a successful start reply after a rejected workspace open does not navigate", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.start("build", "//app:first");
  await settle();
  const start = pendingRequest(h, "start_invocation");
  const opened = h.session.openWorkspace(OTHER, { include: ["//..."] });
  const rejection = assert.rejects(opened, /open failed/);
  pendingRequest(h, "open_workspace").reply.reject(new Error("open failed"));
  await rejection;
  assert.equal(h.view.state?.workspace, WS);
  start.reply.resolve({ id: "a-inv", state: READY });
  await settle();
  assert.equal(h.view.page, "targets");
  assert.equal(h.view.error, null);
});

test("a start reply after reselecting targets does not navigate", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.select({ kind: "target", label: "//app:first" });
  pendingRequest(h, "get_target_detail").reply.resolve(targetDetail("//app:first"));
  await settle();
  h.session.start("build", "//app:first");
  await settle();
  const start = pendingRequest(h, "start_invocation");
  h.session.select({ kind: "target", label: "//app:second" });
  h.session.select({ kind: "target", label: "//app:first" });
  await settle();
  start.reply.resolve({ id: "a-inv", state: READY });
  await settle();
  assert.equal(h.view.page, "targets");
  assert.deepEqual(h.view.selection, { kind: "target", label: "//app:first" });
  assert.equal(h.view.starting, false);
  assert.equal(h.view.error, null);
});

test("the start reply navigates; the app-state event supplies the owned entry", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.start(
    "run",
    "//:app",
    `--config=dev --define='message=hello world' -- "two words" '$HOME; echo'`,
  );
  // Dispatch sends start_invocation synchronously before any later refresh.
  const start = pendingRequest(h, "start_invocation");
  h.session.refresh();
  assert.ok(h.pending.indexOf(start) < h.pending.indexOf(lastPendingRequest(h, "refresh")));
  await settle();
  assert.deepEqual(start.args, {
    workspace: WS,
    cmd: "run",
    pattern: "//:app",
    arguments: `--config=dev --define='message=hello world' -- "two words" '$HOME; echo'`,
  });
  const launched = owned("a-inv", WS, { cmd: "run" });
  start.reply.resolve({ id: "a-inv", state: READY });
  await settle();
  assert.equal(h.view.page, "history");
  assert.equal(h.view.selectedInvocationId, "a-inv");
  // The reply alone carries no core entry.
  assert.equal(h.view.invocation, null);
  h.emit("app-state", coreState({ revision: 2, invocations: [launched] }));
  await settle();
  const after = h.view;
  assert.deepEqual(after.invocation, { record: launched, zelithOwnedInvocation: launched });
  // The state push derives the console in place; it does not navigate.
  assert.equal(after.page, "history");
  assert.equal(after.selectedInvocationId, "a-inv");
  assert.equal(h.stateReads(), 1);
});

test("stop sends the owned workspace and id even after other work finishes", async () => {
  const a = owned("a-run", WS);
  const b = owned("b-run", OTHER);
  const h = harness(
    Promise.resolve(
      coreState({
        revision: 2,
        workspaces: [wsEntry(WS), wsEntry(OTHER)],
        invocations: [a, b],
      }),
    ),
  );
  await initReady(h);
  h.session.stop("a-run");
  await settle();
  const stop = pendingRequest(h, "stop_invocation");
  assert.deepEqual(stop.args, { workspace: WS, id: "a-run" });
  // B completes first — its entry leaves the map; the stop reply still
  // targets A.
  h.emit(
    "app-state",
    coreState({
      revision: 3,
      workspaces: [wsEntry(WS), wsEntry(OTHER)],
      invocations: [a],
    }),
  );
  await settle();
  stop.reply.resolve(undefined);
  await settle();
  assert.equal(h.view.error, null);
});

test("external and non-stoppable invocations expose no stop", async () => {
  const finished = owned("done", WS, { stoppable: false });
  const h = harness(Promise.resolve(coreState({ revision: 2, invocations: [finished] })));
  await initReady(h);
  h.session.stop("done");
  h.session.stop("bep-only-id");
  await settle();
  assert.equal(requestCount(h, "stop_invocation"), 0);
});

test("a live run in shared history opens the owner's console and stops at its owner", async () => {
  const other = owned("b-run", OTHER, { cmd: "run" });
  const h = harness(
    Promise.resolve(
      coreState({
        workspaces: [wsEntry(WS), wsEntry(OTHER)],
        invocations: [other],
      }),
    ),
  );
  await initReady(h);
  const record = { ...OTHER_RECORD, cmd: "run", exitCode: 0, finishedAt: 2 };
  await loadHistory(h, [record]);
  assert.deepEqual(h.view.invocationRows, [{ record, zelithOwnedInvocation: other }]);
  h.session.selectInvocation(record.id);
  assert.deepEqual(h.view.invocation, { record, zelithOwnedInvocation: other });
  assert.equal(requestCount(h, "get_invocation"), 0);
  const stopped = h.session.stop(record.id);
  pendingRequest(h, "stop_invocation").reply.resolve(undefined);
  await stopped;
  assert.deepEqual(pendingRequest(h, "stop_invocation").args, { workspace: OTHER, id: record.id });
});

test("Git-relative path follows the owner of live, diagnostic and saved rows", async () => {
  const state = coreState({
    workspaces: [
      wsEntry(WS, { repositoryGroup: 0, rootRelpath: "app" }),
      wsEntry(OTHER, { repositoryGroup: 0, rootRelpath: "tools" }),
    ],
    invocations: [owned("sibling", OTHER)],
  });
  const h = harness(Promise.resolve(state), "history");
  await initReady(h);
  const rows = [
    COMPLETED_RECORD,
    { ...OTHER_RECORD, workspace: "/worktree/app", rootRelpath: "app" },
  ];
  const local = diagnostic("local");
  await loadHistory(h, rows, [local]);
  h.session.setInvocationFilter({ ...DEFAULT_FILTER, rootRelpath: "app" });
  await loadMatches(h, rows, [local]);
  assert.equal(h.view.selectedInvocationId, null);
  assert.deepEqual(
    filterInvocations(h.view.invocationRows, h.view.invocationFilter).map((row) => row.record.id),
    [local.id, OTHER_RECORD.id],
  );
  h.session.setInvocationFilter({ ...DEFAULT_FILTER, rootRelpath: "" });
  await loadMatches(h, rows, [local]);
  assert.deepEqual(
    filterInvocations(h.view.invocationRows, h.view.invocationFilter).map((row) => row.record.id),
    [COMPLETED_RECORD.id],
  );
  h.session.setInvocationFilter({ ...DEFAULT_FILTER, rootRelpath: "tools", status: "running" });
  assert.deepEqual(
    filterInvocations(h.view.invocationRows, h.view.invocationFilter).map((row) => row.record.id),
    ["sibling"],
  );
  assert.equal(h.view.state?.workspace, WS);
});

test("Running scopes live owners before BEP and reconciles their records by id", async () => {
  const sibling = owned("b-run", OTHER, { startedAt: 5 });
  const local = owned("a-run", WS);
  const unrelated = owned("c-run", THIRD);
  const state = coreState({
    workspaces: [
      wsEntry(WS, { repositoryGroup: 0 }),
      wsEntry(OTHER, { repositoryGroup: 0 }),
      wsEntry(THIRD, { repositoryGroup: 1 }),
    ],
    invocations: [local, sibling, unrelated],
  });
  const h = harness(Promise.resolve(state), "history");
  await initReady(h);
  await loadHistory(h, []);
  assert.deepEqual(
    h.view.invocationRows.map((row) => row.zelithOwnedInvocation),
    [sibling, local],
  );
  h.session.selectInvocation(sibling.id);
  assert.deepEqual(h.view.invocation, { record: sibling, zelithOwnedInvocation: sibling });
  await h.session.stop(unrelated.id);
  assert.equal(requestCount(h, "stop_invocation"), 0);
  const stopped = h.session.stop(sibling.id);
  const request = pendingRequest(h, "stop_invocation");
  assert.deepEqual(request.args, { workspace: OTHER, id: sibling.id });
  request.reply.resolve(undefined);
  await stopped;

  h.session.loadInvocations();
  const record = { ...OTHER_RECORD, exitCode: 0 };
  await loadHistory(h, [record]);
  assert.deepEqual(h.view.invocationRows, [
    { record, zelithOwnedInvocation: sibling },
    { record: local, zelithOwnedInvocation: local },
  ]);
  h.emit("app-state", { ...state, revision: 2, invocations: [local, unrelated] });
  assert.equal(h.view.invocation?.record, record);
  assert.equal(h.view.invocation?.zelithOwnedInvocation, undefined);
  assert.equal(requestCount(h, "get_invocation"), 1);

  h.session.setInvocationFilter({ ...DEFAULT_FILTER, workspace: ALL_WORKSPACES });
  assert.ok(h.view.invocationRows.some((row) => row.record.id === unrelated.id));
  assert.ok(!h.view.paletteRows.some((row) => row.record.id === unrelated.id));
  h.session.selectInvocation(unrelated.id);
  assert.equal(h.view.state?.workspace, WS);
  h.session.stop(unrelated.id);
  assert.deepEqual(lastPendingRequest(h, "stop_invocation").args, {
    workspace: THIRD,
    id: unrelated.id,
  });
  h.session.setInvocationFilter({
    ...DEFAULT_FILTER,
    workspace: { path: THIRD, id: "third", rootRelpath: null },
  });
  await loadMatches(h, [], [diagnostic(unrelated.id)]);
  assert.deepEqual(h.view.invocationRows, [
    { record: unrelated, zelithOwnedInvocation: unrelated },
  ]);
});

test("stopping a sibling build while opening Compare keeps late saved data with its owner", async () => {
  const sibling = owned(OTHER_RECORD.id, OTHER);
  const state = coreState({
    workspaces: [wsEntry(WS, { repositoryGroup: 0 }), wsEntry(OTHER, { repositoryGroup: 0 })],
    invocations: [sibling],
  });
  const h = harness(Promise.resolve(state), "history");
  await initReady(h);
  await loadHistory(h, [COMPLETED_RECORD]);
  h.session.selectInvocation(sibling.id);
  h.session.stop(sibling.id);
  const stop = pendingRequest(h, "stop_invocation");
  assert.deepEqual(stop.args, { workspace: OTHER, id: sibling.id });
  stop.reply.resolve(undefined);
  h.session.loadInvocations();
  h.emit("app-state", { ...state, revision: 2, invocations: [] });

  // While the stopped row has no saved record, Compare another completed
  // build. A late list cannot restore the stopped console or change tabs.
  h.session.selectInvocation(COMPLETED_RECORD.id);
  h.session.setInvocationTab("Compare");
  const localPanel = h.view.compareOwner;
  const localDetail = pendingRequest(h, "get_invocation");
  const savedSibling = { ...OTHER_RECORD, finishedAt: 3, exitCode: 8 };
  await loadHistory(h, [savedSibling, COMPLETED_RECORD]);
  assert.equal(h.view.selectedInvocationId, COMPLETED_RECORD.id);
  assert.equal(h.view.invocationTab, "Compare");
  assert.equal(h.view.invocation?.zelithOwnedInvocation, undefined);

  // Open the now-recorded sibling on Compare before the older detail
  // request returns. Only the sibling reply may populate this panel.
  h.session.selectInvocation(sibling.id);
  h.session.setInvocationTab("Compare");
  const siblingDetail = lastPendingRequest(h, "get_invocation");
  assert.partialDeepStrictEqual(siblingDetail.args, { workspace: WS, id: sibling.id });
  localDetail.reply.resolve(COMPLETED);
  await settle();
  assert.equal(h.view.detail?.record.id, undefined);
  h.session.setCompareTarget(localPanel, "wrong-panel");
  assert.equal(h.view.compareTargetId, null);
  siblingDetail.reply.resolve({ ...COMPLETED, record: savedSibling });
  await settle();
  assert.equal(h.view.detail?.record.workspace, OTHER);
  assert.equal(h.view.detail?.record.id, sibling.id);
  assert.equal(h.view.invocationTab, "Compare");
  h.session.setCompareTarget(h.view.compareOwner, COMPLETED_RECORD.id);
  assert.equal(h.view.compareTargetId, COMPLETED_RECORD.id);
});

test("history refresh preserves a newly selected shared run through release", async () => {
  const zelithOwnedInvocation = owned("b-run", OTHER, { cmd: "run" });
  const state = coreState({
    workspaces: [wsEntry(WS), wsEntry(OTHER)],
    invocations: [zelithOwnedInvocation],
  });
  const h = harness(Promise.resolve(state), "history");
  await initReady(h);
  const record = { ...OTHER_RECORD, cmd: "run", exitCode: 0 };
  await loadHistory(h, [COMPLETED_RECORD, record]);

  h.session.loadInvocations();
  h.session.selectInvocation(record.id);
  assert.equal(requestCount(h, "list_history"), 2);
  // The in-flight request predates selection and lacks the selected record.
  await loadHistory(h, [COMPLETED_RECORD]);
  assert.deepEqual(h.view.invocation, { record, zelithOwnedInvocation });
  assert.equal(lastPendingRequest(h, "list_history").args?.selectedId, record.id);

  h.emit("app-state", { ...state, revision: state.revision + 1, invocations: [] });
  await loadMatches(h, [COMPLETED_RECORD, record]);
  assert.deepEqual(h.view.invocation?.record, record);
  assert.equal(h.view.invocation?.zelithOwnedInvocation, undefined);
  assert.partialDeepStrictEqual(lastPendingRequest(h, "get_invocation").args, {
    workspace: WS,
    id: record.id,
  });
});

test("a sibling console with a reused id cannot take over a local record or diagnostic", async () => {
  const h = harness(
    Promise.resolve(
      coreState({
        workspaces: [wsEntry(WS, { repositoryGroup: 0 }), wsEntry(OTHER, { repositoryGroup: 0 })],
        invocations: [owned(RECORD.id, OTHER), owned("no-bep", OTHER)],
      }),
    ),
  );
  await initReady(h);
  const diag = diagnostic("no-bep");
  await loadHistory(h, [RECORD], [diag]);
  assert.deepEqual(h.view.invocationRows, [
    { record: diag, diagnostic: diag },
    { record: RECORD, zelithOwnedInvocation: undefined },
  ]);
  for (const { record } of h.view.invocationRows) {
    await h.session.stop(record.id);
  }
  assert.equal(requestCount(h, "stop_invocation"), 0);

  h.session.showPage("history");
  h.session.openPaletteInvocation(h.view.paletteRows[0]);
  assert.equal(h.view.invocation?.diagnostic, diag);
  h.session.openPaletteInvocation(h.view.paletteRows[1]);
  assert.deepEqual(h.view.invocation, { record: RECORD, zelithOwnedInvocation: undefined });
  h.session.stop(RECORD.id);

  await loadMatches(h, [RECORD], [diag]);
  h.session.setInvocationFilter({ ...DEFAULT_FILTER, cmd: "build" });
  assert.deepEqual(h.view.invocation, { record: RECORD, zelithOwnedInvocation: undefined });
  h.session.stop(RECORD.id);

  lastPendingRequest(h, "list_history").reply.resolve({
    saved: { Err: "database is locked" },
    diagnostics: [diag],
  });
  await settle();
  assert.match(h.view.invocationsError ?? "", /database is locked/);
  assert.deepEqual(h.view.invocation, { record: RECORD, zelithOwnedInvocation: undefined });
  h.session.stop(RECORD.id);
  assert.equal(requestCount(h, "stop_invocation"), 0);
});

test("history must match both the ID and workspace to expose a foreign live invocation", async () => {
  const other = owned("b-run", OTHER);
  const hidden = owned("invisible", OTHER);
  const h = harness(
    Promise.resolve(
      coreState({
        workspaces: [wsEntry(WS), wsEntry(OTHER)],
        invocations: [other, hidden],
      }),
    ),
  );
  await initReady(h);
  const record = { ...OTHER_RECORD, workspace: WS };
  await loadHistory(h, [record]);
  assert.equal(h.view.invocationRows.length, 1);
  assert.equal(h.view.invocationRows[0]?.zelithOwnedInvocation, undefined);
  h.session.selectInvocation(record.id);
  assert.equal(h.view.invocation?.zelithOwnedInvocation, undefined);
  await h.session.stop(record.id);
  assert.equal(requestCount(h, "stop_invocation"), 0);
});

test("a live console shows until release, then the BEP record takes over", async () => {
  const live = owned("a-run", WS);
  const h = harness(Promise.resolve(coreState({ revision: 2, invocations: [live] })));
  await initReady(h);
  h.session.selectInvocation("a-run");
  await loadMatches(h, []);
  await settle();
  assert.equal(h.view.page, "history");
  assert.equal(h.view.selectedInvocationId, "a-run");
  const running = h.view;
  assert.deepEqual(running.invocation, { record: live, zelithOwnedInvocation: live });
  // The entry leaves the map; history then carries the finished record.
  h.emit("app-state", coreState({ revision: 3, invocations: [] }));
  await settle();
  const released = h.view;
  assert.equal(released.invocation, null);
  h.session.loadInvocations();
  await settle();
  await loadHistory(h, [{ ...RECORD, id: "a-run", finishedAt: 2, exitCode: 0 }]);
  assert.equal(h.view.invocation?.record.exitCode, 0);
  assert.equal(h.view.invocation?.zelithOwnedInvocation, undefined);
  assert.equal(h.view.page, "history");
  assert.equal(h.view.selectedInvocationId, "a-run");
});

test("a diagnostic row fills the gap until saved history supersedes it", async () => {
  const liveA = owned("a-run", WS);
  const liveB = owned("b-run", WS);
  const state = coreState({
    revision: 1,
    workspaces: [wsEntry(WS), wsEntry(OTHER)],
    invocations: [liveA, liveB],
  });
  const h = harness(Promise.resolve(state), "history");
  await initReady(h);
  const diagB = diagnostic("b-run");
  const diagC = diagnostic("c-run", OTHER);
  // A history read can sample B's diagnostic before its release event; the
  // live row still wins and no diagnostic row appears.
  await loadHistory(h, [], [diagB, diagC]);
  assert.deepEqual(
    h.view.invocationRows.map((row) => row.record.id),
    ["a-run", "b-run"],
  );
  const liveRow = h.view.invocationRows[1];
  assert.equal(liveRow?.zelithOwnedInvocation, liveB);
  assert.equal(liveRow?.diagnostic, undefined);

  // B exits without a readable record: the released app-state alone swaps
  // its live row for the already-known diagnostic — no history refresh is
  // guaranteed in between. A diagnostic owned by another workspace never
  // joins this workspace's rows.
  h.emit("app-state", { ...state, revision: 2, invocations: [liveA] });
  await settle();
  assert.deepEqual(
    h.view.invocationRows.map((row) => row.record.id),
    ["a-run", "b-run"],
  );
  const rowB = h.view.invocationRows[1];
  assert.equal(rowB?.diagnostic, diagB);
  assert.equal(rowB?.zelithOwnedInvocation, undefined);
  assert.equal(rowB?.record, diagB);
  // Diagnostics never enter the saved-history projection used by analytics.
  assert.deepEqual(h.view.invocations, []);

  // Selecting B shows its diagnostic; no saved readers start for it.
  h.session.selectInvocation("b-run");
  await settle();
  assert.equal(h.view.invocation?.diagnostic, diagB);
  assert.equal(h.view.invocation?.zelithOwnedInvocation, undefined);
  assert.equal(h.view.invocation?.record.exitCode, undefined);
  assert.equal(requestCount(h, "get_invocation"), 0);
  // The selection probe re-reads history for a late record; it is still absent.
  await loadHistory(h, [], [diagB]);
  assert.equal(h.view.invocation?.diagnostic, diagB);

  // A matching BEP record lands later: the diagnostic is suppressed and the
  // saved readers take over with the BEP exit code, not the process exit.
  h.emit("invocations-changed", null);
  await settle();
  await loadHistory(h, [{ ...RECORD, id: "b-run", finishedAt: 3, exitCode: 0 }], [diagB]);
  assert.deepEqual(
    h.view.invocationRows.map((row) => row.record.id),
    ["a-run", "b-run"],
  );
  assert.equal(h.view.invocationRows[1]?.diagnostic, undefined);
  assert.equal(h.view.invocation?.diagnostic, undefined);
  assert.equal(h.view.invocation?.record.exitCode, 0);
  assert.equal(h.view.invocation?.zelithOwnedInvocation, undefined);
  const detail = pendingRequest(h, "get_invocation");
  assert.equal(detail.args?.workspace, WS);
  assert.equal(detail.args?.id, "b-run");
  assert.deepEqual(h.view.invocations, [{ ...RECORD, id: "b-run", finishedAt: 3, exitCode: 0 }]);
});

test("a live pin moves ahead of the newest row without disturbing a selection", async () => {
  const h = harness(Promise.resolve(coreState({ revision: 1 })), "history");
  await initReady(h);
  const diag = { ...diagnostic("b-run"), startedAt: 30 };
  const newest = { ...RECORD, id: "s-new", startedAt: 20, finishedAt: 21, exitCode: 0 };
  const older = { ...RECORD, id: "s-old", startedAt: 10, finishedAt: 11, exitCode: 0 };
  const undatedA: InvocationRecord = { id: "s-none-a", workspace: WS };
  const undatedB: InvocationRecord = { id: "s-none-b", workspace: WS };
  // A foreign-workspace diagnostic is filtered out; among the rest the
  // newest startedAt claims the first row and undated rows sort last in
  // reply order.
  await loadHistory(h, [newest, older, undatedA, undatedB], [diagnostic("c-run", OTHER), diag]);
  assert.equal(h.view.selectedInvocationId, null);
  assert.deepEqual(
    h.view.invocationRows.map((row) => row.record.id),
    ["b-run", "s-new", "s-old", "s-none-a", "s-none-b"],
  );
  h.session.selectInvocation(diag.id);
  assert.equal(h.view.invocation?.diagnostic?.id, "b-run");
  // An older live invocation still pins the head without disturbing the
  // claimed selection.
  const live = owned("live-old", WS, { startedAt: 5 });
  h.emit("app-state", coreState({ revision: 2, invocations: [live] }));
  await settle();
  assert.deepEqual(
    h.view.invocationRows.map((row) => row.record.id),
    ["live-old", "b-run", "s-new", "s-old", "s-none-a", "s-none-b"],
  );
  assert.equal(h.view.invocationRows[0]?.zelithOwnedInvocation, live);
  assert.equal(h.view.selectedInvocationId, "b-run");
  assert.equal(h.view.invocation?.diagnostic?.id, "b-run");
});

test("a same-id record owned elsewhere cannot displace a local diagnostic", async () => {
  const liveA = owned("a-run", WS);
  const state = coreState({
    revision: 1,
    workspaces: [wsEntry(WS), wsEntry(OTHER)],
    invocations: [liveA],
  });
  const h = harness(Promise.resolve(state), "history");
  await initReady(h);
  const diagB = diagnostic("b-run");
  // Shared history reports a same-id record owned by OTHER: it is not this
  // workspace's build event, so the diagnostic keeps the row.
  const foreign = { ...OTHER_RECORD, finishedAt: 3, exitCode: 0 };
  await loadHistory(h, [foreign], [diagB]);
  assert.deepEqual(
    h.view.invocationRows.map((row) => row.record.id),
    ["a-run", "b-run"],
  );
  const rowB = h.view.invocationRows[1];
  assert.equal(rowB?.diagnostic?.id, "b-run");
  assert.equal(rowB?.record.workspace, WS);
  // The foreign record still feeds saved-history analytics unchanged.
  assert.deepEqual(h.view.invocations, [foreign]);
  h.session.selectInvocation("b-run");
  await settle();
  assert.equal(h.view.invocation?.diagnostic?.id, "b-run");
  assert.equal(requestCount(h, "get_invocation"), 0);
  // Once a record owned by this workspace lands, it supersedes the
  // diagnostic and the saved readers take over.
  h.emit("invocations-changed", null);
  await settle();
  await loadHistory(h, [{ ...RECORD, id: "b-run", finishedAt: 3, exitCode: 0 }], [diagB]);
  assert.equal(h.view.invocationRows[1]?.diagnostic, undefined);
  assert.equal(h.view.invocation?.diagnostic, undefined);
  assert.equal(h.view.invocation?.record.exitCode, 0);
  assert.partialDeepStrictEqual(pendingRequest(h, "get_invocation").args, {
    workspace: WS,
    id: "b-run",
  });
});

test("The Invocations page orders rows independently of Recent reply order", async () => {
  const diag = diagnostic(OTHER_RECORD.id);
  for (const recentFirst of [true, false]) {
    const h = harness(undefined, "history");
    await initReady(h);
    const recent = () =>
      pendingRequest(h, "list_invocations").reply.resolve(history([OTHER_RECORD]));
    if (recentFirst) recent();
    await settle();
    await loadMatches(h, [OTHER_RECORD, COMPLETED_RECORD], [diag]);
    if (!recentFirst) recent();
    await settle();
    assert.equal(h.view.invocationRows[0].diagnostic, diag);
    assert.equal(h.view.paletteRows[0].record, OTHER_RECORD);
    assert.equal(requestCount(h, "get_invocation"), 0);
  }
});

test("a local diagnostic retires a pending sibling detail with the same ID", async () => {
  const h = harness(undefined, "history");
  await initReady(h);
  await loadMatches(h, [OTHER_RECORD]);
  h.session.selectInvocation(OTHER_RECORD.id);
  const detail = pendingRequest(h, "get_invocation");
  const diag = diagnostic(OTHER_RECORD.id);
  h.emit("invocations-changed", null);
  await loadMatches(h, [OTHER_RECORD], [diag]);
  detail.reply.resolve({ ...COMPLETED, record: OTHER_RECORD });
  await settle();
  assert.equal(h.view.invocationRows[0].diagnostic, diag);
  assert.equal(h.view.invocation, null);
  assert.equal(h.view.detail, null);
});

test("a failed filter change keeps saved history and refreshes diagnostics until retry", async () => {
  const h = harness(Promise.resolve(coreState({ revision: 1 })), "history");
  await initReady(h);
  const other = { ...COMPLETED_RECORD, id: "c-run" };
  await loadHistory(h, [COMPLETED_RECORD, other]);
  h.session.selectInvocation(COMPLETED_RECORD.id);
  h.session.setInvocationFilter({ ...DEFAULT_FILTER, cmd: "build" });
  assert.ok(h.view.invocationRows.some((row) => row.record === other));
  const diagB = diagnostic("b-run");
  lastPendingRequest(h, "list_history").reply.resolve({
    saved: { Err: "database is locked" },
    diagnostics: [diagB],
  });
  await settle();
  assert.equal(h.view.invocation?.record, COMPLETED_RECORD);
  assert.ok(h.view.invocationRows.some((row) => row.record === other));
  assert.match(h.view.invocationsError ?? "", /database is locked/);
  const rowB = h.view.invocationRows.find((row) => row.record.id === "b-run");
  assert.equal(rowB?.diagnostic, diagB);
  assert.equal(rowB?.record.exitCode, undefined);

  h.session.loadInvocations();
  await loadHistory(h, [COMPLETED_RECORD]);
  assert.equal(h.view.invocationsError, null);
  assert.equal(h.view.invocationRows.length, 1);
  assert.equal(h.view.invocationRows[0].record, COMPLETED_RECORD);
});

test("a stale history reply cannot leak one workspace's diagnostics into another", async () => {
  const h = harness();
  await initReady(h);
  // WS's history read is in flight carrying its diagnostic.
  h.session.loadInvocations();
  await settle();
  const stale = lastPendingRequest(h, "list_invocations");
  assert.equal(stale.args?.workspace, WS);
  // The user switches to OTHER before it lands; OTHER issues its own read.
  void h.session.openWorkspace(OTHER, { include: ["//..."] });
  pendingRequest(h, "open_workspace").reply.resolve({
    workspace: OTHER,
    state: coreState({ revision: 2, workspaces: [wsEntry(WS), wsEntry(OTHER)] }),
  });
  await settle();
  stale.reply.resolve(history([RECORD], [diagnostic("a-run")]));
  await settle();
  assert.deepEqual(h.view.invocationRows, []);

  lastPendingRequest(h, "list_invocations").reply.resolve(history([OTHER_RECORD]));
  await settle();
  assert.deepEqual(h.view.invocations, [OTHER_RECORD]);
  assert.deepEqual(
    h.view.invocationRows.map(({ record }) => record),
    [OTHER_RECORD],
  );
  assert.equal(h.view.invocationsError, null);
});

test("external targets load on demand without changing the workspace index", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  assert.equal(requestCount(h, "get_target_detail"), 0);
  for (const label of ["@other//:lib", "@@other+//:lib"]) {
    h.session.select({ kind: "target", label });
    await settle();
    const request = lastPendingRequest(h, "get_target_detail");
    assert.deepEqual(request.args, { workspace: WS, label });
    const detail = targetDetail("//app:first");
    request.reply.resolve({ ...detail, target: { ...detail.target, label, pkg: "", name: "lib" } });
    await settle();
    assert.equal(h.view.targetDetail?.target.label, label);
    assert.deepEqual(h.view.snapshot, SNAPSHOT);
  }
});

test("scope change invalidates stale target results and readers name the workspace", async () => {
  const h = harness();
  await initReady(h);
  lastPendingRequest(h, "refresh").reply.resolve({ snapshot: SNAPSHOT, error: null });
  await settle();
  h.session.select({ kind: "target", label: "//app:first" });
  await settle();
  const detail = pendingRequest(h, "get_target_detail");
  assert.equal(detail.args?.workspace, WS);
  // A manual refresh under the old scope is still in flight at the change.
  h.session.refresh();
  await settle();
  const oldScopeRefresh = lastPendingRequest(h, "refresh");
  assert.deepEqual(oldScopeRefresh.args?.scope, { include: ["//app/..."] });
  // Rescoped state arrives: keep the destination but drop the snapshot and in-flight detail.
  h.emit(
    "app-state",
    coreState({
      revision: 2,
      workspaces: [wsEntry(WS, { scope: { include: ["//other/..."] } })],
    }),
  );
  await settle();
  const newScopeRefresh = lastPendingRequest(h, "refresh");
  assert.deepEqual(newScopeRefresh.args?.scope, { include: ["//other/..."] });
  assert.deepEqual(h.view.selection, { kind: "target", label: "//app:first" });
  const clearedSnapshot = h.view.snapshot;
  assert.equal(clearedSnapshot, null);
  newScopeRefresh.reply.resolve({
    snapshot: { ...SNAPSHOT, meta: { fetchedAt: 2, status: "ok" }, targets: [] },
    error: null,
  });
  await settle();
  // Late replies cannot publish: neither the old-scope refresh nor the old
  // detail may replace the new snapshot or restart the old target chain.
  oldScopeRefresh.reply.resolve({ snapshot: SNAPSHOT, error: null });
  detail.reply.resolve(targetDetail(SNAPSHOT.targets[0].label));
  await settle();
  assert.equal(h.view.snapshot?.meta.fetchedAt, 2);
  assert.equal(h.view.snapshot?.targets.length, 0);
  assert.deepEqual(h.view.selection, { kind: "target", label: "//app:first" });
  assert.equal(h.view.targetDetail, null);
  assert.equal(requestCount(h, "read_target"), 0);
});

test("a late invocation detail cannot replace the selected detail in another workspace", async () => {
  const h = harness();
  await initReady(h);
  pendingRequest(h, "list_invocations").reply.resolve(history([RECORD]));
  await settle();
  h.session.selectInvocation(RECORD.id);
  await settle();
  const detailReq = pendingRequest(h, "get_invocation");
  assert.equal(detailReq.args?.workspace, WS);
  // Switch to B while the old detail is still in flight.
  void h.session.openWorkspace(OTHER, { include: ["//..."] });
  pendingRequest(h, "open_workspace").reply.resolve({
    workspace: OTHER,
    state: coreState({
      revision: 2,
      workspaces: [wsEntry(WS), wsEntry(OTHER)],
    }),
  });
  await settle();
  assert.equal(h.view.detail, null);
  assert.equal(h.view.selectedInvocationId, null);

  await loadHistory(h, [OTHER_RECORD]);
  h.session.selectInvocation(OTHER_RECORD.id);
  await settle();
  const current = lastPendingRequest(h, "get_invocation");
  assert.deepEqual(current.args, { workspace: OTHER, id: OTHER_RECORD.id });
  const currentDetail = { ...COMPLETED, record: OTHER_RECORD };
  current.reply.resolve(currentDetail);
  await settle();

  detailReq.reply.resolve(COMPLETED);
  await settle();
  assert.deepEqual(h.view.detail, currentDetail);
  assert.equal(h.view.selectedInvocationId, OTHER_RECORD.id);
});

test("returning to a workspace refetches and the reply loads without app-state", async () => {
  const h = harness();
  await initReady(h);
  lastPendingRequest(h, "refresh").reply.resolve({ snapshot: SNAPSHOT, error: null });
  await settle();
  assert.equal(h.view.snapshot?.meta.fetchedAt, 1);
  // Switch away and back: each selection issues its own refresh.
  void h.session.openWorkspace(OTHER, { include: ["//..."] });
  pendingRequest(h, "open_workspace").reply.resolve({
    workspace: OTHER,
    state: coreState({
      revision: 2,
      workspaces: [wsEntry(WS), wsEntry(OTHER)],
    }),
  });
  await settle();
  const refreshes = requestCount(h, "refresh");
  void h.session.openWorkspace(WS, { include: ["//app/..."] });
  lastPendingRequest(h, "open_workspace").reply.resolve({
    workspace: WS,
    state: coreState({
      revision: 3,
      workspaces: [wsEntry(WS), wsEntry(OTHER)],
    }),
  });
  await settle();
  assert.equal(requestCount(h, "refresh"), refreshes + 1);
  const load = lastPendingRequest(h, "refresh");
  assert.equal(load.args?.workspace, WS);
  assert.deepEqual(load.args?.scope, { include: ["//app/..."] });
  const returnedSnapshot = { ...SNAPSHOT, meta: { ...SNAPSHOT.meta, fetchedAt: 2 } };
  load.reply.resolve({ snapshot: returnedSnapshot, error: null });
  await settle();
  assert.deepEqual(h.view.snapshot, returnedSnapshot);
});

test("canSend requires readiness, a workspace, bazel, BES, and a valid target", async () => {
  const h = harness();
  await initReady(h);
  assert.equal(canSend(h.view, "//app:first"), true);
  assert.equal(canSend({ ...h.view, core: null }, "//app:first"), false);
  assert.equal(canSend({ ...h.view, starting: true }, "//app:first"), false);
  const noBazel = { ...h.view, core: { ...READY, bazel: null } };
  assert.equal(canSend(noBazel, "//app:first"), false);
  const noBes = { ...h.view, core: { ...READY, besEndpoint: null } };
  assert.equal(canSend(noBes, "//app:first"), false);
  const noWs = { ...h.view, state: null };
  assert.equal(canSend(noWs, "//app:first"), false);
  assert.equal(canSend(h.view, "-//bad"), false);
});

test("dispose removes listeners and ignores late reads", async () => {
  const h = harness(undefined, "history");
  await initReady(h);
  await loadHistory(h, [
    { ...RECORD, id: "run-a" },
    { ...RECORD, id: "run-b" },
  ]);
  h.session.selectInvocation("run-a");
  await settle();
  const detailA = pendingRequest(h, "get_invocation");
  h.session.selectInvocation("run-b");
  await settle();
  const detailB = lastPendingRequest(h, "get_invocation");
  // Each selection issued its own saved read; A's was orphaned by B's.
  assert.equal(requestCount(h, "get_invocation"), 2);
  h.session.dispose();
  // Late replies cannot publish values or start further work.
  detailA.reply.resolve(COMPLETED);
  detailB.reply.resolve({
    ...COMPLETED,
    record: { ...COMPLETED.record, id: "run-b" },
  });
  await settle();
  assert.equal(h.listeners.size, 0);
  assert.equal(h.view.detail, null);
  assert.equal(requestCount(h, "get_invocation"), 2);
});

test("unmount during listener registration immediately cleans the late subscription", async () => {
  const registered = deferred<() => void>();
  let removed = 0;
  let invoked = false;
  const session = createSession(
    {
      listen: () => registered.promise,
      invoke: async <T>() => {
        invoked = true;
        return coreState() as T;
      },
    },
    () => {},
  );
  const initialized = session.init();
  session.dispose();
  registered.resolve(() => {
    removed++;
  });
  await initialized;
  assert.equal(removed, 1);
  assert.equal(invoked, false);
});

test("failed state subscription removes the history subscription", async () => {
  let view = emptyView();
  const removed: string[] = [];
  const session = createSession(
    {
      listen: async (name) => {
        if (name === "app-state") throw new Error("state listener unavailable");
        return () => removed.push(name);
      },
      invoke: async <T>() => coreState() as T,
    },
    (next) => {
      view = next;
    },
  );
  await session.init();
  assert.deepEqual(removed, ["invocations-changed"]);
  assert.match(view.error ?? "", /state listener unavailable/);
  session.dispose();
});

test("outstanding refresh replies cannot overwrite the latest workspace's snapshot", async () => {
  const h = harness(
    Promise.resolve(coreState({ revision: 2, workspaces: [wsEntry(WS), wsEntry(OTHER)] })),
  );
  await initReady(h);
  await loadSnapshot(h);
  h.session.select({ kind: "target", label: "//app:first" });
  await settle();
  // A manual refresh stays in flight across both workspace switches.
  h.session.refresh();
  await settle();
  const abandonedA = lastPendingRequest(h, "refresh");
  assert.equal(abandonedA.args?.workspace, WS);
  void h.session.openWorkspace(OTHER, { include: ["//..."] });
  pendingRequest(h, "open_workspace").reply.resolve({
    workspace: OTHER,
    state: coreState({
      revision: 3,
      workspaces: [wsEntry(WS), wsEntry(OTHER)],
    }),
  });
  await settle();
  const staleB = lastPendingRequest(h, "refresh");
  assert.equal(staleB.args?.workspace, OTHER);
  void h.session.openWorkspace(WS, { include: ["//app/..."] });
  lastPendingRequest(h, "open_workspace").reply.resolve({
    workspace: WS,
    state: coreState({
      revision: 4,
      workspaces: [wsEntry(WS), wsEntry(OTHER)],
    }),
  });
  await settle();
  const currentA = lastPendingRequest(h, "refresh");
  assert.equal(currentA.args?.workspace, WS);
  assert.deepEqual(currentA.args?.scope, { include: ["//app/..."] });
  // Older replies and errors are dropped; only the newest A reply lands.
  staleB.reply.resolve({ snapshot: null, error: { exitCode: 1, summary: "stale B" } });
  abandonedA.reply.reject(new Error("old A failed"));
  await settle();
  const droppedSnapshot = h.view.snapshot;
  assert.equal(droppedSnapshot, null);
  assert.equal(h.view.snapshotError, null);
  currentA.reply.resolve({ snapshot: SNAPSHOT, error: null });
  await settle();
  assert.equal(h.view.snapshot?.meta.fetchedAt, 1);
  assert.equal(h.view.snapshotError, null);
});

test("opening a target directly adds one visit and Query restores each command kind", async () => {
  const h = harness(undefined, "workspace");
  await initReady(h);
  h.session.showPage("query");
  h.session.setQueryKind("cquery");
  h.session.select({ kind: "target", label: "//app:first" });
  h.session.setShowBuild(true);
  h.session.showPage("query");
  h.session.setQueryKind("aquery");
  h.session.navigate("back");
  assert.equal(h.view.page, "targets");
  assert.ok(h.view.targetBuild);
  h.session.navigate("back");
  assert.equal(h.view.page, "query");
  assert.equal(h.view.queryKind, "cquery");
  h.session.setQueryKind("query");
  h.session.navigate("back");
  assert.equal(h.view.page, "workspace");
  assert.equal(h.view.canGoBack, false);
  h.session.navigate("forward");
  assert.equal(h.view.queryKind, "query");
  h.session.navigate("forward");
  h.session.navigate("forward");
  assert.equal(h.view.queryKind, "aquery");
});

test("a chart day links two visits to Invocations without losing the chart breakdown", async () => {
  const h = harness();
  await initReady(h);
  h.session.showPage("history");
  h.session.setInvocationFilter({ ...DEFAULT_FILTER, status: "running" });
  h.session.showPage("analytics");
  h.session.setAnalyticsFilter({ ...DEFAULT_FILTER, outcome: "failed" });
  const { analyticsFilter, invocations } = h.view;
  h.session.setBreakdown("workspace");
  assert.equal(h.view.analyticsFilter, analyticsFilter);
  assert.equal(h.view.invocations, invocations);
  h.session.openHistoryDay("2026-11-01");
  const day = { ...DEFAULT_FILTER, start: "2026-11-01", end: "2026-11-01", outcome: "failed" };
  assert.deepEqual(h.view.invocationFilter, day);
  h.session.navigate("back");
  assert.equal(h.view.page, "analytics");
  h.session.setBreakdown("result");
  h.session.navigate("back");
  assert.equal(h.view.invocationFilter.status, "running");
  h.session.navigate("forward");
  assert.equal(h.view.breakdown, "result");
  assert.equal(h.view.analyticsFilter.outcome, "failed");
  h.session.navigate("forward");
  assert.deepEqual(h.view.invocationFilter, day);
});

test("the menu retains both filters after the visits are evicted", async () => {
  const h = harness();
  await initReady(h);
  h.session.showPage("history");
  h.session.setInvocationFilter({ ...DEFAULT_FILTER, status: "running" });
  h.session.showPage("analytics");
  h.session.setAnalyticsFilter({ ...DEFAULT_FILTER, cmd: "test" });
  for (let i = 0; i < 102; i++) h.session.select({ kind: "package", path: String(i) });
  h.session.showPage("history");
  assert.equal(h.view.invocationFilter.status, "running");
  h.session.showPage("analytics");
  assert.equal(h.view.analyticsFilter.cmd, "test");
});

test("the list and each distinct invocation have separate navigation entries", async () => {
  const h = harness();
  await initReady(h);
  h.session.showPage("history");
  await loadMatches(h, [RECORD, OTHER_RECORD]);
  h.session.selectInvocation(RECORD.id);
  h.session.selectInvocation(RECORD.id);
  h.session.selectInvocation(OTHER_RECORD.id);
  h.session.navigate("back");
  assert.equal(h.view.selectedInvocationId, RECORD.id);
  h.session.navigate("back");
  assert.equal(h.view.page, "history");
  assert.equal(h.view.selectedInvocationId, null);
  h.session.navigate("back");
  assert.equal(h.view.page, "targets");
  h.session.navigate("forward");
  assert.equal(lastPendingRequest(h, "list_history").args?.selectedId, null);
  h.session.navigate("forward");
  assert.equal(h.view.selectedInvocationId, RECORD.id);
  h.session.navigate("forward");
  assert.equal(h.view.selectedInvocationId, OTHER_RECORD.id);
});

test("the Invocations menu opens the filtered list, while Back restores details", async () => {
  const h = harness();
  await initReady(h);
  h.session.showPage("history");
  const filter = { ...DEFAULT_FILTER, cmd: "build" };
  h.session.setInvocationFilter(filter);
  await loadMatches(h, [COMPLETED_RECORD]);
  h.session.selectInvocation(COMPLETED_RECORD.id);
  h.session.setInvocationTab("Logs");
  h.session.showPage("analytics");

  h.session.showPage("history");
  assert.equal(h.view.selectedInvocationId, null);
  assert.deepEqual(h.view.invocationFilter, filter);
  assert.equal(requestCount(h, "get_invocation"), 1);
  h.session.navigate("back");
  assert.equal(h.view.page, "analytics");
  h.session.navigate("back");
  assert.equal(h.view.selectedInvocationId, COMPLETED_RECORD.id);
  assert.equal(h.view.invocationTab, "Logs");
});

test("Returning to Invocations restores an unselected list even if the first row has changed", async () => {
  const h = harness();
  await initReady(h);
  h.session.showPage("history");
  await loadMatches(h, [RECORD]);
  h.session.showPage("analytics");
  h.session.navigate("back");
  assert.equal(lastPendingRequest(h, "list_history").args?.selectedId, null);
  await loadMatches(h, [OTHER_RECORD, RECORD]);
  assert.equal(h.view.selectedInvocationId, null);
  h.session.setInvocationFilter({ ...DEFAULT_FILTER, cmd: "test" });
  h.session.navigate("forward");
  h.session.navigate("back");
  assert.equal(lastPendingRequest(h, "list_history").args?.selectedId, null);
});

test("Back never attaches another owner's Console to a reused invocation ID", async () => {
  const h = harness();
  await initReady(h);
  await loadHistory(h, [OTHER_RECORD]);
  h.session.selectInvocation(OTHER_RECORD.id);
  const opened = h.session.openWorkspace(OTHER, { include: ["//..."] });
  pendingRequest(h, "open_workspace").reply.resolve({
    workspace: OTHER,
    state: coreState({
      revision: 2,
      workspaces: [wsEntry(WS), wsEntry(OTHER)],
      invocations: [owned(OTHER_RECORD.id, WS)],
    }),
  });
  await opened;
  h.session.navigate("back");
  assert.partialDeepStrictEqual(lastPendingRequest(h, "list_history").args, {
    workspace: WS,
    selectedId: OTHER_RECORD.id,
  });
  await loadMatches(h, []);
  assert.equal(h.view.invocation, null);
  h.session.stop(OTHER_RECORD.id);
  assert.equal(requestCount(h, "stop_invocation"), 0);
});

test("Back restores module keys without loading the graph and reports vanished keys", async () => {
  const h = harness();
  await initReady(h);
  h.session.showPage("modules");
  const loaded = h.session.loadModules();
  const node = {
    key: "dep@1",
    name: "dep",
    version: "1",
    dependencies: [],
  };
  const graph = { ...MODULES_SNAPSHOT, root: { ...MODULES_SNAPSHOT.root, dependencies: [node] } };
  pendingRequest(h, "get_modules").reply.resolve(graph);
  await loaded;
  h.session.selectModule(node.key);
  h.session.selectModule(node.key);
  h.session.navigate("back");
  assert.equal(h.view.modules?.selected, null);
  h.session.navigate("forward");
  assert.equal(h.view.modules?.selected, node);
  const opened = h.session.openWorkspace(OTHER, { include: ["//..."] });
  pendingRequest(h, "open_workspace").reply.resolve({
    workspace: OTHER,
    state: coreState({ revision: 2, workspaces: [wsEntry(WS), wsEntry(OTHER)] }),
  });
  await opened;
  h.session.navigate("back");
  assert.equal(h.view.modules?.selected, null);
  assert.equal(h.view.missingModule, null);
  assert.equal(requestCount(h, "get_modules"), 1);
  h.session.navigate("back");
  const restored = h.session.loadModules();
  h.session.navigate("forward");
  lastPendingRequest(h, "get_modules").reply.resolve(graph);
  await restored;
  assert.equal(h.view.modules?.selected, node);
  const reload = h.session.loadModules();
  lastPendingRequest(h, "get_modules").reply.resolve(MODULES_SNAPSHOT);
  await reload;
  h.session.showPage("workspace");
  h.session.navigate("back");
  assert.equal(h.view.missingModule, node.key);
  h.session.showPage("workspace");
  h.session.showPage("modules");
  assert.equal(h.view.missingModule, null);
  assert.equal(h.view.modules?.selected, null);
  assert.equal(requestCount(h, "get_modules"), 3);
});

test("explorer history skips repeats and drops forward entries on a new selection", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  const pkg = { kind: "package", path: "app" } as const;
  const first = { kind: "target", label: "//app:first" } as const;
  h.session.select(pkg);
  assert.equal(h.view.canGoBack, true);
  h.session.select(first);
  h.session.select({ ...first });
  h.session.navigate("back");
  assert.deepEqual(h.view.selection, pkg);
  h.session.navigate("back");
  assert.equal(h.view.selection, null);
  assert.equal(h.view.canGoBack, false);
  h.session.navigate("forward");
  assert.equal(h.view.canGoForward, true);
  h.session.select({ ...pkg });
  h.session.navigate("forward");
  assert.deepEqual(h.view.selection, first);
  h.session.navigate("back");
  h.session.select({ kind: "target", label: "//app:second" });
  assert.equal(h.view.canGoForward, false);
  h.session.navigate("forward");
  assert.deepEqual(h.view.selection, { kind: "target", label: "//app:second" });
});

test("Back and Forward restore the tab and BUILD preference for each visit", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  const first = { kind: "target", label: "//app:first" } as const;
  h.session.select(first);
  h.session.setShowBuild(true);
  h.session.select({ kind: "target", label: "//app:second" });
  assert.equal(h.view.targetBuild, null);
  h.session.setTargetTab("actions");
  h.session.navigate("back");
  assert.deepEqual(h.view.selection, first);
  assert.ok(h.view.targetBuild);
  assert.equal(h.view.targetTab, "definition");
  h.session.select({ ...first });
  assert.ok(h.view.targetBuild);
  h.session.setShowBuild(false);
  h.session.setTargetTab("configured");
  h.session.navigate("forward");
  assert.equal(h.view.targetTab, "actions");
  h.session.navigate("back");
  assert.equal(h.view.targetBuild, null);
  assert.equal(h.view.targetTab, "configured");
  assert.equal(h.view.canGoBack, true);

  // Selecting the second target from the tree instead of Forward starts a new visit.
  h.session.select({ kind: "target", label: "//app:second" });
  assert.equal(h.view.targetTab, "definition");
});

test("refresh retains a missing selection between back and forward entries", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  const pkg = { kind: "package", path: "app" } as const;
  const first = { kind: "target", label: "//app:first" } as const;
  h.session.select(pkg);
  h.session.select({ kind: "target", label: "//app:second" });
  h.session.select(first);
  h.session.navigate("back");
  h.session.refresh();
  lastPendingRequest(h, "refresh").reply.resolve({
    snapshot: { ...SNAPSHOT, targets: SNAPSHOT.targets.slice(0, 1) },
    error: null,
  });
  await settle();
  assert.deepEqual(h.view.selection, { kind: "target", label: "//app:second" });
  assert.equal(h.view.canGoBack, true);
  assert.equal(h.view.canGoForward, true);
  h.session.navigate("forward");
  assert.deepEqual(h.view.selection, first);
  h.session.navigate("back");
  assert.deepEqual(h.view.selection, { kind: "target", label: "//app:second" });
  h.session.navigate("back");
  assert.deepEqual(h.view.selection, pkg);
});

test("reload keeps an existing package selected, including a grouping directory", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  const selection = { kind: "package", path: "app" } as const;
  h.session.select({ kind: "target", label: "//app:first" });
  h.session.select(selection);
  const beforeRefresh = h.selections.length;
  h.session.refresh();
  assert.deepEqual(h.view.selection, selection);
  assert.equal(h.view.snapshot?.targets[0].pkg, "app");
  await loadSnapshot(h);
  assert.deepEqual(h.view.selection, selection);
  for (const published of h.selections.slice(beforeRefresh)) {
    assert.deepEqual(published, selection, "reload must not briefly publish the root");
  }

  async function replaceTargets(pkg: string) {
    h.session.refresh();
    assert.deepEqual(h.view.selection, selection);
    const target = { ...SNAPSHOT.targets[0], pkg, label: `//${pkg}:first` };
    lastPendingRequest(h, "refresh").reply.resolve({
      snapshot: { ...SNAPSHOT, targets: [target] },
      error: null,
    });
    await settle();
  }
  assert.equal(h.view.canGoBack, true);
  await replaceTargets("app/lib");
  assert.equal(h.view.canGoBack, true);
  assert.deepEqual(h.view.selection, selection);
  await replaceTargets("apple");
  assert.deepEqual(h.view.selection, selection);
});

test("Back restores the package only in its original workspace", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.select({ kind: "target", label: "//app:first" });
  h.session.select({ kind: "package", path: "app" });
  h.session.refresh();
  const abandoned = lastPendingRequest(h, "refresh");
  void h.session.openWorkspace(OTHER, { include: ["//..."] });
  pendingRequest(h, "open_workspace").reply.resolve({
    workspace: OTHER,
    state: coreState({ revision: 2, workspaces: [wsEntry(WS), wsEntry(OTHER)] }),
  });
  await settle();
  assert.equal(h.view.selection, null);
  assert.equal(h.view.canGoBack, true);
  const otherSnapshot: TargetIndex = { meta: { fetchedAt: 2, status: "ok" }, targets: [] };
  lastPendingRequest(h, "refresh").reply.resolve({ snapshot: otherSnapshot, error: null });
  await settle();
  assert.deepEqual(h.view.snapshot, otherSnapshot);
  abandoned.reply.resolve({ snapshot: SNAPSHOT, error: null });
  await settle();
  assert.equal(h.view.state?.workspace, OTHER);
  assert.deepEqual(h.view.snapshot, otherSnapshot);
  assert.equal(h.view.selection, null);
  h.session.navigate("back");
  assert.equal(h.view.state?.workspace, WS);
  assert.deepEqual(h.view.selection, { kind: "package", path: "app" });
});

test("Back and Forward restore the workspace and scope without reopening either repository", async () => {
  const h = harness();
  await initReady(h);
  const target = { kind: "target", label: "//app:first" } as const;
  h.session.select(target);
  h.session.setShowBuild(true);
  const scope = { include: ["//..."] };
  const opened = h.session.openWorkspace(OTHER, scope);
  const state = coreState({
    revision: 2,
    lastWorkspace: OTHER,
    workspaces: [wsEntry(WS), wsEntry(OTHER, { scope })],
  });
  pendingRequest(h, "open_workspace").reply.resolve({ workspace: OTHER, state });
  await opened;
  h.session.select(target);
  h.session.navigate("back");
  assert.equal(h.view.selection, null);
  h.session.navigate("back");
  assert.equal(h.view.state?.workspace, WS);
  assert.equal(h.view.core?.lastWorkspace, OTHER);
  assert.ok(h.view.targetBuild);
  assert.deepEqual(lastPendingRequest(h, "refresh").args, {
    workspace: WS,
    scope: { include: ["//app/..."] },
  });
  await loadSnapshot(h);
  assert.deepEqual(lastPendingRequest(h, "get_target_detail").args, {
    workspace: WS,
    label: target.label,
  });
  h.session.start("build", target.label);
  assert.equal(pendingRequest(h, "start_invocation").args?.workspace, WS);
  h.session.navigate("forward");
  assert.deepEqual(lastPendingRequest(h, "refresh").args, { workspace: OTHER, scope });
  h.session.navigate("forward");
  await loadSnapshot(h);
  assert.equal(lastPendingRequest(h, "get_target_detail").args?.workspace, OTHER);
  pendingRequest(h, "start_invocation").reply.resolve({ id: "late", state });
  await settle();
  assert.equal(h.view.page, "targets");
  assert.equal(h.view.targetBuild, null);
  assert.equal(requestCount(h, "start_invocation"), 1);
  assert.equal(requestCount(h, "open_workspace"), 1);
});

test("Back supersedes a pending scope save and refuses a now unregistered Forward destination", async () => {
  const h = harness();
  await initReady(h);
  const scope = { include: ["//..."] };
  const opened = h.session.openWorkspace(OTHER, scope);
  const state = coreState({ revision: 2, workspaces: [wsEntry(WS), wsEntry(OTHER)] });
  pendingRequest(h, "open_workspace").reply.resolve({ workspace: OTHER, state });
  await opened;
  const saving = h.session.openWorkspace(OTHER, scope);
  h.session.navigate("back");
  lastPendingRequest(h, "open_workspace").reply.resolve({ workspace: OTHER, state });
  assert.equal(await saving, false);
  assert.equal(h.view.state?.workspace, WS);
  h.emit("app-state", coreState({ revision: 3 }));
  h.session.navigate("forward");
  assert.match(h.view.error ?? "", /Not Found.*other/);
  assert.equal(h.view.state?.workspace, WS);
  assert.equal(h.view.canGoForward, true);
});

test("refreshing on another page defers target detail until Targets opens", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.select({ kind: "target", label: "//app:first" });
  pendingRequest(h, "get_target_detail").reply.resolve(targetDetail("//app:first"));
  await settle();

  h.session.showPage("query");
  h.session.refresh();
  await loadSnapshot(h);
  assert.equal(requestCount(h, "get_target_detail"), 1);

  h.session.showPage("targets");
  assert.equal(requestCount(h, "get_target_detail"), 2);
  assert.equal(lastPendingRequest(h, "get_target_detail").args?.label, "//app:first");
});

test("an accepted refresh re-reads the selected target even when fetchedAt is unchanged", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.select({ kind: "target", label: "//app:first" });
  await settle();
  const staleDetail = pendingRequest(h, "get_target_detail");
  h.session.refresh();
  await settle();
  lastPendingRequest(h, "refresh").reply.resolve({
    snapshot: { ...SNAPSHOT, meta: { fetchedAt: 1, status: "ok" } },
    error: null,
  });
  await settle();
  staleDetail.reply.resolve(targetDetail("//app:first"));
  await settle();
  const droppedDetail = h.view.targetDetail;
  assert.equal(droppedDetail, null);
  const freshDetail = lastPendingRequest(h, "get_target_detail");
  assert.equal(freshDetail.args?.label, "//app:first");
  freshDetail.reply.resolve(targetDetail("//app:first"));
  await settle();
  assert.equal(h.view.targetDetail?.target.label, "//app:first");
});

test("a failed foreground start shows the error and restores send readiness", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.start("build", "//app:first");
  await settle();
  pendingRequest(h, "start_invocation").reply.reject(new Error("spawn failed"));
  await settle();
  assert.match(h.view.error ?? "", /spawn failed/);
  assert.equal(h.view.starting, false);
  assert.equal(h.view.page, "targets");
  assert.equal(canSend(h.view, "//app:first"), true);
});

test("a failed A start cannot clear B's pending start", async () => {
  const h = harness(
    Promise.resolve(coreState({ revision: 2, workspaces: [wsEntry(WS), wsEntry(OTHER)] })),
  );
  await initReady(h);
  await loadSnapshot(h);
  h.session.start("build", "//app:first");
  await settle();
  const aStart = pendingRequest(h, "start_invocation");
  assert.equal(aStart.args?.workspace, WS);
  void h.session.openWorkspace(OTHER, { include: ["//..."] });
  pendingRequest(h, "open_workspace").reply.resolve({
    workspace: OTHER,
    state: coreState({
      revision: 3,
      workspaces: [wsEntry(WS), wsEntry(OTHER)],
    }),
  });
  await settle();
  await loadSnapshot(h);
  h.session.start("build", "//app:first");
  await settle();
  const bStart = lastPendingRequest(h, "start_invocation");
  assert.equal(bStart.args?.workspace, OTHER);
  aStart.reply.reject(new Error("spawn failed"));
  await settle();
  assert.equal(h.view.starting, true);
  assert.equal(
    h.view.error,
    `Could not start bazel build //app:first in ${WS}: Error: spawn failed`,
  );
  bStart.reply.resolve({ id: "inv-b", state: READY });
  await settle();
  assert.equal(h.view.page, "history");
  assert.equal(h.view.selectedInvocationId, "inv-b");
});

test("a start reply after release renders the saved result and reads for the same id", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  await loadHistory(h, []);
  h.session.start("build", "//app:first");
  await settle();
  const start = pendingRequest(h, "start_invocation");
  // The worker already finished: its entry arrived and left, and history
  // carries the completed record before the start reply lands.
  h.emit("app-state", coreState({ revision: 2, invocations: [owned("inv-x", WS)] }));
  await settle();
  h.emit("app-state", coreState({ revision: 3, invocations: [] }));
  await settle();
  h.emit("invocations-changed", null);
  await settle();
  await loadHistory(h, [{ ...RECORD, id: "inv-x", finishedAt: 2, exitCode: 0 }]);
  start.reply.resolve({ id: "inv-x", state: READY });
  await settle();
  assert.equal(h.view.page, "history");
  assert.equal(h.view.selectedInvocationId, "inv-x");
  assert.equal(h.view.invocation?.record.exitCode, 0);
  assert.equal(h.view.invocation?.zelithOwnedInvocation, undefined);
  const detail = pendingRequest(h, "get_invocation");
  assert.equal(detail.args?.workspace, WS);
  assert.equal(detail.args?.id, "inv-x");
});

test("a live Console suppresses saved reads until the entry is released", async () => {
  const live = owned("a-run", WS);
  const h = harness(Promise.resolve(coreState({ revision: 2, invocations: [live] })));
  await initReady(h);
  await loadHistory(h, [
    { ...RECORD, id: "a-run", finishedAt: 2, exitCode: 0 },
    { ...RECORD, id: "old-1" },
  ]);
  // Live entries pin first and prefer their saved record for display.
  assert.equal(h.view.invocationRows.length, 2);
  assert.equal(h.view.invocationRows[0]?.zelithOwnedInvocation?.id, "a-run");
  assert.equal(h.view.invocationRows[0]?.record.finishedAt, 2);
  assert.equal(h.view.invocationRows[1]?.record.id, "old-1");
  assert.equal(h.view.invocationRows[1]?.zelithOwnedInvocation, undefined);
  h.session.selectInvocation("a-run");
  await settle();
  assert.equal(h.view.invocation?.zelithOwnedInvocation?.console, true);
  // The BEP record exists, but the live Console keeps saved reads ineligible.
  assert.equal(requestCount(h, "get_invocation"), 0);
  h.emit("app-state", coreState({ revision: 3, invocations: [] }));
  await settle();
  assert.equal(h.view.invocation?.record.exitCode, 0);
  assert.equal(h.view.invocation?.zelithOwnedInvocation, undefined);
  assert.equal(h.view.page, "history");
  assert.equal(h.view.selectedInvocationId, "a-run");
  const detail = pendingRequest(h, "get_invocation");
  assert.equal(detail.args?.workspace, WS);
  assert.equal(detail.args?.id, "a-run");
});

test("saved reads require the record in history, not just an owned entry", async () => {
  const h = harness(
    Promise.resolve(
      coreState({
        revision: 2,
        invocations: [owned("q-1", WS, { cmd: "query", console: false })],
      }),
    ),
  );
  await initReady(h);
  await loadHistory(h, []);
  h.session.selectInvocation("q-1");
  await settle();
  assert.equal(h.view.page, "history");
  assert.equal(h.view.selectedInvocationId, "q-1");
  assert.equal(h.view.invocation?.zelithOwnedInvocation?.id, "q-1");
  assert.equal(requestCount(h, "get_invocation"), 0);
});

test("releasing an invocation elsewhere never moves the current destination", async () => {
  const live = owned("a-run", WS);
  const h = harness(Promise.resolve(coreState({ revision: 2, invocations: [live] })));
  await initReady(h);
  h.session.selectInvocation("a-run");
  await settle();
  h.session.showPage("query");
  h.emit("app-state", coreState({ revision: 3, invocations: [] }));
  await settle();
  assert.equal(h.view.page, "query");
  assert.equal(h.view.invocation, null);
});

test("rapid target selection queues the newest target without concurrent detail reads", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.select({ kind: "target", label: "//app:first" });
  await settle();
  const first = pendingRequest(h, "get_target_detail");
  assert.equal(first.args?.label, "//app:first");
  h.session.select({ kind: "target", label: "//app:second" });
  h.session.select({ kind: "target", label: "//app:first" });
  await settle();
  // The newest selection waits; no second detail call runs concurrently.
  assert.equal(requestCount(h, "get_target_detail"), 1);
  const stale = targetDetail("//app:first");
  stale.ruleClassInfo = { docString: "Stale docs" };
  first.reply.resolve(stale);
  await settle();
  assert.equal(h.view.targetDetail, null);
  // The stale detail never launches tab reads for the old context.
  assert.equal(requestCount(h, "read_target"), 0);
  const latest = lastPendingRequest(h, "get_target_detail");
  assert.equal(latest.args?.label, "//app:first");
  latest.reply.resolve(targetDetail("//app:first"));
  await settle();
  // Definition is the default tab: the static detail alone is enough and no
  // configured/actions read runs until its tab activates.
  assert.equal(requestCount(h, "read_target"), 0);
  assert.deepEqual(h.view.targetDetail, targetDetail("//app:first"));
  assert.equal(requestCount(h, "get_target_detail"), 2);
  assert.deepEqual(h.view.selection, { kind: "target", label: "//app:first" });
});

test("a package read waits for the retired target detail", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.select({ kind: "target", label: "//app:first" });
  await settle();
  const detail = pendingRequest(h, "get_target_detail");
  h.session.select({ kind: "package", path: "app" });
  await settle();
  assert.deepEqual(h.view.selection, { kind: "package", path: "app" });
  assert.equal(requestCount(h, "get_package_targets"), 0);
  detail.reply.resolve(targetDetail("//app:first"));
  await settle();
  assert.equal(h.view.targetDetail, null);
  assert.equal(h.view.targetDetailError, null);
  assert.equal(requestCount(h, "get_target_detail"), 1);
  assert.equal(requestCount(h, "read_target"), 0);
  const request = pendingRequest(h, "get_package_targets");
  assert.deepEqual(request.args, { workspace: WS, path: "app" });
  const rows = [{ type: "SOURCE_FILE", sourceFile: { name: "//app:BUILD" } }];
  request.reply.resolve(rows);
  await settle();
  assert.deepEqual(h.view.packageTargets, rows);
});

test("package reads discard retired results, retry and open rules outside the sidebar", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  const pkg = { kind: "package", path: "app" } as const;
  h.session.select(pkg);
  const stale = pendingRequest(h, "get_package_targets");
  h.session.select({ kind: "target", label: "//app:first" });
  h.session.navigate("back");
  stale.reply.resolve([{ type: "SOURCE_FILE", sourceFile: { name: "//app:old" } }]);
  await settle();
  assert.equal(h.view.packageTargets, null);
  assert.equal(requestCount(h, "get_package_targets"), 2);
  lastPendingRequest(h, "get_package_targets").reply.reject(new Error("load failed"));
  await settle();
  assert.match(h.view.packageError ?? "", /load failed/);
  h.session.select(pkg);
  const label = "//app:unlisted";
  const rows = [{ type: "RULE", rule: { name: label, ruleClass: "cc_library" } }];
  lastPendingRequest(h, "get_package_targets").reply.resolve(rows);
  await settle();
  assert.deepEqual(h.view.packageTargets, rows);
  assert.equal(h.view.packageError, null);
  h.session.select({ kind: "target", label, fromPackage: true });
  assert.equal(pendingRequest(h, "get_target_detail").args?.label, label);
  assert.equal(h.view.packageTargets, null);
  assert.deepEqual(h.view.snapshot, SNAPSHOT);
});

test("BUILD queries a quoted external label once and retries a failed read", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  const label = "@@other+//:lib";
  h.session.select({ kind: "target", label });
  await settle();
  const detail = targetDetail("//app:first");
  pendingRequest(h, "get_target_detail").reply.resolve({
    ...detail,
    target: { ...detail.target, label },
  });
  await settle();
  assert.equal(requestCount(h, "run_query"), 0);
  h.session.setShowBuild(true);
  const first = pendingRequest(h, "run_query");
  assert.deepEqual(first.args?.request, {
    workspace: WS,
    kind: "query",
    expr: '"@@other+//:lib"',
    output: "build",
  });
  first.reply.resolve({ exitCode: 1, stderrTail: "query failed" });
  await settle();
  const failed = h.view.targetBuild;
  assert.equal(failed?.phase, "failed");
  assert.match(failed.error, /query failed/);
  h.session.setShowBuild(false);
  h.session.setShowBuild(true);
  lastPendingRequest(h, "run_query").reply.resolve({ exitCode: 0, stdout: "cc_library()" });
  await settle();
  h.session.setShowBuild(false);
  h.session.setShowBuild(true);
  assert.deepEqual(h.view.targetBuild, { phase: "ready", value: "cc_library()" });
  assert.equal(requestCount(h, "run_query"), 2);
});

test("a late BUILD reply cannot replace a new target", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.select({ kind: "target", label: "//app:first" });
  await settle();
  pendingRequest(h, "get_target_detail").reply.resolve(targetDetail("//app:first"));
  await settle();
  h.session.setShowBuild(true);
  h.session.select({ kind: "target", label: "//app:second" });
  pendingRequest(h, "run_query").reply.resolve({ exitCode: 0, stdout: "stale" });
  await settle();
  assert.equal(h.view.targetBuild, null);
  const second = lastPendingRequest(h, "get_target_detail");
  assert.equal(second.args?.label, "//app:second");
  second.reply.resolve(targetDetail("//app:second"));
  await settle();
  h.session.setShowBuild(true);
  assert.deepEqual(h.view.targetBuild, { phase: "loading", value: null });
});

test("Rule class shares Definition detail. Only Configured and Actions read the target again", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.select({ kind: "target", label: "//app:first" });
  await settle();
  pendingRequest(h, "get_target_detail").reply.resolve(targetDetail("//app:first"));
  await settle();
  assert.equal(h.view.targetDetail?.target.label, "//app:first");
  assert.equal(h.view.targetTab, "definition");
  h.session.setTargetTab("ruleClass");
  await settle();
  assert.equal(h.view.targetTab, "ruleClass");
  assert.equal(requestCount(h, "get_target_detail"), 1);
  assert.equal(requestCount(h, "run_query"), 0);
  assert.equal(requestCount(h, "read_target"), 0);

  h.session.setTargetTab("configured");
  await settle();
  const configured = lastRead(h, "configured");
  assert.equal(configured.args?.workspace, WS);
  assert.equal(configured.args?.label, "//app:first");
  assert.equal(configured.args?.flags, "");
  await resolveConfigured(h);
  assert.deepEqual(h.view.targetTabData, CONFIGURED_DATA);
  assert.equal(requestCount(h, "read_target"), 1);

  h.session.setTargetTab("actions");
  await settle();
  const actions = lastRead(h, "actions");
  assert.equal(actions.args?.label, "//app:first");
  assert.equal(actions.args?.flags, "");
  await resolveActions(h);
  assert.deepEqual(h.view.targetTabData, ACTIONS_DATA);
  assert.equal(requestCount(h, "read_target"), 2);
});

test("following a configured dependency keeps its configuration and options across tabs and history", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  const root = "//app:first";
  const label = "//app:second";
  const context = { root, checksum: CONFIGURATION.checksum };
  async function resolveDetail(label: string) {
    const detail = lastPendingRequest(h, "get_target_detail");
    assert.deepEqual(detail.args, { workspace: WS, label });
    detail.reply.resolve(targetDetail(label));
    await settle();
  }

  h.session.select({ kind: "target", label: root });
  await resolveDetail(root);
  await applyFlags(h, "--config=opt");
  h.session.setTargetTab("configured");
  await resolveConfigured(h);

  h.session.select({ kind: "target", label, context });
  assert.equal(h.view.targetTab, "configured");
  await resolveDetail(label);
  assert.deepEqual(lastRead(h, "configured").args?.context, context);
  assert.equal(lastRead(h, "configured").args?.flags, "--config=opt");
  await resolveConfigured(h);
  h.session.setTargetTab("actions");
  assert.deepEqual(lastRead(h, "actions").args?.context, context);
  await resolveActions(h);

  h.session.navigate("back");
  await applyFlags(h, "--config=dbg");
  await resolveDetail(root);
  assert.equal(lastRead(h, "configured").args?.context, undefined);
  await resolveConfigured(h);
  h.session.navigate("forward");
  await resolveDetail(label);
  assert.equal(lastRead(h, "actions").args?.flags, "--config=opt");
  assert.deepEqual(lastRead(h, "actions").args?.context, context);
  await resolveActions(h);

  await applyFlags(h, "--config=dbg");
  assert.deepEqual(h.view.selection, { kind: "target", label });
  assert.equal(lastRead(h, "actions").args?.context, undefined);
  assert.equal(lastRead(h, "actions").args?.flags, "--config=dbg");
});

test("discarded and late Actions results release only their own native graph", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.select({ kind: "target", label: "//app:first" });
  await settle();
  pendingRequest(h, "get_target_detail").reply.resolve(targetDetail("//app:first"));
  await settle();
  h.session.setTargetTab("actions");
  await settle();
  await resolveActions(h);
  await applyFlags(h, "--config=opt");
  const released = () =>
    h.pending.filter((r) => r.command === "release_actions").map((r) => r.args?.id);
  assert.deepEqual(released(), [ACTIONS_DATA.actions.id]);
  h.session.setTargetTab("definition");
  await resolveActions(h, 13);
  assert.deepEqual(released(), [ACTIONS_DATA.actions.id, 13]);
  h.session.setTargetTab("actions");
  await settle();
  await resolveActions(h, 14);
  h.session.dispose();
  assert.deepEqual(released(), [ACTIONS_DATA.actions.id, 13, 14]);
});

test("applyTargetFlags reloads the active tab, even for unchanged flags", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.select({ kind: "target", label: "//app:first" });
  await settle();
  pendingRequest(h, "get_target_detail").reply.resolve(targetDetail("//app:first"));
  await settle();
  h.session.setTargetTab("actions");
  await settle();
  await resolveActions(h);
  assert.deepEqual(h.view.targetTabData, ACTIONS_DATA);

  // Re-applying the same flags still reloads the active tab.
  await applyFlags(h, "");
  const reloaded = lastRead(h, "actions");
  assert.equal(reloaded.args?.flags, "");
  await resolveActions(h);

  // New flags reach the next Actions read.
  await applyFlags(h, "--config=opt");
  const flagged = lastRead(h, "actions");
  assert.equal(flagged.args?.flags, "--config=opt");
  await resolveActions(h);
  assert.equal(h.view.targetFlags, "--config=opt");
  assert.equal(requestCount(h, "read_target"), 3);
});

test("flags stored on Definition reach the next tab when it opens", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.select({ kind: "target", label: "//app:first" });
  await settle();
  pendingRequest(h, "get_target_detail").reply.resolve(targetDetail("//app:first"));
  await settle();
  // Applying flags on Definition issues no tab read by itself.
  await applyFlags(h, "--config=opt");
  assert.equal(h.view.targetFlags, "--config=opt");
  assert.equal(requestCount(h, "read_target"), 0);
  h.session.setTargetTab("configured");
  await settle();
  const configured = lastRead(h, "configured");
  assert.equal(configured.args?.flags, "--config=opt");
  await resolveConfigured(h);
  assert.deepEqual(h.view.targetTabData, CONFIGURED_DATA);
});

test("tab and flags survive refresh and reselection but reset on workspace switch", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.select({ kind: "target", label: "//app:first" });
  await settle();
  pendingRequest(h, "get_target_detail").reply.resolve(targetDetail("//app:first"));
  await settle();
  h.session.setTargetTab("configured");
  await settle();
  await resolveConfigured(h);
  await applyFlags(h, "--config=opt");
  await resolveConfigured(h);
  assert.equal(h.view.targetTab, "configured");
  assert.equal(h.view.targetFlags, "--config=opt");

  // A refresh keeps the prefs; every reader refetches under them.
  h.session.refresh();
  await settle();
  lastPendingRequest(h, "refresh").reply.resolve({ snapshot: SNAPSHOT, error: null });
  await settle();
  lastPendingRequest(h, "get_target_detail").reply.resolve(targetDetail("//app:first"));
  await settle();
  const refetched = lastRead(h, "configured");
  assert.equal(refetched.args?.flags, "--config=opt");
  await resolveConfigured(h);
  assert.equal(h.view.targetTab, "configured");
  assert.equal(h.view.targetFlags, "--config=opt");

  // Reselecting the same target preserves prefs without new reads.
  const details = requestCount(h, "get_target_detail");
  const configuredReads = requestCount(h, "read_target");
  h.session.select({ kind: "target", label: "//app:first" });
  await settle();
  assert.equal(requestCount(h, "get_target_detail"), details);
  assert.equal(requestCount(h, "read_target"), configuredReads);
  assert.equal(h.view.targetTab, "configured");
  assert.equal(h.view.targetFlags, "--config=opt");

  // An actual workspace switch discards both.
  void h.session.openWorkspace(OTHER, { include: ["//..."] });
  pendingRequest(h, "open_workspace").reply.resolve({
    workspace: OTHER,
    state: coreState({
      revision: 2,
      workspaces: [wsEntry(WS), wsEntry(OTHER)],
    }),
  });
  await settle();
  assert.equal(h.view.targetTab, "definition");
  assert.equal(h.view.targetFlags, "");
});

test("a stale tab reply after a tab or flag change is dropped", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.select({ kind: "target", label: "//app:first" });
  await settle();
  pendingRequest(h, "get_target_detail").reply.resolve(targetDetail("//app:first"));
  await settle();
  h.session.setTargetTab("configured");
  await settle();
  const stale = lastRead(h, "configured");
  assert.equal(stale.args?.flags, "");

  // Switching tabs orphans the in-flight read; its reply cannot land.
  h.session.setTargetTab("actions");
  await applyFlags(h, "--config=opt");
  stale.reply.resolve(CONFIGURED_DATA);
  await settle();
  // The stale configured reply never reached the shared tab data slot; the
  // actions read is still in flight.
  assert.equal(h.view.targetTabData, null);
  const actionsReq = lastRead(h, "actions");
  assert.equal(actionsReq.args?.flags, "--config=opt");
  await resolveActions(h);
  assert.deepEqual(h.view.targetTabData, ACTIONS_DATA);

  // Returning to Configured issues a fresh read under the applied flags.
  h.session.setTargetTab("configured");
  await settle();
  const fresh = lastRead(h, "configured");
  assert.equal(fresh.args?.flags, "--config=opt");
  await resolveConfigured(h);
  assert.deepEqual(h.view.targetTabData, CONFIGURED_DATA);
});

test("reselecting a target resumes a tab read deferred on another page", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  await applyFlags(h, "--config=opt");
  h.session.select({ kind: "target", label: "//app:second" });
  h.session.setTargetTab("configured");
  await settle();
  const detailReq = pendingRequest(h, "get_target_detail");
  assert.equal(detailReq.args?.label, "//app:second");

  // Leaving for another page defers the configured read; the detail reply
  // landing there issues no tab request.
  h.session.showPage("query");
  detailReq.reply.resolve(targetDetail("//app:second"));
  await settle();
  assert.equal(requestCount(h, "read_target"), 0);

  // Reselecting the same target kicks the deferred read with stored flags.
  h.session.select({ kind: "target", label: "//app:second" });
  await settle();
  const configured = lastRead(h, "configured");
  assert.equal(configured.args?.label, "//app:second");
  assert.equal(configured.args?.flags, "--config=opt");
  await resolveConfigured(h);
  assert.deepEqual(h.view.targetTabData, CONFIGURED_DATA);
});

test("a failed detail read blocks tab reads; reselecting retries it", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.select({ kind: "target", label: "//app:first" });
  await settle();
  pendingRequest(h, "get_target_detail").reply.reject(new Error("detail failed"));
  await settle();
  assert.match(h.view.targetDetailError ?? "", /detail failed/);
  h.session.setTargetTab("configured");
  await settle();
  assert.equal(requestCount(h, "read_target"), 0);
  h.session.select({ kind: "target", label: "//app:first" });
  await settle();
  const retry = lastPendingRequest(h, "get_target_detail");
  retry.reply.resolve(targetDetail("//app:first"));
  await settle();
  assert.equal(h.view.targetDetail?.target.label, "//app:first");
  assert.equal(h.view.targetDetailError, null);
  // The tab preference survived the retry, so the configured read follows.
  await resolveConfigured(h);
  assert.deepEqual(h.view.targetTabData, CONFIGURED_DATA);
});

test("leaving Targets discards a late configured result and returning reloads it", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.select({ kind: "target", label: "//app:first" });
  pendingRequest(h, "get_target_detail").reply.resolve(targetDetail("//app:first"));
  await settle();
  h.session.setTargetTab("configured");
  h.session.showPage("query");
  await resolveConfigured(h);
  assert.equal(h.view.targetTabData, null);

  h.session.showPage("targets");
  assert.equal(requestCount(h, "read_target"), 2);
  await resolveConfigured(h);
  assert.deepEqual(h.view.targetTabData, CONFIGURED_DATA);
});

test("a managed flag fails the configured read and resetting to defaults recovers", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.select({ kind: "target", label: "//app:first" });
  await settle();
  pendingRequest(h, "get_target_detail").reply.resolve(targetDetail("//app:first"));
  await settle();
  h.session.setTargetTab("configured");
  await settle();
  await resolveConfigured(h);
  assert.deepEqual(h.view.targetTabData, CONFIGURED_DATA);

  // --output is managed by the query itself: the backend rejects the
  // applied flags before spawning Bazel, and the value still persists.
  h.session.applyTargetFlags("--output=files");
  await settle();
  const failed = lastRead(h, "configured");
  assert.equal(failed.args?.flags, "--output=files");
  failed.reply.reject(new Error("build options must not override query options"));
  await settle();
  assert.equal(h.view.targetFlags, "--output=files");
  assert.equal(h.view.targetTabData, null);
  assert.match(h.view.targetTabError ?? "", /override query options/);

  h.session.applyTargetFlags("");
  await settle();
  const retry = lastRead(h, "configured");
  assert.equal(retry.args?.flags, "");
  await resolveConfigured(h);
  assert.deepEqual(h.view.targetTabData, CONFIGURED_DATA);
  assert.equal(h.view.targetTabError, null);
});

test("history publishes each result and coalesces notifications during the read", async () => {
  const h = harness(undefined, "history");
  await initReady(h);
  for (let i = 1; i <= 5; i++) {
    const beforeReply = h.historyLoading.length;
    h.emit("invocations-changed", { id: `query-${i}` });
    h.emit("invocations-changed", null);
    assert.equal(requestCount(h, "list_history"), i);
    assert.equal(requestCount(h, "list_invocations"), i);
    const record = { ...COMPLETED_RECORD, finishedAt: i };
    await loadHistory(h, [record]);
    assert.deepEqual(h.view.invocationRows[0].record, record);
    assert.deepEqual(h.view.invocations, [record]);
    assert.ok(!h.historyLoading.slice(beforeReply).includes(false));
  }
  await loadHistory(h, [COMPLETED_RECORD]);
  assert.equal(h.view.historyLoading, false);
  assert.equal(requestCount(h, "list_history"), 6);
  assert.equal(requestCount(h, "list_invocations"), 6);
  // An owned-state-only app-state push touches neither history nor targets.
  const refreshes = requestCount(h, "refresh");
  h.emit(
    "app-state",
    coreState({
      revision: 2,
      invocations: [owned("q-1", WS, { cmd: "query", console: false })],
    }),
  );
  await settle();
  assert.equal(requestCount(h, "list_invocations"), 6);
  assert.equal(requestCount(h, "list_history"), 6);
  assert.equal(requestCount(h, "refresh"), refreshes);
});

test("a matching saved publication refreshes detail independently of history; retries stay scoped", async () => {
  const h = harness();
  await initReady(h);
  await loadHistory(h, [COMPLETED_RECORD]);
  h.session.selectInvocation(RECORD.id);
  await settle();
  pendingRequest(h, "get_invocation").reply.resolve(COMPLETED);
  await settle();
  assert.equal(h.view.detail?.record.exitCode, 0);
  h.emit("invocations-changed", { id: RECORD.id });
  await settle();
  const detailRefresh = lastPendingRequest(h, "get_invocation");
  detailRefresh.reply.reject(new Error("detail refresh failed"));
  await settle();
  // The cached value stays visible alongside the new error.
  assert.equal(h.view.detail?.record.exitCode, 0);
  assert.match(h.view.detailError ?? "", /detail refresh failed/);
  // An unrelated push does not retry the failed read.
  h.emit("app-state", coreState({ revision: 2 }));
  await settle();
  assert.equal(requestCount(h, "get_invocation"), 2);
  // An explicit retry hits only the detail reader.
  h.session.loadDetail();
  await settle();
  assert.equal(requestCount(h, "get_invocation"), 3);
  assert.equal(h.view.detailError, null);
  lastPendingRequest(h, "get_invocation").reply.resolve(COMPLETED);
  await settle();
});

test("saved publications match only the selected saved ID, even when history and log disagree", async () => {
  const h = harness();
  await initReady(h);
  const siblingRow = { ...COMPLETED_RECORD, workspace: OTHER };
  await loadHistory(h, [siblingRow]);
  h.session.selectInvocation(COMPLETED_RECORD.id);
  await settle();
  pendingRequest(h, "get_invocation").reply.resolve({ ...PARTIAL_DETAIL, record: siblingRow });
  await settle();
  assert.equal(h.view.detail?.log.status, "incomplete");

  for (const publication of [null, { id: "other" }]) {
    h.emit("invocations-changed", publication);
    await loadHistory(h, [{ ...siblingRow, exitCode: 1 }]);
    assert.equal(requestCount(h, "get_invocation"), 1);
  }

  // Final publication changes the artifact, not the saved record.
  h.emit("invocations-changed", { id: RECORD.id });
  assert.equal(requestCount(h, "get_invocation"), 2);
  assert.equal(h.view.detail?.log.status, "incomplete");
  lastPendingRequest(h, "get_invocation").reply.resolve({ ...COMPLETED, record: siblingRow });
  await settle();
  assert.equal(h.view.detail?.log.status, "ok");
});

test("saved publications during a read queue one follow-up without showing the superseded reply", async () => {
  const h = harness();
  await initReady(h);
  await loadHistory(h, [COMPLETED_RECORD]);
  h.session.selectInvocation(COMPLETED_RECORD.id);
  await settle();
  const publication = { id: RECORD.id };
  h.emit("invocations-changed", publication);
  h.emit("invocations-changed", publication);
  h.emit("invocations-changed", publication);
  h.session.loadDetail();
  await settle();
  assert.equal(requestCount(h, "get_invocation"), 1);

  pendingRequest(h, "get_invocation").reply.reject(new Error("superseded"));
  await settle();
  assert.equal(requestCount(h, "get_invocation"), 2);
  assert.equal(h.view.detail?.record.id, undefined);
  assert.equal(h.view.detailError, null);
  assert.equal(h.view.detailLoading, true);
  lastPendingRequest(h, "get_invocation").reply.resolve({
    ...PARTIAL_DETAIL,
    record: COMPLETED_RECORD,
  });
  await settle();
  assert.equal(h.view.detail?.log.status, "incomplete");
  assert.equal(requestCount(h, "get_invocation"), 2);
});

test("a superseded success never replaces the cached detail, even for one frame", async () => {
  const h = harness();
  await initReady(h);
  await loadHistory(h, [RECORD]);
  h.session.selectInvocation(RECORD.id);
  pendingRequest(h, "get_invocation").reply.resolve(PENDING_DETAIL);
  await settle();

  const publication = { id: RECORD.id };
  h.emit("invocations-changed", publication);
  const refresh = lastPendingRequest(h, "get_invocation");
  h.emit("invocations-changed", publication);
  refresh.reply.resolve(PARTIAL_DETAIL);
  await settle();
  assert.equal(h.view.detail?.log.status, "pending");
  assert.equal(requestCount(h, "get_invocation"), 3);

  lastPendingRequest(h, "get_invocation").reply.resolve(COMPLETED);
  await settle();
  assert.equal(h.view.detail?.log.status, "ok");
  assert.ok(!h.detailStatuses.includes("incomplete"));
});

test("reselecting the first saved row does not revive its retired read or queued refresh", async () => {
  const h = harness(undefined, "history");
  await initReady(h);
  await loadHistory(h, [COMPLETED_RECORD, OTHER_RECORD]);
  h.session.selectInvocation(RECORD.id);
  const first = pendingRequest(h, "get_invocation");
  h.emit("invocations-changed", { id: RECORD.id });
  h.session.selectInvocation(OTHER_RECORD.id);
  const other = lastPendingRequest(h, "get_invocation");
  h.session.selectInvocation(RECORD.id);
  assert.equal(requestCount(h, "get_invocation"), 3);

  first.reply.resolve(PENDING_DETAIL);
  other.reply.reject(new Error("retired read"));
  await settle();
  assert.equal(h.view.detail?.record.id, undefined);
  assert.equal(h.view.detailError, null);
  assert.equal(requestCount(h, "get_invocation"), 3);
  lastPendingRequest(h, "get_invocation").reply.resolve(COMPLETED);
  await settle();
  assert.equal(h.view.detail?.log.status, "ok");
});

test("a failed refresh retains the snapshot and selection and exposes the error", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.select({ kind: "target", label: "//app:first" });
  await settle();
  // The first detail stays in flight through the failed refresh.
  const firstDetail = pendingRequest(h, "get_target_detail");
  assert.equal(firstDetail.args?.label, "//app:first");
  h.session.refresh();
  await settle();
  lastPendingRequest(h, "refresh").reply.reject(new Error("query exploded"));
  await settle();
  assert.deepEqual(h.view.snapshot, SNAPSHOT);
  assert.deepEqual(h.view.selection, { kind: "target", label: "//app:first" });
  assert.match(h.view.snapshotError ?? "", /query exploded/);
  // Refresh reset the target readers up front; nothing refetches while the
  // orphaned chain still holds the busy slot.
  assert.equal(h.view.targetDetail, null);
  // The stale detail's completion frees the chain, which then reads the
  // current selection exactly once.
  const staleDetail = { ...targetDetail("//app:first"), ruleClassInfo: { docString: "Stale" } };
  firstDetail.reply.resolve(staleDetail);
  await settle();
  assert.equal(requestCount(h, "get_target_detail"), 2);
  assert.equal(h.view.targetDetail, null);
  const currentDetail = targetDetail("//app:first");
  lastPendingRequest(h, "get_target_detail").reply.resolve(currentDetail);
  await settle();
  assert.deepEqual(h.view.targetDetail, currentDetail);
});

test("retrying a failed refresh clears its error and accepts a partial snapshot", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  h.session.refresh();
  lastPendingRequest(h, "refresh").reply.reject(new Error("query exploded"));
  await settle();
  assert.match(h.view.snapshotError ?? "", /query exploded/);

  const partial: TargetIndex = {
    meta: { fetchedAt: 2, status: "partial" },
    targets: [SNAPSHOT.targets[0]],
  };
  h.session.refresh();
  await settle();
  assert.equal(h.view.snapshotError, null);
  lastPendingRequest(h, "refresh").reply.resolve({
    snapshot: partial,
    error: { exitCode: 9, summary: "skipped pkg" },
  });
  await settle();
  assert.deepEqual(h.view.snapshot, partial);
  assert.equal(h.view.snapshotError, "skipped pkg");
});

test("a failed history read surfaces an error and loadInvocations retries", async () => {
  const h = harness();
  await initReady(h);
  pendingRequest(h, "list_invocations").reply.reject(new Error("history unavailable"));
  await settle();
  assert.match(h.view.invocationsError ?? "", /history unavailable/);
  assert.deepEqual(h.view.invocations, []);
  h.session.loadInvocations();
  await settle();
  lastPendingRequest(h, "list_invocations").reply.resolve(history([COMPLETED_RECORD]));
  await settle();
  assert.deepEqual(h.view.invocations, [COMPLETED_RECORD]);
  assert.equal(h.view.invocationsError, null);
});

test("stale open replies update core but not the selection", async () => {
  const h = harness(
    Promise.resolve(
      coreState({
        revision: 2,
        workspaces: [wsEntry(WS), wsEntry(OTHER), wsEntry(THIRD)],
      }),
    ),
  );
  await initReady(h);
  // Three opens race: A fails stale, B succeeds stale, C is current.
  const openA = h.session.openWorkspace(OTHER, { include: ["//a"] });
  const openB = h.session.openWorkspace(THIRD, { include: ["//b"] });
  const openC = h.session.openWorkspace(OTHER, { include: ["//c"] });
  const requestA = pendingRequest(h, "open_workspace");
  const requests = h.pending.filter((call) => call.command === "open_workspace");
  const requestB = requests[1];
  const requestC = requests[2];
  assert.ok(requestB && requestC);
  // A's late failure resolves false instead of rejecting; nothing else changes.
  requestA.reply.reject(new Error("open failed"));
  assert.equal(await openA, false);
  assert.equal(h.view.state?.workspace, WS);
  // B's late success still applies its newer aggregate but cannot select.
  requestB.reply.resolve({
    workspace: THIRD,
    state: coreState({
      revision: 5,
      workspaces: [wsEntry(WS), wsEntry(OTHER), wsEntry(THIRD)],
    }),
  });
  assert.equal(await openB, false);
  assert.equal(h.view.state?.workspace, WS);
  assert.equal(h.view.core?.revision, 5);
  // C's reply embeds an older aggregate: core stays at 5, yet C's canonical
  // workspace is still selected.
  requestC.reply.resolve({
    workspace: OTHER,
    state: coreState({
      revision: 3,
      workspaces: [wsEntry(WS), wsEntry(OTHER), wsEntry(THIRD)],
    }),
  });
  assert.equal(await openC, true);
  assert.equal(h.view.core?.revision, 5);
  assert.equal(h.view.state?.workspace, OTHER);
  assert.equal(lastPendingRequest(h, "refresh").args?.workspace, OTHER);
});

test("explicit open intent blocks saved-workspace restore, even after failure", async () => {
  const h = harness(
    Promise.resolve(coreState({ revision: 1, workspaces: [], lastWorkspace: null })),
  );
  await initReady(h);
  assert.equal(h.view.state, null);
  const openA = h.session.openWorkspace(OTHER, { include: ["//a"] });
  const openB = h.session.openWorkspace(THIRD, { include: ["//b"] });
  const requests = h.pending.filter((call) => call.command === "open_workspace");
  const requestA = requests[0];
  const requestB = requests[1];
  assert.ok(requestA && requestB);
  const rejection = assert.rejects(openB, /open failed/);
  // A preference push while B is outstanding cannot select a workspace.
  h.emit(
    "app-state",
    coreState({ revision: 2, workspaces: [wsEntry(OTHER)], lastWorkspace: OTHER }),
  );
  await settle();
  assert.equal(h.view.state, null);
  // A's stale success still applies its newer aggregate but cannot select.
  requestA.reply.resolve({
    workspace: OTHER,
    state: coreState({
      revision: 3,
      workspaces: [wsEntry(OTHER)],
      lastWorkspace: OTHER,
    }),
  });
  assert.equal(await openA, false);
  assert.equal(h.view.core?.revision, 3);
  assert.equal(h.view.state, null);
  requestB.reply.reject(new Error("open failed"));
  await rejection;
  // Even after the failed open, later preference pushes cannot select.
  h.emit(
    "app-state",
    coreState({ revision: 4, workspaces: [wsEntry(OTHER)], lastWorkspace: OTHER }),
  );
  await settle();
  assert.equal(h.view.state, null);
  assert.equal(requestCount(h, "list_invocations"), 0);
  assert.equal(requestCount(h, "refresh"), 0);
});

test("a failed workspace open rejects while the current selection remains", async () => {
  const h = harness(
    Promise.resolve(coreState({ revision: 2, workspaces: [wsEntry(WS), wsEntry(OTHER)] })),
  );
  await initReady(h);
  const failed = h.session.openWorkspace(OTHER, { include: ["//..."] });
  const rejection = assert.rejects(failed, /open failed/);
  pendingRequest(h, "open_workspace").reply.reject(new Error("open failed"));
  await rejection;
  assert.equal(h.view.state?.workspace, WS);
  // The form retries the same open; success selects the canonical workspace.
  const retried = h.session.openWorkspace(OTHER, { include: ["//..."] });
  lastPendingRequest(h, "open_workspace").reply.resolve({
    workspace: OTHER,
    state: coreState({
      revision: 3,
      workspaces: [wsEntry(WS), wsEntry(OTHER)],
    }),
  });
  assert.equal(await retried, true);
  assert.equal(h.view.state?.workspace, OTHER);
});

test("a failed initial get_state keeps a pushed state's readiness without error", async () => {
  const initial = deferred<AppState>();
  const h = harness(initial.promise);
  const initialized = h.session.init();
  await h.stateRequested;
  h.emit("app-state", coreState({ revision: 7 }));
  await settle();
  assert.notEqual(h.view.core, null);
  initial.reject(new Error("ipc down"));
  await initialized;
  await settle();
  assert.notEqual(h.view.core, null);
  assert.equal(h.view.core?.revision, 7);
  assert.equal(h.view.error, null);
  assert.equal(h.stateReads(), 1);
  assert.equal(h.listeners.size, 2);
});

test("a stop failure surfaces only while its invocation is displayed", async () => {
  const h = harness(Promise.resolve(coreState({ revision: 2, invocations: [owned("a-run", WS)] })));
  await initReady(h);
  h.session.stop("a-run");
  await settle();
  pendingRequest(h, "stop_invocation").reply.reject(new Error("stop failed"));
  await settle();
  assert.equal(h.view.error, null);
  h.session.selectInvocation("a-run");
  await settle();
  h.session.stop("a-run");
  await settle();
  lastPendingRequest(h, "stop_invocation").reply.reject(new Error("stop failed"));
  await settle();
  assert.match(h.view.error ?? "", /stop failed/);
});

test("returning to Invocations recovers a missed save without a list change", async () => {
  const h = harness();
  await initReady(h);
  await loadHistory(h, [COMPLETED_RECORD]);
  h.session.selectInvocation(RECORD.id);
  pendingRequest(h, "get_invocation").reply.resolve({
    ...PARTIAL_DETAIL,
    record: COMPLETED_RECORD,
  });
  await settle();

  h.session.showPage("analytics");
  h.session.navigate("back");
  h.session.selectInvocation(RECORD.id);
  assert.equal(requestCount(h, "get_invocation"), 2);
  assert.equal(h.view.detail?.log.status, "incomplete");
  lastPendingRequest(h, "get_invocation").reply.resolve(COMPLETED);
  await settle();
  assert.equal(h.view.detail?.log.status, "ok");
});

test("reopening the same invocation during a read queues one fresh read", async () => {
  const h = harness();
  await initReady(h);
  await loadHistory(h, [COMPLETED_RECORD]);
  h.session.selectInvocation(RECORD.id);
  const first = pendingRequest(h, "get_invocation");
  h.session.showPage("targets");
  h.session.selectInvocation(RECORD.id);
  assert.equal(requestCount(h, "get_invocation"), 1);
  first.reply.resolve(PENDING_DETAIL);
  await settle();
  const interim = h.view;
  assert.equal(interim.detail, null);
  assert.equal(requestCount(h, "get_invocation"), 2);
  lastPendingRequest(h, "get_invocation").reply.resolve(COMPLETED);
  await settle();
  assert.equal(h.view.detail?.log.status, "ok");
});

test("returning to Invocations refreshes cached detail invalidated while off-page", async () => {
  const h = harness();
  await initReady(h);
  pendingRequest(h, "list_invocations").reply.resolve(history([RECORD]));
  await settle();
  h.session.selectInvocation(RECORD.id);
  pendingRequest(h, "get_invocation").reply.resolve(PENDING_DETAIL);
  await settle();
  assert.equal(h.view.detail?.log.status, "pending");

  h.session.showPage("targets");
  h.emit("invocations-changed", { id: RECORD.id });
  await settle();
  lastPendingRequest(h, "list_invocations").reply.resolve(history([COMPLETED_RECORD]));
  await settle();
  assert.equal(requestCount(h, "get_invocation"), 1);

  h.session.navigate("back");
  await settle();
  assert.equal(requestCount(h, "get_invocation"), 2);
  assert.equal(h.view.detail?.log.status, "pending");
  assert.equal(h.view.detailLoading, true);
  lastPendingRequest(h, "get_invocation").reply.resolve(COMPLETED);
  await settle();
  assert.equal(h.view.detail?.record.exitCode, 0);
});

test("selecting an off-window id pins it through a selected-id history read", async () => {
  const h = harness();
  await initReady(h);
  await loadHistory(h, [RECORD]);
  const old = { ...offWindowRecord(), startedAt: new Date(2025, 0, 1, 12).getTime() };
  h.session.openPaletteInvocation({ record: old });
  assert.equal(h.view.historyLoading, true);
  assert.equal(h.view.selectedInvocationId, OFF_WINDOW_ID);
  assert.equal(requestCount(h, "list_invocations"), 1);
  assert.equal(lastPendingRequest(h, "list_history").args?.selectedId, OFF_WINDOW_ID);
  await loadMatches(h, [old]);
  assert.equal(h.view.invocationFilter.start, "2025-01-01");
  assert.equal(h.view.historyLoading, false);
  assert.equal(h.view.invocation?.record.id, OFF_WINDOW_ID);
  const detail = pendingRequest(h, "get_invocation");
  assert.equal(detail.args?.workspace, WS);
  assert.equal(detail.args?.id, OFF_WINDOW_ID);
});

test("returning before a palette lookup finishes replaces the pin with its ordered row", async () => {
  const h = harness();
  await initReady(h);
  await loadHistory(h, [RECORD]);
  const startedAt = new Date(2025, 0, 1, 12).getTime();
  const old = { ...offWindowRecord(), startedAt, finishedAt: startedAt + 100 };
  h.session.openPaletteInvocation({ record: old });
  h.session.showPage("history");
  assert.equal(h.view.historyLoading, true);
  assert.equal(h.view.invocationRows[0].record.id, old.id);
  const newer = { ...old, id: "newer", startedAt: startedAt + 1000, finishedAt: startedAt + 1500 };
  await loadMatches(h, [old, newer]);
  assert.equal(h.view.historyLoading, false);
  assert.equal(h.view.selectedInvocationId, null);
  const matches = filterInvocations(h.view.invocationRows, h.view.invocationFilter);
  assert.deepEqual(
    matches.map((row) => row.record.id),
    [newer.id, old.id],
  );
});

test("an unknown off-window id converges without saved reads or extra fetches", async () => {
  const h = harness();
  await initReady(h);
  await loadHistory(h, [RECORD]);
  h.session.selectInvocation(OFF_WINDOW_ID);
  await settle();
  assert.equal(h.view.historyLoading, true);
  await loadMatches(h, [RECORD]);
  assert.equal(h.view.historyLoading, false);
  assert.equal(h.view.invocation, null);
  assert.equal(h.view.selectedInvocationId, OFF_WINDOW_ID);
  assert.equal(requestCount(h, "get_invocation"), 0);
  assert.equal(requestCount(h, "list_history"), 1);
  h.session.selectInvocation(OFF_WINDOW_ID);
  h.session.navigate("back");
  assert.equal(h.view.page, "targets");
});

test("a late Recent reply cannot replace the Analytics filter after a palette lookup", async () => {
  const h = harness();
  await initReady(h);
  await loadHistory(h, [RECORD]);
  h.emit("invocations-changed", null);
  h.session.openPaletteInvocation({ record: offWindowRecord() });
  h.session.showPage("analytics");
  h.session.setAnalyticsFilter({ ...DEFAULT_FILTER, cmd: "test" });
  lastPendingRequest(h, "list_invocations").reply.resolve(history([offWindowRecord()]));
  await settle();
  assert.equal(h.view.analyticsFilter.cmd, "test");
});

test("a failed off-window lookup surfaces the history error", async () => {
  const h = harness();
  await initReady(h);
  await loadHistory(h, [RECORD]);
  h.session.selectInvocation(OFF_WINDOW_ID);
  await settle();
  lastPendingRequest(h, "list_history").reply.reject(new Error("lookup failed"));
  await settle();
  assert.match(h.view.invocationsError ?? "", /lookup failed/);
  assert.equal(h.view.historyLoading, false);
  assert.equal(h.view.invocation, null);
  assert.equal(h.view.selectedInvocationId, OFF_WINDOW_ID);
});

test("a start reply selects its invocation without an extra history read", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  await loadHistory(h, []);
  const reads = requestCount(h, "list_invocations");
  h.session.start("build", "//app:first");
  await settle();
  pendingRequest(h, "start_invocation").reply.resolve({ id: "inv-new", state: READY });
  await settle();
  assert.equal(h.view.page, "history");
  assert.equal(h.view.selectedInvocationId, "inv-new");
  assert.equal(h.view.invocation, null);
  assert.equal(requestCount(h, "list_invocations"), reads);
});

test("an empty chart day clears a pinned lookup before opening Invocations", async () => {
  const h = harness();
  await initReady(h);
  await loadHistory(h, [COMPLETED_RECORD]);
  h.session.selectInvocation(OFF_WINDOW_ID);
  await loadHistory(h, [COMPLETED_RECORD]);
  h.session.showPage("analytics");
  h.session.openHistoryDay("1999-01-01");
  assert.equal(h.view.page, "history");
  assert.equal(h.view.selectedInvocationId, null);
  assert.equal(requestCount(h, "get_invocation"), 0);
  await loadMatches(h, []);
  h.session.setInvocationFilter({ ...h.view.invocationFilter, start: null, end: null });
  await loadMatches(h, [COMPLETED_RECORD]);
  assert.equal(h.view.invocationRows[0].record, COMPLETED_RECORD);
  assert.equal(h.view.selectedInvocationId, null);
});

test("Invocations and Analytics keep separate filters until the workspace changes", async () => {
  const h = harness(undefined, "history");
  await initReady(h);
  const running = { ...DEFAULT_FILTER, status: "running" } as const;
  h.session.setInvocationFilter(running);
  h.session.showPage("analytics");
  assert.deepEqual(h.view.analyticsFilter, DEFAULT_FILTER);
  const analytics = {
    ...DEFAULT_FILTER,
    start: "2026-11-01",
    end: "2026-11-30",
    cmd: "test",
    outcome: "failed",
    rootRelpath: "",
    workspace: { path: OTHER, id: "other", rootRelpath: null },
    commandArguments: "//app:all",
  } as const;
  h.session.setAnalyticsFilter(analytics);
  h.session.showPage("history");
  assert.deepEqual(h.view.invocationFilter, running);
  h.session.showPage("analytics");
  assert.deepEqual(h.view.analyticsFilter, analytics);

  const day = "2026-11-02";
  h.session.openHistoryDay(day);
  assert.deepEqual(h.view.invocationFilter, { ...analytics, start: day, end: day });
  assert.partialDeepStrictEqual(lastPendingRequest(h, "list_history").args, {
    workspace: WS,
    status: "all",
    filter: { start: day, end: day, rootRelpath: "", workspaceId: "other", outcome: "failed" },
  });
  h.session.showPage("analytics");
  assert.deepEqual(h.view.analyticsFilter, analytics);

  void h.session.openWorkspace(OTHER, { include: ["//..."] });
  pendingRequest(h, "open_workspace").reply.resolve({
    workspace: OTHER,
    state: coreState({ revision: 2, workspaces: [wsEntry(WS), wsEntry(OTHER)] }),
  });
  await settle();
  assert.deepEqual(h.view.invocationFilter, DEFAULT_FILTER);
  assert.deepEqual(h.view.analyticsFilter, DEFAULT_FILTER);
  h.session.navigate("back");
  assert.deepEqual(h.view.analyticsFilter, analytics);
  assert.deepEqual(h.view.invocationFilter, DEFAULT_FILTER);
  h.session.navigate("back");
  assert.deepEqual(h.view.invocationFilter, { ...analytics, start: day, end: day });
});

test("leaving All workspaces drops foreign history and ignores its late detail", async () => {
  const h = harness(Promise.resolve(READY), "analytics");
  await initReady(h);
  h.session.setAnalyticsFilter({ ...DEFAULT_FILTER, workspace: ALL_WORKSPACES });
  h.session.openHistoryDay("2026-11-01");
  assert.partialDeepStrictEqual(pendingRequest(h, "list_history").args, {
    filter: { workspaceId: "*", start: "2026-11-01", end: "2026-11-01" },
  });
  const record = { ...OTHER_RECORD, startedAt: new Date(2026, 10, 1, 12).getTime() };
  await loadMatches(h, [record]);
  h.session.selectInvocation(record.id);
  const detail = pendingRequest(h, "get_invocation");
  h.session.setInvocationFilter(DEFAULT_FILTER);
  detail.reply.resolve({ ...COMPLETED, record });
  await settle();
  assert.deepEqual(h.view.invocationRows, []);
  assert.equal(h.view.selectedInvocationId, null);
  assert.equal(h.view.detail, null);
});

test("a chart day lists the longest build first without opening it", async () => {
  const startedAt = new Date(2026, 10, 1, 12).getTime();
  const live = owned("live", WS, { startedAt });
  const h = harness(Promise.resolve(coreState({ invocations: [live] })), "analytics");
  await initReady(h);
  h.session.setAnalyticsFilter({
    ...DEFAULT_FILTER,
    workspace: { path: WS, id: "ws", rootRelpath: null },
  });
  h.session.openHistoryDay("2026-11-01");
  assert.equal(h.view.selectedInvocationId, null);
  assert.partialDeepStrictEqual(pendingRequest(h, "list_history").args, {
    filter: { start: "2026-11-01", end: "2026-11-01", workspaceId: "ws" },
  });
  const long = { ...COMPLETED_RECORD, id: "long", startedAt, finishedAt: startedAt + 100 };
  const short = { ...long, id: "short", finishedAt: startedAt + 10 };
  await loadMatches(h, [short, long]);
  assert.deepEqual(
    filterInvocations(h.view.invocationRows, h.view.invocationFilter).map((row) => row.record.id),
    [long.id, short.id, live.id],
  );
  assert.equal(h.view.selectedInvocationId, null);
  assert.equal(requestCount(h, "get_invocation"), 0);
});

test("a start reply displays its live row even before the state event arrives", async () => {
  for (const status of ["running", "all", "failed"] as const) {
    const h = harness();
    await initReady(h);
    await loadSnapshot(h);
    await loadHistory(h, []);
    h.session.setAnalyticsFilter({ ...DEFAULT_FILTER, cmd: "test" });
    h.session.setInvocationFilter({ ...DEFAULT_FILTER, status, cmd: "*" });
    h.session.start("build", "//app:first");
    await settle();
    pendingRequest(h, "start_invocation").reply.resolve({
      id: "new",
      state: coreState({ revision: 3, invocations: [owned("new", WS)] }),
    });
    await settle();
    assert.equal(h.view.invocation?.zelithOwnedInvocation?.id, "new");
    assert.equal(h.view.analyticsFilter.cmd, "test");
    assert.deepEqual(
      h.view.invocationFilter,
      status === "failed" ? DEFAULT_FILTER : { ...DEFAULT_FILTER, status, cmd: "*" },
    );
    h.emit("app-state", coreState({ revision: 2, invocations: [owned("sibling", WS)] }));
    h.session.loadInvocations();
    await loadHistory(h, []);
    assert.equal(h.view.selectedInvocationId, "new");
    h.emit("app-state", coreState({ revision: 3, invocations: [owned("new", WS)] }));
    assert.equal(h.view.invocation?.zelithOwnedInvocation?.id, "new");
  }
});

test("Running keeps an explicit launch workspace when exit precedes the start reply", async () => {
  const h = harness(Promise.resolve(READY), "history");
  await initReady(h);
  const filter = {
    ...DEFAULT_FILTER,
    status: "running",
    workspace: { path: WS, id: "ws", rootRelpath: null },
  } as const;
  h.session.setInvocationFilter(filter);
  h.session.start("build", "//app:first");
  h.emit("app-state", coreState({ revision: 3, invocations: [] }));
  pendingRequest(h, "start_invocation").reply.resolve({
    id: "short",
    state: coreState({ revision: 2, invocations: [owned("short", WS)] }),
  });
  await settle();
  assert.deepEqual(h.view.invocationFilter, filter);
  assert.equal(h.view.selectedInvocationId, null);
});

test("Running never opens an unrelated build after exit arrives before the launch reply", async () => {
  const h = harness();
  await initReady(h);
  await loadSnapshot(h);
  await loadHistory(h, []);
  h.session.showPage("history");
  h.session.setInvocationFilter({ ...DEFAULT_FILTER, status: "running", cmd: "*" });
  h.session.start("build", "//app:first");
  await settle();
  const sibling = owned("other", WS);
  h.emit("app-state", coreState({ revision: 2, invocations: [owned("short", WS), sibling] }));
  h.emit("app-state", coreState({ revision: 3, invocations: [sibling] }));
  pendingRequest(h, "start_invocation").reply.resolve({
    id: "short",
    state: coreState({ revision: 2, invocations: [owned("short", WS), sibling] }),
  });
  await settle();
  assert.equal(h.view.selectedInvocationId, null);
  assert.equal(h.view.invocationRows[0].record.id, "other");
  h.emit("app-state", coreState({ revision: 4, invocations: [] }));
  h.session.loadInvocations();
  await loadHistory(h, []);
  assert.equal(h.view.selectedInvocationId, null);
});

test("opening the same saved build from Analytics retries failed detail", async () => {
  const h = harness();
  await initReady(h);
  const startedAt = new Date(2026, 10, 1, 12).getTime();
  await loadHistory(h, [{ ...COMPLETED_RECORD, startedAt, finishedAt: startedAt + 100 }]);
  h.session.selectInvocation(COMPLETED_RECORD.id);
  pendingRequest(h, "get_invocation").reply.reject(new Error("temporary"));
  await settle();
  h.session.showPage("analytics");
  h.session.setAnalyticsFilter({
    ...DEFAULT_FILTER,
    workspace: { path: WS, id: "ws", rootRelpath: null },
    outcome: null,
  });
  h.session.openHistoryDay("2026-11-01");
  await loadMatches(h, [{ ...COMPLETED_RECORD, startedAt }]);
  h.session.selectInvocation(COMPLETED_RECORD.id);
  assert.equal(requestCount(h, "get_invocation"), 2);
  assert.equal(h.view.detailError, null);
  lastPendingRequest(h, "get_invocation").reply.resolve(COMPLETED);
  await settle();
  assert.equal(h.view.detail?.record.id, COMPLETED_RECORD.id);
});

test("The Invocations page loads on entry independently of Recent", async () => {
  const h = harness();
  await initReady(h);
  h.session.showPage("analytics");
  h.session.setAnalyticsFilter({ ...DEFAULT_FILTER, cmd: "build" });
  pendingRequest(h, "list_invocations").reply.reject(new Error("Recent unavailable"));
  await settle();
  assert.equal(requestCount(h, "list_history"), 0);
  h.session.showPage("history");
  assert.equal(h.view.selectedInvocationId, null);
  await loadMatches(h, [RECORD]);
  assert.equal(h.view.invocationsError, null);
  assert.equal(h.view.invocationRows[0].record, RECORD);
  assert.equal(h.view.selectedInvocationId, null);
  assert.equal(requestCount(h, "get_invocation"), 0);
});

test("filter changes refresh only Invocations and ignore stale matches", async () => {
  const h = harness(undefined, "history");
  await initReady(h);
  await loadHistory(h, [COMPLETED_RECORD]);
  assert.equal(h.view.selectedInvocationId, null);

  const failed = { ...COMPLETED_RECORD, id: "failed", exitCode: 1 };
  h.session.setInvocationFilter({ ...DEFAULT_FILTER, cmd: "query" });
  const stale = lastPendingRequest(h, "list_history");
  h.session.setInvocationFilter({ ...DEFAULT_FILTER, status: "failed" });
  assert.equal(lastPendingRequest(h, "list_history").args?.status, "failed");
  await loadMatches(h, [failed]);
  stale.reply.resolve(history([{ ...failed, id: "stale" }]));
  await settle();
  assert.equal(h.view.selectedInvocationId, null);
  assert.equal(h.view.invocationRows[0].record.id, failed.id);
  assert.deepEqual(h.view.invocations, [COMPLETED_RECORD]);
  assert.equal(h.view.paletteRows[0].record, COMPLETED_RECORD);
  assert.equal(requestCount(h, "list_invocations"), 1);

  h.session.setInvocationFilter({ ...h.view.invocationFilter, status: "running" });
  assert.equal(h.view.selectedInvocationId, null);
  h.session.showPage("targets");
  h.session.showPage("history");
  assert.equal(h.view.invocation, null);
  assert.equal(h.view.selectedInvocationId, null);
});

test("Running keeps the selected detail whether the result arrives before or after exit", async () => {
  for (const [savedFirst, exitCode] of [
    [true, 0],
    [false, 1],
  ] as const) {
    const first = owned(RECORD.id, WS);
    const second = owned("other-build", WS);
    const h = harness(Promise.resolve(coreState({ invocations: [first, second] })), "history");
    await initReady(h);
    await loadHistory(h, []);
    h.session.setInvocationFilter({ ...DEFAULT_FILTER, status: "running" });
    await loadMatches(h, []);
    h.session.selectInvocation(first.id);
    h.session.setInvocationTab("Logs");
    const record = { ...COMPLETED_RECORD, exitCode };
    async function publishResult() {
      h.emit("invocations-changed", { id: first.id });
      assert.equal(lastPendingRequest(h, "list_history").args?.selectedId, first.id);
      await loadHistory(h, [record]);
    }

    if (savedFirst) await publishResult();
    assert.equal(requestCount(h, "get_invocation"), 0);

    h.emit("app-state", coreState({ revision: 2, invocations: [second] }));
    assert.equal(h.view.selectedInvocationId, first.id);
    if (!savedFirst) await publishResult();
    pendingRequest(h, "get_invocation").reply.resolve({ ...COMPLETED, record });
    await settle();
    assert.equal(h.view.detail?.record.exitCode, exitCode);
    assert.equal(h.view.invocation?.record.id, first.id);
    assert.equal(h.view.invocationTab, "Logs");
    assert.equal(h.view.invocationFilter.status, "running");
    assert.deepEqual(
      filterInvocations(h.view.invocationRows, h.view.invocationFilter).map((row) => row.record.id),
      [second.id],
    );

    h.session.showPage("history");
    assert.equal(h.view.selectedInvocationId, null);
    assert.equal(h.view.invocationFilter.status, "running");
  }
});

test("history refreshes preserve a selected detail without refetching it", async () => {
  const h = harness(Promise.resolve(READY), "history");
  await initReady(h);
  await loadHistory(h, [RECORD, { ...RECORD, id: "run-b" }]);
  h.session.selectInvocation(RECORD.id);
  await settle();

  assert.equal(h.view.selectedInvocationId, RECORD.id);
  assert.equal(requestCount(h, "get_invocation"), 1);

  // A list refresh alone does not invalidate the selected detail.
  const detail = { ...COMPLETED, record: RECORD };
  pendingRequest(h, "get_invocation").reply.resolve(detail);
  await settle();
  assert.deepEqual(h.view.detail, detail);

  // A refreshed list keeps the existing selection and does not refetch.
  h.emit("invocations-changed", undefined);
  await settle();
  await loadHistory(h, [{ ...RECORD, id: "run-b" }, RECORD]);
  await settle();

  assert.deepEqual(h.view.detail, detail);
  assert.equal(h.view.selectedInvocationId, RECORD.id);
  assert.equal(requestCount(h, "get_invocation"), 1);
});

test("a live invocation arriving on an empty history page leaves the list open", async () => {
  const h = harness(Promise.resolve(READY), "history");
  await initReady(h);
  await loadHistory(h, []);
  await settle();
  assert.equal(h.view.selectedInvocationId, null);

  h.emit("app-state", coreState({ revision: 2, invocations: [owned("live-1", WS)] }));
  await settle();

  assert.equal(h.view.selectedInvocationId, null);
  assert.equal(h.view.invocationRows[0].record.id, "live-1");
  // A console invocation is not saved-reader eligible, so nothing was fetched.
  assert.equal(requestCount(h, "get_invocation"), 0);
});

test("a modules load survives page navigation without a refetch", async () => {
  const h = harness();
  await initReady(h);
  h.session.showPage("modules");
  const loaded = h.session.loadModules();
  h.session.showPage("targets");
  const load = pendingRequest(h, "get_modules");
  assert.deepEqual(load.args, { workspace: WS });
  load.reply.resolve(MODULES_SNAPSHOT);
  await loaded;
  h.session.showPage("modules");
  assert.deepEqual(h.view.modules?.snapshot, MODULES_SNAPSHOT);
  assert.equal(requestCount(h, "get_modules"), 1);
});

test("a late modules reply cannot populate the next workspace's empty state", async () => {
  const h = harness(
    Promise.resolve(coreState({ revision: 2, workspaces: [wsEntry(WS), wsEntry(OTHER)] })),
  );
  await initReady(h);
  const before = h.view.modules;
  h.session.loadModules();
  await settle();
  const stale = pendingRequest(h, "get_modules");
  assert.deepEqual(stale.args, { workspace: WS });
  void h.session.openWorkspace(OTHER, { include: ["//..."] });
  pendingRequest(h, "open_workspace").reply.resolve({
    workspace: OTHER,
    state: coreState({
      revision: 3,
      workspaces: [wsEntry(WS), wsEntry(OTHER)],
    }),
  });
  await settle();
  assert.equal(h.view.state?.workspace, OTHER);
  assert.notEqual(h.view.modules, before);
  assert.equal(h.view.modules?.snapshot, null);
  stale.reply.resolve(MODULES_SNAPSHOT);
  await settle();
  assert.equal(h.view.modules?.snapshot, null);
  assert.equal(h.view.modules?.busy, null);
  assert.equal(h.view.modules?.loadError, null);
  assert.equal(requestCount(h, "get_modules"), 1);
});

test("an existing live invocation stays first when opening the list", async () => {
  const h = harness(Promise.resolve(READY), "query");
  await initReady(h);
  await loadHistory(h, [RECORD]);
  await settle();
  assert.equal(h.view.selectedInvocationId, null);

  h.emit("app-state", coreState({ revision: 2, invocations: [owned("live-1", WS)] }));
  await settle();
  assert.equal(h.view.selectedInvocationId, null);

  h.session.showPage("history");
  await loadMatches(h, [RECORD]);
  // The pinned live invocation outranks the older history record.
  assert.equal(h.view.invocationRows[0].record.id, "live-1");
  assert.equal(h.view.selectedInvocationId, null);
});

test("Invocation active tab survives page navigation and resets on workspace switch", async () => {
  const h = harness(
    Promise.resolve(coreState({ revision: 2, workspaces: [wsEntry(WS), wsEntry(OTHER)] })),
  );
  await initReady(h);
  assert.equal(h.view.invocationTab, "All");

  h.session.showPage("history");
  h.session.selectInvocation("inv-1");
  h.session.setInvocationTab("Timing");
  assert.equal(h.view.invocationTab, "Timing");

  h.session.showPage("analytics");
  h.session.navigate("back");
  assert.equal(h.view.invocationTab, "Timing");

  h.session.selectInvocation("inv-2");
  assert.equal(h.view.invocationTab, "Timing");
  h.session.openPaletteInvocation({ record: COMPLETED_RECORD });
  assert.equal(h.view.invocationTab, "All");

  h.session.setInvocationTab("Logs");
  void h.session.openWorkspace(OTHER, { include: ["//..."] });
  pendingRequest(h, "open_workspace").reply.resolve({
    workspace: OTHER,
    state: coreState({ revision: 3, workspaces: [wsEntry(WS), wsEntry(OTHER)] }),
  });
  await settle();
  assert.equal(h.view.invocationTab, "All");
});

test("Opening and closing test logs edits the visit and preserves Forward", async () => {
  const h = harness();
  await initReady(h);
  const start = h.view.page;
  h.session.showPage("history");
  await loadMatches(h, [COMPLETED_RECORD]);
  h.session.selectInvocation(COMPLETED_RECORD.id);
  const label = "//pkg:check";
  h.session.setTestLog({ label, configuration: "a" });
  h.session.setTestLog({ label, configuration: "b" });
  h.session.selectInvocation("other");
  assert.equal(h.view.testLog, null);
  h.session.navigate("back");
  assert.equal(h.view.selectedInvocationId, COMPLETED_RECORD.id);
  assert.deepEqual(h.view.testLog, { label, configuration: "b" });
  h.session.setTestLog(null);
  h.session.navigate("forward");
  assert.equal(h.view.selectedInvocationId, "other");
  h.session.navigate("back");
  assert.equal(h.view.testLog, null);
  h.session.navigate("back");
  assert.equal(h.view.selectedInvocationId, null);
  h.session.navigate("back");
  assert.equal(h.view.page, start);
});

test("Compare replaces the first pair, pushes a change and ignores retries and stale replies", async () => {
  const h = harness();
  await initReady(h);
  const start = h.view.page;
  h.session.showPage("history");
  await loadMatches(h, [COMPLETED_RECORD]);
  h.session.selectInvocation(COMPLETED_RECORD.id);
  h.session.setInvocationTab("Compare");
  const panel = h.view.compareOwner;
  h.session.setCompareTarget(panel, "first");
  h.session.selectInvocation(COMPLETED_RECORD.id);
  assert.equal(h.view.compareTargetId, "first");
  h.session.setCompareTarget(h.view.compareOwner, "second");
  h.session.navigate("back");
  assert.equal(h.view.compareTargetId, "first");
  h.session.setCompareTarget(panel, "late");
  h.session.setCompareTarget(h.view.compareOwner, "first");
  h.session.setInvocationTab("Timing");
  h.session.navigate("forward");
  assert.equal(h.view.invocationTab, "Compare");
  assert.equal(h.view.compareTargetId, "second");
  h.session.navigate("back");
  assert.equal(h.view.invocationTab, "Timing");
  assert.equal(h.view.compareTargetId, "first");
  h.session.navigate("back");
  assert.equal(h.view.selectedInvocationId, null);
  h.session.navigate("back");
  assert.equal(h.view.page, start);
});

test("Back restores an explicit Compare pair across screens and workspaces", async () => {
  const workspaces = [wsEntry(WS), wsEntry(OTHER)];
  const h = harness(Promise.resolve(coreState({ revision: 2, workspaces })), "history");
  await initReady(h);
  await loadHistory(h, [OTHER_RECORD]);
  h.session.selectInvocation(OTHER_RECORD.id);
  h.session.setInvocationTab("Compare");
  h.session.setCompareTarget(h.view.compareOwner, "base");
  h.session.showPage("analytics");
  void h.session.openWorkspace(OTHER, { include: ["//..."] });
  pendingRequest(h, "open_workspace").reply.resolve({
    workspace: OTHER,
    state: coreState({ revision: 3, workspaces }),
  });
  await settle();
  h.session.navigate("back");
  h.session.navigate("back");
  await loadMatches(h, [RECORD, OTHER_RECORD]);
  assert.equal(h.view.state?.workspace, WS);
  assert.equal(h.view.invocation?.record.workspace, OTHER);
  assert.equal(h.view.selectedInvocationId, OTHER_RECORD.id);
  assert.equal(h.view.invocationTab, "Compare");
  assert.equal(h.view.compareTargetId, "base");

  h.session.selectInvocation(RECORD.id);
  h.session.selectInvocation(OTHER_RECORD.id);
  assert.equal(h.view.invocationTab, "Compare");
  assert.equal(h.view.compareTargetId, null);
});

test("the default list filters out query rows without opening a build", async () => {
  const h = harness();
  await initReady(h);
  await loadHistory(h, [
    {
      id: "q-1",
      workspace: WS,
      cmd: "query",
      commandArguments: "//...",
      startedAt: 20,
      exitCode: 0,
    },
  ]);
  h.session.showPage("history");
  await loadMatches(h, []);
  assert.equal(h.view.selectedInvocationId, null);

  h.session.loadInvocations();
  await loadHistory(h, [
    {
      id: "q-1",
      workspace: WS,
      cmd: "query",
      commandArguments: "//...",
      startedAt: 20,
      exitCode: 0,
    },
    {
      id: "b-1",
      workspace: WS,
      cmd: "build",
      commandArguments: "//:app",
      startedAt: 10,
      exitCode: 0,
    },
  ]);
  assert.deepEqual(
    filterInvocations(h.view.invocationRows, h.view.invocationFilter).map((row) => row.record.id),
    ["b-1"],
  );
  assert.equal(h.view.selectedInvocationId, null);
});
