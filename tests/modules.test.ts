import assert from "node:assert/strict";
import { test } from "node:test";
import { createModules, moduleRows } from "../src/lib/modules.ts";
import type { ModuleExplanation, ModulesSnapshot } from "../src/lib/types.ts";

const workspace = "/demo";
const b = { key: "beta@2", name: "beta", version: "2", dependencies: [] };
const a = { key: "alpha@1", name: "alpha", version: "1", dependencies: [b] };
const snapshot: ModulesSnapshot = {
  root: {
    key: "<root>",
    name: "workspace",
    version: "1",
    dependencies: [a],
    extensionUsages: [{ key: "@@tools+//:extensions.bzl%ext", used_repos: ["jq"] }],
  },
  warning: null,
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
    load: () => controller.load(() => controller.state.selected?.key ?? null),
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

async function loadedModules() {
  const h = harness();
  const load = h.load();
  h.succeed(snapshot);
  await load;
  return h;
}

test("only one graph load runs at a time", async () => {
  const h = harness();
  const load = h.load();
  assert.equal(h.state.busy, "load");
  await h.load();
  h.succeed(snapshot);
  await load;
  assert.deepEqual(h.calls, [{ command: "get_modules", args: { workspace } }]);
});

for (const outcome of ["success", "error"]) {
  for (const path of [[b], [b, a]]) {
    const keys = [a, ...path].map((node) => node.key).join(" → ");
    test(`${keys} discards a late ${outcome}`, async () => {
      const h = await loadedModules();
      h.select(a.key);
      const pending = h.explain();
      for (const node of path) h.select(node.key);
      assert.equal(h.state.busy, "explanation");
      await h.load();
      await h.explain();
      if (outcome === "error") h.fail();
      else h.succeed(partialExplanation);
      await pending;
      assert.equal(h.state.selected, path.at(-1));
      assert.equal(h.state.busy, null);
      assert.equal(h.state.explanation, null);
      assert.deepEqual(h.calls.slice(1), [
        { command: "explain_module", args: { workspace, moduleKey: a.key } },
      ]);
    });
  }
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
  const h = await loadedModules();
  for (const dependencies of [[a], [b]]) {
    h.select(a.key);
    const explain = h.explain();
    h.succeed(partialExplanation);
    await explain;
    assert.equal(h.state.explanation, partialExplanation);
    const refresh = h.load();
    h.succeed({ ...snapshot, root: { ...snapshot.root, dependencies } });
    await refresh;
    assert.equal(h.state.explanation, null);
    assert.equal(h.state.selected, dependencies[0] === a ? a : null);
  }
  assert.equal(h.calls.length, 5);
});

test("a failed explanation can be retried, but returning to a selection does not restore a cache", async () => {
  const h = await loadedModules();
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
  const h = await loadedModules();
  h.select(a.key);
  const pending = h.explain();
  h.select(a.key);
  assert.equal(h.state.busy, "explanation");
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

test("root dependencies start open and search returns modules at any depth", () => {
  const labels = (query: string) => moduleRows(snapshot, query, new Set()).map((row) => row.label);
  assert.deepEqual(labels(""), ["<root>", "dependencies", a.key, "extensionUsages"]);
  assert.deepEqual(labels(" ALPHA@1 "), [a.key]);
  assert.deepEqual(labels("2"), [b.key]);
});

test("dependencies and extensionUsages toggle independently and keep Bazel's names", () => {
  const usage = snapshot.root.extensionUsages![0];
  const toggled = new Set<string>();
  const rows = () => moduleRows(snapshot, "", toggled);
  function toggle(label: string) {
    const row = rows().find((row) => row.label === label);
    assert.ok(row && row.open !== undefined);
    toggled.add(row.path);
  }
  toggle("extensionUsages");
  toggle(usage.key);
  toggle("used_repos");
  toggle("dependencies");
  assert.deepEqual(
    rows().map(({ label, level }) => [label, level]),
    [
      ["<root>", 0],
      ["dependencies", 1],
      ["extensionUsages", 1],
      [usage.key, 2],
      ["used_repos", 3],
      ["jq", 4],
    ],
  );
  toggle("<root>");
  assert.deepEqual(
    rows().map((row) => row.label),
    ["<root>"],
  );
});

test("expanding a search result shows only its own arrays, including unexpanded references", () => {
  const stub = { ...a, dependencies: [], unexpanded: true };
  const other = {
    ...b,
    dependencies: [stub],
    cycles: [{ ...snapshot.root, dependencies: [], extensionUsages: [] }],
  };
  const graph = { ...snapshot, root: { ...snapshot.root, dependencies: [a, other] } };
  const toggled = new Set<string>();
  const rows = () => moduleRows(graph, "beta", toggled);
  toggled.add(rows()[0].path);
  for (const row of rows().slice(1)) toggled.add(row.path);
  const result = rows();
  assert.deepEqual(
    result.map((row) => row.label),
    [b.key, "dependencies", a.key, "cycles", "<root>"],
  );
  assert.equal(result[2].module, stub);
  assert.equal(result[2].open, undefined);
  assert.equal(result[2].unexpanded, true);
});

test("root repository reads discard stale replies, retry errors and reset on refresh", async () => {
  const h = await loadedModules();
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
  assert.equal(h.state.selected, snapshot.root);
  assert.equal(h.state.repos, null);
});
