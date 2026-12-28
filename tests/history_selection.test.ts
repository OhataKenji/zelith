import assert from "node:assert/strict";
import { mock, test } from "node:test";
import {
  DEFAULT_FILTER,
  filterInvocations,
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
    workspace: "/ws",
    cmd: kind === "query" ? "query" : "build",
    exitCode: kind === "failure" ? 1 : 0,
    startedAt: new Date(2026, 10, kind === "otherDay" ? 2 : 1, 12).getTime(),
  };
  if (kind !== "live") return [{ record }];
  const zelithOwnedInvocation = {
    ...record,
    commandArguments: "//:app",
    console: true,
    stopping: false,
    stoppable: true,
  };
  return [{ record: zelithOwnedInvocation, zelithOwnedInvocation }];
}

// Independent membership tables for the six fixtures in HistorySelection.tla.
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

const scopes = [
  null,
  { id: "local", path: "/ws", rootRelpath: null },
  { id: "other", path: "/other", rootRelpath: null },
];
const commandsAndDays = pairs(["all", "core", "query"] as const, [null, chartDay]);
const statusesAndScopes = pairs(["all", "failed", "running"] as const, scopes);
const combinations = pairs(statusesAndScopes, commandsAndDays);
const filters = combinations.map(([[status, workspace], [cmd, day]]) => ({
  filter: {
    ...DEFAULT_FILTER,
    workspace,
    status,
    cmd: cmd === "query" ? cmd : cmd === "all" ? "*" : null,
    start: day,
    end: day,
  },
  allowed: kinds.filter(
    (kind) =>
      workspace?.id !== "other" &&
      statusKinds[status].includes(kind) &&
      commandKinds[cmd].includes(kind) &&
      (!day || chartKinds.includes(kind)),
  ),
}));

function assertFilterMembership(
  a: Kind,
  b: Kind,
  rows: InvocationRow[],
  { filter, allowed }: (typeof filters)[number],
) {
  const visible = ["A", "B"].filter((_, index) => allowed.includes([a, b][index]));
  assert.deepEqual(
    new Set(filterInvocations(rows, filter).map((row) => row.record.id)),
    new Set(visible),
    JSON.stringify({ a, b, filter }),
  );
}

test("Filter membership matches the model for every two-row input and filter", () => {
  for (const [a, b] of pairs(kinds, kinds)) {
    const rows = [...row("A", a), ...row("B", b)];
    for (const filter of filters) assertFilterMembership(a, b, rows, filter);
  }
});
