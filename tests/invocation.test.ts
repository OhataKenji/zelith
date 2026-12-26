import { mock, test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_FILTER,
  dateRange,
  filterInvocations,
  historyEmptyMessage,
  analyticsQuery,
  invocationSummary,
  invocationWorkspaceNames,
  invocationStatus,
  isCoreCommand,
  localDay,
  matchesInvocationFilter,
  sectionData,
  sectionMessage,
  sectionNoticeTone,
} from "../src/lib/invocation.ts";
import type { InvocationRecord, ZelithOwnedInvocation } from "../src/lib/types.ts";

// Keep the dated fixtures inside the default 30-day window.
mock.method(Date, "now", () => 86400000);

const RECORD: InvocationRecord = {
  id: "one",
  workspace: "/workspace",
  cmd: "build",
  commandArguments: "//:app",
  startedAt: 1,
};

function owned(over: Partial<ZelithOwnedInvocation> = {}): ZelithOwnedInvocation {
  return {
    id: RECORD.id,
    workspace: "/workspace",
    cmd: "build",
    commandArguments: "//:app",
    startedAt: 1,
    stoppable: true,
    stopping: false,
    console: true,
    ...over,
  };
}

test("a live owned entry always reads running or stopping", () => {
  assert.equal(invocationStatus(RECORD, owned()).label, "● running");
  assert.equal(invocationStatus(RECORD, owned({ stopping: true })).label, "■ stopping");
  // A BEP result that already arrived cannot outrank the live process: a
  // `run` program may still be going after its build succeeded.
  const runDone = { ...RECORD, cmd: "run", finishedAt: 2, exitCode: 0 };
  assert.equal(invocationStatus(runDone, owned({ cmd: "run" })).label, "● running");
  assert.equal(
    invocationStatus(runDone, owned({ cmd: "run", stopping: true })).label,
    "■ stopping",
  );
  assert.equal(invocationStatus(RECORD).label, "? outcome unknown");
});

test("a finished run reports its build result, never the program's", () => {
  const run = { ...RECORD, cmd: "run" };
  assert.equal(invocationStatus({ ...run, finishedAt: 2, exitCode: 0 }).label, "✓ build succeeded");
  assert.equal(
    invocationStatus({ ...run, finishedAt: 2, exitCode: 3 }).label,
    "✗ build failed (exit 3)",
  );
  assert.equal(invocationStatus({ ...RECORD, finishedAt: 2, exitCode: 0 }).label, "✓ succeeded");
  assert.equal(
    invocationStatus({ ...RECORD, finishedAt: 2, exitCode: 3 }).label,
    "✗ failed (exit 3)",
  );
});

test("a rejected local process is a failure without claiming a BEP build result", () => {
  const run = { ...RECORD, cmd: "run" };
  assert.deepEqual(invocationStatus(run, undefined, 9), {
    kind: "failed",
    label: "✗ process failed (exit 9)",
  });
  assert.deepEqual(invocationStatus(run, undefined, 8), {
    kind: "failed",
    label: "✗ process failed (exit 8)",
  });
  assert.equal(invocationStatus(RECORD, undefined, 8).kind, "interrupted");
  assert.equal(invocationStatus(run, undefined, 0).kind, "unknown");
  assert.equal(invocationStatus(run, undefined, null).kind, "unknown");
});

test("History filters distinguish process failures, running owners and saved results", () => {
  const record = owned();
  const diagnostic = { ...record, processExitCode: 9, output: "Another command is running." };
  const rows = [
    { record, diagnostic },
    { record, diagnostic: { ...diagnostic, processExitCode: null } },
    { record, zelithOwnedInvocation: record },
    { record, zelithOwnedInvocation: owned({ stopping: true }) },
    { record: { ...RECORD, exitCode: 1 } },
    { record: { ...RECORD, exitCode: 0 } },
    { record: { ...RECORD, exitCode: 8 } },
  ];
  assert.deepEqual(
    rows.filter((row) => matchesInvocationFilter(row, DEFAULT_FILTER)),
    rows,
  );
  assert.deepEqual(
    rows.filter((row) => matchesInvocationFilter(row, { ...DEFAULT_FILTER, status: "failed" })),
    [rows[0], rows[4]],
  );
  assert.deepEqual(
    rows.filter((row) => matchesInvocationFilter(row, { ...DEFAULT_FILTER, status: "running" })),
    [rows[2], rows[3]],
  );
});

test("History orders pinned live rows by date alongside saved runs", () => {
  const live = owned({ startedAt: 1 });
  const older = { record: live, zelithOwnedInvocation: live };
  const newer = { record: { ...RECORD, id: "newer", startedAt: 86_400_001 } };
  assert.deepEqual(filterInvocations([older, newer], DEFAULT_FILTER), [newer, older]);
});

test("History default filter keeps build/test/run, hides query commands, and sorts day views by duration", () => {
  assert.equal(isCoreCommand("build"), true);
  assert.equal(isCoreCommand("test"), true);
  assert.equal(isCoreCommand("run"), true);
  assert.equal(isCoreCommand("query"), false);
  assert.equal(isCoreCommand("cquery"), false);
  assert.equal(isCoreCommand(undefined), false);

  const day = new Date(2026, 10, 1, 12, 0, 0).getTime();
  const dayFilter = { ...DEFAULT_FILTER, start: "2026-11-01", end: "2026-11-01", cmd: "*" };
  const rows = [
    { record: { ...RECORD, id: "q", cmd: "query", startedAt: day, finishedAt: day + 500 } },
    { record: { ...RECORD, id: "fast", cmd: "build", startedAt: day, finishedAt: day + 100 } },
    { record: { ...RECORD, id: "slow", cmd: "test", startedAt: day, finishedAt: day + 900 } },
  ];
  assert.deepEqual(
    filterInvocations(
      rows.map(({ record }) => ({ record: { ...record, startedAt: 1 } })),
      DEFAULT_FILTER,
    ).map((r) => r.record.id),
    ["fast", "slow"],
  );
  assert.deepEqual(
    filterInvocations(rows, dayFilter).map((r) => r.record.id),
    ["slow", "q", "fast"],
  );
  assert.equal(historyEmptyMessage(DEFAULT_FILTER), "No build/test/run invocations.");
  assert.equal(
    historyEmptyMessage({ ...dayFilter, status: "failed" }),
    "No failed invocations for 2026-11-01 in recent history.",
  );
});

test("a shared date range includes both local endpoints and keeps History order", () => {
  const now = new Date(2026, 10, 30, 12).getTime();
  const range = dateRange(DEFAULT_FILTER, now);
  assert.deepEqual(range, { start: "2026-11-01", end: "2026-11-30" });
  const rows = [31, 30, 12, 1, 0].map((day) => ({
    record: {
      ...RECORD,
      id: String(day),
      startedAt: new Date(2026, 10, day, day === 30 ? 23 : 0).getTime(),
    },
  }));
  const selected = filterInvocations(rows, { ...DEFAULT_FILTER, ...range });
  assert.deepEqual(
    selected.map((row) => row.record.id),
    ["30", "12", "1"],
  );
});

test("local search and minimum duration narrow the same records without changing Analytics", () => {
  const filter = { ...DEFAULT_FILTER, search: " APP  workspace onE BuILD ", minDurationMs: 1000 };
  const match = { record: { ...RECORD, finishedAt: 1001 } };
  const rows = [
    match,
    { record: RECORD },
    { record: { ...RECORD, finishedAt: 1000 } },
    { record: { ...match.record, id: "two" } },
    { record: { ...match.record, cmd: "test" } },
    { record: { ...match.record, workspace: "/other" } },
    { record: { ...match.record, commandArguments: "//:other" } },
  ];
  assert.deepEqual(filterInvocations(rows, filter), [match]);
  assert.deepEqual(analyticsQuery({ ...filter, sort: "shortest" }), analyticsQuery(DEFAULT_FILTER));
});

test("sorting never treats missing times as fast or old", () => {
  const short = { record: { ...RECORD, startedAt: 200, finishedAt: 220 } };
  const long = { record: { ...RECORD, startedAt: 100, finishedAt: 350 } };
  const unknown = { record: { id: "unknown", cmd: "test" } };
  const rows = [short, long, unknown];
  for (const sort of ["oldest", "longest"] as const) {
    assert.deepEqual(filterInvocations(rows, { ...DEFAULT_FILTER, sort }), [long, short, unknown]);
  }
  assert.deepEqual(filterInvocations(rows, { ...DEFAULT_FILTER, sort: "shortest" }), [
    short,
    long,
    unknown,
  ]);
  assert.deepEqual(rows, [short, long, unknown]);
});

test("workspace names distinguish checkouts with identical directory names", () => {
  const rows = ["/main/app", "/main/tools", "/change/app", "/main/tools"].map((workspace) => ({
    record: { ...RECORD, workspace },
  }));
  assert.deepEqual(
    [...invocationWorkspaceNames(rows).values()],
    ["/main/app", "tools", "/change/app"],
  );
});

test("success rate excludes unknown results and interruptions, duration includes all timed rows", () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    record: { ...RECORD, id: String(i), exitCode: 8, finishedAt: 20 - i },
  }));
  assert.deepEqual(
    invocationSummary([
      ...rows,
      { record: { ...RECORD, exitCode: 0 } },
      { record: { ...RECORD, exitCode: 3 } },
      { record: RECORD },
    ]),
    { successRate: 0.5, medianMs: 9, p95Ms: 18 },
  );
  assert.deepEqual(invocationSummary([{ record: RECORD }]), {
    successRate: null,
    medianMs: null,
    p95Ms: null,
  });
});

test("Analytics drilldown keeps the chart's command, recorded result, workspace and arguments", () => {
  const day = "2026-11-01";
  const startedAt = new Date(2026, 10, 1, 12).getTime();
  const record = {
    ...RECORD,
    workspace: "/workspace",
    rootRelpath: "app",
    commandArguments: "//:app",
    startedAt,
    exitCode: 0,
  };
  const run = owned({ startedAt });
  const rows = [
    { record },
    { record: { ...record, cmd: "query" } },
    { record: { ...record, workspace: "/other" } },
    { record: { ...record, commandArguments: "//:other" } },
    { record: { ...record, exitCode: 8 } },
    { record: run, zelithOwnedInvocation: run },
    { record, diagnostic: { ...run, processExitCode: 1, output: "" } },
  ];
  const filter = {
    ...DEFAULT_FILTER,
    rootRelpath: "app",
    workspace: { id: "workspace-id", path: record.workspace, rootRelpath: "app" },
    commandArguments: record.commandArguments,
    outcome: "ok" as const,
    start: day,
    end: day,
  };
  assert.deepEqual(analyticsQuery(filter), {
    workspaceId: "workspace-id",
    rootRelpath: "app",
    commandArguments: record.commandArguments,
    outcome: "ok",
    start: day,
    end: day,
    cmd: null,
  });
  const matching = (cmd: string | null) => filterInvocations(rows, { ...filter, cmd });
  assert.deepEqual(filterInvocations(rows, { ...filter, rootRelpath: "tools" }), []);
  assert.deepEqual(matching(null), [rows[0]]);
  assert.deepEqual(matching("*"), rows.slice(0, 2));
  assert.deepEqual(matching("query"), [rows[1]]);
});

test("partial observations retain data and explain the missing tail", () => {
  const section = { status: "incomplete" as const, data: ["accepted"], note: "invalid last event" };
  assert.deepEqual(sectionData(section), ["accepted"]);
  assert.equal(sectionMessage(section), "incomplete — invalid last event");
});

test("missing and unreadable observations remain distinct without changing a known result", () => {
  assert.equal(sectionData({ status: "missing" }), null);
  assert.match(sectionMessage({ status: "missing" }), /^missing/);
  assert.equal(
    sectionMessage({ status: "read_error", note: "permission denied" }),
    "read error — permission denied",
  );
  assert.equal(
    sectionMessage({ status: "parse_error", note: "no Finishing event" }),
    "parse error — no Finishing event",
  );
  assert.equal(
    sectionMessage({ status: "not_available", note: "still running" }),
    "not available — still running",
  );
  assert.equal(invocationStatus({ ...RECORD, finishedAt: 2, exitCode: 0 }).label, "✓ succeeded");
});

test("section notices distinguish broken reads, partial data, and absent records", () => {
  assert.equal(sectionNoticeTone({ status: "read_error", note: "permission denied" }), "error");
  assert.equal(sectionNoticeTone({ status: "parse_error", note: "invalid JSON" }), "error");
  assert.equal(
    sectionNoticeTone({ status: "incomplete", data: "partial", note: "truncated" }),
    "warning",
  );
  assert.equal(
    sectionNoticeTone({ status: "truncated", data: "tail", note: "Showing the tail." }),
    "info",
  );
  assert.equal(
    sectionMessage({ status: "truncated", data: "tail", note: "Showing the tail." }),
    "Showing the tail.",
  );
  assert.equal(sectionNoticeTone({ status: "missing" }), "neutral");
  assert.equal(sectionNoticeTone({ status: "not_available", note: "still running" }), "neutral");
  assert.equal(sectionNoticeTone({ status: "ok", data: "complete" }), "neutral");
});

test("pending observations carry no data and read as neutral", () => {
  assert.equal(sectionData({ status: "pending" }), null);
  assert.equal(sectionMessage({ status: "pending" }), "No build events available yet.");
  assert.equal(sectionNoticeTone({ status: "pending" }), "neutral");
});

test("build exit determines outcome even when its finish time was not recorded", () => {
  assert.equal(invocationStatus({ ...RECORD, exitCode: 0 }).kind, "succeeded");
  assert.equal(invocationStatus({ ...RECORD, exitCode: 3 }).kind, "failed");
  assert.equal(invocationStatus({ ...RECORD, exitCode: 8 }).kind, "interrupted");
});

test("missing build exit remains unknown even when its finish time was recorded", () => {
  assert.equal(invocationStatus({ ...RECORD, finishedAt: 2 }).kind, "unknown");
  assert.equal(invocationStatus(undefined).kind, "unknown");
});

test("an unobserved invocation has no invented input or result", () => {
  assert.deepEqual(invocationStatus({ id: "reserved" }), {
    kind: "unknown",
    label: "? outcome unknown",
  });
  assert.equal(invocationStatus(undefined, owned({ id: "reserved" })).kind, "running");
});

test("icon status and description agree for live and finished invocations", () => {
  assert.deepEqual(invocationStatus(RECORD, owned()), {
    kind: "running",
    label: "● running",
  });
  assert.deepEqual(invocationStatus(RECORD, owned({ stopping: true })), {
    kind: "stopping",
    label: "■ stopping",
  });
  assert.deepEqual(invocationStatus({ ...RECORD, finishedAt: 2, exitCode: 0 }), {
    kind: "succeeded",
    label: "✓ succeeded",
  });
  assert.deepEqual(invocationStatus({ ...RECORD, finishedAt: 2, exitCode: 3 }), {
    kind: "failed",
    label: "✗ failed (exit 3)",
  });
});

test("localDay formats local YYYY-MM-DD calendar dates and rejects missing timestamps", () => {
  assert.equal(localDay(undefined), null);
  assert.equal(localDay(Number.NaN), null);
  assert.equal(localDay(new Date(2026, 2, 5, 23, 59, 59).getTime()), "2026-03-05");
});
