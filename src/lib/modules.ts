import { COMMANDS } from "./commands.ts";
import type { Transport } from "./query.ts";
import { traceparent } from "./target.ts";
import type {
  ExtensionUsage,
  ModuleExplanation,
  ModuleNode,
  ModuleRepo,
  ModulesSnapshot,
} from "./types.ts";

/** A shared dependency may have just one expanded occurrence in Bazel's JSON. */
function modulesByKey(root: ModuleNode) {
  const nodes = new Map<string, ModuleNode>();
  function index(node: ModuleNode) {
    if (!node.unexpanded || !nodes.has(node.key)) nodes.set(node.key, node);
    node.dependencies.forEach(index);
  }
  index(root);
  return nodes;
}

type Entry = ModuleNode | ExtensionUsage | string;

interface ModuleRow {
  path: string;
  level: number;
  label: string;
  module?: ModuleNode;
  unexpanded?: boolean;
  open?: boolean;
}

/** Only search and selection resolve a module by key. Each branch shows its own JSON. */
export function moduleRows(
  { root }: ModulesSnapshot,
  query: string,
  toggled: ReadonlySet<string>,
): ModuleRow[] {
  const rows: ModuleRow[] = [];

  function visit(node: Entry, parents: string[]) {
    if (typeof node === "string") {
      rows.push({ path: JSON.stringify([...parents, node]), level: parents.length, label: node });
      return;
    }
    const branch = [...parents, node.key];
    const path = JSON.stringify(branch);
    const fields = Object.entries(node).filter(
      (entry): entry is [string, Entry[]] => Array.isArray(entry[1]) && entry[1].length > 0,
    );
    const open = fields.length ? (node === root) !== toggled.has(path) : undefined;
    rows.push({
      path,
      level: parents.length,
      label: node.key,
      open,
      module: "dependencies" in node ? node : undefined,
      unexpanded: node.unexpanded,
    });
    if (!open) return;

    for (const [field, entries] of fields) {
      const group = [...branch, field];
      const path = JSON.stringify(group);
      const open = (node === root && field === "dependencies") !== toggled.has(path);
      rows.push({ path, level: branch.length, label: field, open });
      if (open) entries.forEach((entry) => visit(entry, group));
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
  busy: "load" | "explanation" | "repos" | null;
  loadError: string | null;
  explanation: Result<ModuleExplanation>;
  repos: Result<ModuleRepo[]>;
}

function selection(snapshot: ModulesSnapshot | null, key: string | null) {
  const selected = snapshot && key ? modulesByKey(snapshot.root).get(key) : null;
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
