import type { AnalyticsFilter, DailyAnalytics } from "./analytics.ts";
import { targetError } from "./target.ts";
import type {
  BazelCommand,
  Bep,
  InvocationRecord,
  ZelithOwnedInvocation,
  ProcessDiagnostic,
  NamedCount,
  Section,
  TestKey,
} from "./types.ts";

export function testName({ label, configuration }: TestKey): string {
  return configuration ? `${label} [${configuration}]` : label;
}

/** An empty configuration ID and an absent one refer to the same test. */
export function testKey({ label, configuration }: TestKey): string {
  return JSON.stringify([label, configuration || null]);
}

export function isTestFailure(status: string): boolean {
  return status === "FAILED" || status === "TIMEOUT";
}

export function countFailedTests(tests: Bep["tests"]): number {
  const failed = new Set<string>();
  for (const test of tests) {
    if (isTestFailure(test.status)) failed.add(testKey(test));
  }
  return failed.size;
}

/** Display status and label for one invocation record. */
export interface InvocationStatus {
  kind: "succeeded" | "failed" | "interrupted" | "running" | "stopping" | "unknown";
  label: string;
}

/** A diagnostic's record never carries a BEP exit code. */
export interface InvocationRow {
  record: InvocationRecord;
  zelithOwnedInvocation?: ZelithOwnedInvocation;
  diagnostic?: ProcessDiagnostic;
}

export type HistoryStatus = "all" | "failed" | "running";

export interface InvocationFilter extends Omit<AnalyticsFilter, "workspaceId"> {
  workspace: DailyAnalytics["workspaces"][number] | null;
  status: HistoryStatus;
  search?: string;
  sort?: "newest" | "oldest" | "longest" | "shortest";
  minDurationMs?: number;
}

export const DEFAULT_FILTER: InvocationFilter = {
  status: "all",
  cmd: null,
  start: null,
  end: null,
  rootRelpath: null,
  workspace: null,
  outcome: null,
  commandArguments: null,
};

export function analyticsQuery(filter: InvocationFilter): AnalyticsFilter {
  const { workspace, start, end, cmd, rootRelpath, outcome, commandArguments } = filter;
  return {
    start,
    end,
    cmd,
    rootRelpath,
    outcome,
    commandArguments,
    workspaceId: workspace?.id ?? null,
  };
}

export function matchesRoot(
  filter: string | null | undefined,
  root: string | null | undefined,
): boolean {
  return filter == null || filter === (root ?? "");
}

/** Repeated selection clears only the arguments. The root may predate the click. */
export function commandArgumentChoice(
  filter: InvocationFilter,
  row: Pick<DailyAnalytics["commandArgumentRanking"][number], "commandArguments" | "rootRelpath">,
): { active: boolean; next: InvocationFilter } {
  const rootRelpath = row.rootRelpath ?? "";
  const active =
    filter.commandArguments === row.commandArguments && filter.rootRelpath === rootRelpath;
  return {
    active,
    next: { ...filter, rootRelpath, commandArguments: active ? null : row.commandArguments },
  };
}

export function dateRange(
  { start, end }: Pick<AnalyticsFilter, "start" | "end">,
  now = Date.now(),
): { start: string; end: string } {
  if (start && end) return { start, end };
  const first = new Date(now);
  first.setDate(first.getDate() - 29);
  return { start: start ?? localDay(first.getTime())!, end: end ?? localDay(now)! };
}

/** Analytics counts recorded BEP results independently of process state. */
export function recordedOutcome(
  exitCode: number | undefined,
): NonNullable<AnalyticsFilter["outcome"]> {
  if (exitCode === undefined) return "unknown";
  if (exitCode === 0) return "ok";
  return exitCode === 8 ? "interrupted" : "failed";
}

const CORE_COMMANDS = new Set(["build", "test", "run"]);

export function isCoreCommand(cmd: string | undefined): boolean {
  return cmd !== undefined && CORE_COMMANDS.has(cmd);
}

export const INVOCATION_SECTIONS = ["Targets", "Details", "Logs", "Timing"] as const;
export const INVOCATION_TABS = ["All", ...INVOCATION_SECTIONS, "Compare"] as const;
export type InvocationTab = (typeof INVOCATION_TABS)[number];

export function rowStatus({
  record,
  zelithOwnedInvocation,
  diagnostic,
}: InvocationRow): InvocationStatus {
  return invocationStatus(record, zelithOwnedInvocation, diagnostic?.processExitCode);
}

/** Shared record predicates. Workspace identity and process state belong to the caller. */
export function matchesRecord(
  record: Omit<InvocationRecord, "id">,
  filter: Partial<AnalyticsFilter>,
  range: { start: string; end: string },
): boolean {
  const day = localDay(record.startedAt);
  const command =
    filter.cmd == null
      ? isCoreCommand(record.cmd)
      : filter.cmd === "*" || record.cmd === filter.cmd;
  return (
    command &&
    matchesRoot(filter.rootRelpath, record.rootRelpath) &&
    (day === null ? !filter.start && !filter.end : day >= range.start && day <= range.end) &&
    (filter.outcome == null || recordedOutcome(record.exitCode) === filter.outcome) &&
    (filter.commandArguments == null || record.commandArguments === filter.commandArguments)
  );
}

export function matchesInvocationFilter(
  row: InvocationRow,
  filter: InvocationFilter,
  range = dateRange(filter),
): boolean {
  const { record, zelithOwnedInvocation, diagnostic } = row;
  if (filter.workspace && filter.workspace.path !== record.workspace) return false;
  if (filter.outcome && (diagnostic || zelithOwnedInvocation === record)) return false;
  if (!matchesRecord(record, filter, range)) return false;
  if (filter.minDurationMs && rowDuration(row) < filter.minDurationMs) return false;
  return matchesStatus(row, filter.status) && matchesSearch(record, filter.search);
}

function matchesStatus(row: InvocationRow, status: HistoryStatus): boolean {
  if (status === "all") return true;
  const { kind } = rowStatus(row);
  return status === "running" ? kind === "running" || kind === "stopping" : kind === "failed";
}

function matchesSearch(record: InvocationRecord, search?: string): boolean {
  if (!search) return true;
  const text = [record.cmd, record.commandArguments, record.workspace, record.id]
    .join(" ")
    .toLowerCase();
  return search
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

/** Sort unmeasured durations last, including when sorting by shortest first. */
export function rowDuration(row: InvocationRow, missing = -1): number {
  const { startedAt, finishedAt } = row.record;
  return startedAt !== undefined && finishedAt !== undefined
    ? Math.max(0, finishedAt - startedAt)
    : missing;
}

export function invocationSort(filter: InvocationFilter): NonNullable<InvocationFilter["sort"]> {
  return filter.sort ?? (filter.start && filter.start === filter.end ? "longest" : "newest");
}

/** Keep short workspace names unless two checkouts have the same directory name. */
export function invocationWorkspaceNames(rows: readonly InvocationRow[]): Map<string, string> {
  const names = new Map<string, string>();
  const paths = new Map<string, string>();
  for (const { record } of rows) {
    const path = record.workspace;
    if (!path || names.has(path)) continue;
    const name = path.split("/").at(-1) || path;
    const duplicate = paths.get(name);
    if (duplicate) names.set(duplicate, duplicate);
    names.set(path, duplicate ? path : name);
    paths.set(name, path);
  }
  return names;
}

export function filterInvocations(
  rows: InvocationRow[],
  filter: InvocationFilter,
): InvocationRow[] {
  const range = dateRange(filter);
  const matching = rows.filter((row) => matchesInvocationFilter(row, filter, range));
  switch (invocationSort(filter)) {
    case "newest":
      return matching.sort((a, b) => (b.record.startedAt ?? -1) - (a.record.startedAt ?? -1));
    case "oldest":
      return matching.sort(
        (a, b) => (a.record.startedAt ?? Infinity) - (b.record.startedAt ?? Infinity),
      );
    case "longest":
      return matching.sort((a, b) => rowDuration(b) - rowDuration(a));
    case "shortest":
      return matching.sort((a, b) => rowDuration(a, Infinity) - rowDuration(b, Infinity));
  }
}

/** Use the same nearest-rank percentiles as Analytics, across the entire filtered list. */
export function invocationSummary(rows: readonly InvocationRow[]): {
  successRate: number | null;
  medianMs: number | null;
  p95Ms: number | null;
} {
  let successes = 0;
  let failures = 0;
  const durations: number[] = [];
  for (const row of rows) {
    const outcome = recordedOutcome(row.record.exitCode);
    if (outcome === "ok") successes++;
    if (outcome === "failed") failures++;
    const duration = rowDuration(row);
    if (duration >= 0) durations.push(duration);
  }
  durations.sort((a, b) => a - b);
  const percentile = (p: number) => durations[Math.ceil((durations.length * p) / 100) - 1] ?? null;
  return {
    successRate: successes + failures ? successes / (successes + failures) : null,
    medianMs: percentile(50),
    p95Ms: percentile(95),
  };
}

/** Reconcile a filter edit or history update with the selected invocation.
 * A pending ID stays pinned on refresh. Running membership is known even
 * before a saved row arrives because the owner supplies the live row. */
export function nextHistorySelection(
  rows: InvocationRow[],
  filter: InvocationFilter,
  id: string | null,
  keepLookup: boolean,
): string | null {
  if (id === null) return null;
  const selected = rows.find((row) => row.record.id === id);
  const keep = selected
    ? matchesInvocationFilter(selected, filter)
    : keepLookup && filter.status !== "running";
  return keep ? id : null;
}

export function historyEmptyMessage(filter: InvocationFilter): string {
  const status = filter.status === "all" ? "" : `${filter.status} `;
  const scope = filter.cmd === "*" ? "" : `${filter.cmd ?? "build/test/run"} `;
  const day =
    filter.start && filter.start === filter.end ? ` for ${filter.start} in recent history` : "";
  return `No ${status}${scope}invocations${day}.`;
}

/** Formats a unix millisecond timestamp as a local YYYY-MM-DD calendar day. */
export function localDay(ms: number | undefined): string | null {
  if (ms === undefined || !Number.isFinite(ms)) return null;
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) return null;
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Labels a finished record: a `run` reports its build's BEP result, never
 * the program's exit. */
function bepStatus(record: InvocationRecord): InvocationStatus {
  const subject = record.cmd === "run" ? "build " : "";
  if (record.exitCode === 8) return { kind: "interrupted", label: `■ ${subject}interrupted` };
  return record.exitCode === 0
    ? { kind: "succeeded", label: `✓ ${subject}succeeded` }
    : { kind: "failed", label: `✗ ${subject}failed (exit ${record.exitCode})` };
}

/** Resolves an invocation's result: a live owned entry always reads as
 * running/stopping (a `run` program may outlive its successful build), then
 * the BEP exit code. Without BEP a nonzero local process exit can explain
 * failure or interruption, but cannot tell us the build succeeded. */
export function invocationStatus(
  record: InvocationRecord | undefined,
  zelithOwnedInvocation?: ZelithOwnedInvocation,
  processExitCode?: number | null,
): InvocationStatus {
  if (zelithOwnedInvocation) {
    return zelithOwnedInvocation.stopping
      ? { kind: "stopping", label: "■ stopping" }
      : { kind: "running", label: "● running" };
  }
  if (record?.exitCode !== undefined) return bepStatus(record);
  // A run can forward its program's own exit code, including 8.
  if (processExitCode === 8 && (record?.cmd === "build" || record?.cmd === "test")) {
    return { kind: "interrupted", label: "■ process interrupted" };
  }
  if (processExitCode != null && processExitCode !== 0) {
    return { kind: "failed", label: `✗ process failed (exit ${processExitCode})` };
  }
  return { kind: "unknown", label: "? outcome unknown" };
}

/** Returns section data for successful or incomplete reads. */
export function sectionData<T>(section: Section<T> | undefined): T | null {
  return section && "data" in section ? section.data : null;
}

/** Chooses a notice tone without treating unavailable records as failures. */
export function sectionNoticeTone(
  section: Section<unknown>,
): "error" | "warning" | "info" | "neutral" {
  switch (section.status) {
    case "parse_error":
    case "read_error":
      return "error";
    case "incomplete":
      return "warning";
    case "truncated":
      return "info";
    case "ok":
    case "missing":
    case "pending":
    case "not_available":
      return "neutral";
  }
}

/** Summarizes the status of an invocation detail section. */
export function sectionMessage(section: Section<unknown>): string {
  switch (section.status) {
    case "ok":
      return "ok";
    case "incomplete":
      return `incomplete — ${section.note}`;
    case "truncated":
      return section.note;
    case "missing":
      return "missing — no record";
    case "pending":
      return "No build events available yet.";
    case "parse_error":
      return `parse error — ${section.note}`;
    case "read_error":
      return `read error — ${section.note}`;
    case "not_available":
      return `not available — ${section.note}`;
  }
}

export interface RunnerSummary {
  total: number;
  cached: number;
  hitPct: number;
  runners: Array<{ name: string; count: number; cached: boolean }>;
}

/** Summarizes BEP `runner_count` entries, excluding non-spawn `"total"` and `"internal"` rows. */
export function summarizeRunners(counts: NamedCount[] | undefined): RunnerSummary | null {
  if (!counts?.length) return null;
  const runners = counts
    .filter((entry) => entry.name !== "total" && entry.name !== "internal" && entry.count > 0)
    .map((entry) => ({
      name: entry.name,
      count: entry.count,
      cached: entry.name.toLowerCase().includes("cache"),
    }));
  const total = runners.reduce((sum, entry) => sum + entry.count, 0);
  if (total === 0) return null;
  const cached = runners
    .filter((entry) => entry.cached)
    .reduce((sum, entry) => sum + entry.count, 0);
  return {
    total,
    cached,
    hitPct: Math.round((cached / total) * 100),
    runners,
  };
}

/** Extracts a valid `(cmd, pattern)` pair when a finished invocation can be safely re-run. */
export function rerunArgs(
  record: InvocationRecord | undefined,
): { cmd: BazelCommand; pattern: string } | null {
  if (!record?.cmd || !record.commandArguments) return null;
  if (record.cmd !== "build" && record.cmd !== "test" && record.cmd !== "run") return null;
  if (targetError(record.commandArguments) !== null) return null;
  return { cmd: record.cmd, pattern: record.commandArguments };
}
