import type { ExplorerSelection } from "./types.ts";

const EXPLORER_CAPACITY = 101; // Current selection plus 100 history entries.

export function sameSelection(left: ExplorerSelection, right: ExplorerSelection): boolean {
  if (left?.kind !== right?.kind) return false;
  if (left?.kind === "target" && right?.kind === "target") return left.label === right.label;
  if (left?.kind === "package" && right?.kind === "package") return left.path === right.path;
  return left === null && right === null;
}

export interface ExplorerHistory {
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  visit(selection: ExplorerSelection): void;
  move(direction: "back" | "forward"): ExplorerSelection;
  retain(present: (item: NonNullable<ExplorerSelection>) => boolean): ExplorerSelection;
}

export function createExplorerHistory(): ExplorerHistory {
  const entries: ExplorerSelection[] = Array.from({ length: EXPLORER_CAPACITY }, () => null);
  // Logical positions in [start, end). Only array access wraps.
  // With no selection, cursor is the gap before the next forward entry.
  let start = 0;
  let cursor = 0;
  let end = 0;
  let current: ExplorerSelection = null;

  function next() {
    return current ? cursor + 1 : cursor;
  }

  return {
    get canGoBack() {
      return cursor > start;
    },
    get canGoForward() {
      return next() < end;
    },
    visit(selection) {
      if (sameSelection(current, selection)) return;
      cursor = next();
      current = selection;
      if (selection) entries[cursor % EXPLORER_CAPACITY] = selection;
      end = next();
      start = Math.max(start, cursor - EXPLORER_CAPACITY + 1);
    },
    move(direction) {
      const position = direction === "back" ? cursor - 1 : next();
      if (position < start || position >= end) return null;
      cursor = position;
      current = entries[cursor % EXPLORER_CAPACITY];
      return current;
    },
    retain(present) {
      // Compact in logical order so writes never overtake unread entries.
      let write = start;
      let keptBefore = 0;
      for (let read = start; read < end; read++) {
        const item = entries[read % EXPLORER_CAPACITY];
        if (!item || !present(item)) continue;
        if (read < cursor) keptBefore++;
        entries[write++ % EXPLORER_CAPACITY] = item;
      }
      cursor = start + keptBefore;
      end = write;
      if (current && !present(current)) current = null;
      return current;
    },
  };
}
