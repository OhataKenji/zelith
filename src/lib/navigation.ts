import type { Page } from "./pages.ts";
import { DEFAULT_FILTER, type InvocationFilter, type InvocationTab } from "./invocation.ts";
import type { QueryKind } from "./query.ts";
import type { ExplorerSelection, TargetTab, TestKey } from "./types.ts";

export interface TargetsDestination {
  readonly workspace: string;
  readonly page: "targets";
  readonly selection: ExplorerSelection | null;
  readonly tab: TargetTab;
  readonly showBuild: boolean;
}

export type Breakdown = "result" | "workspace";

export interface HistoryDestination {
  readonly workspace: string;
  readonly page: "history";
  readonly filter: InvocationFilter;
  readonly tab: InvocationTab;
  readonly testLog: TestKey | null;
  readonly compareTargetId: string | null;
  readonly invocation: { id: string; workspace?: string } | null;
}

export const DEFAULT_DETAIL = {
  invocation: null,
  tab: "All",
  testLog: null,
  compareTargetId: null,
} as const;

export type Destination =
  | TargetsDestination
  | HistoryDestination
  | { workspace: string; page: "workspace" }
  | { workspace: string; page: "modules"; key: string | null }
  | { workspace: string; page: "query"; kind: QueryKind }
  | { workspace: string; page: "analytics"; filter: InvocationFilter; breakdown: Breakdown };

export interface Navigation {
  readonly page: Page;
  readonly pages: { readonly [D in Destination as D["page"]]: D };
  readonly back: readonly Destination[];
  readonly forward: readonly Destination[];
}

export function createNavigation(workspace: string, page: Page): Navigation {
  return {
    page,
    pages: {
      workspace: { workspace, page: "workspace" },
      targets: {
        workspace,
        page: "targets",
        selection: null,
        tab: "definition",
        showBuild: false,
      },
      history: { workspace, page: "history", filter: DEFAULT_FILTER, ...DEFAULT_DETAIL },
      query: { workspace, page: "query", kind: "query" },
      analytics: { workspace, page: "analytics", filter: DEFAULT_FILTER, breakdown: "result" },
      modules: { workspace, page: "modules", key: null },
    },
    back: [],
    forward: [],
  };
}

export function current({ pages, page }: Navigation): Destination {
  return pages[page];
}

function sameSelection(left: ExplorerSelection, right: ExplorerSelection): boolean {
  return left.kind === "target" && right.kind === "target"
    ? left.label === right.label
    : left.kind === "package" && right.kind === "package" && left.path === right.path;
}

export function selectTarget(nav: Navigation, selection: ExplorerSelection): TargetsDestination {
  const targets = nav.pages.targets;
  if (targets.selection && sameSelection(targets.selection, selection)) return targets;

  function matches(entry: Destination): entry is TargetsDestination {
    return (
      entry.page === "targets" &&
      entry.workspace === targets.workspace &&
      entry.selection !== null &&
      sameSelection(entry.selection, selection)
    );
  }

  const previous = nav.back.findLast(matches) ?? nav.forward.find(matches);
  return { ...targets, selection, tab: previous?.tab ?? "definition", showBuild: false };
}

/** Edits one screen without moving, including when it is hidden. */
export function replace(nav: Navigation, destination: Destination): Navigation {
  return { ...nav, pages: { ...nav.pages, [destination.page]: destination } };
}

function activate(nav: Navigation, destination: Destination): Navigation {
  const { workspace, page } = destination;
  const base = current(nav).workspace === workspace ? nav : createNavigation(workspace, page);
  return { ...replace(base, destination), page };
}

// The active page occupies the 101st slot.
const MAX_BACK = 100;

export function push(nav: Navigation, destination: Destination): Navigation {
  return {
    ...activate(nav, destination),
    back: [...nav.back, current(nav)].slice(-MAX_BACK),
    forward: [],
  };
}

export function move(nav: Navigation, direction: "back" | "forward"): Navigation {
  const back = direction === "back";
  const destination = back ? nav.back.at(-1) : nav.forward[0];
  if (!destination) return nav;
  return {
    ...activate(nav, destination),
    back: back ? nav.back.slice(0, -1) : [...nav.back, current(nav)],
    forward: back ? [current(nav), ...nav.forward] : nav.forward.slice(1),
  };
}
