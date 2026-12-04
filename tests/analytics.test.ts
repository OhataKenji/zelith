import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_INVOCATION_FILTER,
  analyticsDateError,
  createAnalytics,
  emptyAnalytics,
  fmtMs,
  segments,
  type DailyAnalytics,
} from "../src/lib/analytics.ts";

function harness() {
  let view = emptyAnalytics();
  const calls: Array<{
    args?: Record<string, unknown>;
    resolve: (result: DailyAnalytics) => void;
    reject: (error: Error) => void;
  }> = [];
  const model = createAnalytics(
    "/workspace",
    {
      invoke: <T>(command: string, args?: Record<string, unknown>) => {
        assert.equal(args?.workspace, "/workspace");
        assert.equal(command, "get_analytics");
        return new Promise<T>((resolve, reject) =>
          calls.push({ args, resolve: (v) => resolve(v as T), reject }),
        );
      },
    },
    (next) => (view = next),
  );
  return {
    model,
    calls,
    get view() {
      return view;
    },
  };
}
const RESULT: DailyAnalytics = {
  filter: {
    start: "2026-03-01",
    end: "2026-03-30",
    cmd: null,
    outcome: null,
    pattern: null,
    workspaceId: null,
  },
  today: "2026-03-30",
  days: [
    {
      day: "2026-03-30",
      count: 2,
      timed: 2,
      ok: 1,
      failed: 1,
      interrupted: 0,
      unknown: 0,
      workspaceCounts: {},
      totalMs: 5000,
      p50Ms: 2000,
      p95Ms: 3000,
      spawnCacheHits: 90,
      spawnTotal: 100,
      analysisMs: 800,
      executionMs: 4200,
    },
  ],
  patterns: [],
  workspaces: [],
};
function day(count: number, extra: Partial<DailyAnalytics["days"][number]> = {}) {
  return {
    day: "2026-03-30",
    count,
    timed: count,
    ok: count,
    failed: 0,
    interrupted: 0,
    unknown: 0,
    workspaceCounts: {},
    totalMs: 0,
    p50Ms: 0,
    p95Ms: 0,
    spawnCacheHits: 0,
    spawnTotal: 0,
    analysisMs: 0,
    executionMs: 0,
    ...extra,
  };
}
test("refresh uses the caller's shared filter, not dates normalized in the response", async () => {
  const h = harness();
  const filter = { ...DEFAULT_INVOCATION_FILTER, cmd: "test", workspaceId: "ws-2" };
  const initial = h.model.load(filter);
  assert.deepEqual(h.calls[0].args, { workspace: "/workspace", filter });
  h.calls[0].resolve(RESULT);
  await initial;
  const refreshed = h.model.load(filter);
  assert.deepEqual(h.calls[1].args, h.calls[0].args);
  h.calls[1].resolve(RESULT);
  await refreshed;
});
test("late filters, errors and disposed workspace requests cannot replace the latest view", async () => {
  const h = harness();
  const old = h.model.load(DEFAULT_INVOCATION_FILTER);
  const latest = h.model.load({ ...RESULT.filter, cmd: "test" });
  h.calls[1].resolve({ ...RESULT, days: [day(9)] });
  await latest;
  h.calls[0].reject(new Error("stale failure"));
  await old;
  assert.equal(h.view.data?.days[0].count, 9);
  assert.equal(h.view.error, null);
  const disposed = h.model.load(DEFAULT_INVOCATION_FILTER);
  h.model.dispose();
  h.calls[2].resolve(RESULT);
  await disposed;
  // The disposed response never lands; the last applied data stays put.
  assert.equal(h.view.data?.days[0].count, 9);
});
test("loads after disposal neither notify nor invoke IPC, even with reversed dates", async (t) => {
  const changed = t.mock.fn();
  const invoke = t.mock.fn(async () => assert.fail("unexpected analytics IPC"));
  const model = createAnalytics("/workspace", { invoke }, changed);
  model.dispose();
  await model.load(RESULT.filter);
  await model.load({ ...RESULT.filter, start: "2026-03-31" });
  assert.equal(changed.mock.callCount(), 0);
  assert.equal(invoke.mock.callCount(), 0);
});
test("reloading keeps the previous charts until the response lands", async () => {
  const h = harness();
  const initial = h.model.load(DEFAULT_INVOCATION_FILTER);
  h.calls[0].resolve(RESULT);
  await initial;
  const reloading = h.model.load({ ...RESULT.filter, cmd: "test" });
  assert.equal(h.view.loading, true);
  assert.equal(h.view.data?.days[0].count, 2);
  h.calls[1].reject(new Error("database busy"));
  await reloading;
  assert.equal(h.view.data, null);
  assert.match(h.view.error ?? "", /busy/);
});
test("fmtMs carries rounded seconds into the larger unit", () => {
  assert.equal(fmtMs(999), "999ms");
  assert.equal(fmtMs(9_420), "9.4s");
  assert.equal(fmtMs(9_950), "10s");
  assert.equal(fmtMs(42_000), "42s");
  assert.equal(fmtMs(119_950), "2m 0s");
  assert.equal(fmtMs(3_600_000), "1h 0m");
});
test("segments splits a series at days without durations", () => {
  assert.deepEqual(segments([1, null, 2], 2, 10), ["60,120", "80,40"]);
  assert.deepEqual(segments([], 2, 10), []);
});
test("errors remove stale data and retry preserves requested conditions", async () => {
  const h = harness();
  const failed = h.model.load(RESULT.filter);
  h.calls[0].reject(new Error("database busy"));
  await failed;
  assert.match(h.view.error ?? "", /busy/);
  assert.equal(h.view.loading, false);
  const retry = h.model.load(RESULT.filter);
  assert.deepEqual(h.calls[1].args, h.calls[0].args);
  h.calls[1].resolve(RESULT);
  await retry;
  assert.equal(h.view.error, null);
  assert.equal(h.view.data?.days[0].count, 2);
});
test("equal dates and optional endpoints still query the core", async () => {
  const h = harness();
  const sameDay = { ...RESULT.filter, start: RESULT.filter.end };
  const equal = h.model.load(sameDay);
  assert.equal(analyticsDateError(sameDay), null);
  assert.deepEqual(h.calls[0].args, { workspace: "/workspace", filter: sameDay });
  h.calls[0].resolve({ ...RESULT, filter: sameDay });
  await equal;
  const noStart = { ...RESULT.filter, start: null };
  const optionalStart = h.model.load(noStart);
  assert.deepEqual(h.calls[1].args, { workspace: "/workspace", filter: noStart });
  h.calls[1].resolve(RESULT);
  await optionalStart;
  const noEnd = { ...RESULT.filter, end: null };
  const optionalEnd = h.model.load(noEnd);
  assert.deepEqual(h.calls[2].args, { workspace: "/workspace", filter: noEnd });
  h.calls[2].resolve(RESULT);
  await optionalEnd;
});
test("reversed dates clear charts without querying, including refresh", async () => {
  const h = harness();
  const initial = h.model.load(DEFAULT_INVOCATION_FILTER);
  h.calls[0].resolve(RESULT);
  await initial;
  const filter = {
    ...RESULT.filter,
    start: "2026-03-31",
    cmd: "test" as const,
    outcome: "failed" as const,
    pattern: "//:app",
  };
  await h.model.load(filter);
  assert.equal(h.calls.length, 1);
  assert.equal(h.view.data, null);
  assert.equal(h.view.loading, false);
  assert.equal(h.view.error, null);
  assert.equal(analyticsDateError(filter), "The start date must be on or before the end date.");
  await h.model.load(filter);
  assert.equal(h.calls.length, 1);
});
test("a pending success cannot replace reversed dates", async () => {
  const h = harness();
  const success = h.model.load(DEFAULT_INVOCATION_FILTER);
  const filter = { ...RESULT.filter, start: "2026-03-31" };
  await h.model.load(filter);
  h.calls[0].resolve(RESULT);
  await success;
  assert.equal(h.view.data, null);
  assert.equal(h.view.loading, false);
  assert.equal(h.view.error, null);
  assert.ok(analyticsDateError(filter));
});
test("a pending failure cannot replace reversed dates", async () => {
  const h = harness();
  const failure = h.model.load(RESULT.filter);
  const filter = { ...RESULT.filter, start: "2026-03-31" };
  await h.model.load(filter);
  h.calls[0].reject(new Error("stale failure"));
  await failure;
  assert.equal(h.view.data, null);
  assert.equal(h.view.loading, false);
  assert.equal(h.view.error, null);
  assert.ok(analyticsDateError(filter));
});
test("correcting either reversed endpoint clears validation and resumes loading", async () => {
  const h = harness();
  await h.model.load({ ...RESULT.filter, start: "2026-03-31" });
  const earlierStart = h.model.load(RESULT.filter);
  assert.equal(analyticsDateError(RESULT.filter), null);
  assert.equal(h.view.loading, true);
  assert.deepEqual(h.calls[0].args, { workspace: "/workspace", filter: RESULT.filter });
  h.calls[0].resolve(RESULT);
  await earlierStart;
  assert.equal(h.view.data?.days[0].count, 2);
  await h.model.load({ ...RESULT.filter, start: "2026-03-31" });
  const filter = { ...RESULT.filter, start: "2026-03-31", end: "2026-03-31" };
  const laterEnd = h.model.load(filter);
  assert.equal(analyticsDateError(filter), null);
  assert.equal(h.view.loading, true);
  assert.deepEqual(h.calls[1].args, { workspace: "/workspace", filter });
  h.calls[1].resolve({ ...RESULT, filter });
  await laterEnd;
  assert.equal(h.view.error, null);
  assert.equal(h.view.loading, false);
  assert.equal(h.view.data?.days[0].count, 2);
});
test("workspace candidates are returned independently of the selected workspace", async () => {
  const h = harness();
  const workspaces = [
    { id: "ws-1", path: "/one" },
    { id: "ws-2", path: "/two" },
  ];
  const filter = { ...DEFAULT_INVOCATION_FILTER, workspaceId: "ws-2" };
  const changed = h.model.load(filter);
  assert.deepEqual(h.calls[0].args, { workspace: "/workspace", filter });
  h.calls[0].resolve({ ...RESULT, workspaces });
  await changed;
  assert.deepEqual(h.view.data?.workspaces, workspaces);
});
