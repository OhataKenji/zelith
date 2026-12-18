import { RingBuffer } from "./ring-buffer.ts";
import { isExternalTarget } from "./target.ts";
import type { ExplorerSelection, Target } from "./types.ts";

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
  reconcile(targets: readonly Target[] | null): ExplorerSelection;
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
      // A refresh may leave a gap right after the newly selected item.
      const previous = entries.at(entries.length - 1);
      if (!previous || !sameSelection(previous, selection)) entries.push(selection);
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
    reconcile(targets) {
      const present = presenceCheck(entries, targets);
      let previous: ExplorerSelection = null;
      let keptBefore = 0;
      entries.retain((item, index) => {
        if (!item || !present(item)) {
          if (index === cursor) current = null;
          return false;
        }
        if (sameSelection(previous, item)) {
          // The current entry merges into its surviving predecessor.
          if (index === cursor && current) keptBefore--;
          return false;
        }
        previous = item;
        if (index < cursor) keptBefore++;
        return true;
      });
      cursor = keptBefore;
      return current;
    },
  };
}

function presenceCheck(entries: RingBuffer<ExplorerSelection>, targets: readonly Target[] | null) {
  if (!targets) return () => false;
  // Index only the bounded history. Remove matches in one pass over the snapshot.
  const { missingLabels, missingPaths } = historyKeys(entries);
  for (const target of targets) {
    if (missingLabels.size + missingPaths.size === 0) break;
    if (missingLabels.size) missingLabels.delete(target.label);
    if (missingPaths.size) removePackageAndParents(missingPaths, target.pkg);
  }

  return (item: NonNullable<ExplorerSelection>) =>
    item.kind === "target" ? !missingLabels.has(item.label) : !missingPaths.has(item.path);
}

function historyKeys(entries: RingBuffer<ExplorerSelection>) {
  const missingLabels = new Set<string>();
  const missingPaths = new Set<string>();
  for (let i = 0; i < entries.length; i++) {
    const item = entries.at(i);
    if (item?.kind === "package") missingPaths.add(item.path);
    if (item?.kind === "target" && !isExternalTarget(item.label)) missingLabels.add(item.label);
  }
  return { missingLabels, missingPaths };
}

function removePackageAndParents(paths: Set<string>, pkg: string) {
  paths.delete(pkg);
  for (let slash = pkg.indexOf("/"); slash >= 0; slash = pkg.indexOf("/", slash + 1)) {
    paths.delete(pkg.slice(0, slash));
  }
}
