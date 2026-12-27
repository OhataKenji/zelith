import assert from "node:assert/strict";
import { test } from "node:test";
import { createModules, moduleRows, type ModuleDepth } from "../src/lib/modules.ts";
import type { ModuleExplanation, ModulesSnapshot } from "../src/lib/types.ts";

const workspace = "/demo";
const a = {
  key: "alpha@1",
  name: "alpha",
  version: "1",
  direct: true,
  requiredBy: ["<root>"],
  dependencies: ["beta@2"],
};
const b = {
  key: "beta@2",
  name: "beta",
  version: "2",
  direct: false,
  requiredBy: [a.key],
  dependencies: [],
};
const snapshot: ModulesSnapshot = {
  root: {
    key: "<root>",
    name: "workspace",
    version: "1",
    direct: false,
    requiredBy: [],
    dependencies: [a.key],
    extensionUsages: [{ key: "@@tools+//:extensions.bzl%ext", used_repos: ["jq"] }],
  },
  warning: null,
  modules: [a, b],
};
const partialExplanation: ModuleExplanation = {
  text: "why alpha",
  warning: "Bazel extension failed",
};

function harness(available = true) {
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  let resolve!: (value: unknown) => void;
  let reject!: (error: Error) => void;
  const controller = createModules(
    workspace,
    {
      invoke<T>(command: string, args?: Record<string, unknown>) {
        calls.push({ command, args });
        return new Promise<unknown>((ok, fail) => {
          resolve = ok;
          reject = fail;
        }) as Promise<T>;
      },
    },
    () => available,
    () => {},
  );
  return {
    load: () => controller.load(() => controller.state.selectedKey),
    select: controller.select,
    explain: controller.explain,
    loadRepos: controller.loadRepos,
    dispose: controller.dispose,
    calls,
    get state() {
      return controller.state;
    },
    succeed: (value: unknown) => resolve(value),
    fail: () => reject(new Error("server busy")),
  };
}

test("opening and browsing are local; Bazel must be available for an explicit request", async () => {
  const h = harness(false);
  assert.equal(h.state.snapshot, null);
  h.select(a.key);
  await h.load();
  await h.explain();
  assert.deepEqual(h.calls, []);
});

for (const outcome of ["success", "error"]) {
  test(`busy explain discards a stale ${outcome} without queuing another command`, async () => {
    const h = harness();
    const load = h.load();
    assert.equal(h.state.busy, "load");
    await h.load();
    h.succeed(snapshot);
    await load;
    h.select(a.key);
    assert.deepEqual(h.calls, [{ command: "get_modules", args: { workspace } }]);

    const explain = h.explain();
    h.select(b.key);
    await h.explain();
    await h.load();
    assert.equal(h.state.busy, "explain");
    if (outcome === "error") h.fail();
    else h.succeed(partialExplanation);
    await explain;
    assert.equal(h.state.selectedKey, b.key);
    assert.equal(h.state.busy, null);
    assert.equal(h.state.explanation, null);
    assert.deepEqual(h.calls.slice(1), [
      { command: "explain_module", args: { workspace, moduleKey: a.key } },
    ]);
  });

  test(`returning to the original module still discards a late ${outcome}`, async () => {
    const h = harness();
    h.select(a.key);
    const pending = h.explain();
    h.select(b.key);
    h.select(a.key);
    assert.equal(h.state.busy, "explain");
    await h.load();
    await h.explain();
    if (outcome === "error") h.fail();
    else h.succeed(partialExplanation);
    await pending;
    assert.equal(h.state.selectedKey, a.key);
    assert.equal(h.state.busy, null);
    assert.equal(h.state.explanation, null);
    assert.deepEqual(h.calls, [
      { command: "explain_module", args: { workspace, moduleKey: a.key } },
    ]);
  });
}

test("loads can be retried, failed refreshes preserve the last good snapshot", async () => {
  const h = harness();
  const first = h.load();
  h.fail();
  await first;
  assert.match(h.state.loadError ?? "", /server busy/);
  const retry = h.load();
  h.succeed(snapshot);
  await retry;
  assert.equal(h.state.loadError, null);
  const refresh = h.load();
  h.fail();
  await refresh;
  assert.equal(h.state.snapshot, snapshot);
  assert.match(h.state.loadError ?? "", /server busy/);
});

test("refresh clears explanations without re-explaining, preserving only an existing selection", async () => {
  const h = harness();
  const initial = h.load();
  h.succeed(snapshot);
  await initial;
  for (const modules of [[a, b], [b]]) {
    h.select(a.key);
    const explain = h.explain();
    h.succeed(partialExplanation);
    await explain;
    assert.equal(h.state.explanation, partialExplanation);
    const refresh = h.load();
    h.succeed({ ...snapshot, modules });
    await refresh;
    assert.equal(h.state.explanation, null);
    assert.equal(h.state.selectedKey, modules.includes(a) ? a.key : null);
  }
  assert.equal(h.calls.length, 5);
});

test("a failed explanation can be retried, but returning to a selection does not restore a cache", async () => {
  const h = harness();
  const load = h.load();
  h.succeed(snapshot);
  await load;
  h.select(b.key);
  const first = h.explain();
  h.fail();
  await first;
  assert.deepEqual(h.state.explanation, { error: "Error: server busy" });
  const retry = h.explain();
  const explanation = { text: "reason", warning: null };
  h.succeed(explanation);
  await retry;
  assert.equal(h.state.explanation, explanation);
  h.select(a.key);
  h.select(b.key);
  assert.equal(h.state.explanation, null);
  assert.equal(h.calls.length, 3);
});

test("explain stores the partial result without an error", async () => {
  const h = harness();
  const load = h.load();
  h.succeed(snapshot);
  await load;
  h.select(a.key);
  const pending = h.explain();
  h.select(a.key);
  assert.equal(h.state.busy, "explain");
  assert.equal(h.state.snapshot, snapshot);
  h.succeed(partialExplanation);
  await pending;
  assert.equal(h.state.busy, null);
  assert.equal(h.state.explanation, partialExplanation);
  assert.deepEqual(h.calls, [
    { command: "get_modules", args: { workspace } },
    { command: "explain_module", args: { workspace, moduleKey: a.key } },
  ]);
});

test("disposal suppresses late callbacks and new commands", async () => {
  const h = harness();
  const request = h.load();
  const before = { ...h.state };
  h.dispose();
  h.succeed(snapshot);
  await request;
  await h.load();
  assert.deepEqual(h.state, before);
  assert.equal(h.calls.length, 1);
});

test("the table starts with the root expanded and searches across depths", () => {
  const roots = (query: string, depth: ModuleDepth) =>
    moduleRows(snapshot, query, depth, new Set()).map((row) => row.node);
  assert.deepEqual(roots("", "all"), [snapshot.root, a]);
  assert.deepEqual(roots(" ALPHA@1 ", "direct"), [a]);
  assert.deepEqual(roots("alpha", "transitive"), []);
  assert.deepEqual(roots("", "transitive"), [b]);
  assert.deepEqual(roots("2", "all"), [b]);
});

test("expanding a match shows dependencies outside the filters", () => {
  const [alpha] = moduleRows(snapshot, "alpha", "direct", new Set());
  const rows = moduleRows(snapshot, "alpha", "direct", new Set([alpha.path]));
  assert.deepEqual(
    rows.map((row) => [row.key, row.level]),
    [
      [a.key, 0],
      [b.key, 1],
    ],
  );
});

test("shared dependencies open independently and cycles stop at the repeated row", () => {
  const other = { ...a, key: "other@1", name: "other" };
  const shared = { ...b, requiredBy: [a.key, other.key], dependencies: [a.key, snapshot.root.key] };
  const alpha = { ...a, requiredBy: [snapshot.root.key, shared.key] };
  const graph = {
    ...snapshot,
    root: { ...snapshot.root, dependencies: [a.key, other.key] },
    modules: [alpha, other, shared],
  };
  const expanded = new Set(
    moduleRows(graph, "", "all", new Set())
      .slice(1)
      .map((row) => row.path),
  );
  const first = moduleRows(graph, "", "all", expanded)[2];
  expanded.add(first.path);
  const rows = moduleRows(graph, "", "all", expanded);
  assert.deepEqual(
    rows.map((row) => row.key),
    [snapshot.root.key, a.key, b.key, a.key, snapshot.root.key, other.key, b.key],
  );
  assert.deepEqual(
    rows.filter((row) => row.cycle).map((row) => row.key),
    [a.key, snapshot.root.key],
  );
  assert.equal(rows.at(-1)?.open, false);
  expanded.add(rows[3].path);
  assert.deepEqual(moduleRows(graph, "", "all", expanded), rows);
});

test("the root collapses and exposes repositories without running explain", async () => {
  const [root] = moduleRows(snapshot, "", "all", new Set());
  assert.deepEqual(
    moduleRows(snapshot, "", "all", new Set([root.path])).map((r) => r.node),
    [snapshot.root],
  );
  const h = harness();
  const initial = h.load();
  h.succeed(snapshot);
  await initial;
  h.select(snapshot.root.key);
  await h.explain();
  assert.equal(h.calls.length, 1);
  const lookup = h.loadRepos();
  assert.equal(h.calls[1].command, "get_module_repos");
  assert.equal(h.calls[1].args?.moduleKey, "<root>");
  assert.ok(h.calls[1].args?.traceparent);
  h.select(a.key);
  h.select(snapshot.root.key);
  await h.loadRepos();
  assert.equal(h.calls.length, 2);
  h.succeed([]);
  await lookup;
  assert.equal(h.state.repos, null);
  const retry = h.loadRepos();
  h.fail();
  await retry;
  assert.deepEqual(h.state.repos, { error: "Error: server busy" });
  const again = h.loadRepos();
  h.succeed([]);
  await again;
  assert.deepEqual(h.state.repos, []);
  const refresh = h.load();
  h.succeed(snapshot);
  await refresh;
  assert.equal(h.state.selectedKey, snapshot.root.key);
  assert.equal(h.state.repos, null);
});
