import { RingBuffer } from "./ring-buffer.ts";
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
  const entries = new RingBuffer<ExplorerSelection>(EXPLORER_CAPACITY);
  // With no selection, cursor is the gap before the next forward entry.
  let cursor = 0;
  let current: ExplorerSelection = null;

  function next() {
    return current ? cursor + 1 : cursor;
  }

  return {
    get canGoBack() {
      return cursor > 0;
    },
    get canGoForward() {
      return next() < entries.length;
    },
    visit(selection) {
      if (sameSelection(current, selection)) return;
      entries.truncate(next());
      entries.push(selection);
      cursor = entries.length - 1;
      current = selection;
      // An empty selection counts toward capacity but is never a destination.
      if (!selection) entries.truncate(cursor);
    },
    move(direction) {
      const position = direction === "back" ? cursor - 1 : next();
      const destination = entries.at(position);
      if (!destination) return null;
      cursor = position;
      current = destination;
      return current;
    },
    retain(present) {
      let keptBefore = 0;
      entries.retain((item, index) => {
        const keep = item !== null && present(item);
        if (index < cursor && keep) keptBefore++;
        if (index === cursor && !keep) current = null;
        return keep;
      });
      cursor = keptBefore;
      return current;
    },
  };
}
