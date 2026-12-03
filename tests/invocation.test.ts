import { test } from "node:test";
import type { DailyAnalytics } from "../src/lib/analytics.ts";
import assert from "node:assert/strict";
import {
  DEFAULT_HISTORY_FILTER,
  historyDayLabel,
  historyEmptyMessage,
  historyForAnalyticsDay,
  invocationStatus,
  isCoreCommand,
  sameAnalyticsFilter,
  sectionData,
  sectionMessage,
  sectionNoticeTone,
} from "../src/lib/invocation.ts";
import type { InvocationRecord, OwnedInvocation } from "../src/lib/types.ts";

const RECORD: InvocationRecord = {
  id: "one",
  workspace: "/workspace",
  cmd: "build",
  pattern: "//:app",
  startedAt: 1,
};

function owned(over: Partial<OwnedInvocation> = {}): OwnedInvocation {
  return {
    id: RECORD.id,
    workspace: "/workspace",
    cmd: "build",
    pattern: "//:app",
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

test("History filter helpers identify core commands, labels, and empty messages", () => {
  assert.equal(isCoreCommand("build"), true);
  assert.equal(isCoreCommand("test"), true);
  assert.equal(isCoreCommand("run"), true);
  assert.equal(isCoreCommand("query"), false);
  assert.equal(isCoreCommand(undefined), false);
  assert.equal(
    sameAnalyticsFilter(DEFAULT_HISTORY_FILTER.query, DEFAULT_HISTORY_FILTER.query),
    true,
  );
  assert.equal(historyDayLabel(DEFAULT_HISTORY_FILTER.query), null);
  assert.equal(
    historyDayLabel({ ...DEFAULT_HISTORY_FILTER.query, start: "2026-03-05", end: "2026-03-05" }),
    "2026-03-05",
  );
  assert.equal(historyEmptyMessage(DEFAULT_HISTORY_FILTER), "No build/test/run invocations.");
  assert.equal(
    historyEmptyMessage({
      query: {
        start: "2026-03-05",
        end: "2026-03-05",
        cmd: "*",
        outcome: "failed",
        pattern: null,
        workspaceId: null,
      },
      runningOnly: false,
      workspaceLabel: null,
    }),
    "No failed invocations for 2026-03-05.",
  );
});

test("Analytics drilldown keeps the chart's command, recorded result, workspace and pattern", () => {
  const day = "2026-11-01";
  const chart: Pick<DailyAnalytics, "filter" | "workspaces"> = {
    workspaces: [{ id: "workspace-id", path: "/workspace" }],
    filter: {
      workspaceId: "workspace-id",
      pattern: "//:app",
      outcome: "ok",
      start: "2026-10-01",
      end: "2026-11-05",
      cmd: null,
    },
  };
  for (const cmd of [null, "*", "query"] as const) {
    assert.deepEqual(historyForAnalyticsDay(day, { ...chart, filter: { ...chart.filter, cmd } }), {
      query: {
        workspaceId: "workspace-id",
        pattern: "//:app",
        outcome: "ok",
        start: day,
        end: day,
        cmd,
      },
      runningOnly: false,
      workspaceLabel: "/workspace",
    });
  }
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
