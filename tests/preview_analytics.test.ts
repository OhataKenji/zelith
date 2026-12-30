import { test } from "node:test";
import assert from "node:assert/strict";
import { previewAnalytics } from "../src/preview/analytics.ts";
import type { AnalyticsFilter } from "../src/lib/analytics.ts";

const NOW = new Date(2026, 2, 30, 12).getTime();
const DEMO = { workspace: "/demo", startedAt: NOW };
const PERIOD = { start: "2026-03-30", end: "2026-03-31" };

test("selecting command arguments limits daily counts but preserves the ranking and untimed invocations", () => {
  const records = [
    { ...DEMO, cmd: "build", commandArguments: "//:a", finishedAt: NOW + 100, exitCode: 0 },
    { ...DEMO, cmd: "build", commandArguments: "//:a", exitCode: 1 },
    { ...DEMO, cmd: "test", commandArguments: "//:b", finishedAt: NOW + 500, exitCode: 8 },
    { ...DEMO, cmd: "run", commandArguments: "//:a", finishedAt: NOW + 900, exitCode: 0 },
    { ...DEMO, cmd: "build", commandArguments: "//:a" },
  ];
  const before = structuredClone(records);
  const result = previewAnalytics(records, { ...PERIOD, commandArguments: "//:a" }, NOW);
  assert.deepEqual(result.days, [
    {
      day: "2026-03-30",
      count: 4,
      timed: 2,
      ok: 2,
      failed: 1,
      interrupted: 0,
      unknown: 1,
      workspaceCounts: { "/demo": 4 },
      totalMs: 1000,
      p50Ms: 100,
      p95Ms: 900,
      spawnCacheHits: 0,
      spawnTotal: 0,
      analysisMs: 0,
      executionMs: 0,
    },
    {
      day: "2026-03-31",
      count: 0,
      timed: 0,
      ok: 0,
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
    },
  ]);
  assert.deepEqual(result.commandArgumentRanking, [
    {
      rootRelpath: null,
      commandArguments: "//:a",
      invocations: 4,
      totalMs: 1000,
      p50Ms: 100,
      p95Ms: 900,
    },
    {
      rootRelpath: null,
      commandArguments: "//:b",
      invocations: 1,
      totalMs: 500,
      p50Ms: 500,
      p95Ms: 500,
    },
  ]);
  assert.deepEqual(records, before);
});

test("both periods apply argument filters and rank durations across local calendar days", () => {
  const first = new Date(2026, 2, 28).getTime();
  const start = new Date(2026, 2, 30).getTime();
  function build(startedAt: number, ms: number, commandArguments = "//:a") {
    return {
      workspace: "/demo",
      cmd: "build",
      commandArguments,
      startedAt,
      finishedAt: startedAt + ms,
    };
  }
  const { summary } = previewAnalytics(
    [
      build(first - 1, 900),
      build(first, 100),
      build(first, 500, "//:b"),
      build(start - 1, 200),
      build(start, 300),
      build(start, 800, "//:b"),
      build(new Date(2026, 2, 31).getTime(), 400),
    ],
    { ...PERIOD, commandArguments: "//:a" },
    NOW,
  );
  assert.equal(summary.previousStart, "2026-03-28");
  assert.equal(summary.previousEnd, "2026-03-29");
  assert.equal(summary.inProgress, true);
  assert.equal(
    previewAnalytics([], PERIOD, new Date(2026, 3, 1).getTime()).summary.inProgress,
    false,
  );
  assert.equal(summary.previous.totalMs, 300);
  assert.equal(summary.current.p50Ms, 300);
  assert.equal(summary.current.p95Ms, 400);
});

test("ranking combines worktrees by root, including one group for unknown roots", () => {
  const run = { cmd: "test", commandArguments: "//:a //:b", startedAt: NOW, finishedAt: NOW + 50 };
  const { commandArgumentRanking } = previewAnalytics(
    [
      { ...run, workspace: "/one" },
      { ...run, workspace: "/main/app", rootRelpath: "app" },
      { ...run, workspace: "/two" },
      { ...run, workspace: "/tools", rootRelpath: "tools" },
      { ...run, workspace: "/feature/app", rootRelpath: "app" },
    ],
    PERIOD,
    NOW,
  );
  assert.deepEqual(
    commandArgumentRanking.map((row) => [row.rootRelpath, row.totalMs]),
    [
      ["app", 100],
      [null, 100],
      ["tools", 50],
    ],
  );
});

test("command and outcome selection apply to both daily results and ranking", () => {
  const result = previewAnalytics(
    [
      { ...DEMO, cmd: "build", commandArguments: "//:a", finishedAt: NOW + 100, exitCode: 8 },
      { ...DEMO, cmd: "test", commandArguments: "//:b", finishedAt: NOW + 500, exitCode: 8 },
      { ...DEMO, cmd: "test", commandArguments: "//:c", finishedAt: NOW + 900, exitCode: 0 },
    ],
    { ...PERIOD, cmd: "test", outcome: "interrupted" },
    NOW,
  );
  assert.equal(result.days[0].interrupted, 1);
  assert.equal(result.days[0].count, 1);
  assert.deepEqual(
    result.commandArgumentRanking.map((row) => row.commandArguments),
    ["//:b"],
  );
});

test("default command filter covers build/test/run while * and explicit cmds include others", () => {
  const records = [
    { ...DEMO, cmd: "run", commandArguments: "//a/... //b/...", exitCode: 0 },
    { ...DEMO, cmd: "coverage", commandArguments: "" },
    { ...DEMO, cmd: "query", commandArguments: "//a/...", exitCode: 0 },
  ];
  const core = previewAnalytics(records, PERIOD, NOW);
  assert.equal(core.days[0].count, 1);
  assert.equal(core.days[0].ok, 1);
  assert.equal(core.commandArgumentRanking.length, 1);
  const all = previewAnalytics(records, { ...PERIOD, cmd: "*" }, NOW);
  assert.equal(all.days[0].count, 3);
  assert.equal(all.days[0].unknown, 1);
  assert.equal(all.commandArgumentRanking.length, 2);
  assert.equal(previewAnalytics(records, { ...PERIOD, cmd: "coverage" }, NOW).days[0].count, 1);
  assert.equal(
    previewAnalytics(records, { ...PERIOD, cmd: "*", outcome: "unknown" }, NOW).days[0].count,
    1,
  );
  assert.equal(
    previewAnalytics(records, { ...PERIOD, commandArguments: "//a/..." }, NOW).days[0].count,
    0,
  );
  assert.equal(
    previewAnalytics(records, { ...PERIOD, commandArguments: "//a/... //b/..." }, NOW).days[0]
      .count,
    1,
  );
});

test("timings clamp negative durations and use nearest-rank percentiles", () => {
  const result = previewAnalytics(
    [
      { ...DEMO, cmd: "build", commandArguments: "//:a", finishedAt: NOW - 1, exitCode: 0 },
      { ...DEMO, cmd: "build", commandArguments: "//:a", finishedAt: NOW + 100, exitCode: 0 },
      { ...DEMO, cmd: "build", commandArguments: "//:a", finishedAt: NOW + 200, exitCode: 0 },
      { ...DEMO, cmd: "build", commandArguments: "//:a", finishedAt: NOW + 300, exitCode: 0 },
    ],
    PERIOD,
    NOW,
  );
  assert.deepEqual(result.commandArgumentRanking, [
    {
      rootRelpath: null,
      commandArguments: "//:a",
      invocations: 4,
      totalMs: 600,
      p50Ms: 100,
      p95Ms: 300,
    },
  ]);
});

test("missing dates default to thirty local calendar days without adding optional filters", () => {
  const result = previewAnalytics([], {}, NOW);
  assert.deepEqual(result.filter, { start: "2026-03-01", end: "2026-03-30" });
  assert.equal(result.today, "2026-03-30");
  assert.equal(result.days.length, 30);
});

test("calendar validation accepts leap days and early years", () => {
  assert.equal(
    previewAnalytics([], { start: "2024-01-01", end: "2024-12-31" }, NOW).days.length,
    366,
  );
  assert.equal(
    previewAnalytics([], { start: "0000-02-29", end: "0000-02-29" }, NOW).days[0].day,
    "0000-02-29",
  );
  assert.equal(
    previewAnalytics([], { start: "2011-12-30", end: "2011-12-30" }, NOW).days.length,
    1,
  );
});

test("invalid calendars and excessive or reversed periods are rejected", () => {
  assert.throws(
    () => previewAnalytics([], { start: "2025-02-29", end: "2025-03-01" }, NOW),
    /invalid analytics filter/,
  );
  assert.throws(
    () => previewAnalytics([], { start: "2026-3-01", end: "2026-03-01" }, NOW),
    /invalid analytics filter/,
  );
  assert.throws(
    () => previewAnalytics([], { start: "2024-01-01", end: "2025-01-01" }, NOW),
    /invalid analytics filter/,
  );
  assert.throws(
    () => previewAnalytics([], { start: "2026-03-31", end: "2026-03-30" }, NOW),
    /invalid analytics filter/,
  );
});

test("unsupported filters and arguments exceeding the UTF-8 byte limit are rejected", () => {
  assert.throws(
    () => previewAnalytics([], { ...PERIOD, cmd: "build;test" }, NOW),
    /invalid analytics filter/,
  );
  assert.throws(
    () => previewAnalytics([], { ...PERIOD, outcome: "other" } as unknown as AnalyticsFilter, NOW),
    /invalid analytics filter/,
  );
  assert.throws(
    () => previewAnalytics([], { ...PERIOD, commandArguments: "é".repeat(32769) }, NOW),
    /invalid analytics filter/,
  );
  assert.equal(
    previewAnalytics([], { ...PERIOD, commandArguments: "é".repeat(32768) }, NOW).days.length,
    2,
  );
});

test("workspace selection limits records to the chosen workspace", () => {
  const records = [
    {
      workspace: "/one",
      cmd: "build",
      commandArguments: "//:a",
      startedAt: NOW,
      finishedAt: NOW + 100,
      exitCode: 0,
    },
    {
      workspace: "/two",
      rootRelpath: "app",
      cmd: "build",
      commandArguments: "//:b",
      startedAt: NOW,
      finishedAt: NOW + 900,
      exitCode: 0,
    },
  ];
  const all = previewAnalytics(records, PERIOD, NOW);
  assert.deepEqual(all.workspaces, [
    { id: "/one", path: "/one", rootRelpath: null },
    { id: "/two", path: "/two", rootRelpath: "app" },
  ]);
  assert.equal(all.days[0].count, 2);
  assert.deepEqual(all.days[0].workspaceCounts, { "/one": 1, "/two": 1 });
  assert.deepEqual(all.days[1].workspaceCounts, {});
  const unknown = previewAnalytics(records, { ...PERIOD, rootRelpath: "" }, NOW);
  assert.deepEqual(unknown.days[0].workspaceCounts, { "/one": 1 });
  const rooted = previewAnalytics(records, { ...PERIOD, rootRelpath: "app" }, NOW);
  assert.deepEqual(rooted.days[0].workspaceCounts, { "/two": 1 });
  const conflict = previewAnalytics(
    records,
    { ...PERIOD, rootRelpath: "app", workspaceId: "/one" },
    NOW,
  );
  assert.equal(conflict.days[0].count, 0);
  assert.deepEqual(conflict.commandArgumentRanking, []);
  assert.deepEqual(conflict.workspaces, all.workspaces);
  const selected = previewAnalytics(records, { ...PERIOD, workspaceId: "/two" }, NOW);
  assert.equal(selected.days[0].count, 1);
  assert.deepEqual(selected.days[0].workspaceCounts, { "/two": 1 });
  assert.deepEqual(
    selected.commandArgumentRanking.map((row) => row.commandArguments),
    ["//:b"],
  );
  const everywhere = previewAnalytics(records, { ...PERIOD, workspaceId: "*" }, NOW, "/one");
  assert.equal(everywhere.days[0].count, 2);
  assert.deepEqual(everywhere.workspaces, all.workspaces);
  const current = previewAnalytics(records, PERIOD, NOW, "/one");
  assert.deepEqual(current.days[0].workspaceCounts, { "/one": 1 });
  const byArguments = previewAnalytics(records, { ...PERIOD, commandArguments: "//:a" }, NOW);
  assert.deepEqual(byArguments.days[0].workspaceCounts, { "/one": 1 });
  const mistyped = previewAnalytics(records, { ...PERIOD, cmd: "test" }, NOW);
  assert.deepEqual(mistyped.days[0].workspaceCounts, {});
  const failed = previewAnalytics(records, { ...PERIOD, outcome: "failed" }, NOW);
  assert.deepEqual(failed.days[0].workspaceCounts, {});
  assert.throws(
    () => previewAnalytics(records, { ...PERIOD, workspaceId: "/missing" }, NOW),
    /invalid analytics filter/,
  );
});

test("All workspaces combines worktrees in the same repository", () => {
  const run = { ...DEMO, rootRelpath: "app", cmd: "test", commandArguments: "//:a" };
  const records = [
    { ...run, repository: "org/shared", finishedAt: NOW + 100 },
    { ...run, repository: "org/shared", workspace: "/feature", finishedAt: NOW + 400 },
    { ...run, workspace: "/other", finishedAt: NOW + 300 },
  ];
  const all = previewAnalytics(records, { ...PERIOD, workspaceId: "*" }, NOW, "/demo");
  assert.equal(all.days[0].count, 3);
  assert.deepEqual(
    all.commandArgumentRanking.map((row) => [row.repository, row.totalMs]),
    [
      ["org/shared", 500],
      ["/other", 300],
    ],
  );
});

test("previewAnalytics averages analysis and execution phases independently per invocation", () => {
  const result = previewAnalytics(
    [
      {
        ...DEMO,
        cmd: "build",
        commandArguments: "//:a",
        finishedAt: NOW + 5000,
        exitCode: 0,
        analysisMs: 300,
        executionMs: 1200,
      },
      {
        ...DEMO,
        cmd: "build",
        commandArguments: "//:a",
        finishedAt: NOW + 14000,
        exitCode: 0,
        analysisMs: 4000,
        executionMs: 10000,
      },
      {
        ...DEMO,
        cmd: "build",
        commandArguments: "//:a",
        finishedAt: NOW + 600,
        exitCode: 1,
        analysisMs: 500,
      },
    ],
    { start: "2026-03-30", end: "2026-03-30" },
    NOW,
  );
  assert.equal(result.days[0].analysisMs, 1600);
  assert.equal(result.days[0].executionMs, 5600);
});
