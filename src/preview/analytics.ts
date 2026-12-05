import type { AnalyticsFilter, DailyAnalytics } from "../lib/analytics.ts";
import { isCoreCommand, recordedOutcome } from "../lib/invocation.ts";
import type { InvocationRecord } from "../lib/types.ts";

type AnalyticsRecord = Pick<InvocationRecord, "exitCode" | "finishedAt"> & {
  cmd: string;
  pattern: string;
  startedAt: number;
  workspace?: string;
  spawnCacheHits?: number;
  spawnTotal?: number;
  analysisMs?: number;
  executionMs?: number;
};
type ResolvedFilter = Partial<AnalyticsFilter> & { start: string; end: string };

export function previewPreviousSuccess<T extends AnalyticsRecord & { id: string }>(
  rows: readonly T[],
  id: string,
  running: readonly string[],
): T | null {
  const current = rows.find((row) => row.id === id);
  if (!current?.cmd || !current.pattern) return null;
  return (
    rows
      .filter(
        (row) =>
          row.id !== id &&
          row.exitCode === 0 &&
          row.cmd === current.cmd &&
          row.pattern === current.pattern &&
          row.startedAt <= current.startedAt &&
          !running.includes(row.id),
      )
      .sort((a, b) => b.startedAt - a.startedAt || a.id.localeCompare(b.id))[0] ?? null
  );
}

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
  const from = new Date(now);
  from.setDate(from.getDate() - 29);
  const filter: ResolvedFilter = {
    ...requested,
    start: requested.start ?? dayString(from),
    end: requested.end ?? dayString(new Date(now)),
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
    (filter.pattern != null && new TextEncoder().encode(filter.pattern).length > 64 * 1024)
  ) {
    throw new Error("invalid analytics filter");
  }
  return { filter, first, spanDays };
}

function matchesPeriod(inv: AnalyticsRecord, filter: ResolvedFilter): boolean {
  const day = dayString(new Date(inv.startedAt));
  return (
    day >= filter.start &&
    day <= filter.end &&
    (filter.cmd == null ? isCoreCommand(inv.cmd) : filter.cmd === "*" || inv.cmd === filter.cmd) &&
    (filter.outcome == null || recordedOutcome(inv.exitCode) === filter.outcome) &&
    (filter.workspaceId == null || inv.workspace === filter.workspaceId)
  );
}

function matchesPattern(inv: AnalyticsRecord, filter: ResolvedFilter): boolean {
  return filter.pattern == null || inv.pattern === filter.pattern;
}

export function previewHistory<T extends AnalyticsRecord>(
  records: readonly T[],
  requested: Partial<AnalyticsFilter>,
  day: string | null,
  now: number,
): T[] {
  const { filter } = resolveFilter(requested, now);
  return records
    .filter(
      (inv) =>
        (day === null || dayString(new Date(inv.startedAt)) === day) &&
        matchesPeriod(inv, filter) &&
        matchesPattern(inv, filter),
    )
    .sort(
      (a, b) =>
        (day === null ? 0 : (duration(b) ?? -1) - (duration(a) ?? -1)) || b.startedAt - a.startedAt,
    )
    .slice(0, 100);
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

function emptyDays(first: number, spanDays: number): Map<string, DaySamples> {
  const days = new Map<string, DaySamples>();
  for (let index = 0; index < spanDays; index++) {
    const date = new Date(first + index * 86400000);
    const day = `${String(date.getUTCFullYear()).padStart(4, "0")}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
    days.set(day, {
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
  if (!matchesPattern(inv, filter)) return;
  const slot = days.get(dayString(new Date(inv.startedAt)));
  if (!slot) throw new Error("Preview analytics day was not initialized.");
  slot.count += 1;
  if (inv.workspace !== undefined) {
    slot.workspaceCounts[inv.workspace] = (slot.workspaceCounts[inv.workspace] ?? 0) + 1;
  }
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

function patternAnalytics(invocations: readonly AnalyticsRecord[]): DailyAnalytics["patterns"] {
  const patterns = new Map<string, { invocations: number; durations: number[] }>();
  for (const inv of invocations) {
    if (!inv.pattern) continue;
    const slot = patterns.get(inv.pattern) ?? { invocations: 0, durations: [] };
    slot.invocations += 1;
    const elapsed = duration(inv);
    if (elapsed !== null) slot.durations.push(elapsed);
    patterns.set(inv.pattern, slot);
  }
  return [...patterns]
    .map(([pattern, slot]) => ({
      pattern,
      invocations: slot.invocations,
      ...timing(slot.durations),
    }))
    .sort(
      (a, b) =>
        b.totalMs - a.totalMs || (a.pattern < b.pattern ? -1 : a.pattern > b.pattern ? 1 : 0),
    )
    .slice(0, 10);
}

/** Computes preview analytics without mutating records or reading the system clock. */
export function previewAnalytics(
  records: readonly AnalyticsRecord[],
  requested: Partial<AnalyticsFilter>,
  now: number,
): Omit<DailyAnalytics, "filter"> & { filter: ResolvedFilter } {
  const { filter, first, spanDays } = resolveFilter(requested, now);
  const workspaces = [
    ...new Set(
      records
        .map((inv) => inv.workspace)
        .filter((workspace): workspace is string => workspace !== undefined),
    ),
  ].map((path) => ({ id: path, path }));
  if (filter.workspaceId != null && !workspaces.some((w) => w.id === filter.workspaceId)) {
    throw new Error("invalid analytics filter");
  }
  const invocations = records.filter((inv) => matchesPeriod(inv, filter));
  return {
    filter,
    today: dayString(new Date(now)),
    days: dailyAnalytics(invocations, filter, first, spanDays),
    // The ranking intentionally ignores the selected pattern list.
    patterns: patternAnalytics(invocations),
    workspaces,
  };
}
