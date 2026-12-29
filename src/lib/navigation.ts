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
  /** Keep the options that produced this visit's configuration checksum. */
  readonly flags: string;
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
  | { workspace: string; page: "settings" }
  | { workspace: string; page: "modules"; key: string | null }
  | { workspace: string; page: "query"; kind: QueryKind }
  | { workspace: string; page: "analytics"; filter: InvocationFilter; breakdown: Breakdown };

export type CliDestination = Extract<Destination, { page: "history" | "analytics" }>;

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
      settings: { workspace, page: "settings" },
      targets: {
        workspace,
        page: "targets",
        selection: null,
        tab: "definition",
        showBuild: false,
        flags: "",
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

export function sameSelection(left: ExplorerSelection, right: ExplorerSelection): boolean {
  return left.kind === "target" && right.kind === "target"
    ? left.label === right.label &&
        left.context?.root === right.context?.root &&
        left.context?.checksum === right.context?.checksum
    : left.kind === "package" && right.kind === "package" && left.path === right.path;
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

/** Sibling navigation preserves the tab, never another invocation's test or comparison. */
export function openHistoryDetail(
  nav: Navigation,
  filter: InvocationFilter,
  invocation: NonNullable<HistoryDestination["invocation"]>,
  preserveTab: boolean,
): Navigation {
  const history = nav.pages.history;
  const current = nav.page === "history" ? history.invocation : null;
  const same = current?.id === invocation.id && current.workspace === invocation.workspace;
  if (same && preserveTab) return replace(nav, { ...history, filter });
  const tab = current && preserveTab ? history.tab : "All";
  const destination = { ...history, ...DEFAULT_DETAIL, filter, invocation, tab };
  return same ? replace(nav, destination) : push(nav, destination);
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
