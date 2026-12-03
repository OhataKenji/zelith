export type AppShortcut = "open-workspace" | "run" | "palette";

export type ShortcutEvent = Pick<
  KeyboardEvent,
  "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "repeat" | "isComposing" | "target"
>;

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/** Detects macOS so app shortcuts bind to Command instead of Unix Control. */
export function isMacPlatform(
  userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent,
): boolean {
  return /macintosh|mac os|macintel/i.test(userAgent);
}

/**
 * Matches only the platform's primary shortcut modifier (Command on macOS,
 * Control on Linux) without Alt or the other modifier, leaving Unix Ctrl+*
 * text-editing bindings untouched on macOS.
 */
export function isPrimaryModifier(
  event: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey">,
  isMac: boolean,
): boolean {
  if (event.altKey) return false;
  return isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

/** Reports whether an event target accepts text editing. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const el = target as {
    tagName?: unknown;
    type?: unknown;
    isContentEditable?: unknown;
  };
  if (el.isContentEditable === true) return true;
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tag === "TEXTAREA") return true;
  if (tag === "INPUT") {
    const type = typeof el.type === "string" ? el.type.toLowerCase() : "text";
    return !NON_TEXT_INPUT_TYPES.has(type);
  }
  return false;
}

const UNSHIFTED_SHORTCUTS = new Map<string, AppShortcut>([
  ["o", "open-workspace"],
  ["k", "palette"],
]);

/**
 * Resolves global window shortcuts while preserving Unix Ctrl+* text editing:
 * macOS uses Command exclusively, and Linux skips Ctrl shortcuts inside
 * editable fields.
 */
export function matchAppShortcut(event: ShortcutEvent, isMac: boolean): AppShortcut | null {
  if (event.isComposing || event.repeat || !isPrimaryModifier(event, isMac)) return null;
  if (!isMac && isEditableTarget(event.target)) return null;
  const key = event.key.toLowerCase();
  if (event.shiftKey) return key === "r" ? "run" : null;
  return UNSHIFTED_SHORTCUTS.get(key) ?? null;
}
