import { isTestRule, shortOutputPath } from "./model.ts";
import type { BuildArtifacts, TargetAction } from "./types.ts";

export function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** Keep the suffix that distinguishes e.g. a library and its response file. */
export function fitName(path: string, width: number): string {
  const name = fileName(path);
  const length = Math.max(6, Math.floor(width / 7.4));
  if (name.length <= length) return name;
  const tail = Math.min(12, Math.floor(length / 2));
  return name.slice(0, length - tail - 1) + "…" + name.slice(-tail);
}

const types: [RegExp, string][] = [
  [/\.runfiles\/MANIFEST$|\.runfiles_manifest$/, "Manifest"],
  [/\.(a|lib|rlib)$/, "Static library"],
  [/\.(so(\.\d+)*|dylib|dll)$/, "Shared library"],
  [/\.(o|obj)$/, "Object"],
  [/\.jar$/, "Java archive"],
  [/\.params$/, "Arguments"],
];

export function executable(rule: string, artifacts: BuildArtifacts): string | null {
  const runnable = rule.endsWith("_binary") || rule === "binary" || isTestRule(rule);
  if (!runnable) return null;
  return (
    artifacts.outputs.find(([path, source]) => path === artifacts.launcher && !source)?.[0] ?? null
  );
}

export function fileKind(path: string): string | undefined {
  return types.find(([pattern]) => pattern.test(path))?.[1];
}

function external(path: string) {
  return shortOutputPath(path).startsWith("external/") || path.startsWith("../");
}

function priority(path: string) {
  if (external(path) || path.includes("/_middlemen/") || path.endsWith(".params")) return 2;
  if (/\.(o|obj|cc|cpp|c|java|kt|rs|go|proto|swift|py|ts)$/.test(path)) return 0;
  return 1;
}

/** Match artifacts by full execution path, including package and configuration. */
export function buildGraph(artifacts: BuildArtifacts, actions: TargetAction[]): Graph {
  const producers = new Map<string, TargetAction>();
  const consumers = new Map<string, TargetAction[]>();
  for (const action of actions) {
    for (const path of action.outputs) producers.set(path, action);
    for (const path of action.inputs) {
      const users = consumers.get(path) ?? [];
      users.push(action);
      consumers.set(path, users);
    }
  }
  const outputs = new Set(artifacts.outputs.map(([path]) => path));
  const runfiles = new Set(artifacts.runfiles.map(([path]) => path));
  const roots = Array.from(new Set([...outputs, ...runfiles]));
  const source = new Map([...artifacts.outputs, ...artifacts.runfiles]);
  const files = new Set([...roots, ...producers.keys(), ...consumers.keys()]);
  const isSource = (path: string) =>
    source.get(path) ?? (!producers.has(path) && !path.startsWith("bazel-out/"));
  return { actions, files, roots, outputs, runfiles, producers, consumers, isSource };
}

export interface Graph {
  actions: TargetAction[];
  files: Set<string>;
  roots: string[];
  outputs: Set<string>;
  runfiles: Set<string>;
  producers: Map<string, TargetAction>;
  consumers: Map<string, TargetAction[]>;
  isSource: (path: string) => boolean;
}

export function artifactRole(graph: Graph, path: string, launcher: string | null): string {
  if (path === launcher) {
    return graph.producers.get(path)?.mnemonic === "TemplateExpand" ? "Launcher" : "Executable";
  }
  if (graph.isSource(path)) return "Source";
  return fileKind(path) ?? "Generated";
}

/** Retain only dependency actions that actually feed a displayed file.
 * A label dependency alone says nothing about the fate of its files. */
function connected(graph: Graph, more: TargetAction[]) {
  const byOutput = new Map<string, TargetAction>();
  for (const action of more) {
    for (const output of action.outputs) byOutput.set(output, action);
  }
  const pending = new Set(graph.files);
  const found = new Set<TargetAction>();
  for (const path of pending) {
    const action = byOutput.get(path);
    if (!action || found.has(action) || graph.producers.has(path)) continue;
    found.add(action);
    action.inputs.forEach((input) => pending.add(input));
  }
  return found;
}

export function expandGraph(
  artifacts: BuildArtifacts,
  actions: TargetAction[],
  extra: TargetAction[],
): Graph {
  const base = buildGraph(artifacts, actions);
  return extra.length ? buildGraph(artifacts, [...actions, ...connected(base, extra)]) : base;
}

export type Focus =
  | { kind: "search"; text: string }
  | { kind: "file"; path: string }
  | { kind: "owner"; label: string }
  | { kind: "action"; action: TargetAction };

export type Item = string | TargetAction;

function downstreamFiles(graph: Graph, starts: string[]) {
  const files = new Set(starts);
  const visited = new Set<TargetAction>();
  for (const path of files) {
    for (const user of graph.consumers.get(path) ?? []) {
      if (visited.has(user)) continue;
      visited.add(user);
      user.outputs.forEach((output) => files.add(output));
    }
  }
  return files;
}

function matchesFor(graph: Graph, focus: Focus) {
  if (focus.kind === "file") return new Set(graph.files.has(focus.path) ? [focus.path] : []);
  if (focus.kind === "action") return new Set(focus.action.outputs);
  if (focus.kind === "owner") {
    return new Set(
      [...graph.producers].filter(([, a]) => a.owner === focus.label).map(([path]) => path),
    );
  }
  const text = focus.text.trim().toLowerCase();
  return new Set(
    [...graph.files].filter(
      (path) =>
        path.toLowerCase().includes(text) ||
        graph.producers.get(path)?.mnemonic.toLowerCase().includes(text),
    ),
  );
}

/** Only follow generated workspace inputs. Skip toolchains and parameter
 * files and remember unsuccessful lookups throughout this search. */
export function frontier(graph: Graph, tried: Set<string>): string[] {
  return [...graph.files].filter(
    (path) =>
      !tried.has(path) && !graph.isSource(path) && !graph.producers.has(path) && priority(path) < 2,
  );
}

/** A click only queries missing producers of this action's own workspace
 * inputs. External toolchains stay accessible via the input inspector. */
export function missingInputs(graph: Graph, action: TargetAction): string[] {
  return action.inputs.filter(
    (path) => !graph.producers.has(path) && !graph.isSource(path) && !external(path),
  );
}

/** Preserve all connecting artifacts, even when two actions share several. */
export function neighbors(
  graph: Graph,
  action: TargetAction,
): { before: Map<TargetAction, string[]>; after: Map<TargetAction, string[]> } {
  const before = new Map<TargetAction, string[]>();
  const after = new Map<TargetAction, string[]>();
  function add(side: typeof before, other: TargetAction | undefined, path: string) {
    if (!other || other === action) return;
    const paths = side.get(other) ?? [];
    paths.push(path);
    side.set(other, paths);
  }
  for (const path of action.inputs) add(before, graph.producers.get(path), path);
  for (const path of action.outputs) {
    for (const user of graph.consumers.get(path) ?? []) add(after, user, path);
  }
  return { before, after };
}

function endpoints(graph: Graph, focus: Focus | null) {
  if (!focus) return { roots: [...graph.outputs], matches: new Set<string>(), keep: graph.files };
  const matches = matchesFor(graph, focus);
  const keep = downstreamFiles(graph, [...matches]);
  const roots = graph.roots.filter((path) => keep.has(path));
  // Auxiliary actions and their outputs may have no path to DefaultInfo.
  return { roots: roots.length ? roots : [...matches], matches, keep };
}

/** Keep the input side of each action readable. Inspecting the action always
 * exposes its full reported inputs, including tools and response files. */
function visibleInputs(action: TargetAction, keep: Set<string> | null) {
  if (keep) return action.inputs.filter((p) => keep.has(p));
  const local = action.inputs.filter((p) => priority(p) < 2);
  return local.length ? local.sort((a, b) => priority(a) - priority(b)) : action.inputs.slice(0, 1);
}

export interface GraphNode {
  item: Item;
  rank: number;
  parents: GraphNode[];
  match: boolean;
}

const overviewLimit = 16;
const drawingLimit = 48;
const branchLimit = 5;
const minColumn = 112;

export interface Diagram {
  nodes: Map<Item, GraphNode>;
  layers: GraphNode[][];
  actions: TargetAction[];
  expanded: Set<Item>;
  limited: TargetAction | undefined;
  full: boolean;
}

interface Expansion {
  graph: Graph;
  open: Item[];
}

type Connect = (item: Item, inputs: Item[]) => GraphNode | undefined;

/** Prefer generated inputs over unrelated source files when several inputs
 * compete for a column. Never draw an action without its connecting file. */
function visitNeighbors(
  graph: Graph,
  action: TargetAction,
  nodes: Map<Item, GraphNode>,
  connect: Connect,
) {
  const { before, after } = neighbors(graph, action);
  const generated = [...before.values()].map(([path]) => path);
  const node = connect(action, [...new Set([...generated, ...visibleInputs(action, null)])]);
  for (const { item } of node?.parents ?? []) {
    if (typeof item !== "string") continue;
    const producer = graph.producers.get(item);
    if (producer) connect(item, [producer]);
  }
  addConsumers(action, after, nodes, connect);
}

function addConsumers(
  action: TargetAction,
  after: Map<TargetAction, string[]>,
  nodes: Map<Item, GraphNode>,
  connect: Connect,
) {
  for (const [consumer, paths] of [...after].slice(0, branchLimit)) {
    for (const path of paths.slice(0, branchLimit)) connect(path, [action]);
    const inputs = consumer.inputs.filter((p) => nodes.has(p));
    if (connect(consumer, inputs) && consumer.output) connect(consumer.output, [consumer]);
  }
}

function reveal(graph: Graph, item: Item, nodes: Map<Item, GraphNode>, connect: Connect) {
  if (typeof item !== "string") return visitNeighbors(graph, item, nodes, connect);
  const producer = graph.producers.get(item);
  if (!producer) return;
  connect(item, [producer]);
  connect(producer, visibleInputs(producer, null));
}

/** Rebuild from the remaining anchors. Ignore unreachable descendants,
 * failed lookups and clicks that didn't add anything to the drawing. */
function expand({ graph, open }: Expansion, nodes: Map<Item, GraphNode>, connect: Connect) {
  const expanded = new Set<Item>();
  for (const item of open) {
    if (!nodes.has(item) || expanded.has(item)) continue;
    const size = nodes.size;
    reveal(graph, item, nodes, connect);
    if (nodes.size > size) expanded.add(item);
  }
  return expanded;
}

function showUses(graph: Graph, path: string, connect: Connect) {
  for (const user of (graph.consumers.get(path) ?? []).slice(0, branchLimit)) {
    if (connect(user, [path]) && user.output) connect(user.output, [user]);
  }
}

/** The edges are artifact → action → artifact. Keep the overview independent
 * of newly fetched producers. Width affects layout only, never membership. */
export function actionGraph(
  graph: Graph,
  focus: Focus | null,
  expansion: Expansion = { graph, open: [] },
): Diagram {
  const { roots, matches, keep } = endpoints(graph, focus);
  const nodes = new Map<Item, GraphNode>();
  let budget = overviewLimit;

  function get(item: Item) {
    let node = nodes.get(item);
    if (!node) {
      node = { item, rank: 0, parents: [], match: typeof item === "string" && matches.has(item) };
      nodes.set(item, node);
    }
    return node;
  }

  function fits(item: Item) {
    return nodes.size < budget || nodes.has(item);
  }

  function connect(item: Item, inputs: Item[]) {
    if (!fits(item)) return;
    const node = get(item);
    for (const input of inputs) {
      if (node.parents.length >= branchLimit || !fits(input)) break;
      const parent = get(input);
      if (!node.parents.includes(parent)) node.parents.push(parent);
    }
    return node;
  }

  function overview(paths: string[]) {
    nodes.clear();
    paths.slice(0, 4).forEach(get);
    for (const node of nodes.values()) {
      const inputs = parentsOf(node.item, graph, focus, matches, keep);
      connect(node.item, inputs.slice(0, 4));
    }
  }

  overview(roots);
  // A long chain can fill the entire overview before the search hit.
  // In that case start at the hit itself, never at an unrelated segment.
  if (matches.size && ![...nodes.values()].some((node) => node.match)) {
    const hits = [...matches].slice(0, 4);
    overview(hits);
    for (const hit of hits) showUses(graph, hit, connect);
  }

  budget = drawingLimit;
  const expanded = expand(expansion, nodes, connect);
  const layers = rankNodes(nodes);
  const actions = [...nodes.keys()].filter((item) => typeof item !== "string");
  const limited = actions.find(
    (action) =>
      parentsOf(action, graph, focus, matches, keep).length > nodes.get(action)!.parents.length ||
      (expanded.has(action) && hiddenNeighbors(expansion.graph, nodes, action)),
  );
  return { nodes, layers, actions, expanded, limited, full: nodes.size >= drawingLimit };
}

function hiddenNeighbors(graph: Graph, nodes: Map<Item, GraphNode>, action: TargetAction) {
  const { before, after } = neighbors(graph, action);
  return [...before.keys(), ...after.keys()].some((a) => !nodes.has(a));
}

export function expandable(
  graph: Graph,
  diagram: Diagram,
  item: Item,
  canLookup: (path: string) => boolean,
): boolean {
  if (diagram.full) return false;
  if (typeof item === "string") {
    return (
      !diagram.nodes.get(item)?.parents.length &&
      !graph.isSource(item) &&
      (graph.producers.has(item) || canLookup(item))
    );
  }
  return (
    hiddenNeighbors(graph, diagram.nodes, item) ||
    missingInputs(graph, item).some(canLookup) ||
    visibleInputs(item, null).some((path) => !diagram.nodes.has(path))
  );
}

function stopAtOutput(parent: Item, selected: Item, outputs: Set<string>) {
  if (typeof parent !== "string" || !outputs.has(parent)) return false;
  return typeof selected === "string" ? parent !== selected : !selected.outputs.includes(parent);
}

/** Follow a file to its sources and the target output. For a selected
 * action emphasize its direct inputs and the actions using its outputs. */
export function highlightedBranch(
  layers: GraphNode[][],
  item: Item | null,
  outputs: Set<string>,
): Set<Item> {
  const upstream = new Set<Item>();
  const downstream = new Set<Item>();
  if (item === null) return upstream;
  upstream.add(item);
  downstream.add(item);
  const ordered = layers.flat();
  const follow = (node: GraphNode) =>
    typeof item === "string" || node.item === item || typeof node.item === "string";
  for (const node of ordered) {
    if (upstream.has(node.item) && follow(node)) {
      node.parents.forEach((p) => upstream.add(p.item));
    }
  }
  const active = (p: GraphNode) => downstream.has(p.item) && !stopAtOutput(p.item, item, outputs);
  for (const node of ordered.reverse()) {
    if (node.parents.some(active)) downstream.add(node.item);
  }
  return new Set([...upstream, ...downstream]);
}

function parentsOf(
  item: Item,
  graph: Graph,
  focus: Focus | null,
  matches: Set<string>,
  keep: Set<string>,
): Item[] {
  if (typeof item === "string") {
    const producer = graph.producers.get(item);
    return producer ? [producer] : [];
  }
  const upstream = !focus || item.outputs.some((p) => matches.has(p));
  return visibleInputs(item, upstream ? null : keep);
}

/** Longest distance from the result keeps shared inputs above every
 * consumer. Drop back edges from malformed or cyclic captures. */
function rankNodes(nodes: Map<Item, GraphNode>) {
  const active = new Set<GraphNode>();
  const done = new Set<GraphNode>();
  const order: GraphNode[] = [];
  function visit(node: GraphNode) {
    if (done.has(node)) return;
    active.add(node);
    node.parents = node.parents.filter((parent) => !active.has(parent));
    node.parents.forEach(visit);
    active.delete(node);
    done.add(node);
    order.push(node);
  }
  for (const node of nodes.values()) visit(node);
  const layers: GraphNode[][] = [];
  for (const node of order.reverse()) {
    for (const input of node.parents) input.rank = Math.max(input.rank, node.rank + 1);
  }
  for (const node of nodes.values()) (layers[node.rank] ??= []).push(node);
  return layers;
}

type Position = { x: number; y: number; maxWidth: number };
type Wire = { from: GraphNode; to: GraphNode; path: string };
function connectPoints(placed: Map<GraphNode, Position>, wires: Wire[]) {
  for (const [to, end] of placed) {
    for (const from of to.parents) {
      const start = placed.get(from)!;
      const top = start.y + 16,
        bottom = end.y - 17;
      const mid = (top + bottom) / 2;
      const path = `M${start.x},${top} C${start.x},${mid + 6} ${end.x},${mid - 6} ${end.x},${bottom}`;
      wires.push({ from, to, path });
    }
  }
}

const rowHeight = 51;

function align(
  layer: GraphNode[],
  next: GraphNode[],
  placed: Map<GraphNode, Position>,
  width: number,
) {
  const spacing = Math.min(width / Math.max(layer.length, next.length), 268);
  const points = layer
    .map((node) => {
      const users = next.filter((n) => n.parents.includes(node));
      const x = users.length
        ? users.reduce((sum, n) => sum + placed.get(n)!.x, 0) / users.length
        : width / 2;
      return { node, x };
    })
    .sort((a, b) => a.x - b.x);
  const spread = points.some((p, i) => i > 0 && p.x - points[i - 1].x < minColumn - 0.01);
  if (spread) {
    const center = points.reduce((sum, p) => sum + p.x, 0) / points.length;
    const margin = (points.length * spacing) / 2;
    const start = Math.max(0, Math.min(center - margin, width - 2 * margin));
    points.forEach((p, i) => (p.x = start + (i + 0.5) * spacing));
  }
  return points;
}

export interface GraphAnchor {
  item: Item;
  x: number;
  y: number;
}

/** Only move neighbors that need to make room for the anchored column. */
function pinColumn(points: { node: GraphNode; x: number }[], anchor: GraphAnchor, width: number) {
  const index = points.findIndex(({ node }) => node.item === anchor.item);
  if (index < 0) return;
  const left = (index + 0.5) * minColumn;
  const right = width - (points.length - index - 0.5) * minColumn;
  points[index].x = Math.min(right, Math.max(left, anchor.x));
  for (let i = index - 1; i >= 0; i--) {
    points[i].x = Math.min(points[i].x, points[i + 1].x - minColumn);
  }
  for (let i = index + 1; i < points.length; i++) {
    points[i].x = Math.max(points[i].x, points[i - 1].x + minColumn);
  }
}

/** Lay out outputs first. Keep the same column along each unbranched edge.
 * For a fan-in order parents by their consumers, then distribute them. */
export function positionGraph(
  layers: GraphNode[][],
  viewport: number,
  anchor: GraphAnchor | null = null,
): { width: number; height: number; points: (Position & { node: GraphNode })[]; wires: Wire[] } {
  const width = Math.max(viewport, ...layers.map((layer) => layer.length * minColumn));
  const placed = new Map<GraphNode, Position>();
  const wires: Wire[] = [];
  const height = layers.length * rowHeight + 34;
  for (const [rank, layer] of layers.entries()) {
    const points = align(layer, layers[rank - 1] ?? [], placed, width);
    if (anchor && width === viewport) pinColumn(points, anchor, width);
    for (const [i, { node, x }] of points.entries()) {
      const left = x - (points[i - 1]?.x ?? -x);
      const right = (points[i + 1]?.x ?? 2 * width - x) - x;
      const maxWidth = Math.min(330, left, right) - 8;
      const y = (layers.length - rank - 0.5) * rowHeight + 11;
      placed.set(node, { x, y, maxWidth });
    }
  }
  connectPoints(placed, wires);
  const points = [...placed].map(([node, pos]) => ({ node, ...pos })).sort((a, b) => a.y - b.y);
  return { width, height, points, wires };
}

/** Keep the clicked node in place using free space first, then scrolling.
 * Leave room for one producer and its input above the initial graph. */
export function graphViewport(
  layout: ReturnType<typeof positionGraph>,
  width: number,
  height: number,
  anchor: GraphAnchor | null,
): { inset: number; left: number; top: number } {
  const spare = height - layout.height;
  const point = anchor && layout.points.find(({ node }) => node.item === anchor.item);
  if (!point || !anchor) {
    return { inset: Math.max(0, Math.min(2 * rowHeight, spare)), left: 0, top: 0 };
  }
  // At the upper edge, expose at least the newly connected row. A branch
  // growing downwards can extend beyond the viewport without moving its root.
  const above = point.node.parents.length ? rowHeight * 1.5 : 0;
  const offset = Math.max(above, anchor.y) - point.y;
  return {
    inset: Math.max(0, Math.min(offset, 2 * rowHeight)),
    left: Math.max(0, Math.min(point.x - anchor.x, layout.width - width)),
    top: Math.max(0, Math.min(-offset, -spare)),
  };
}
