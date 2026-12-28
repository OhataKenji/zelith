import { COMMANDS } from "./commands.ts";
import type { Transport } from "./query.ts";
import { traceparent } from "./target.ts";
import type { ModuleNode, ModuleRepo, ModulesSnapshot } from "./types.ts";

/** A shared dependency may have just one expanded occurrence in Bazel's JSON. */
export function modulesByKey(root: ModuleNode): Map<string, ModuleNode> {
  const nodes = new Map<string, ModuleNode>();
  function index(node: ModuleNode) {
    if (!node.unexpanded || !nodes.has(node.key)) nodes.set(node.key, node);
    node.dependencies.forEach(index);
  }
  index(root);
  return nodes;
}

interface ModuleRow {
  module: ModuleNode;
  path: string;
  level: number;
  open: boolean;
  indirect: boolean;
}

/** Explain starts expanded. Keep each occurrence's version and edge kind. */
export function moduleRows(
  { root }: ModulesSnapshot,
  query: string,
  toggled: ReadonlySet<string>,
  explain = false,
): ModuleRow[] {
  const rows: ModuleRow[] = [];

  function visit(module: ModuleNode, parents: string[], indirect = false) {
    const branch = [...parents, module.key];
    const path = JSON.stringify(branch);
    const open = explain || module === root ? !toggled.has(path) : toggled.has(path);
    rows.push({ module, path, level: parents.length, open, indirect });
    if (open) {
      for (const child of module.dependencies) visit(child, branch);
      for (const child of module.indirectDependencies ?? []) visit(child, branch, true);
    }
  }

  const term = query.trim().toLowerCase();
  if (!term) visit(root, []);
  else {
    for (const node of modulesByKey(root).values()) {
      if (
        node !== root &&
        [node.key, node.name, node.version].some((value) => value.toLowerCase().includes(term))
      ) {
        visit(node, []);
      }
    }
  }
  return rows;
}

type Result<T> = T | { error: string } | null;

export interface ModulesState {
  snapshot: ModulesSnapshot | null;
  selected: ModuleNode | null;
  busy: "load" | "repos" | "explain" | null;
  loadError: string | null;
  repos: Result<ModuleRepo[]>;
}

function selection(snapshot: ModulesSnapshot | null, key: string | null) {
  const selected = snapshot && key ? modulesByKey(snapshot.root).get(key) : null;
  return { selected: selected ?? null, repos: null };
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
  explain: (moduleKey: string) => Promise<ModulesSnapshot> | undefined;
  select: (key: string | null) => void;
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

  function explain(moduleKey: string) {
    if (!canRun() || moduleKey === "<root>") return;
    update({ busy: "explain" });
    return transport
      .invoke<ModulesSnapshot>(COMMANDS.explainModule, {
        workspace,
        moduleKey,
        traceparent: traceparent(),
      })
      .finally(() => update({ busy: null }));
  }

  async function loadRepos() {
    const moduleKey = state.selected?.key;
    if (!moduleKey || !canRun()) return;
    update({ busy: "repos", repos: null });
    // Selection is the only change possible while busy. Even A → B → A replaces this state.
    const owner = state;
    let result;
    try {
      result = await transport.invoke<ModuleRepo[]>(COMMANDS.getModuleRepos, {
        workspace,
        moduleKey,
        traceparent: traceparent(),
      });
    } catch (error) {
      result = { error: String(error) };
    }
    update(state === owner ? { busy: null, repos: result } : { busy: null });
  }

  return {
    load,
    explain,
    select,
    loadRepos,
    get state(): ModulesState {
      return state;
    },
    dispose: (): void => {
      disposed = true;
    },
  };
}
