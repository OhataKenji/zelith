import { COMMANDS } from "./commands.ts";
import type { Transport } from "./session.ts";

export const OUTCOMES = ["ok", "failed", "interrupted", "unknown"] as const;

/** Date and optional invocation filters sent to the core analytics query. */
export interface AnalyticsFilter {
  start: string | null;
  end: string | null;
  cmd: string | null;
  outcome: (typeof OUTCOMES)[number] | null;
  commandArguments: string | null;
  /** null selects all paths. An empty string selects records with no known path. */
  rootRelpath: string | null;
  /** null selects the current repository, "*" all workspaces, otherwise one ID. */
  workspaceId: string | null;
}
/** Recorded results and nearest-rank durations over all matching invocations. */
export interface InvocationSummary {
  count: number;
  timed: number;
  ok: number;
  failed: number;
  totalMs: number;
  p50Ms: number;
  p95Ms: number;
}

/** The selected calendar dates and the same number of days immediately before them. */
export interface PeriodComparison {
  current: InvocationSummary;
  previous: InvocationSummary;
  previousStart: string;
  previousEnd: string;
  inProgress: boolean;
}

interface AnalyticsDay extends InvocationSummary {
  day: string;
  interrupted: number;
  unknown: number;
  workspaceCounts: Record<string, number>;
  spawnCacheHits: number;
  spawnTotal: number;
  analysisMs: number;
  executionMs: number;
}

/** Period summary, daily totals and rankings by target patterns or query expression. */
export interface DailyAnalytics {
  filter: AnalyticsFilter;
  today: string;
  summary: PeriodComparison;
  days: AnalyticsDay[];
  commandArgumentRanking: Array<{
    repository?: string;
    rootRelpath: string | null;
    commandArguments: string;
    invocations: number;
    totalMs: number;
    p50Ms: number;
    p95Ms: number;
  }>;
  workspaces: Array<{ id: string; path: string; rootRelpath: string | null }>;
}
/** Query state shown by the analytics view. */
export interface AnalyticsView {
  data: DailyAnalytics | null;
  loading: boolean;
  error: string | null;
}
/** Creates the empty state before the first analytics query. */
export function emptyAnalytics(): AnalyticsView {
  return {
    data: null,
    loading: false,
    error: null,
  };
}

/** Missing endpoints use the core's defaults. */
export function analyticsDateError({
  start,
  end,
}: Pick<AnalyticsFilter, "start" | "end">): string | null {
  if (!start || !end) return null;
  if (start > end) return "The start date must be on or before the end date.";
  return Date.parse(end) - Date.parse(start) >= 366 * 86400000
    ? "Choose a range of 366 days or less."
    : null;
}

/**
 * Creates a workspace-scoped analytics query. New requests supersede older
 * responses, and disposal ignores any response from the previous workspace.
 */
export function createAnalytics(
  workspace: string,
  transport: Pick<Transport, "invoke">,
  changed: (view: AnalyticsView) => void,
): { load: (filter: AnalyticsFilter) => Promise<void>; dispose: () => void } {
  let view = emptyAnalytics();
  let owner: object | "disposed" | null = null;
  async function load(filter: AnalyticsFilter) {
    if (owner === "disposed" || analyticsDateError(filter)) return;
    const request = {};
    owner = request;
    // Keep the previous charts visible while the reload runs; an error
    // still drops stale data so it never sits next to an error banner.
    view = { ...view, loading: true, error: null };
    changed(view);
    try {
      const data = await transport.invoke<DailyAnalytics>(COMMANDS.getAnalytics, {
        workspace,
        filter,
      });
      if (request !== owner) return;
      view = { data, loading: false, error: null };
    } catch (error) {
      if (request !== owner) return;
      view = { ...view, data: null, loading: false, error: String(error) };
    }
    owner = null;
    changed(view);
  }
  return {
    load,
    dispose: (): void => {
      owner = "disposed";
    },
  };
}

/** Formats milliseconds for chart labels, tooltips, and the results table. */
export function fmtMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  // Tenths of a second under 10s; 9.95 rounds up and carries into "10s".
  const tenths = Math.round(s * 10);
  if (tenths < 100) return `${tenths / 10}s`;
  const total = Math.round(s);
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  if (m < 60) return `${m}m ${total % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** The SVG plot box every analytics chart draws into. The markup in
 * `AnalyticsView.svelte` and `segments` must agree on these numbers. */
export const PLOT = { left: 55, baseline: 200, height: 160 } as const;

/**
 * Projects samples into SVG polyline segments for the chart's fixed plot box.
 * Null samples split lines instead of joining across missing data.
 */
export function segments(values: Array<number | null>, maxValue: number, step: number): string[] {
  const out: string[] = [];
  let run: string[] = [];
  values.forEach((value, i) => {
    if (value === null) {
      if (run.length) out.push(run.join(" "));
      run = [];
      return;
    }
    run.push(
      `${PLOT.left + i * step + step / 2},${PLOT.baseline - (value / maxValue) * PLOT.height}`,
    );
  });
  if (run.length) out.push(run.join(" "));
  return out;
}
