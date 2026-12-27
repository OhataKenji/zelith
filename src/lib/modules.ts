import { COMMANDS } from "./commands.ts";
import type { Transport } from "./query.ts";
import { traceparent } from "./target.ts";
import type { ModuleExplanation, ModuleNode, ModuleRepo, ModulesSnapshot } from "./types.ts";

export type ModuleDepth = "all" | "direct" | "transitive";

export function findModule(
  snapshot: ModulesSnapshot | null,
  key: string | null,
): ModuleNode | undefined {
  return snapshot?.root.key === key
    ? snapshot.root
    : snapshot?.modules.find((node) => node.key === key);
}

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
  key: string;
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
    rows.push({ key, node, path, level: ancestors.length, cycle, open });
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
  selectedKey: string | null;
  busy: "load" | "explain" | "repos" | null;
  loadError: string | null;
  explanation: Result<ModuleExplanation>;
  repos: Result<ModuleRepo[]>;
}

export function emptyModulesState(): ModulesState {
  return {
    snapshot: null,
    selectedKey: null,
    busy: null,
    loadError: null,
    explanation: null,
    repos: null,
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
      const selectedKey = findModule(snapshot, desiredKey())?.key ?? null;
      update({ busy: null, snapshot, selectedKey, explanation: null, repos: null });
    } catch (error) {
      update({ busy: null, loadError: String(error) });
    }
  }

  function select(key: string | null) {
    if (key !== state.selectedKey) update({ selectedKey: key, explanation: null, repos: null });
  }

  async function readDetail(kind: "explain" | "repos") {
    const moduleKey = state.selectedKey;
    if (!moduleKey || !canRun()) return;
    if (kind === "explain" && moduleKey === state.snapshot?.root.key) return;
    const field = kind === "explain" ? "explanation" : "repos";
    update({ busy: kind, [field]: null });
    // Selection is the only change possible while busy. Even A → B → A replaces this state.
    const owner = state;
    const args = { workspace, moduleKey };
    let result;
    try {
      result =
        kind === "explain"
          ? await transport.invoke<ModuleExplanation>(COMMANDS.explainModule, args)
          : await transport.invoke<ModuleRepo[]>(COMMANDS.getModuleRepos, {
              ...args,
              traceparent: traceparent(),
            });
    } catch (error) {
      result = { error: String(error) };
    }
    update(state === owner ? { busy: null, [field]: result } : { busy: null });
  }

  return {
    load,
    select,
    explain: () => readDetail("explain"),
    loadRepos: () => readDetail("repos"),
    get state(): ModulesState {
      return state;
    },
    dispose: (): void => {
      disposed = true;
    },
  };
}
