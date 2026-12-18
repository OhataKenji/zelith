export type AppShortcut = "open-workspace" | "run" | "palette" | "toggle-sidebar";

export type ShortcutEvent = Pick<
  KeyboardEvent,
  "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "repeat" | "isComposing" | "target"
>;

/** Detects macOS so app shortcuts bind to Command instead of Unix Control. */
export function isMacPlatform(
  userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent,
): boolean {
  return /macintosh|mac os|macintel/i.test(userAgent);
}

/** Matches the platform primary modifier (Command on macOS, Control on Linux) alone. */
export function isPrimaryModifier(
  event: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey">,
  isMac: boolean,
): boolean {
  return (
    !event.altKey && (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
  );
}

function isEditable(target: EventTarget | null): boolean {
  const el = target as { tagName?: string; type?: string; isContentEditable?: boolean } | null;
  if (!el) return false;
  if (el.isContentEditable || el.tagName === "TEXTAREA") return true;
  return (
    el.tagName === "INPUT" && el.type !== "checkbox" && el.type !== "radio" && el.type !== "button"
  );
}

const UNSHIFTED = new Map<string, AppShortcut>([
  ["o", "open-workspace"],
  ["k", "palette"],
  ["b", "toggle-sidebar"],
]);

/** Matches global shortcuts without hijacking Unix Ctrl+* text editing. */
export function matchAppShortcut(event: ShortcutEvent, isMac: boolean): AppShortcut | null {
  if (event.isComposing || event.repeat || !isPrimaryModifier(event, isMac)) return null;
  if (!isMac && isEditable(event.target)) return null;
  const key = event.key.toLowerCase();
  if (event.shiftKey) return key === "r" ? "run" : null;
  return UNSHIFTED.get(key) ?? null;
}
