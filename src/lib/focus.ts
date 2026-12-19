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

export function moveFocus(event: KeyboardEvent): void {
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
  const regions = Array.from(
    document.querySelectorAll<HTMLElement>("[data-focus-region]:not([hidden])"),
  );
  const current = regions.find((region) => region.contains(document.activeElement));
  const next = nextRegion(regions, current, event.shiftKey);
  if (next) entry(next).focus();
}

export function focusContent(): void {
  document.querySelector<HTMLElement>('[data-focus-region="content"]:not([hidden])')?.focus();
}

export function focusList(): void {
  const list = document.querySelector<HTMLElement>('[data-focus-region="list"]:not([hidden])');
  if (list) entry(list).focus();
  else focusContent();
}

export function rowDestination(key: string, index: number, depths: readonly number[]): number {
  switch (key) {
    case "ArrowUp":
      return Math.max(0, index - 1);
    case "ArrowDown":
      return Math.min(depths.length - 1, index + 1);
    case "Home":
      return 0;
    case "End":
      return depths.length - 1;
    case "ArrowLeft":
      for (let i = index - 1; i >= 0; i--) if (depths[i] < depths[index]) return i;
      return index;
    case "ArrowRight":
      return depths[index + 1] > depths[index] ? index + 1 : index;
    default:
      return index;
  }
}

/** Only row buttons participate. Leave native controls and tab lists alone. */
export function navigateRow(event: KeyboardEvent, openDetail: () => void): void {
  const row = event.target;
  if (!(row instanceof HTMLButtonElement) || !row.hasAttribute("data-list-row")) return;

  const key = event.key;
  if (key === "Enter" || key === " ") {
    event.preventDefault();
    if (event.repeat) return;
    row.click();
    if (key === "Enter") openDetail();
    return;
  }
  if (!["Home", "End", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(key)) return;
  if (handleBranch(event, row)) return;
  event.preventDefault();
  const rows = Array.from(
    row.closest("[data-focus-region]")?.querySelectorAll<HTMLElement>("[data-list-row]") ?? [],
  );
  const index = rowDestination(
    key,
    rows.indexOf(row),
    rows.map((item) => Number(item.dataset.listRow)),
  );
  rows[index]?.focus();
}

export function isDetailEscape(event: KeyboardEvent): boolean {
  const target = event.target;
  if (event.key !== "Escape" || !(target instanceof HTMLElement)) return false;
  if (
    target.closest("input,textarea,select,[contenteditable],.xterm,dialog,[popover],details[open]")
  )
    return false;
  return Boolean(target.closest('[data-focus-region="content"]'));
}

function handleBranch(event: KeyboardEvent, row: HTMLElement): boolean {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return false;
  if (!row.closest(".tree")) return true;
  const caret = row.previousElementSibling;
  if (!(caret instanceof HTMLButtonElement)) return false;
  const expanded = caret.getAttribute("aria-expanded") === "true";
  if (expanded !== (event.key === "ArrowLeft")) return false;
  event.preventDefault();
  caret.click();
  return true;
}
