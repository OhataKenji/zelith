import { test } from "node:test";
import {
  ALL_WORKSPACES,
  DEFAULT_FILTER,
  analyticsQuery,
  commandArgumentChoice,
} from "../src/lib/invocation.ts";
import assert from "node:assert/strict";
import {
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
    commandArguments: null,
    workspaceId: null,
    rootRelpath: null,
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
  commandArgumentRanking: [],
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
test("default request leaves calendar resolution to the core", async () => {
  const h = harness();
  const initial = h.model.load(analyticsQuery(DEFAULT_FILTER));
  assert.deepEqual(h.calls[0].args, {
    workspace: "/workspace",
    filter: { ...RESULT.filter, start: null, end: null },
  });
  h.calls[0].resolve(RESULT);
  await initial;
  assert.deepEqual(h.view.data?.filter, RESULT.filter);
});
test("late filters, errors and disposed workspace requests cannot replace the latest view", async () => {
  const h = harness();
  const old = h.model.load(RESULT.filter);
  const latest = h.model.load({ ...RESULT.filter, cmd: "test" });
  h.calls[1].resolve({ ...RESULT, days: [day(9)] });
  await latest;
  h.calls[0].reject(new Error("stale failure"));
  await old;
  assert.equal(h.view.data?.days[0].count, 9);
  assert.equal(h.view.error, null);
  const disposed = h.model.load(RESULT.filter);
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
  const initial = h.model.load(RESULT.filter);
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
test("invalid drafts keep the last valid chart and never reach IPC", async () => {
  const h = harness();
  const pending = h.model.load(RESULT.filter);
  const reversed = { ...RESULT.filter, start: "2026-03-31" };
  const tooLong = { ...RESULT.filter, start: "2025-03-29" };
  assert.match(analyticsDateError(reversed) ?? "", /on or before/);
  assert.match(analyticsDateError(tooLong) ?? "", /366/);
  assert.equal(analyticsDateError({ ...tooLong, start: "2025-03-30" }), null);
  await h.model.load(reversed);
  h.calls[0].resolve(RESULT);
  await pending;
  await h.model.load(tooLong);
  assert.equal(h.calls.length, 1);
  assert.equal(h.view.data, RESULT);
  const corrected = h.model.load({ ...reversed, end: reversed.start });
  assert.equal(h.calls.length, 2);
  h.calls[1].resolve(RESULT);
  await corrected;
});
test("workspace selection uses its ID and retains the available paths", async () => {
  const h = harness();
  const workspaces = [
    { id: "ws-1", path: "/one", rootRelpath: "." },
    { id: "ws-2", path: "/two", rootRelpath: "app" },
  ];
  const filter = analyticsQuery({ ...DEFAULT_FILTER, workspace: workspaces[1] });
  const changed = h.model.load(filter);
  assert.equal(filter.workspaceId, "ws-2");
  assert.deepEqual(h.calls[0].args, { workspace: "/workspace", filter });
  h.calls[0].resolve({ ...RESULT, filter, workspaces });
  await changed;
  assert.deepEqual(h.view.data?.workspaces, workspaces);
});

test("ranking selects the root and exact arguments, then clears just the arguments", () => {
  const workspace = { id: "1", path: "/main/app", rootRelpath: "app" };
  const row = { rootRelpath: "app", commandArguments: "//:a //:b" };
  const filter = {
    ...DEFAULT_FILTER,
    cmd: "test",
    workspace,
    commandArguments: row.commandArguments,
  };
  const choice = commandArgumentChoice(filter, row);
  assert.equal(choice.active, false);
  assert.deepEqual(choice.next, { ...filter, rootRelpath: "app" });
  const repeat = commandArgumentChoice(choice.next, row);
  assert.equal(repeat.active, true);
  assert.deepEqual(repeat.next, { ...filter, rootRelpath: "app", commandArguments: null });
});

test("an unknown ranking row selects only unknown roots without choosing a workspace", () => {
  const row = { rootRelpath: null, commandArguments: "//:a" };
  const all = { ...DEFAULT_FILTER, commandArguments: row.commandArguments };
  const choice = commandArgumentChoice(all, row);
  assert.equal(choice.active, false);
  assert.deepEqual(choice.next, { ...all, rootRelpath: "" });
  const workspace = { id: "1", path: "/owner", rootRelpath: null };
  const repeat = commandArgumentChoice({ ...choice.next, workspace }, row);
  assert.equal(repeat.active, true);
  assert.deepEqual(repeat.next, { ...DEFAULT_FILTER, rootRelpath: "", workspace });
});

test("selecting a global ranking row narrows identical arguments to its workspace", () => {
  const owner = { id: "2", path: "/other/app", rootRelpath: "app" };
  const row = { rootRelpath: "app", commandArguments: "//:test" };
  const filter = { ...DEFAULT_FILTER, ...row, workspace: ALL_WORKSPACES };
  const choice = commandArgumentChoice(filter, row, owner);
  assert.equal(choice.active, false);
  assert.deepEqual(choice.next, { ...filter, workspace: owner });
  const repeat = commandArgumentChoice(choice.next, row);
  assert.equal(repeat.active, true);
  assert.deepEqual(repeat.next, { ...filter, workspace: owner, commandArguments: null });
});
