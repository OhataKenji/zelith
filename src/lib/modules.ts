import { COMMANDS } from "./commands.ts";
import type { Transport } from "./query.ts";
import { traceparent } from "./target.ts";
import type { ModuleExplanation, ModuleNode, ModuleRepo, ModulesSnapshot } from "./types.ts";

export type ModuleDepth = "all" | "direct" | "transitive";

function filterModules(
  { root, modules }: ModulesSnapshot,
  query: string,
  depth: ModuleDepth,
): ModuleNode[] {
  const term = query.trim().toLowerCase();
  if (!term && depth === "all") return [root];
  return modules.filter(
    (node) =>
      (depth === "all" || node.direct === (depth === "direct")) &&
      [node.name, node.version, node.key].some((field) => field.toLowerCase().includes(term)),
  );
}

interface ModuleRow {
  node: ModuleNode;
  path: string;
  level: number;
  cycle: boolean;
  open: boolean;
}

/** Filters choose the starting rows. Open rows always show all their dependencies. */
export function moduleRows(
  snapshot: ModulesSnapshot,
  query: string,
  depth: ModuleDepth,
  toggled: ReadonlySet<string>,
): ModuleRow[] {
  const { root, modules } = snapshot;
  const byKey = new Map(modules.map((node) => [node.key, node]));
  byKey.set(root.key, root);
  const rows: ModuleRow[] = [];

  function visit(key: string, ancestors: string[]) {
    const node = byKey.get(key);
    if (!node) return;
    const cycle = (key === root.key && ancestors.length > 0) || ancestors.includes(key);
    const branch = [...ancestors, key];
    const path = JSON.stringify(branch);
    // The root starts open. Its toggle closes it, all other toggles open rows.
    const open = !cycle && (key === root.key ? !toggled.has(path) : toggled.has(path));
    rows.push({ node, path, level: ancestors.length, cycle, open });
    if (open) {
      for (const child of node.dependencies) visit(child, branch);
    }
  }

  for (const node of filterModules(snapshot, query, depth)) visit(node.key, []);
  return rows;
}

type Result<T> = T | { error: string } | null;

export interface ModulesState {
  snapshot: ModulesSnapshot | null;
  selected: ModuleNode | null;
  busy: "load" | "explanation" | "repos" | null;
  loadError: string | null;
  explanation: Result<ModuleExplanation>;
  repos: Result<ModuleRepo[]>;
}

function selection(snapshot: ModulesSnapshot | null, key: string | null) {
  const selected =
    snapshot?.root.key === key ? snapshot.root : snapshot?.modules.find((node) => node.key === key);
  return { selected: selected ?? null, explanation: null, repos: null };
}

export function emptyModulesState(): ModulesState {
  return {
    snapshot: null,
    busy: null,
    loadError: null,
    ...selection(null, null),
  };
}

export interface Modules {
  load: (desiredKey: () => string | null) => Promise<void>;
  select: (key: string | null) => void;
  explain: () => Promise<void>;
  loadRepos: () => Promise<void>;
  readonly state: ModulesState;
  dispose: () => void;
}

/** Only one Bazel module command can run per workspace at a time. */
export function createModules(
  workspace: string,
  transport: Transport,
  bazelAvailable: () => boolean,
  changed: () => void,
): Modules {
  let state = emptyModulesState();
  let disposed = false;

  function update(patch: Partial<ModulesState>) {
    if (disposed) return;
    state = { ...state, ...patch };
    changed();
  }

  function canRun() {
    return !disposed && !state.busy && bazelAvailable();
  }

  async function load(desiredKey: () => string | null) {
    if (!canRun()) return;
    update({ busy: "load", loadError: null });
    try {
      const snapshot = await transport.invoke<ModulesSnapshot>(COMMANDS.getModules, { workspace });
      update({ busy: null, snapshot, ...selection(snapshot, desiredKey()) });
    } catch (error) {
      update({ busy: null, loadError: String(error) });
    }
  }

  function select(key: string | null) {
    const next = selection(state.snapshot, key);
    if (next.selected !== state.selected) update(next);
  }

  async function readDetail(kind: "explanation" | "repos") {
    const moduleKey = state.selected?.key;
    if (!moduleKey || !canRun()) return;
    if (kind === "explanation" && moduleKey === state.snapshot?.root.key) return;
    update({ busy: kind, [kind]: null });
    // Selection is the only change possible while busy. Even A → B → A replaces this state.
    const owner = state;
    const args = { workspace, moduleKey };
    let result;
    try {
      result =
        kind === "explanation"
          ? await transport.invoke<ModuleExplanation>(COMMANDS.explainModule, args)
          : await transport.invoke<ModuleRepo[]>(COMMANDS.getModuleRepos, {
              ...args,
              traceparent: traceparent(),
            });
    } catch (error) {
      result = { error: String(error) };
    }
    update(state === owner ? { busy: null, [kind]: result } : { busy: null });
  }

  return {
    load,
    select,
    explain: () => readDetail("explanation"),
    loadRepos: () => readDetail("repos"),
    get state(): ModulesState {
      return state;
    },
    dispose: (): void => {
      disposed = true;
    },
  };
}
