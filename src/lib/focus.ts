import { tick } from "svelte";

/** Use document order so mounted but hidden pages never join the cycle. */
export function nextRegion<T>(
  regions: readonly T[],
  current: T | undefined,
  reverse: boolean,
): T | undefined {
  if (!regions.length) return undefined;
  const index = current === undefined ? -1 : regions.indexOf(current);
  if (index < 0) return reverse ? regions.at(-1) : regions[0];
  return regions[(index + (reverse ? -1 : 1) + regions.length) % regions.length];
}

function entry(region: HTMLElement): HTMLElement {
  const find = (selector: string) => region.querySelector<HTMLElement>(selector);
  switch (region.dataset.focusRegion) {
    case "navigation":
      return find('[aria-current="page"]') ?? region;
    case "toolbar":
      return find("summary, button:enabled") ?? region;
    case "list":
      // Resolve the current selection again after filters, reordering or a remount.
      return (
        find('[data-list-row]:is([aria-current="true"], [aria-pressed="true"])') ??
        find("[data-list-row]") ??
        find('.sidebar-head button:enabled, main button:enabled, input[type="search"]') ??
        region
      );
    default:
      return region;
  }
}

// Holding Enter across a focus change must not submit the next action.
export function preventRepeatedEnter(event: KeyboardEvent): void {
  if (event.key === "Enter" && event.repeat && !event.isComposing) event.preventDefault();
}

export function onFocusKeydown(event: KeyboardEvent): void {
  if (
    event.repeat &&
    event.target instanceof HTMLButtonElement &&
    event.target.closest('[data-focus-region="list"]')
  ) {
    preventRepeatedEnter(event);
  }
  if (
    event.key !== "F6" ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.defaultPrevented ||
    event.isComposing
  )
    return;
  event.preventDefault();
  // Capture before xterm can send the key to a running command.
  event.stopPropagation();
  if (event.repeat || document.querySelector("dialog[open]")) return;
  // A narrow window can hide earlier panes with CSS while retaining their state.
  const regions = Array.from(document.querySelectorAll<HTMLElement>("[data-focus-region]")).filter(
    (region) => region.getClientRects().length > 0,
  );
  const current = regions.find((region) => region.contains(document.activeElement));
  const next = nextRegion(regions, current, event.shiftKey);
  if (next) entry(next).focus();
}

export function focusContent(): void {
  document
    .querySelector<HTMLElement>('[data-focus-region="content"]:not([hidden], [hidden] *)')
    ?.focus();
}

export function focusList(): void {
  const list = document.querySelector<HTMLElement>(
    '[data-focus-region="list"]:not([hidden], [hidden] *)',
  );
  if (list) entry(list).focus();
  else focusContent();
}

export function plainKey(event: KeyboardEvent): boolean {
  return (
    !event.defaultPrevented &&
    !event.isComposing &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey &&
    !document.querySelector("dialog[open], :popover-open")
  );
}

/** Start at the list for Home/End, and at the focused row for a single step. */
export function rowDestination(key: string, rows: TreeWalker, row: Node): Node | null {
  switch (key) {
    case "Home":
      return rows.firstChild();
    case "End":
      return rows.lastChild();
    case "ArrowUp":
      rows.currentNode = row;
      return rows.previousNode() ?? row;
    case "ArrowDown":
      rows.currentNode = row;
      return rows.nextNode() ?? row;
    default:
      return null;
  }
}

export function rowKeydown(event: KeyboardEvent & { currentTarget: HTMLButtonElement }): void {
  if (!plainKey(event)) return;
  const { key, currentTarget: row } = event;
  if (key === "Enter" || key === " ") {
    event.preventDefault();
    if (event.repeat) return;
    row.click();
    if (key === "Enter") void tick().then(focusContent);
    return;
  }
  const list = row.closest('[data-focus-region="list"]');
  if (!list) return;
  // Skip wrappers and carets. Stepping to the next row never enumerates the list.
  const rows = document.createTreeWalker(list, NodeFilter.SHOW_ELEMENT, (node) =>
    node instanceof HTMLElement && node.hasAttribute("data-list-row")
      ? NodeFilter.FILTER_ACCEPT
      : NodeFilter.FILTER_SKIP,
  );
  const next = rowDestination(key, rows, row);
  if (next instanceof HTMLElement) {
    event.preventDefault();
    next.focus();
  }
}

export function isDetailEscape(event: KeyboardEvent): boolean {
  const target = event.target;
  if (event.key !== "Escape" || !(target instanceof HTMLElement) || !plainKey(event)) return false;
  if (
    target.closest("input,textarea,select,[contenteditable],.xterm,dialog,[popover],details[open]")
  )
    return false;
  return Boolean(target.closest('[data-focus-region="content"]'));
}
