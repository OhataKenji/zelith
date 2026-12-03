import type { AnalyticsFilter, DailyAnalytics } from "./analytics.ts";
import { targetError } from "./target.ts";
import type {
  BazelCommand,
  InvocationRecord,
  OwnedInvocation,
  ProcessDiagnostic,
  NamedCount,
  Section,
} from "./types.ts";

/** Display status and label for one invocation record. */
export interface InvocationStatus {
  kind: "succeeded" | "failed" | "interrupted" | "running" | "stopping" | "unknown";
  label: string;
}

/** A diagnostic's record never carries a BEP exit code. */
export interface InvocationRow {
  record: InvocationRecord;
  execution?: OwnedInvocation;
  diagnostic?: ProcessDiagnostic;
}

export const DEFAULT_ANALYTICS_FILTER: AnalyticsFilter = {
  start: null,
  end: null,
  cmd: null,
  outcome: null,
  pattern: null,
  workspaceId: null,
};

/** Explicit History filter state sharing `AnalyticsFilter` (verified by `specs/HistoryFilter.tla`). */
export interface HistoryFilter {
  readonly query: AnalyticsFilter;
  readonly runningOnly: boolean;
  readonly workspaceLabel: string | null;
}

export const DEFAULT_HISTORY_FILTER: HistoryFilter = {
  query: DEFAULT_ANALYTICS_FILTER,
  runningOnly: false,
  workspaceLabel: null,
};

/** Uses the filter of the displayed chart, including its resolved workspace path. */
export function historyForAnalyticsDay(
  date: string,
  { filter, workspaces }: Pick<DailyAnalytics, "filter" | "workspaces">,
): HistoryFilter {
  return {
    query: { ...filter, start: date, end: date },
    runningOnly: false,
    workspaceLabel:
      filter.workspaceId === null
        ? null
        : (workspaces.find((entry) => entry.id === filter.workspaceId)?.path ?? null),
  };
}

export function isCoreCommand(cmd: string | undefined): cmd is BazelCommand {
  return cmd === "build" || cmd === "test" || cmd === "run";
}

/** Analytics counts recorded BEP results independently of process state. */
export function recordedOutcome(
  exitCode: number | undefined,
): NonNullable<AnalyticsFilter["outcome"]> {
  if (exitCode === undefined) return "unknown";
  if (exitCode === 0) return "ok";
  return exitCode === 8 ? "interrupted" : "failed";
}

export function sameAnalyticsFilter(a: AnalyticsFilter, b: AnalyticsFilter): boolean {
  return (
    a.start === b.start &&
    a.end === b.end &&
    a.cmd === b.cmd &&
    a.outcome === b.outcome &&
    a.pattern === b.pattern &&
    a.workspaceId === b.workspaceId
  );
}

export function historyDayLabel({ start, end }: AnalyticsFilter): string | null {
  if (start === null && end === null) return null;
  return start !== null && end !== null && start !== end ? `${start}..${end}` : (start ?? end);
}

export interface HistoryChip {
  key: string;
  label: string;
  title: string;
  clear: Partial<AnalyticsFilter>;
}

export function historyChips(filter: HistoryFilter): HistoryChip[] {
  const chips: HistoryChip[] = [];
  const day = historyDayLabel(filter.query);
  if (day)
    chips.push({
      key: "day",
      label: day,
      title: `Clear day filter ${day}`,
      clear: { start: null, end: null },
    });
  if (filter.query.workspaceId) {
    const ws = filter.workspaceLabel?.split("/").filter(Boolean).pop() ?? filter.query.workspaceId;
    chips.push({
      key: "workspace",
      label: `ws:${ws}`,
      title: `Clear workspace filter ${filter.workspaceLabel ?? filter.query.workspaceId}`,
      clear: { workspaceId: null },
    });
  }
  if (filter.query.pattern) {
    chips.push({
      key: "pattern",
      label: filter.query.pattern,
      title: `Clear pattern filter ${filter.query.pattern}`,
      clear: { pattern: null },
    });
  }
  return chips;
}

export const INVOCATION_SECTIONS = ["Targets", "Details", "Logs", "Timing"] as const;
export const INVOCATION_TABS = ["All", ...INVOCATION_SECTIONS, "Compare"] as const;
export type InvocationTab = (typeof INVOCATION_TABS)[number];

export function rowStatus({ record, execution, diagnostic }: InvocationRow): InvocationStatus {
  return invocationStatus(record, execution, diagnostic?.processExitCode);
}

/** Reconcile a filter edit or history update with the selected invocation.
 * A pending off-window ID (not yet in `knownIds`) stays pinned on refresh.
 * Running membership is known even before a saved row arrives because the
 * owner supplies the live row. */
export function nextHistorySelection(
  visibleRows: InvocationRow[],
  knownIds: ReadonlySet<string>,
  runningOnly: boolean,
  id: string | null,
  keepLookup: boolean,
): string | null {
  if (id !== null && visibleRows.some((row) => row.record.id === id)) return id;
  if (id !== null && !knownIds.has(id) && keepLookup && !runningOnly) return id;
  return visibleRows[0]?.record.id ?? null;
}

export function historyEmptyMessage(filter: HistoryFilter): string {
  const status = filter.runningOnly
    ? "running "
    : filter.query.outcome === null
      ? ""
      : `${filter.query.outcome} `;
  const cmd =
    filter.query.cmd === null
      ? "build/test/run "
      : filter.query.cmd === "*"
        ? ""
        : `${filter.query.cmd} `;
  const day = historyDayLabel(filter.query);
  const suffix = day ? ` for ${day}` : "";
  return `No ${status}${cmd}invocations${suffix}.`;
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
  execution?: OwnedInvocation,
  processExitCode?: number | null,
): InvocationStatus {
  if (execution) {
    return execution.stopping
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
  if (!record?.pattern || !isCoreCommand(record.cmd)) return null;
  if (targetError(record.pattern) !== null) return null;
  return { cmd: record.cmd, pattern: record.pattern };
}
