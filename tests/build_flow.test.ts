import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildGraph,
  executable,
  expandGraph,
  actionGraph,
  expandable,
  fitName,
  artifactRole,
  highlightedBranch,
  frontier,
  positionGraph,
  graphViewport,
  missingInputs,
  neighbors,
} from "../src/lib/build-flow.ts";
import { reportedFiles } from "../src/lib/reported-files.ts";
import { fileQuery } from "../src/lib/query.ts";
import type { BuildArtifacts, TargetAction } from "../src/lib/types.ts";

function action(inputs: string[], ...outputs: string[]): TargetAction {
  return {
    owner: "//app:server",
    mnemonic: "Compile",
    inputs,
    outputs,
    output: outputs[0],
    inputsTruncated: false,
    arguments: [],
    configuration: null,
    executionPlatform: "",
    environmentVariables: [],
  };
}

const binary = "bazel-out/opt/bin/app/server";
const object = "bazel-out/opt/bin/app/server.o";
const lib = "bazel-out/opt/bin/core/libapi.a";
const artifacts: BuildArtifacts = {
  outputs: [[binary, false]],
  runfiles: [
    [binary, false],
    ["config.json", true],
  ],
  launcher: binary,
  outputCount: 1,
  runfileCount: 2,
};

test("BEP output group combines inline files and shared named sets and flags missing records", () => {
  const file = { path: binary, bytes: 52 };
  const other = { path: lib, bytes: 97 };
  const group = {
    target: 1,
    name: "default",
    files: [file],
    children: ["a", "b"],
    incomplete: false,
  };
  const sets = new Map([
    ["a", { files: [file], children: ["b"] }],
    ["b", { files: [other], children: ["a"] }],
  ]);
  assert.deepEqual(reportedFiles(group, sets), { files: [file, other], incomplete: false });
  sets.delete("a");
  assert.deepEqual(reportedFiles(group, sets), { files: [file, other], incomplete: true });
});

test("the output of a compile is the input of a link, with one shared artifact", () => {
  const compile = action(["app/server.cc", "external/tool"], object);
  const link = action([object, lib, "foo.params"], binary);
  const graph = buildGraph(artifacts, [compile, link]);
  const diagram = actionGraph(graph, null);
  assert.deepEqual(
    diagram.layers.map((row) => row.map((n) => n.item)),
    [[binary], [link], [object, lib], [compile], ["app/server.cc"]],
  );
  assert.equal(diagram.nodes.get(link)?.parents[0], diagram.nodes.get(object));
  assert.equal(diagram.nodes.get(object)?.parents[0].item, compile);
  assert.equal(diagram.nodes.has("config.json"), false);
  assert.equal(diagram.nodes.has("external/tool"), false);
  const search = actionGraph(graph, { kind: "search", text: "external/tool" });
  assert.ok(search.nodes.has("external/tool"));
  assert.ok(!search.nodes.has(lib));
  assert.ok(actionGraph(graph, { kind: "file", path: "config.json" }).nodes.has("config.json"));
});

test("a returned source does not become an input to the launcher", () => {
  const script = "app/quote.py";
  const launcher = action(["external/template"], binary);
  const graph = buildGraph(
    {
      ...artifacts,
      outputs: [
        [binary, false],
        [script, true],
      ],
      runfiles: [[script, true]],
    },
    [launcher],
  );
  const { nodes } = actionGraph(graph, null);
  assert.ok(graph.outputs.has(script) && graph.runfiles.has(script));
  assert.deepEqual(nodes.get(script)?.parents, []);
  assert.deepEqual(
    nodes.get(launcher)?.parents.map((p) => p.item),
    ["external/template"],
  );
});

test("a source fans out to two branches that converge on the same output", () => {
  const source = "api/rates.proto";
  const grpc = "bazel-out/opt/bin/grpc.a";
  const debug = lib.replace("/opt/", "/dbg/");
  const link = action([lib, grpc], binary);
  const first = { ...action([source], lib), owner: "//api:lib" };
  const second = action([source], grpc);
  const graph = expandGraph(
    artifacts,
    [link],
    [first, second, action(["debug.cc"], debug), action(["wrong.cc"], binary)],
  );
  const diagram = actionGraph(graph, { kind: "search", text: "RATES.proto" });
  assert.deepEqual(
    diagram.layers.map((row) => row.length),
    [1, 1, 2, 2, 1],
  );
  assert.equal(graph.files.has(debug), false);
  assert.equal(graph.files.has("wrong.cc"), false);
  assert.equal(graph.files.has("debug.cc"), false);
  const { wires } = positionGraph(diagram.layers, 800);
  assert.equal(wires.filter((w) => w.from.item === source).length, 2);
  assert.equal(wires.filter((w) => w.to.item === link).length, 2);
  assert.ok(wires.every((w) => w.from.rank > w.to.rank));
  const focused = actionGraph(graph, { kind: "owner", label: "//api:lib" });
  assert.ok(focused.nodes.has(first) && focused.nodes.has(link));
  assert.equal(focused.nodes.has(second), false);
});

test("one generation action can supply multiple runfiles without producing the launcher", () => {
  const py = "bazel-out/opt/bin/api/rates_pb2.py";
  const pyi = py + "i";
  const gen = action(["api/rates.proto"], py, pyi);
  const graph = expandGraph(
    {
      ...artifacts,
      runfiles: [
        [py, false],
        [pyi, false],
      ],
    },
    [action(["template"], binary)],
    [gen],
  );
  const diagram = actionGraph(graph, { kind: "file", path: "api/rates.proto" });
  assert.deepEqual(
    diagram.layers.map((row) => row.map((n) => n.item)),
    [[py, pyi], [gen], ["api/rates.proto"]],
  );
  assert.ok(!graph.outputs.has(py) && graph.runfiles.has(py));
});

test("unrelated actions can be inspected without connecting them to the default output", () => {
  const other = action(["extra.txt"], "extra.zip");
  const graph = buildGraph(artifacts, [action([object], binary), action([binary], object), other]);
  assert.equal(actionGraph(graph, null).nodes.size, 4);
  const focused = actionGraph(graph, { kind: "action", action: other });
  assert.deepEqual(
    focused.layers.map((row) => row[0].item),
    ["extra.zip", other, "extra.txt"],
  );
  assert.equal(actionGraph(graph, { kind: "file", path: "missing" }).nodes.size, 0);
  const many = buildGraph(artifacts, [action(["a", "b", "c", "d", "e"], binary)]);
  assert.equal(actionGraph(many, null).limited, many.actions[0]);
});

test("implicit filegroup launchers and unscoped searches are rejected", () => {
  assert.equal(executable("cc_binary", artifacts), binary);
  assert.equal(executable("filegroup", artifacts), null);
  assert.equal(executable("cc_binary", { ...artifacts, outputs: [[binary, true]] }), null);
  assert.throws(() => fileQuery("//...", { paths: [lib] }), /scope/);
  assert.throws(() => fileQuery("invalid", { paths: [lib] }), /scope/);
});

test("wide action graphs remain bounded and a late input can be traced", () => {
  const objects = Array.from({ length: 99 }, (_, i) =>
    action(
      Array.from({ length: 200 }, (_, j) => `src/${i}/${j}.cc`),
      `bazel-out/opt/${i}.o`,
    ),
  );
  const link = action(
    objects.map((a) => a.output),
    binary,
  );
  const graph = buildGraph(artifacts, [...objects, link]);
  const overview = actionGraph(graph, null);
  assert.ok(overview.nodes.size <= 16);
  assert.equal(overview.limited, link);
  assert.ok(overview.nodes.has(binary));
  assert.equal(neighbors(graph, link).before.size, 99);
  const focused = actionGraph(graph, { kind: "search", text: "src/98/199.cc" });
  assert.deepEqual(focused.actions, [link, objects[98]]);
  assert.ok(focused.nodes.has("src/98/199.cc"));
});

test("deep chains keep a bounded drawing and never lose the requested input", () => {
  const stages = Array.from({ length: 90 }, (_, i) =>
    action([String(i), String(i + 1)], String(i + 2)),
  );
  const graph = buildGraph(artifacts, [...stages, action(["91"], binary)]);
  const diagram = actionGraph(graph, null);
  assert.equal(diagram.nodes.size, 16);
  assert.ok(diagram.nodes.has(binary));
  const result = actionGraph(graph, { kind: "file", path: "1" });
  assert.ok(result.nodes.has("1"));
  assert.ok(result.nodes.has(stages[0]));
  assert.ok(result.nodes.has("2"));
});

test("producer lookup batches accept only explicit paths with bounded scope", () => {
  const graph = buildGraph(artifacts, [
    action([object, lib, "app/main.cc", "external/tool", "bazel-out/foo.params"], binary),
  ]);
  assert.deepEqual(frontier(graph, new Set([lib])), [object]);
  assert.throws(() => fileQuery("//app:server", { paths: [] }), /batch/);
  assert.throws(() => fileQuery("//app:server", { paths: Array(25).fill("path") }), /batch/);
  assert.equal(
    fileQuery("//app:server", { paths: ["a.o", "b.o"] }),
    String.raw`outputs("^(a\.o|b\.o)$", deps(//app:server, 4))`,
  );
});

test("only adjacent actions on both sides appear and closing the parent prunes hidden children", () => {
  const params = "bazel-out/opt/bin/app/server.params";
  const write = action([], params);
  const link = action([params, lib], binary);
  const strip = action([binary], "stripped");
  const packageFiles = action(["stripped"], "archive.zip");
  const unrelated = action(["other.cc"], "other.o");
  const own = [write, link, strip, packageFiles, unrelated];
  const seed = buildGraph(artifacts, own);
  const archive = action([object], lib);
  const compile = action(["core/api.cc"], object);
  const graph = expandGraph(artifacts, own, [compile, archive]);
  const open = (...steps: TargetAction[]) => actionGraph(seed, null, { graph, open: steps });
  assert.deepEqual(open().actions, [link]);
  const first = open(link);
  assert.deepEqual(first.expanded, new Set([link]));
  assert.deepEqual(new Set(first.actions), new Set([link, write, archive, strip]));
  assert.equal(first.nodes.has(compile), false);
  assert.equal(first.nodes.has(packageFiles), false);
  assert.deepEqual(first.nodes.get(strip)?.parents, [first.nodes.get(binary)]);
  assert.deepEqual(first.nodes.get(lib)?.parents, [first.nodes.get(archive)]);

  const second = open(link, archive);
  assert.ok(second.nodes.has(compile));
  assert.ok(second.nodes.has(strip));
  assert.ok(!second.nodes.has(packageFiles));
  assert.ok(!second.nodes.has("core/api.cc"));
  assert.ok(open(link, archive, compile).nodes.has("core/api.cc"));
  assert.ok(open(link, strip).nodes.has(packageFiles));
  assert.ok(!open(link, strip).nodes.has(compile));
  const closed = open(archive, strip);
  assert.equal(closed.expanded.size, 0);
  assert.deepEqual([...closed.nodes.keys()], [...open().nodes.keys()]);
  assert.deepEqual([...open(link).nodes.keys()], [...first.nodes.keys()]);
  assert.deepEqual(open().actions, [link]);
});

test("shared products keep exact paths, a single adjacent action and only local missing lookups", () => {
  const optional = "bazel-out/opt/bin/config.json";
  const generated = action(["api.proto"], lib, object);
  const link = action(
    [lib, object, optional, "app/main.cc", "bazel-out/opt/bin/external/sdk/tool"],
    binary,
  );
  const other = action([lib.replace("/opt/", "/dbg/")], "debug");
  const graph = buildGraph(artifacts, [link, generated, other]);
  assert.deepEqual([...neighbors(graph, generated).after], [[link, [lib, object]]]);
  assert.deepEqual([...neighbors(graph, link).before], [[generated, [lib, object]]]);
  assert.deepEqual(missingInputs(graph, link), [optional]);
  const seed = buildGraph(artifacts, [link]);
  const diagram = actionGraph(seed, null, { graph, open: [link, generated, link] });
  assert.equal(diagram.actions.length, 2);
  assert.deepEqual(
    diagram.nodes.get(link)?.parents.map((node) => node.item),
    [object, "app/main.cc", lib, optional],
  );
  assert.equal(diagram.nodes.get(object)?.parents[0], diagram.nodes.get(lib)?.parents[0]);
});

test("an existing standalone default output can feed a newly opened consumer", () => {
  const script = "app/main.py";
  const launcher = action(["template"], binary);
  const middleman = action([binary, script], "runfiles");
  const compile = action([script], "main.pyc");
  const graph = buildGraph(
    {
      ...artifacts,
      outputs: [
        [binary, false],
        [script, true],
      ],
    },
    [launcher, middleman, compile],
  );
  const result = actionGraph(graph, null, { graph, open: [launcher] });
  assert.deepEqual(
    result.nodes.get(middleman)?.parents.map((p) => p.item),
    [binary, script],
  );
  assert.ok(!result.nodes.has(compile));
  const viaFile = actionGraph(graph, { kind: "action", action: compile });
  assert.deepEqual(
    viaFile.nodes.get(compile)?.parents.map((p) => p.item),
    [script],
  );
  assert.ok(!viaFile.nodes.has(middleman));
});

test("a large fan-out stays in the graph with every loaded neighbor available to browse", () => {
  const launcher = action(["template"], binary);
  const users = Array.from({ length: 99 }, (_, i) => action([binary], "stripped-" + i));
  const graph = buildGraph(artifacts, [launcher, ...users]);
  const result = actionGraph(graph, null, { graph, open: [launcher] });
  assert.equal(result.limited, launcher);
  assert.equal(neighbors(graph, launcher).after.size, 99);
  assert.equal(result.nodes.size, 13);
  assert.equal(positionGraph(result.layers, 562).width, 562);
  assert.ok(result.nodes.has(launcher) && result.nodes.has(users[0]));
});

test("when a hidden params file opens, each producer still lines up above its output", () => {
  const params = "bazel-out/opt/bin/server.params";
  const link = action([params, lib], binary);
  const seed = buildGraph(artifacts, [link]);
  const graph = buildGraph(artifacts, [link, action([], params), action([object], lib)]);
  const result = actionGraph(seed, null, { graph, open: [link] });
  const { points } = positionGraph(result.layers, 950);
  const x = (item: TargetAction | string) => points.find((p) => p.node.item === item)?.x;
  assert.equal(x(params), x(graph.producers.get(params)!));
  assert.equal(x(lib), x(graph.producers.get(lib)!));
  assert.notEqual(x(params), x(lib));
});

test("opening a particular file adds only its producer and leaves its siblings closed", () => {
  const sibling = "bazel-out/opt/bin/core/libother.a";
  const link = action([lib, sibling], binary);
  const seed = buildGraph(artifacts, [link]);
  const archive = action([object], lib);
  const other = action(["other.cc"], sibling);
  const compile = action(["app/main.cc"], object);
  const graph = expandGraph(artifacts, [link], [archive, other, compile]);
  const open = (...steps: string[]) => actionGraph(seed, null, { graph, open: steps });
  const first = open(lib);
  assert.deepEqual(
    first.nodes.get(lib)?.parents.map((p) => p.item),
    [archive],
  );
  assert.ok(first.nodes.has(object));
  assert.ok(!first.nodes.has(other) && !first.nodes.has(compile));
  const second = open(lib, object);
  assert.ok(second.nodes.has("app/main.cc"));
  assert.deepEqual(
    highlightedBranch(second.layers, object, graph.outputs),
    new Set(["app/main.cc", compile, object, archive, lib, link, binary]),
  );
  assert.ok(!open(lib).nodes.has(compile));
  assert.ok(!open().nodes.has(archive));
  const both = open(lib, object, sibling);
  assert.ok(both.nodes.has("other.cc") && both.nodes.has("app/main.cc"));
  const collapsed = open(object, sibling);
  assert.deepEqual([...collapsed.expanded], [sibling]);
  assert.ok(collapsed.nodes.has("other.cc") && !collapsed.nodes.has(object));
  assert.equal(
    expandable(graph, collapsed, lib, () => false),
    true,
  );
  assert.equal(
    expandable(graph, collapsed, sibling, () => false),
    false,
  );
  assert.equal(
    expandable(graph, collapsed, "other.cc", () => true),
    false,
  );
});

test("highlighting a source does not turn into a sibling branch or auxiliary action", () => {
  const compile = action(["main.cc"], object);
  const sibling = action(["lib.cc"], lib);
  const link = action([object, lib], binary);
  const strip = action([binary], "bin.stripped");
  const graph = buildGraph(artifacts, [compile, sibling, link, strip]);
  const { layers } = actionGraph(graph, null, { graph, open: [link] });
  assert.deepEqual(
    highlightedBranch(layers, "main.cc", graph.outputs),
    new Set(["main.cc", compile, object, link, binary]),
  );
  assert.ok(highlightedBranch(layers, link, graph.outputs).has(strip));
  assert.equal(artifactRole(graph, binary, binary), "Executable");
  assert.ok(!graph.outputs.has(strip.output));
});

test("a failed producer lookup and an inspection do not create a collapsible branch", () => {
  const link = action([lib], binary);
  const graph = buildGraph(artifacts, [link]);
  const result = actionGraph(graph, null, { graph, open: [lib] });
  assert.equal(result.expanded.size, 0);
  assert.equal(
    expandable(graph, result, lib, () => false),
    false,
  );
  assert.equal(
    expandable(graph, result, link, () => false),
    false,
  );
  assert.equal(
    expandable(graph, result, lib, () => true),
    true,
  );
  assert.equal(
    expandable(graph, result, link, () => true),
    true,
  );
});

test("the launcher role is independent of depth and long file names retain their extensions", () => {
  const template = { ...action(["template"], binary), mnemonic: "TemplateExpand" };
  const graph = buildGraph(artifacts, [template, action([binary], "runfiles")]);
  assert.equal(artifactRole(graph, binary, binary), "Launcher");
  assert.equal(fitName("dir/file.o", 130), "file.o");
  assert.match(fitName("dir/a-long-library-name-2.params", 125), /^a-long.*….*\.params$/);
});

test("resizing preserves every node and wire, even below the minimum column width", () => {
  const link = action([lib, object, "one", "two"], binary);
  const graph = buildGraph(artifacts, [link]);
  const { layers } = actionGraph(graph, null);
  const wide = positionGraph(layers, 1200);
  for (const width of [620, 619, 310]) {
    const layout = positionGraph(layers, width);
    assert.equal(layout.points.length, wide.points.length);
    assert.equal(layout.wires.length, wide.wires.length);
    assert.ok(layout.points.every((point) => point.maxWidth > 100));
    assert.ok(layout.width >= width);
  }
});

test("deep expansions stop at the drawing budget and closing the first branch recovers space", () => {
  const files = Array.from({ length: 80 }, (_, i) => "bazel-out/bin/" + i);
  const actions = files.map((path, i) => action([path], i ? files[i - 1] : binary));
  const graph = buildGraph(artifacts, actions);
  const initial = actionGraph(graph, null);
  const open = actions.filter((action) => !initial.nodes.has(action.inputs[0]));
  const full = actionGraph(graph, null, { graph, open });
  assert.equal(full.full, true);
  assert.equal(full.nodes.size, 48);
  assert.ok(full.expanded.size > 0);
  const collapsed = actionGraph(graph, null, { graph, open: open.slice(1) });
  assert.equal(collapsed.full, false);
  assert.deepEqual([...collapsed.nodes.keys()], [...initial.nodes.keys()]);
});

test("a producer lookup keeps the clicked file in place when the graph grows above it", () => {
  const seed = buildGraph(artifacts, [action([lib], binary)]);
  const graph = expandGraph(artifacts, seed.actions, [
    action([object], lib),
    action(["app/main.cc"], object),
  ]);
  const layers = (open: string[]) => actionGraph(seed, null, { graph, open }).layers;
  for (const height of [338, 480]) {
    const base = positionGraph(layers([lib]), 620);
    const file = base.points.find((p) => p.node.item === object)!;
    const initial = graphViewport(base, 620, height, null);
    const anchor = { item: object, x: file.x, y: file.y + initial.inset };
    for (const open of [[lib], [lib, object], [lib]]) {
      const layout = positionGraph(layers(open), 620, anchor);
      const point = layout.points.find((p) => p.node.item === object)!;
      const view = graphViewport(layout, 620, height, anchor);
      assert.equal(point.y + view.inset - view.top, anchor.y);
      assert.equal(point.x - view.left, anchor.x);
    }
  }
});

test("branch placement preserves the clicked column without overlapping its neighbors", () => {
  const link = action([lib, object, "third.a", "fourth.a"], binary);
  const { layers } = actionGraph(buildGraph(artifacts, [link]), null);
  const anchor = { item: lib, x: 420, y: 120 };
  const wide = positionGraph(layers, 800, anchor);
  const pinned = wide.points.find((p) => p.node.item === lib)!;
  assert.equal(pinned.x, anchor.x);
  assert.ok(wide.points.every((p) => p.maxWidth >= 104));
  const narrow = positionGraph(layers, 300);
  const point = narrow.points.find((p) => p.node.item === lib)!;
  const view = graphViewport(narrow, 300, 300, { ...anchor, x: 100 });
  assert.equal(point.x - view.left, 100);
  assert.deepEqual(
    graphViewport(narrow, 300, 300, { ...anchor, item: "gone" }),
    graphViewport(narrow, 300, 300, null),
  );
});

test("adding consumers below the selected action leaves its position unchanged", () => {
  const link = action([object], binary);
  const graph = buildGraph(artifacts, [link, action([binary], "stripped")]);
  const initial = positionGraph(actionGraph(graph, null).layers, 600);
  const point = initial.points.find((p) => p.node.item === link)!;
  const anchor = {
    item: link,
    x: point.x,
    y: point.y + graphViewport(initial, 600, 310, null).inset,
  };
  const layout = positionGraph(
    actionGraph(graph, null, { graph, open: [link] }).layers,
    600,
    anchor,
  );
  const result = graphViewport(layout, 600, 310, anchor);
  const moved = layout.points.find((p) => p.node.item === link)!;
  assert.equal(moved.y + result.inset - result.top, anchor.y);
});
