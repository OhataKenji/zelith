import {
  previewActions,
  previewPage,
  previewDetail,
  releaseActions,
  type CapturedAction,
} from "./preview/actions.ts";
// Browser-only preview. Never loaded by the production Tauri build.
import { displayPath } from "./lib/model";
import { modulesByKey } from "./lib/modules.ts";
import { isTauri } from "@tauri-apps/api/core";
import { mockIPC } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import historyRaw from "./preview/history.json?raw";
import queriesRaw from "./preview/queries.json?raw";
import workspaceRaw from "./preview/workspace.json?raw";
import type {
  AppState,
  InvocationDetail,
  InvocationRecord,
  ModulesSnapshot,
  ModuleRepo,
  ZelithOwnedInvocation,
  Target,
  TargetAttribute,
  PackageTarget,
  ActionPage,
  TargetDetail,
  ConfiguredTarget,
  TargetTabData,
  TargetIndex,
  WorkspaceInfo,
  WorkspaceState,
} from "./lib/types";
import type { OutputFormat, QueryOutput, QueryRequest } from "./lib/query.ts";
import { dateRange, matchesRecord, recordedOutcome } from "./lib/invocation";
import type { AnalyticsFilter } from "./lib/analytics";
import { previewAnalytics, previewWorkspaces } from "./preview/analytics.ts";
import { interpretConsoleInput } from "./preview/console.ts";
import type { CommandName } from "./lib/commands.ts";
import { capturedRecord, findReplay, type CapturedInvocation } from "./preview/history.ts";

/** The captured workspace: real `bazel query`/`mod graph`/`aquery`/`cquery`
 * output for the parcel-desk example, exported for the preview. PythonZipper
 * implementation actions are omitted because Bazel expands their runfiles into
 * very large argument lists. */
type CapturedConfiguration = Omit<
  NonNullable<ConfiguredTarget["configuration"]>,
  "id" | "isTool"
> & {
  isTool?: boolean;
};

interface CapturedConfiguredTarget {
  configuration: string;
  inputs: { label: string; checksum: string }[];
  // Configured evaluation mostly repeats the unconfigured target attributes.
  // The fixture stores only attributes whose evaluated shape or value differs.
  attributeOverrides: ConfiguredTarget["attributes"];
}

interface WorkspaceCapture {
  info: WorkspaceInfo;
  targets: Target[];
  sourceFiles: Record<string, string[]>;
  targetDetails: Record<string, TargetDetail>;
  ruleClasses: Record<string, NonNullable<TargetDetail["ruleClassInfo"]>>;
  configured: Record<string, CapturedConfiguredTarget>;
  configurations: Record<string, CapturedConfiguration>;
  edges: { from: string; to: string; attr: string }[];
  modules: ModulesSnapshot;
  explanations: Record<string, string>;
  moduleRepos: Record<string, ModuleRepo[]>;
  actions: CapturedAction[];
  transitions: Record<string, { label: string; transition: string | null }[]>;
}

const WORKSPACE = "/demo/parcel-desk";
const history: CapturedInvocation[] = JSON.parse(historyRaw);
const capture: WorkspaceCapture = JSON.parse(workspaceRaw);
const queries: QueryPreset[] = JSON.parse(queriesRaw);

const MODULES_BY_KEY = modulesByKey(capture.modules.root);
const NOW = Date.now();
// History timestamps are shifted so the newest capture ends "now"; trace
// event timings inside each entry stay at their original values.
const shift = NOW - Math.max(...history.map((h) => h.record.finishedAt));
type PreviewRecord = InvocationRecord & {
  workspace: string;
  cmd: string;
  commandArguments: string;
  startedAt: number;
};
const records: PreviewRecord[] = history
  .map((item) => ({ ...capturedRecord(item, WORKSPACE, shift), rootRelpath: "." }))
  .toSorted((a, b) => b.startedAt - a.startedAt);
const captured = new Map(history.map((h) => [h.record.id, h]));

const SNAPSHOT: TargetIndex = {
  meta: { fetchedAt: NOW, status: "ok" },
  targets: capture.targets,
};
const state: AppState = {
  revision: 0,
  besError: null,
  besEndpoint: "grpc://127.0.0.1:4718",
  bazel: capture.info.version,
  lastWorkspace: WORKSPACE,
  workspaces: [
    {
      workspace: WORKSPACE,
      rootRelpath: ".",
      scope: { include: ["//..."] },
    },
  ],
  invocations: [],
};

function emitState() {
  state.revision += 1;
  void emit("app-state", structuredClone(state));
}

function wsEntry(workspace: unknown): WorkspaceState {
  const id = String(workspace ?? "");
  const entry = state.workspaces.find((item) => item.workspace === id);
  if (!entry) throw new Error(`Preview workspace is not open: ${id}`);
  return entry;
}

function zelithOwnedInvocationFor(id: string): ZelithOwnedInvocation | undefined {
  return state.invocations.find((entry) => entry.id === id);
}
const consoles = new Map<string, { input: string; output: string; decoder: TextDecoder }>();

function readConsole(workspace: string, id: string, offset: number) {
  wsEntry(workspace);
  const owned = zelithOwnedInvocationFor(id);
  if (!owned || !owned.console) throw new Error("Preview invocation not found");
  if (owned.workspace !== workspace) {
    throw new Error("Preview invocation belongs to another workspace");
  }
  const bytes = new TextEncoder().encode(consoles.get(id)?.output ?? "");
  const data = Array.from(bytes.slice(offset, offset + 64 * 1024));
  return {
    data,
    offset: offset + data.length,
  };
}

function writeConsole(workspace: string, id: string, data: unknown) {
  wsEntry(workspace);
  const owned = zelithOwnedInvocationFor(id);
  if (owned && owned.workspace !== workspace) {
    throw new Error("Preview invocation belongs to another workspace");
  }
  if (!owned) throw new Error("Preview process has ended");
  if (!owned.console || !owned.stoppable || owned.stopping) {
    throw new Error("Preview console is not writable");
  }
  if (!Array.isArray(data)) throw new Error("Preview console input must be a byte array.");
  const buffer = consoles.get(id);
  if (!buffer) throw new Error("Preview console is not writable");
  const text = buffer.decoder.decode(Uint8Array.from(data), { stream: true });
  const result = interpretConsoleInput(buffer.input, text);
  buffer.input = result.input;
  buffer.output += result.output;
  if (result.exitCode !== null) finishOwned(id);
  return data.length;
}

function getInvocation(id: unknown, workspace?: string) {
  const record = records.find(
    (inv) => inv.id === id && (workspace === undefined || inv.workspace === workspace),
  );
  if (!record) throw new Error("Preview invocation not found");
  const item = captured.get(record.id);
  return {
    record,
    log: item ? { status: "ok", data: item.log } : { status: "missing" },
    bep: item ? { status: "ok", data: item.bep } : { status: "missing" },
    artifacts: item ? { status: "ok", data: item.artifacts } : { status: "missing" },
  } satisfies InvocationDetail;
}

function finishOwned(id: string) {
  if (!zelithOwnedInvocationFor(id)) return;
  state.invocations = state.invocations.filter((entry) => entry.id !== id);
  consoles.delete(id);
  emitState();
}

function startInvocation(workspace: string, cmd: string, pattern: string, args: string) {
  const { rootRelpath } = wsEntry(workspace);
  const id = `preview-${crypto.randomUUID()}`;
  const now = Date.now();
  const replay = findReplay(history, cmd, pattern, args);
  // A replay has its own UI id but uses the original log, BEP and trace.
  // Unrecorded commands remain interactive without inventing a successful build.
  if (replay) {
    captured.set(id, replay);
    records.unshift({
      ...capturedRecord(replay, workspace, now - replay.record.finishedAt),
      rootRelpath,
      id,
    });
  } else {
    records.unshift({ id, workspace, rootRelpath, cmd, commandArguments: pattern, startedAt: now });
  }
  const owned: ZelithOwnedInvocation = {
    id,
    workspace,
    cmd,
    commandArguments: pattern,
    startedAt: now,
    stoppable: true,
    stopping: false,
    console: true,
  };
  state.invocations.unshift(owned);
  const output = replay
    ? replay.log + (replay.stdout ?? "")
    : "No recording for this command. The browser preview does not run Bazel.\n";
  consoles.set(id, {
    decoder: new TextDecoder(),
    input: "",
    output: output.replaceAll("\n", "\r\n"),
  });
  if (cmd !== "run" || replay) {
    // Give the console time to display the recording before retiring the process.
    setTimeout(() => finishOwned(id), 800);
  }
  emitState();
  void emit("invocations-changed", { id });
  return { id, state: structuredClone(state) };
}

function stopInvocation(workspace: string, id: string) {
  wsEntry(workspace);
  const owned = zelithOwnedInvocationFor(id);
  if (owned && owned.workspace !== workspace) {
    throw new Error("Preview invocation belongs to another workspace");
  }
  if (!owned?.stoppable) return;
  owned.stopping = true;
  emitState();
  finishOwned(id);
}

/** An action can run in the exec configuration even when cquery selects the target configuration. */
function targetConfig(label: string): string {
  return capture.configured[label].configuration.slice(0, 7);
}

/** A sidebar preset captured verbatim from a real query run: the raw stdout
 * for one output mode, or the action outputs an aquery selected. */
interface QueryPreset {
  kind: string;
  expr: string;
  label?: string;
  graph?: string;
  transitions?: string;
  actionOutputs?: string[];
}
const QUERY_PRESETS = new Map(queries.map((preset) => [`${preset.kind}\n${preset.expr}`, preset]));

function queryOk(stdout: string, actions: ActionPage | null = null): QueryOutput {
  return { exitCode: 0, stdout, stdoutTruncated: false, truncated: false, stderrTail: "", actions };
}

/** aquery replies carry the matched actions both parsed and as JSON text. */
function actionsOutput(matched: CapturedAction[]): QueryOutput {
  return queryOk(JSON.stringify({ actions: matched }, null, 2) + "\n", previewActions(matched));
}

/** Replays a preset's captured output for the requested mode; null when the
 * preset does not cover it, so the caller falls back to captured data. */
function presetOutput(preset: QueryPreset, output: OutputFormat): QueryOutput | null {
  if (output === "label" && preset.label !== undefined) return queryOk(preset.label);
  if (output === "graph" && preset.graph !== undefined) return queryOk(preset.graph);
  if (output === "transitions" && preset.transitions !== undefined) {
    return queryOk(preset.transitions);
  }
  if (output === "jsonproto" && preset.actionOutputs !== undefined) {
    const wanted = new Set(preset.actionOutputs);
    return actionsOutput(
      capture.actions.filter(
        (action) => wanted.has(action.output) || action.outputs.some((path) => wanted.has(path)),
      ),
    );
  }
  return null;
}

/** Sample `run_query` reply: sidebar presets replay their captured output;
 * anything else falls back to the captured labels, edges, transitions and
 * actions — no query evaluation. */
function previewQueryOutput(request: QueryRequest): QueryOutput {
  const preset = QUERY_PRESETS.get(`${request.kind}\n${request.expr}`);
  if (preset) {
    const replayed = presetOutput(preset, request.output);
    if (replayed) return replayed;
  }
  return fallbackQueryOutput(request);
}

function unsupportedOutput(kind: string, output: OutputFormat): never {
  throw new Error(`Preview cannot answer ${kind} --output=${output}: unsupported output ${output}`);
}

function cqueryStdout(selected: string[], output: OutputFormat): string {
  if (output === "transitions") {
    return selected
      .flatMap((label) => [
        `${label} (${targetConfig(label)})`,
        ...(capture.transitions[label] ?? []).map(
          (dep) => `  ${dep.label}#${dep.transition ?? "NoTransition"}`,
        ),
      ])
      .join("\n")
      .concat("\n");
  }
  if (output === "label") {
    return selected
      .map((label) => `${label} (${targetConfig(label)})`)
      .join("\n")
      .concat("\n");
  }
  return unsupportedOutput("cquery", output);
}

/** Graph output lists every selected target as a node and only edges whose
 * endpoints are both selected, so a narrow pattern cannot acquire unrelated
 * targets through their edges. */
function graphStdout(selected: string[], selectedSet: Set<string>): string {
  const edges = capture.edges.filter((e) => selectedSet.has(e.from) && selectedSet.has(e.to));
  const body = [
    ...selected.map((label) => `  ${JSON.stringify(label)}`),
    ...edges.map((e) => `  ${JSON.stringify(e.from)} -> ${JSON.stringify(e.to)};`),
  ].join("\n");
  return `digraph mygraph {\n  node [shape=box];\n${body}\n}\n`;
}

/** aquery answers with the actions owned by the exact label, or the whole
 * capture when the expression does not name one target. */
function aqueryOutput(expr: string, exact: boolean, output: OutputFormat): QueryOutput {
  if (output !== "jsonproto") return unsupportedOutput("aquery", output);
  const matched = exact ? capture.actions.filter((a) => a.owner === expr) : capture.actions;
  return actionsOutput(matched);
}

function previewTarget(label: string): TargetDetail {
  const detail = capture.targetDetails[label];
  if (!Object.hasOwn(capture.targetDetails, label)) throw new Error("Target not found");
  return structuredClone({
    ...detail,
    ruleClassInfo: capture.ruleClasses[detail.target.ruleClass],
  });
}

function previewConfiguration(label: string): ConfiguredTarget {
  const { configuration, inputs, attributeOverrides } = capture.configured[label];
  const selected = capture.configurations[configuration];
  const attributes = new Map<string, TargetAttribute>(
    capture.targetDetails[label].attributes.map((a) => [a.name, a]),
  );
  for (const attribute of attributeOverrides) attributes.set(attribute.name, attribute);
  return structuredClone({
    configuration: { ...selected, id: 1, isTool: selected.isTool ?? false },
    attributes: [...attributes.values()],
    inputs: inputs.map(({ label, checksum }) => {
      const { mnemonic, isTool = false } = capture.configurations[checksum];
      return { label, checksum, mnemonic, isTool };
    }),
  });
}

function previewBuild(label: string): QueryOutput {
  const { target, attributes } = previewTarget(label);
  const lines = [`${target.ruleClass}(`, `    name = ${JSON.stringify(target.name)},`];
  for (const attribute of attributes) {
    if (!("inputs" in attribute)) continue;
    const values = attribute.inputs.map((item) =>
      JSON.stringify("label" in item ? item.label : displayPath(item.file, target.pkg)),
    );
    lines.push(`    ${attribute.name} = [${values.join(", ")}],`);
  }
  return queryOk([...lines, ")"].join("\n"));
}

/** Baseline fallback for expressions without a captured preset: an exact
 * target label selects that owner, anything else selects the whole demo. */
function fallbackQueryOutput({ kind, output, expr }: QueryRequest): QueryOutput {
  if (kind === "query" && output === "build") return previewBuild(JSON.parse(expr));
  const exact = capture.targets.some((t) => t.label === expr);
  const selected = exact ? [expr] : capture.targets.map((t) => t.label);
  const selectedSet = new Set(selected);
  if (kind === "aquery") return aqueryOutput(expr, exact, output);
  if (kind === "cquery") return queryOk(cqueryStdout(selected, output));
  if (output === "graph") return queryOk(graphStdout(selected, selectedSet));
  if (output === "label") return queryOk(selected.join("\n").concat("\n"));
  return unsupportedOutput(kind, output);
}

/** Installs mock core IPC for the browser preview. */
export function installPreview(): void {
  if ((!import.meta.env.DEV && import.meta.env.MODE !== "preview") || isTauri()) {
    throw new Error("Preview requires a browser");
  }
  if (new URLSearchParams(location.search).get("preview") === "empty") {
    state.lastWorkspace = null;
    state.workspaces = [];
  }
  function candidates(): string[] {
    const counts = new Map<string, { count: number; last: number }>();
    for (const inv of records
      .toSorted((a, b) => b.startedAt - a.startedAt || a.id.localeCompare(b.id))
      .slice(0, 100)) {
      const rank = counts.get(inv.workspace);
      if (rank) rank.count++;
      else counts.set(inv.workspace, { count: 1, last: inv.startedAt });
    }
    return [...counts]
      .sort(([a, x], [b, y]) => y.count - x.count || y.last - x.last || a.localeCompare(b))
      .slice(0, 5)
      .map(([path]) => path);
  }
  // Every command the app invokes needs a handler; the Record type makes a
  // missing one a typecheck error instead of a runtime surprise.
  const handlers: Record<CommandName, (payload: Record<string, unknown> | undefined) => unknown> = {
    get_state: () => structuredClone(state),
    get_modules: (payload) => {
      wsEntry(payload?.workspace);
      return structuredClone(capture.modules);
    },
    explain_module: (payload) => {
      wsEntry(payload?.workspace);
      const key = payload?.moduleKey;
      const text = typeof key === "string" && capture.explanations[key];
      if (typeof text !== "string") throw new Error("Unknown module");
      return { text, warning: null };
    },
    get_module_repos: (payload) => {
      wsEntry(payload?.workspace);
      const key = payload?.moduleKey;
      if (typeof key !== "string" || !MODULES_BY_KEY.has(key)) {
        throw new Error("Unknown module");
      }
      return structuredClone(capture.moduleRepos[key] ?? []);
    },
    get_workspace_info: (payload): WorkspaceInfo => {
      const entry = wsEntry(payload?.workspace);
      return {
        version: capture.info.version,
        entries: capture.info.entries.map((row) =>
          row.key === "workspace" ? { ...row, value: entry.workspace } : { ...row },
        ),
      };
    },
    get_package_targets: (payload): PackageTarget[] => {
      wsEntry(payload?.workspace);
      const path = String(payload?.path);
      const rules = capture.targets.filter((target) => target.pkg === path);
      const rows: PackageTarget[] = rules.flatMap<PackageTarget>(({ label, ruleClass }) => [
        { type: "RULE", name: label, rule_class: ruleClass },
        ...capture.targetDetails[label].ruleOutput.map((name) => ({
          type: "GENERATED_FILE" as const,
          name,
          generating_rule: label,
        })),
      ]);
      for (const file of capture.sourceFiles[path]) {
        rows.push({
          type: "SOURCE_FILE",
          name: `//${path}:${file}`,
          location: `${WORKSPACE}/${path}/${file}:1:1`,
        });
      }
      return rows.sort((a, b) => a.name.localeCompare(b.name));
    },
    get_target_detail: (payload): TargetDetail => {
      wsEntry(payload?.workspace);
      const label = String(payload?.label);
      return previewTarget(label);
    },
    action_page: (args) => previewPage(Number(args?.id), Number(args?.offset)),
    action_detail: (args) => previewDetail(Number(args?.id), Number(args?.index)),
    release_actions: (args) => releaseActions(Number(args?.id)),
    read_target: (payload): TargetTabData => {
      wsEntry(payload?.workspace);
      const label = String(payload?.label);
      if (!SNAPSHOT.targets.some((item) => item.label === label)) {
        throw new Error("Target not found");
      }
      if (payload?.tab === "actions") {
        const matched = capture.actions.filter((a) => a.owner === label);
        return { actions: previewActions(matched) };
      }
      if (payload?.tab === "configured") return { configured: previewConfiguration(label) };
      throw new Error("Unknown target tab");
    },
    palette_invocations: (payload) =>
      records
        .filter(
          (inv) =>
            inv.workspace === payload?.workspace &&
            (!payload.query || inv.id.includes(String(payload.query).toLowerCase())),
        )
        .slice(0, payload?.query ? 8 : 200),
    list_invocation_workspaces: (payload) => {
      wsEntry(payload?.workspace);
      return previewWorkspaces(records);
    },
    list_history: (payload) => {
      const filter = payload?.filter as AnalyticsFilter;
      const range = dateRange(filter);
      const selected = filter.workspaceId ?? payload?.workspace;
      const scoped = records.filter((r) => selected === "*" || r.workspace === selected);
      const matches = scoped
        .filter(
          (r) =>
            matchesRecord(r, filter, range) &&
            payload?.status !== "running" &&
            (payload?.status !== "failed" ||
              (!zelithOwnedInvocationFor(r.id) && recordedOutcome(r.exitCode) === "failed")),
        )
        .slice(0, 100);
      const rows = scoped.filter(
        (r) =>
          matches.includes(r) || r.id === payload?.selectedId || zelithOwnedInvocationFor(r.id),
      );
      return { saved: { Ok: structuredClone(rows) }, diagnostics: [] };
    },
    list_invocations: (payload) => ({
      saved: {
        Ok: structuredClone(
          records
            .filter((inv) => inv.workspace === payload?.workspace)
            .filter((inv, index) => index < 100 || inv.id === payload?.selectedId),
        ),
      },
      diagnostics: [],
    }),
    read_console: (payload) =>
      readConsole(
        String(payload?.workspace ?? ""),
        String(payload?.id),
        Number(payload?.offset ?? 0),
      ),
    resize_console: () => {},
    write_console: (payload) =>
      writeConsole(String(payload?.workspace ?? ""), String(payload?.id), payload?.data),
    get_comparison: (payload) => {
      wsEntry(payload?.workspace);
      const { record: left } = getInvocation(payload?.leftId);
      const comparison = (id: unknown) => {
        const { record, bep } = getInvocation(id, left.workspace);
        return { record, bep };
      };
      if (payload?.rightId != null) return comparison(payload.rightId);
      if (!left.cmd || !left.commandArguments) return null;
      const previous = records
        .toSorted((a, b) => b.startedAt - a.startedAt || a.id.localeCompare(b.id))
        .find(
          (record) =>
            record.workspace === left.workspace &&
            (record.rootRelpath ?? null) === (left.rootRelpath ?? null) &&
            record.startedAt < left.startedAt &&
            record.cmd === left.cmd &&
            record.commandArguments === left.commandArguments &&
            record.exitCode === 0 &&
            !zelithOwnedInvocationFor(record.id),
        );
      return previous ? comparison(previous.id) : null;
    },
    get_invocation: (payload) => {
      wsEntry(payload?.workspace);
      return getInvocation(payload?.id);
    },
    // Same-origin stand-in for the native perfetto:// scheme; vite.config.ts
    // serves or bundles the fixture traces and verified Perfetto assets.
    prepare_invocation_timing: (payload) => {
      wsEntry(payload?.workspace);
      const record = records.find((inv) => inv.id === payload?.id);
      const item = record && captured.get(record.id);
      // Mirrors the native missing-profile error so the viewer words it the same.
      if (!item) throw new Error("No saved timing profile is available for this invocation.");
      const base = import.meta.env.BASE_URL.endsWith("/")
        ? import.meta.env.BASE_URL
        : `${import.meta.env.BASE_URL}/`;
      return new URL(
        `${base}__perfetto/embed.html#trace/${item.record.id}/profile.json.gz`,
        location.href,
      ).href;
    },
    get_test_log: (payload) => {
      wsEntry(payload?.workspace);
      const { record } = getInvocation(payload?.id);
      const entry = captured
        .get(record.id)
        ?.testLogs?.find(
          ({ label, configuration }) =>
            label === payload?.label && configuration === payload?.configuration,
        );
      return entry ? { status: "ok" as const, data: entry.log } : { status: "missing" as const };
    },
    // The app sends this command with the AnalyticsFilter shape.
    get_analytics: (payload) => {
      const { workspace } = wsEntry(payload?.workspace);
      return previewAnalytics(records, payload?.filter ?? {}, NOW, workspace);
    },
    list_workspaces: () => structuredClone(candidates()),
    open_workspace: (payload) => {
      const workspace = String(payload?.path ?? WORKSPACE);
      const scope = structuredClone(payload?.scope) as WorkspaceState["scope"];
      let entry = state.workspaces.find((item) => item.workspace === workspace);
      if (!entry) {
        entry = { workspace, scope, rootRelpath: workspace === WORKSPACE ? "." : null };
        state.workspaces.push(entry);
      } else {
        entry.scope = scope;
      }
      state.lastWorkspace = workspace;
      emitState();
      return { workspace, state: structuredClone(state) };
    },
    refresh: (payload) => {
      wsEntry(payload?.workspace);
      return { snapshot: structuredClone(SNAPSHOT), error: null };
    },
    start_invocation: (payload) =>
      startInvocation(
        String(payload?.workspace ?? ""),
        String(payload?.cmd),
        String(payload?.pattern),
        String(payload?.arguments ?? ""),
      ),
    stop_invocation: (payload) =>
      stopInvocation(String(payload?.workspace ?? ""), String(payload?.id)),
    run_query: (payload) => {
      const request = payload?.request as QueryRequest;
      wsEntry(request.workspace);
      const { workspace, kind, expr } = request;
      const finished = previewQueryOutput(request);
      const owned: ZelithOwnedInvocation = {
        id: `preview-query-${crypto.randomUUID()}`,
        workspace,
        cmd: kind,
        commandArguments: expr,
        startedAt: Date.now(),
        stoppable: true,
        stopping: false,
        console: false,
      };
      state.invocations.unshift(owned);
      emitState();
      return new Promise((resolve, reject) => {
        setTimeout(() => {
          if (owned.stopping) {
            if (finished.actions) releaseActions(finished.actions.id);
            reject(new Error("Query stopped"));
            return;
          }
          finishOwned(owned.id);
          resolve(finished);
        }, 800);
      });
    },
  };
  mockIPC(
    (command, args) => {
      if (command === "plugin:dialog|open") return WORKSPACE;
      const handler = handlers[command as CommandName];
      if (!handler) throw new Error(`Unsupported preview command: ${command}`);
      return handler(args as Record<string, unknown> | undefined);
    },
    { shouldMockEvents: true },
  );
}
