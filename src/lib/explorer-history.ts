import { RingBuffer } from "./ring-buffer.ts";
import { isExternalTarget } from "./target.ts";
import type { ExplorerSelection, Target } from "./types.ts";

const EXPLORER_CAPACITY = 101; // Current selection plus 100 history entries.

function sameSelection(left: ExplorerSelection | undefined, right: ExplorerSelection): boolean {
  return left?.kind === "target" && right.kind === "target"
    ? left.label === right.label
    : left?.kind === "package" && right.kind === "package" && left.path === right.path;
}

export interface ExplorerHistory {
  readonly current: ExplorerSelection | null;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  visit(selection: ExplorerSelection): boolean;
  move(direction: "back" | "forward"): ExplorerSelection | null;
  reconcile(targets: readonly Target[] | null): void;
}

export function createExplorerHistory(): ExplorerHistory {
  const entries = new RingBuffer<ExplorerSelection>(EXPLORER_CAPACITY);
  // The cursor separates visited entries from forward history. A refresh can
  // remove the selection while leaving destinations on both sides.
  let cursor = 0;
  let selected = false;

  function backIndex() {
    return selected ? cursor - 2 : cursor - 1;
  }

  return {
    get current() {
      return selected ? (entries.at(cursor - 1) ?? null) : null;
    },
    get canGoBack() {
      return backIndex() >= 0;
    },
    get canGoForward() {
      return cursor < entries.length;
    },
    visit(selection) {
      const repeat = sameSelection(entries.at(cursor - 1), selection);
      const changed = !selected || !repeat;
      if (changed) entries.truncate(cursor);
      // Replace a repeat pick so the tree observes it without a duplicate.
      entries.write(repeat ? cursor - 1 : cursor, selection);
      if (changed) cursor = entries.length;
      selected = true;
      return changed;
    },
    move(direction) {
      const position = direction === "back" ? backIndex() : cursor;
      const destination = entries.at(position);
      if (!destination) return null;
      cursor = position + 1;
      selected = true;
      return destination;
    },
    reconcile(targets) {
      const present = presenceCheck(entries, targets);
      const current = entries.at(cursor - 1);
      selected = selected && !!current && present(current);
      let kept = 0;
      let visited = 0;
      for (let i = 0; i < entries.length; i++) {
        const item = entries.at(i);
        if (!item || !present(item) || sameSelection(entries.at(kept - 1), item)) continue;
        entries.write(kept++, item);
        if (i < cursor) visited = kept;
      }
      entries.truncate(kept);
      cursor = visited;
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

  return (item: ExplorerSelection) =>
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
