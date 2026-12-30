import type { AnalyticsFilter, DailyAnalytics, InvocationSummary } from "../lib/analytics.ts";
import { dateRange, matchesRecord, recordedOutcome } from "../lib/invocation.ts";
import type { InvocationRecord } from "../lib/types.ts";

type AnalyticsRecord = Pick<InvocationRecord, "exitCode" | "finishedAt" | "rootRelpath"> & {
  cmd: string;
  commandArguments: string;
  startedAt: number;
  workspace: string;
  repository?: string;
  spawnCacheHits?: number;
  spawnTotal?: number;
  analysisMs?: number;
  executionMs?: number;
};

type ResolvedFilter = Partial<AnalyticsFilter> & { start: string; end: string };
interface DaySamples {
  count: number;
  ok: number;
  failed: number;
  interrupted: number;
  unknown: number;
  workspaceCounts: Record<string, number>;
  durations: number[];
  spawnCacheHits: number;
  spawnTotal: number;
  analysis: number[];
  execution: number[];
}

function dayString(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

// Calendar validation uses UTC so dates skipped by a local timezone remain valid.
function utcDay(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const date = new Date(0);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? date.getTime()
    : null;
}

function resolveFilter(requested: Partial<AnalyticsFilter>, now: number) {
  const filter: ResolvedFilter = {
    ...requested,
    ...dateRange({ start: requested.start ?? null, end: requested.end ?? null }, now),
  };
  const first = utcDay(filter.start);
  const last = utcDay(filter.end);
  if (first === null || last === null) throw new Error("invalid analytics filter");
  const spanDays = (last - first) / 86400000 + 1;
  // Mirror the backend contract: reject, never silently truncate.
  if (
    !(spanDays >= 1 && spanDays <= 366) ||
    (filter.cmd != null && filter.cmd !== "*" && !/^[a-zA-Z0-9_-]{1,64}$/.test(filter.cmd)) ||
    (filter.outcome != null &&
      !["ok", "failed", "interrupted", "unknown"].includes(filter.outcome)) ||
    (filter.commandArguments != null &&
      new TextEncoder().encode(filter.commandArguments).length > 64 * 1024)
  ) {
    throw new Error("invalid analytics filter");
  }
  return { filter, first, spanDays };
}

function duration(inv: AnalyticsRecord): number | null {
  return inv.finishedAt === undefined ? null : Math.max(0, inv.finishedAt - inv.startedAt);
}

function timing(durations: readonly number[]) {
  const sorted = [...durations].sort((a, b) => a - b);
  return {
    totalMs: sorted.reduce((a, b) => a + b, 0),
    p50Ms: sorted.length ? sorted[Math.ceil(sorted.length * 0.5) - 1] : 0,
    p95Ms: sorted.length ? sorted[Math.ceil((sorted.length * 95) / 100) - 1] : 0,
  };
}

// Offset date labels in UTC. Record matching uses the local start day.
function calendarDay(first: number, offset: number): string {
  return new Date(first + offset * 86400000).toISOString().slice(0, 10);
}

function emptyDays(first: number, spanDays: number): Map<string, DaySamples> {
  const days = new Map<string, DaySamples>();
  for (let index = 0; index < spanDays; index++) {
    days.set(calendarDay(first, index), {
      count: 0,
      ok: 0,
      failed: 0,
      interrupted: 0,
      unknown: 0,
      workspaceCounts: {},
      durations: [],
      spawnCacheHits: 0,
      spawnTotal: 0,
      analysis: [],
      execution: [],
    });
  }
  return days;
}

function avg(values: readonly number[]): number {
  return values.length > 0
    ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length)
    : 0;
}

function recordInvocation(
  days: Map<string, DaySamples>,
  inv: AnalyticsRecord,
  filter: ResolvedFilter,
) {
  if (filter.commandArguments != null && inv.commandArguments !== filter.commandArguments) return;
  const slot = days.get(dayString(new Date(inv.startedAt)));
  if (!slot) throw new Error("Preview analytics day was not initialized.");
  slot.count += 1;
  slot.workspaceCounts[inv.workspace] = (slot.workspaceCounts[inv.workspace] ?? 0) + 1;
  slot[recordedOutcome(inv.exitCode)] += 1;
  const elapsed = duration(inv);
  if (elapsed !== null) slot.durations.push(elapsed);
  slot.spawnCacheHits += inv.spawnCacheHits ?? 0;
  slot.spawnTotal += inv.spawnTotal ?? 0;
  if (inv.analysisMs !== undefined) slot.analysis.push(inv.analysisMs);
  if (inv.executionMs !== undefined) slot.execution.push(inv.executionMs);
}

function dailyAnalytics(
  invocations: readonly AnalyticsRecord[],
  filter: ResolvedFilter,
  first: number,
  spanDays: number,
): DailyAnalytics["days"] {
  const days = emptyDays(first, spanDays);
  for (const inv of invocations) {
    recordInvocation(days, inv, filter);
  }
  return [...days].map(([day, slot]) => ({
    day,
    count: slot.count,
    timed: slot.durations.length,
    ok: slot.ok,
    failed: slot.failed,
    interrupted: slot.interrupted,
    unknown: slot.unknown,
    workspaceCounts: slot.workspaceCounts,
    spawnCacheHits: slot.spawnCacheHits,
    spawnTotal: slot.spawnTotal,
    analysisMs: avg(slot.analysis),
    executionMs: avg(slot.execution),
    ...timing(slot.durations),
  }));
}

function compare(a: string | null, b: string | null) {
  if (a === b) return 0;
  return b === null || (a !== null && a < b) ? -1 : 1;
}

function rankCommandArguments(
  invocations: readonly AnalyticsRecord[],
  allWorkspaces: boolean,
): DailyAnalytics["commandArgumentRanking"] {
  type Group = {
    repository?: string;
    rootRelpath: string | null;
    commandArguments: string;
    invocations: number;
    durations: number[];
  };
  const commandArgumentRanking = new Map<string, Group>();
  for (const inv of invocations) {
    if (!inv.commandArguments) continue;
    const rootRelpath = inv.rootRelpath ?? null;
    const group = allWorkspaces ? { repository: inv.repository ?? inv.workspace } : {};
    const key = JSON.stringify([inv.commandArguments, rootRelpath, group.repository]);
    const slot: Group = commandArgumentRanking.get(key) ?? {
      ...group,
      rootRelpath,
      commandArguments: inv.commandArguments,
      invocations: 0,
      durations: [],
    };
    slot.invocations += 1;
    const elapsed = duration(inv);
    if (elapsed !== null) slot.durations.push(elapsed);
    commandArgumentRanking.set(key, slot);
  }
  return [...commandArgumentRanking.values()]
    .map(({ durations, ...row }) => ({ ...row, ...timing(durations) }))
    .sort(
      (a, b) =>
        b.totalMs - a.totalMs ||
        compare(a.commandArguments, b.commandArguments) ||
        compare(a.rootRelpath, b.rootRelpath) ||
        compare(a.repository ?? null, b.repository ?? null),
    )
    .slice(0, 10);
}

export function previewWorkspaces(
  records: readonly AnalyticsRecord[],
): DailyAnalytics["workspaces"] {
  const roots = new Map<string, string | null>();
  for (const { workspace, rootRelpath } of records) {
    roots.set(workspace, rootRelpath ?? null);
  }
  return Array.from(roots, ([path, rootRelpath]) => ({ id: path, path, rootRelpath }));
}

/** Computes preview analytics without mutating records or reading the system clock. */
export function previewAnalytics(
  records: readonly AnalyticsRecord[],
  requested: Partial<AnalyticsFilter>,
  now: number,
  currentWorkspace?: string,
): Omit<DailyAnalytics, "filter"> & { filter: ResolvedFilter } {
  const { filter, first, spanDays } = resolveFilter(requested, now);
  const workspaces = previewWorkspaces(records);
  const selected = filter.workspaceId ?? currentWorkspace;
  if (
    filter.workspaceId != null &&
    filter.workspaceId !== "*" &&
    !workspaces.some((w) => w.id === filter.workspaceId)
  ) {
    throw new Error("invalid analytics filter");
  }
  const scoped = records.filter(
    (inv) => selected == null || selected === "*" || inv.workspace === selected,
  );
  function summarize(range: { start: string; end: string }): InvocationSummary {
    const rows = scoped.filter((inv) => matchesRecord(inv, filter, range));
    const durations = rows.map(duration).filter((ms) => ms !== null);
    const outcomes = rows.map((inv) => recordedOutcome(inv.exitCode));
    return {
      count: rows.length,
      timed: durations.length,
      ok: outcomes.filter((result) => result === "ok").length,
      failed: outcomes.filter((result) => result === "failed").length,
      ...timing(durations),
    };
  }
  const ranking = { ...filter, commandArguments: null };
  const invocations = scoped.filter((inv) => matchesRecord(inv, ranking, filter));
  const today = dayString(new Date(now));
  const previousStart = calendarDay(first, -spanDays);
  const previousEnd = calendarDay(first, -1);
  return {
    filter,
    today,
    summary: {
      current: summarize(filter),
      previous: summarize({ start: previousStart, end: previousEnd }),
      previousStart,
      previousEnd,
      inProgress: filter.start <= today && today <= filter.end,
    },
    days: dailyAnalytics(invocations, filter, first, spanDays),
    // The ranking intentionally ignores the selected arguments.
    commandArgumentRanking: rankCommandArguments(invocations, filter.workspaceId === "*"),
    workspaces,
  };
}
