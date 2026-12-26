import { test } from "node:test";
import assert from "node:assert/strict";
import { pages } from "../src/lib/pages.ts";
import { createIndex } from "../src/lib/search.ts";
import {
  invocationIdQuery,
  paletteItems,
  paletteRows,
  paletteQueryFor,
  type PaletteInput,
} from "../src/lib/palette.ts";
import type { InvocationRecord, ZelithOwnedInvocation, Target } from "../src/lib/types.ts";

function target(label: string, ruleClass = "cc_library"): Target {
  const [pkg, name] = label.slice(2).split(":");
  return { label, pkg, name, ruleClass, location: null };
}

// Ten labels share the literal "match" substring so a query caps at 8 rows.
const TARGETS: Target[] = [
  target("//app:server", "java_binary"),
  target("//app/lib:parser", "java_library"),
  target("//app/lib:parser_test", "java_test"),
  ...Array.from({ length: 10 }, (_, index) =>
    target(`//bulk/pkg${index}:match${index}`, "genrule"),
  ),
];

const INDEX = createIndex(TARGETS);

function record(id: string, over: Partial<InvocationRecord> = {}): InvocationRecord {
  return {
    id,
    workspace: "/workspace",
    cmd: "build",
    commandArguments: "//app:server",
    startedAt: 1,
    finishedAt: 2,
    exitCode: 0,
    ...over,
  };
}

function row(
  id: string,
  over: Partial<InvocationRecord> = {},
  zelithOwnedInvocation?: ZelithOwnedInvocation,
) {
  return zelithOwnedInvocation === undefined
    ? { record: record(id, over) }
    : { record: record(id, over), zelithOwnedInvocation };
}

const KNOWN_UUID = "123e4567-e89b-42d3-a456-426614174000";
const ROWS = [
  row(KNOWN_UUID),
  row("bbbbbbbb-2222-4222-8222-222222222222", {
    cmd: "test",
    commandArguments: "//app/lib:parser_test",
    exitCode: 1,
  }),
  row("run-c", { commandArguments: "//app:c" }),
  row("run-d", { commandArguments: "//app:d" }),
  row("run-e", { commandArguments: "//app:e" }),
  row("run-f", { commandArguments: "//app:f" }),
  row("run-g", { commandArguments: "//app:g" }),
];

function input(over: Partial<PaletteInput> = {}): PaletteInput {
  return {
    query: "",
    targetIndex: INDEX,
    invocations: ROWS,
    canRun: true,
    canRefresh: true,
    isMac: true,
    ...over,
  };
}

function labels(items: ReturnType<typeof paletteItems>, group?: string): string[] {
  return items.filter((item) => group === undefined || item.group === group).map((i) => i.label);
}

test("Command Palette starts with the five most recent invocations", () => {
  for (const query of ["", "   "]) {
    assert.deepEqual(
      paletteItems(input({ query })).map((item) => item.action),
      ROWS.slice(0, 5).map((row) => ({ kind: "invocation", row })),
    );
  }
});

test("Quick Open merges by ID and keeps the newest matching command before limiting results", () => {
  const live = row("new", { startedAt: 10 });
  const invocations = paletteRows(
    [live],
    [
      record("new", { commandArguments: "//stale" }),
      ...Array.from({ length: 10 }, (_, i) => record(`older-${i}`, { startedAt: i })),
      record("different", { cmd: "run", startedAt: 0 }),
    ],
  );
  for (const query of ["", "//app"]) {
    const hits = paletteItems(input({ query, invocations, targetIndex: null }));
    assert.deepEqual(
      hits.map((item) => item.id),
      ["invocation:new", "invocation:different"],
    );
    assert.deepEqual(hits[0].action, { kind: "invocation", row: live });
  }
  for (const query of ["BUILD //ap", "server new"]) {
    assert.deepEqual(labels(paletteItems(input({ query, invocations }))), ["build //app:server"]);
  }
  const older = paletteItems(input({ query: "older-1", invocations }));
  assert.deepEqual(
    older.map((item) => item.id),
    ["invocation:older-1"],
  );
});

test("Quick Open drops an older invocation selection outside the latest 200 rows", () => {
  const saved = Array.from({ length: 200 }, (_, i) => record(String(i), { startedAt: 200 - i }));
  const invocations = paletteRows([row("pinned", { startedAt: 0 })], saved);
  assert.deepEqual(
    invocations.map((row) => row.record),
    saved,
  );
});

test("a single letter in both the command and the IDs keeps only the newest run", () => {
  const invocations = [row("abcd1"), row("abcd2")];
  const items = paletteItems(input({ query: "b", invocations, targetIndex: null }));
  assert.deepEqual(
    items.map((item) => item.id),
    ["invocation:abcd1"],
  );
});

test("ID matches keep separate runs of the same command", () => {
  const items = paletteItems(
    input({ query: "abcd", invocations: [row("abcd1")], idMatches: [record("abcd2")] }),
  );
  assert.deepEqual(
    items.map((item) => item.id),
    ["invocation:abcd1", "invocation:abcd2"],
  );
});

test("the command prefix switches result sets, including late invocation hits", () => {
  assert.deepEqual(labels(paletteItems(input({ query: ">" }))), [
    ...pages.map((page) => `Go to ${page.label}`),
    "Run Bazel…",
    "Refresh targets",
    "Open workspace…",
  ]);
  const targets = paletteItems(input({ query: "test" }));
  assert.deepEqual(
    targets.map((item) => item.group),
    ["targets", "invocations"],
  );
  assert.deepEqual(labels(paletteItems(input({ query: ">test", idMatches: [record("test")] }))), [
    "Run Bazel…",
  ]);
  assert.deepEqual(paletteItems(input({ query: ">xyz", idMatches: [record("xyz")] })), []);
});

test("canRun and canRefresh gate their commands", () => {
  const items = paletteItems(input({ query: ">", canRun: false, canRefresh: false }));
  const commands = labels(items, "commands");
  assert.equal(commands.includes("Run Bazel…"), false);
  assert.equal(commands.includes("Refresh targets"), false);
  assert.equal(commands.includes("Open workspace…"), true);
});

test("shortcut labels follow the platform", () => {
  const mac = paletteItems(input({ query: ">", isMac: true }));
  assert.equal(mac.find((item) => item.label === "Run Bazel…")?.shortcut, "⌘⇧R");
  assert.equal(mac.find((item) => item.label === "Open workspace…")?.shortcut, "⌘O");
  const other = paletteItems(input({ query: ">", isMac: false }));
  assert.equal(other.find((item) => item.label === "Run Bazel…")?.shortcut, "Ctrl+Shift+R");
  assert.equal(other.find((item) => item.label === "Open workspace…")?.shortcut, "Ctrl+O");
});

test("a text query filters each group and caps targets and invocations at eight", () => {
  const items = paletteItems(input({ query: "match" }));
  assert.deepEqual(labels(items, "commands"), []);
  assert.equal(items.filter((item) => item.group === "targets").length, 8);
  const invocationItems = items.filter((item) => item.group === "invocations");
  assert.equal(invocationItems.length, 0);

  const manyRows = Array.from({ length: 10 }, (_, index) =>
    row(`match-run-${index}`, { commandArguments: `//x:match${index}` }),
  );
  const capped = paletteItems(input({ query: "match", invocations: manyRows }));
  assert.equal(capped.filter((item) => item.group === "invocations").length, 8);
});

test("commands match on label and keywords case-insensitively", () => {
  assert.deepEqual(labels(paletteItems(input({ query: "> BUILD" })), "commands"), ["Run Bazel…"]);
  const workspace = labels(paletteItems(input({ query: ">workspace" })), "commands");
  assert.deepEqual(workspace.sort(), ["Go to Workspace", "Open workspace…"].sort());
  assert.deepEqual(labels(paletteItems(input({ query: ">history" })), "commands"), [
    "Go to Invocations",
  ]);
});

test("a null target index still returns commands and invocations", () => {
  const items = paletteItems(input({ query: "parser", targetIndex: null }));
  assert.equal(
    items.some((item) => item.group === "targets"),
    false,
  );
  assert.ok(items.some((item) => item.group === "invocations"));

  const commands = paletteItems(input({ query: ">build", targetIndex: null }));
  assert.ok(commands.some((item) => item.group === "commands"));
  assert.equal(
    commands.some((item) => item.group === "invocations"),
    false,
  );
  assert.equal(
    commands.some((item) => item.group === "targets"),
    false,
  );
});

test("invocation ids, arguments and commands match as substrings", () => {
  const items = paletteItems(input({ query: "parser_test" }));
  const found = items.filter((item) => item.group === "invocations");
  assert.equal(found.length, 1);
  assert.equal(found[0]?.action.kind === "invocation" && found[0].action.row, ROWS[1]);
  assert.match(found[0]?.detail ?? "", new RegExp(ROWS[1].record.id.slice(0, 8)));

  const byId = paletteItems(input({ query: "run-c" }));
  assert.ok(byId.some((item) => item.id === "invocation:run-c"));
});

test("full IDs and fragments use the same saved search", () => {
  for (const query of [KNOWN_UUID, "E89B", "7-e89b"]) {
    assert.equal(invocationIdQuery(` ${query} `), query);
    const items = paletteItems(input({ query, invocations: [], idMatches: [record(KNOWN_UUID)] }));
    assert.deepEqual(
      items.map((item) => item.action),
      [{ kind: "invocation", row: row(KNOWN_UUID) }],
    );
  }
  for (const query of ["abc", "build", "//app:server", "a".repeat(37)]) {
    assert.equal(invocationIdQuery(query), null);
  }
  assert.deepEqual(paletteItems(input({ query: KNOWN_UUID, invocations: [] })), []);
});

test("a saved match keeps the local row when the ID is already loaded", () => {
  const items = paletteItems(
    input({
      query: KNOWN_UUID.toUpperCase(),
      idMatches: [record(KNOWN_UUID, { commandArguments: "//stale" })],
    }),
  );
  assert.deepEqual(
    items.map((item) => item.label),
    ["build //app:server"],
  );
});

test("an exact UUID id is promoted ahead of rows that only contain it", () => {
  const fillers = Array.from({ length: 8 }, (_, index) =>
    row(`fill-${index}`, { commandArguments: `//pkg:file-${index}-${KNOWN_UUID}` }),
  );
  const items = paletteItems(
    input({ query: KNOWN_UUID, invocations: [...fillers, row(KNOWN_UUID)] }),
  );
  const invocations = items.filter((item) => item.group === "invocations");
  assert.equal(invocations.length, 8);
  assert.deepEqual(invocations[0]?.action, { kind: "invocation", row: row(KNOWN_UUID) });
  assert.equal(
    invocations[1]?.action.kind === "invocation" && invocations[1].action.row,
    fillers[0],
  );
});

test("queries are truncated to 512 characters before matching", () => {
  // The first 512 chars are all spaces, so "match" falls outside the window
  // and the trimmed query is empty: only the empty-query groups return.
  const items = paletteItems(input({ query: `${" ".repeat(600)}match` }));
  assert.equal(
    items.some((item) => item.group === "targets"),
    false,
  );
  assert.equal(
    items.some((item) => item.group === "commands"),
    false,
  );
  assert.ok(items.some((item) => item.group === "invocations"));
});

test("switching search modes keeps the term and does not stack command prefixes", () => {
  assert.equal(paletteQueryFor("commands", ""), ">");
  assert.equal(paletteQueryFor("commands", "test"), ">test");
  assert.equal(paletteQueryFor("commands", ">test"), ">test");
  assert.equal(paletteQueryFor("quick-open", ">test"), "test");
  assert.equal(invocationIdQuery(">abcd"), null);
});
