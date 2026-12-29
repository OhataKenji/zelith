import assert from "node:assert/strict";
import { test } from "node:test";
import { createModules, moduleRows } from "../src/lib/modules.ts";
import type { ModulesSnapshot } from "../src/lib/types.ts";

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
    readDetail: controller.readDetail,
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
  await h.readDetail("repos");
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

test("the tree follows only dependencies in Bazel order, starting with the root open", () => {
  const stub = { ...a, dependencies: [], unexpanded: true };
  const other = { ...b, dependencies: [stub], cycles: [snapshot.root] };
  const graph = { ...snapshot, root: { ...snapshot.root, dependencies: [other, a] } };
  const toggled = new Set<string>();
  const rows = () => moduleRows(graph, "", toggled);
  const [root, beta] = rows();
  assert.deepEqual(
    rows().map((row) => row.module),
    [graph.root, other, a],
  );
  toggled.add(beta.path);
  assert.deepEqual(
    rows().map(({ module, level }) => [module, level]),
    [
      [graph.root, 0],
      [other, 1],
      [stub, 2],
      [a, 1],
    ],
  );
  toggled.add(root.path);
  assert.deepEqual(
    rows().map((row) => row.module),
    [graph.root],
  );
});

test("search matches any depth and expands only the matched module's dependencies", () => {
  const [alpha] = moduleRows(snapshot, " ALPHA@1 ", new Set());
  assert.equal(alpha.module, a);
  assert.deepEqual(
    moduleRows(snapshot, "alpha", new Set([alpha.path])).map((row) => row.module),
    [a, b],
  );
  assert.deepEqual(
    moduleRows(snapshot, "2", new Set()).map((row) => row.module),
    [b],
  );
});

test("Explain requires a selected dependency", async () => {
  const h = await loadedModules();
  await h.readDetail("explanation");
  h.select(snapshot.root.key);
  await h.readDetail("explanation");
  assert.equal(h.calls.length, 1);
});

test("Explain holds the shared slot but discards its reply after reselection", async () => {
  const h = await loadedModules();
  h.select(b.key);
  const request = h.readDetail("explanation");
  assert.equal(h.state.busy, "explanation");
  assert.equal(h.calls[1].command, "explain_module");
  assert.equal(h.calls[1].args?.moduleKey, b.key);
  await h.load();
  h.select(a.key);
  h.select(b.key);
  await h.readDetail("repos");
  assert.equal(h.calls.length, 2);
  h.succeed(snapshot);
  await request;
  assert.equal(h.state.explanation, null);
  assert.equal(h.state.busy, null);
});

test("Explain and show_repo retry independently and refresh clears both results", async () => {
  const h = await loadedModules();
  h.select(a.key);
  const lookup = h.readDetail("repos");
  h.fail();
  await lookup;
  const failed = h.readDetail("explanation");
  h.fail();
  await failed;
  assert.deepEqual(h.state.explanation, { error: "Error: server busy" });

  const retry = h.readDetail("explanation");
  assert.equal(h.state.explanation, null);
  const result = {
    root: { ...snapshot.root, dependencies: [{ ...a, dependencies: [] }] },
    warning: null,
  };
  h.succeed(result);
  await retry;
  assert.deepEqual(h.state.repos, { error: "Error: server busy" });
  const repos = h.readDetail("repos");
  h.succeed([]);
  await repos;
  assert.equal(h.state.explanation, result);
  assert.equal(h.state.snapshot, snapshot);
  assert.equal(h.state.selected, a);

  const refresh = h.load();
  h.succeed(snapshot);
  await refresh;
  assert.equal(h.state.explanation, null);
  assert.equal(h.state.repos, null);
});

test("root repository reads discard stale replies, retry errors and reset on refresh", async () => {
  const h = await loadedModules();
  h.select(snapshot.root.key);
  const lookup = h.readDetail("repos");
  assert.equal(h.calls[1].command, "get_module_repos");
  assert.equal(h.calls[1].args?.moduleKey, "<root>");
  h.select(a.key);
  h.select(snapshot.root.key);
  await h.readDetail("repos");
  assert.equal(h.calls.length, 2);
  h.succeed([]);
  await lookup;
  assert.equal(h.state.repos, null);
  const retry = h.readDetail("repos");
  h.fail();
  await retry;
  assert.deepEqual(h.state.repos, { error: "Error: server busy" });
  const again = h.readDetail("repos");
  h.succeed([]);
  await again;
  assert.deepEqual(h.state.repos, []);
  const refresh = h.load();
  h.succeed(snapshot);
  await refresh;
  assert.equal(h.state.selected, snapshot.root);
  assert.equal(h.state.repos, null);
});
