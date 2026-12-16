import assert from "node:assert/strict";
import { test } from "node:test";
import {
  impactIndex,
  layoutImpact,
  route,
  traceImpact,
  type ImpactRule,
} from "../src/lib/impact.ts";

function rule(label: string, deps: string[] = [], files: string[] = []): ImpactRule {
  return { label, deps, files, ruleClass: label.endsWith("_test") ? "py_test" : "filegroup" };
}

const rules = [
  rule("//:core", ["//:child"], ["lib/core.js"]),
  rule("//:child", ["//:core"]),
  rule("//:shared", [], ["lib/core.js"]),
  rule("//app:bin", ["//:child"], ["app/main.js"]),
  rule("//app:smoke_test", ["//app:bin", "//:shared"]),
  rule("//unused:other"),
];
const index = impactIndex({ rules, changes: ["app/BUILD.bazel", "README"], warning: null });

test("a shared source reaches each target once along a shortest path, including cycles", () => {
  const hits = traceImpact(index, ["lib/core.js"]);
  assert.equal(hits.size, 5);
  assert.deepEqual(route(hits, "//app:smoke_test"), [
    "lib/core.js",
    "//:shared",
    "//app:smoke_test",
  ]);
  assert.equal(hits.get("//app:smoke_test")?.test, true);
  assert.equal(hits.get("//app:bin")?.depth, 3);
  assert.ok(!hits.has("//unused:other"));
  assert.deepEqual(layoutImpact(hits, "//:core"), layoutImpact(hits, "//app:smoke_test"));
});

test("a closer edit wins, package changes stay local, and unknown files stay unmapped", () => {
  const hits = traceImpact(index, ["lib/core.js", "app/main.js"]);
  assert.deepEqual(route(hits, "//app:bin"), ["app/main.js", "//app:bin"]);
  assert.deepEqual(
    [...traceImpact(index, ["app/BUILD.bazel"]).keys()],
    ["//app:bin", "//app:smoke_test"],
  );
  assert.equal(traceImpact(index, ["README"]).size, 0);
  assert.equal(traceImpact(index, []).size, 0);
});

test("a large graph keeps the selected route visible without truncating the action list", () => {
  const children = Array.from({ length: 100 }, (_, i) => rule("//:" + i, ["//:lib"]));
  const graph = impactIndex({
    rules: [rule("//:lib", [], ["src"]), ...children],
    changes: null,
    warning: null,
  });
  const hits = traceImpact(graph, ["src"]);
  const { nodes } = layoutImpact(hits, "//:99");
  assert.equal(hits.size, 101);
  assert.ok(nodes.size <= 24);
  assert.ok(nodes.has("//:99") && nodes.has("//:lib") && nodes.has("src"));
});

test("deep chains keep their endpoint on the map and the complete route in the trail", () => {
  const chain = Array.from({ length: 60 }, (_, i) =>
    rule("//:" + i, i ? ["//:" + (i - 1)] : [], i ? [] : ["src"]),
  );
  const graph = impactIndex({ rules: chain, changes: null, warning: null });
  const hits = traceImpact(graph, ["src"]);
  const { nodes, shown } = layoutImpact(hits, "//:59");
  assert.equal(shown, 24);
  assert.ok(nodes.has("//:59"));
  assert.equal(route(hits, "//:59").length, 61);
});
