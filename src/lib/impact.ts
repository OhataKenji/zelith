import { isTestRule, splitLabel } from "./model.ts";

export interface ImpactRule {
  label: string;
  ruleClass: string;
  files: string[];
  deps: string[];
}

export interface Impact {
  changes: string[] | null;
  rules: ImpactRule[];
  warning: string | null;
}

interface ImpactIndex {
  rules: Map<string, ImpactRule>;
  sources: Set<string>;
  consumers: Map<string, string[]>;
}

interface ImpactPosition {
  column: number;
  row: number;
  leaf: boolean;
}

function append(index: Map<string, string[]>, key: string, label: string) {
  const entries = index.get(key);
  if (entries) entries.push(label);
  else index.set(key, [label]);
}

/** Paths and labels are disjoint: Git paths are relative, rules start with //. */
export function impactIndex(data: Impact): ImpactIndex {
  const consumers = new Map<string, string[]>();
  const rules = new Map<string, ImpactRule>();
  const sources = new Set<string>();
  const builds = new Set(data.changes?.filter((path) => /(^|\/)BUILD(\.bazel)?$/.test(path)));
  for (const rule of data.rules.toSorted((a, b) => a.label.localeCompare(b.label))) {
    rules.set(rule.label, rule);
    for (const dep of rule.deps) append(consumers, dep, rule.label);
    for (const file of rule.files) {
      sources.add(file);
      append(consumers, file, rule.label);
    }
    addBuildFiles(consumers, builds, rule.label);
  }
  return { rules, sources, consumers };
}

/** A changed BUILD file can affect any rule in that package. */
function addBuildFiles(consumers: Map<string, string[]>, builds: Set<string>, label: string) {
  if (!builds.size) return;
  const { pkg } = splitLabel(label);
  for (const name of ["BUILD", "BUILD.bazel"]) {
    const path = pkg ? pkg + "/" + name : name;
    if (builds.has(path)) append(consumers, path, label);
  }
}

export interface Hit {
  label: string;
  depth: number;
  parent: string;
  test: boolean;
}

/** Multi-source BFS gives one shortest explanation per rule, even with cycles. */
export function traceImpact(index: ImpactIndex, files: string[]): Map<string, Hit> {
  const hits = new Map<string, Hit>();
  const queue = files.slice();
  for (const parent of queue) {
    const depth = (hits.get(parent)?.depth ?? 0) + 1;
    for (const label of index.consumers.get(parent) ?? []) {
      if (hits.has(label)) continue;
      const test = isTestRule(index.rules.get(label)!.ruleClass);
      hits.set(label, { label, parent, depth, test });
      queue.push(label);
    }
  }
  return hits;
}

export function route(hits: Map<string, Hit>, label: string): string[] {
  const path = [label];
  let hit = hits.get(label);
  while (hit) {
    path.push(hit.parent);
    hit = hits.get(hit.parent);
  }
  return path.reverse();
}

/** Bound the drawing independently of the complete result list. */
function visibleNodes(hits: Map<string, Hit>, focus: string) {
  const limit = 24;
  const picked = hits.get(focus);
  if (picked && picked.depth >= limit) return new Set(route(hits, focus).slice(-limit));

  const ordered = [...hits.values()].sort((a, b) => Number(b.test) - Number(a.test));
  const visible = collectPaths(hits, ordered, limit);
  if (!picked || visible.has(focus)) return visible;
  return collectPaths(hits, [picked, ...ordered], limit);
}

function collectPaths(hits: Map<string, Hit>, ordered: Hit[], limit: number) {
  const visible = new Set<string>();
  for (const hit of ordered) {
    if (visible.size >= limit) break;
    if (hit.depth >= limit) continue;
    const added = route(hits, hit.label).filter((label) => !visible.has(label));
    if (visible.size + added.length <= limit) added.forEach((label) => visible.add(label));
  }
  return visible;
}

/** Reserve a row per leaf, then center each parent over its children. */
export function layoutImpact(
  hits: Map<string, Hit>,
  focus: string,
): { nodes: Map<string, ImpactPosition>; columns: number; rows: number; shown: number } {
  const visible = visibleNodes(hits, focus);
  const children = new Map<string, string[]>();
  const roots: string[] = [];
  for (const label of visible) {
    const hit = hits.get(label);
    if (hit && visible.has(hit.parent)) append(children, hit.parent, label);
    else roots.push(label);
  }
  const nodes = new Map<string, ImpactPosition>();
  let rows = 0;
  let columns = 0;
  function place(label: string, column: number): number {
    const next = children.get(label) ?? [];
    const positions = next.map((child) => place(child, column + 1));
    const row = positions.length ? (positions[0] + positions[positions.length - 1]) / 2 : rows++;
    nodes.set(label, { column, row, leaf: !next.length });
    columns = Math.max(columns, column + 1);
    return row;
  }
  for (const root of roots) place(root, 0);
  return {
    nodes,
    columns,
    rows,
    shown: nodes.size - roots.filter((label) => !hits.has(label)).length,
  };
}
