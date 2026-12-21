import assert from "node:assert/strict";
import { mock, test } from "node:test";
import {
  DEFAULT_FILTER,
  nextHistorySelection,
  type InvocationFilter,
  type InvocationRow,
} from "../src/lib/invocation.ts";

// Keep the dated fixtures inside the default 30-day window.
mock.method(Date, "now", () => new Date(2026, 10, 3).getTime());

const kinds = ["missing", "success", "failure", "query", "otherDay", "live"] as const;
type Kind = (typeof kinds)[number];

function row(id: string, kind: Kind): InvocationRow[] {
  if (kind === "missing") return [];
  const record = {
    id,
    cmd: kind === "query" ? "query" : "build",
    exitCode: kind === "failure" ? 1 : 0,
    startedAt: new Date(2026, 10, kind === "otherDay" ? 2 : 1, 12).getTime(),
  };
  if (kind !== "live") return [{ record }];
  const zelithOwnedInvocation = {
    ...record,
    workspace: "/ws",
    commandArguments: "//:app",
    console: true,
    stopping: false,
    stoppable: true,
  };
  return [{ record: zelithOwnedInvocation, zelithOwnedInvocation }];
}

// Independent membership tables for the six fixtures in HistorySelection.tla.
// A/B have equal durations, so A precedes B both in History and on day clicks.
const statusKinds: Record<InvocationFilter["status"], readonly Kind[]> = {
  all: kinds.slice(1),
  failed: ["failure"],
  running: ["live"],
};
const commandKinds: Record<"all" | "core" | "query", readonly Kind[]> = {
  core: ["success", "failure", "otherDay", "live"],
  all: kinds.slice(1),
  query: ["query"],
};
const chartKinds: readonly Kind[] = ["success", "failure", "query", "live"];
const chartDay = "2026-11-01";

function pairs<A, B>(first: readonly A[], second: readonly B[]) {
  return first.flatMap((a) => second.map((b) => [a, b] as const));
}

const filters = pairs(
  pairs(["all", "failed", "running"] as const, ["all", "core", "query"] as const),
  [null, chartDay],
).map(([[status, cmd], day]) => ({
  filter: {
    ...DEFAULT_FILTER,
    status,
    cmd: cmd === "query" ? cmd : cmd === "all" ? "*" : null,
    start: day,
    end: day,
  },
  allowed: kinds.filter(
    (kind) =>
      statusKinds[status].includes(kind) &&
      commandKinds[cmd].includes(kind) &&
      (!day || chartKinds.includes(kind)),
  ),
}));

function assertSelection(
  a: Kind,
  b: Kind,
  rows: InvocationRow[],
  { filter, allowed }: (typeof filters)[number],
) {
  const visible = ["A", "B"].filter((_, index) => allowed.includes([a, b][index]));
  for (const [id, keepLookup] of pairs([null, "A", "B"], [true, false])) {
    const missing = id === "A" ? a === "missing" : b === "missing";
    const pinned = keepLookup && missing && filter.status !== "running";
    const expected = id !== null && (pinned || visible.includes(id)) ? id : (visible[0] ?? null);
    assert.equal(
      nextHistorySelection(rows, filter, id, keepLookup),
      expected,
      JSON.stringify({ a, b, filter, id, keepLookup }),
    );
  }
}

test("History selection obeys the model for every two-row input and filter", () => {
  for (const [a, b] of pairs(kinds, kinds)) {
    const rows = [...row("A", a), ...row("B", b)];
    for (const filter of filters) assertSelection(a, b, rows, filter);
  }
});
