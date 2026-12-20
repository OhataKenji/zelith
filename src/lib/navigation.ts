import type { InvocationFilter } from "./invocation.ts";
import type { QueryKind } from "./query.ts";
import type { ExplorerSelection, TargetTab } from "./types.ts";

export interface TargetsDestination {
  readonly workspace: string;
  readonly page: "targets";
  readonly selection: ExplorerSelection | null;
  readonly tab: TargetTab;
  readonly showSource: boolean;
}

export type Breakdown = "result" | "workspace";

export interface HistoryDestination {
  readonly workspace: string;
  readonly page: "history";
  readonly filter: InvocationFilter;
  readonly invocation: { id: string; workspace?: string } | null;
}

export type Destination =
  | TargetsDestination
  | HistoryDestination
  | { workspace: string; page: "workspace" }
  | { workspace: string; page: "modules"; key: string | null }
  | { workspace: string; page: "query"; kind: QueryKind }
  | { workspace: string; page: "analytics"; filter: InvocationFilter; breakdown: Breakdown };

export interface Navigation {
  readonly entries: readonly Destination[];
  readonly cursor: number;
}

export const EMPTY_NAVIGATION: Navigation = { entries: [], cursor: -1 };
const CAPACITY = 101;

export function current(navigation: Navigation): Destination | undefined {
  return navigation.entries[navigation.cursor];
}

export function sameSelection(left: ExplorerSelection, right: ExplorerSelection): boolean {
  return left.kind === "target" && right.kind === "target"
    ? left.label === right.label
    : left.kind === "package" && right.kind === "package" && left.path === right.path;
}

export function push({ entries, cursor }: Navigation, destination: Destination): Navigation {
  const next = entries.slice(cursor === CAPACITY - 1 ? 1 : 0, cursor + 1);
  next.push(destination);
  return { entries: next, cursor: next.length - 1 };
}

export function replace(navigation: Navigation, destination: Destination): Navigation {
  const { entries, cursor } = navigation;
  return cursor < 0 ? navigation : { entries: entries.with(cursor, destination), cursor };
}

export function move(navigation: Navigation, direction: "back" | "forward"): Navigation {
  const cursor = navigation.cursor + (direction === "back" ? -1 : 1);
  return navigation.entries[cursor] ? { ...navigation, cursor } : navigation;
}
