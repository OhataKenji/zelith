import type { AnalyticsFilter, DailyAnalytics, PatternScope } from "../lib/analytics.ts";
import { dateRange, matchesRecord, recordedOutcome } from "../lib/invocation.ts";
import type { InvocationRecord } from "../lib/types.ts";

type AnalyticsRecord = Pick<InvocationRecord, "exitCode" | "finishedAt" | "rootRelpath"> & {
  cmd: string;
  pattern: string;
  startedAt: number;
  workspace: string;
  spawnCacheHits?: number;
  spawnTotal?: number;
  analysisMs?: number;
  executionMs?: number;
};

function sampleExitCode(sequence: number): number {
  if (sequence % 37 === 0) return 8;
  return sequence % 13 === 0 ? 1 : 0;
}

/** Keep the charts populated without adding synthetic entries to History. */
export function sampleActivity(
  seeds: readonly Pick<AnalyticsRecord, "cmd" | "pattern" | "workspace" | "rootRelpath">[],
  now: number,
): AnalyticsRecord[] {
  const samples: AnalyticsRecord[] = [];
  if (!seeds.length) return samples;
  const counts = [
    14, 18, 12, 23, 17, 8, 5, 11, 16, 21, 19, 26, 13, 7, 9, 15, 22, 28, 24, 18, 10, 6, 13, 19, 17,
    25, 31, 22, 16, 12,
  ];
  for (const [index, count] of counts.entries()) {
    const day = new Date(now);
    day.setDate(day.getDate() - (counts.length - 1 - index));
    const startedAt = day.setHours(0, 0, 0, 0);
    for (let i = 0; i < count; i++) {
      const { cmd, pattern, workspace, rootRelpath } = seeds[(index + i) % seeds.length];
      const sequence = samples.length + 1;
      const spawnTotal = 40 + ((sequence * 17) % 80);
      const spawnCacheHits = Math.round(spawnTotal * (0.72 + 0.16 * Math.sin(index / 3)));
      const analysisMs = 350 + ((sequence * 137) % 900);
      const executionMs = (spawnTotal - spawnCacheHits) * (cmd === "test" ? 420 : 160);
      samples.push({
        cmd,
        pattern,
        workspace,
        rootRelpath,
        startedAt,
        finishedAt: startedAt + analysisMs + executionMs,
        exitCode: sampleExitCode(sequence),
        spawnCacheHits,
        spawnTotal,
        analysisMs,
        executionMs,
      });
    }
  }
  return samples;
}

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
    (filter.pattern != null && new TextEncoder().encode(filter.pattern).length > 64 * 1024)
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
  if (filter.pattern != null && inv.pattern !== filter.pattern) return;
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

function patternAnalytics(invocations: readonly AnalyticsRecord[]): DailyAnalytics["patterns"] {
  type Group = PatternScope & { pattern: string; invocations: number; durations: number[] };
  const patterns = new Map<string, Group>();
  for (const inv of invocations) {
    if (!inv.pattern) continue;
    const scope: PatternScope =
      inv.rootRelpath == null
        ? { rootRelpath: null, workspaceId: inv.workspace }
        : { rootRelpath: inv.rootRelpath, workspaceId: null };
    const key = JSON.stringify([inv.pattern, scope.rootRelpath, scope.workspaceId]);
    const slot: Group = patterns.get(key) ?? {
      ...scope,
      pattern: inv.pattern,
      invocations: 0,
      durations: [],
    };
    slot.invocations += 1;
    const elapsed = duration(inv);
    if (elapsed !== null) slot.durations.push(elapsed);
    patterns.set(key, slot);
  }
  function compare(a: string | null, b: string | null) {
    if (a === b) return 0;
    return b === null || (a !== null && a < b) ? -1 : 1;
  }
  return [...patterns.values()]
    .map(({ durations, ...row }) => ({ ...row, ...timing(durations) }))
    .sort(
      (a, b) =>
        b.totalMs - a.totalMs ||
        compare(a.pattern, b.pattern) ||
        compare(a.rootRelpath, b.rootRelpath) ||
        compare(a.workspaceId, b.workspaceId),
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
  const roots = new Map<string, string | null>();
  for (const { workspace, rootRelpath } of records) {
    roots.set(workspace, rootRelpath ?? null);
  }
  const workspaces = Array.from(roots, ([path, rootRelpath]) => ({ id: path, path, rootRelpath }));
  if (filter.workspaceId != null && !workspaces.some((w) => w.id === filter.workspaceId)) {
    throw new Error("invalid analytics filter");
  }
  const ranking = { ...filter, pattern: null };
  const invocations = records.filter(
    (inv) =>
      (filter.workspaceId == null || filter.workspaceId === inv.workspace) &&
      matchesRecord(inv, ranking, filter),
  );
  return {
    filter,
    today: dayString(new Date(now)),
    days: dailyAnalytics(invocations, filter, first, spanDays),
    // The ranking intentionally ignores the selected pattern list.
    patterns: patternAnalytics(invocations),
    workspaces,
  };
}
