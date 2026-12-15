import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isMacPlatform,
  isPrimaryModifier,
  matchAppShortcut,
  type ShortcutEvent,
} from "../src/lib/shortcuts.ts";

function event(over: Partial<ShortcutEvent> = {}): ShortcutEvent {
  return {
    key: "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    target: null,
    ...over,
  };
}

function element(tagName: string, extra: Record<string, unknown> = {}): EventTarget {
  return { tagName, ...extra } as unknown as EventTarget;
}

test("isMacPlatform distinguishes macOS from Linux user agents", () => {
  assert.equal(
    isMacPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15"),
    true,
  );
  assert.equal(isMacPlatform("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15"), false);
  assert.equal(isMacPlatform(""), false);
});

test("isPrimaryModifier accepts only Command on macOS and Control on Linux", () => {
  assert.equal(isPrimaryModifier(event({ metaKey: true }), true), true);
  assert.equal(isPrimaryModifier(event({ ctrlKey: true }), true), false);
  assert.equal(isPrimaryModifier(event({ metaKey: true, ctrlKey: true }), true), false);
  assert.equal(isPrimaryModifier(event({ metaKey: true, altKey: true }), true), false);

  assert.equal(isPrimaryModifier(event({ ctrlKey: true }), false), true);
  assert.equal(isPrimaryModifier(event({ metaKey: true }), false), false);
  assert.equal(isPrimaryModifier(event({ ctrlKey: true, metaKey: true }), false), false);
  assert.equal(isPrimaryModifier(event({ ctrlKey: true, altKey: true }), false), false);
});

test("macOS never intercepts Ctrl+* shortcuts, preserving Unix text editing", () => {
  const input = element("INPUT", { type: "text" });
  const textarea = element("TEXTAREA");

  for (const target of [null, input, textarea]) {
    assert.equal(matchAppShortcut(event({ key: "k", ctrlKey: true, target }), true), null);
    assert.equal(matchAppShortcut(event({ key: "o", ctrlKey: true, target }), true), null);
    assert.equal(
      matchAppShortcut(event({ key: "R", ctrlKey: true, shiftKey: true, target }), true),
      null,
    );
  }
});

test("macOS Command shortcuts work both outside and inside inputs", () => {
  const input = element("INPUT", { type: "text" });

  for (const target of [null, input]) {
    assert.equal(matchAppShortcut(event({ key: "k", metaKey: true, target }), true), "palette");
    assert.equal(
      matchAppShortcut(event({ key: "o", metaKey: true, target }), true),
      "open-workspace",
    );
    assert.equal(
      matchAppShortcut(event({ key: "R", metaKey: true, shiftKey: true, target }), true),
      "run",
    );
  }
});

test("Linux skips Ctrl shortcuts inside editable targets and matches them elsewhere", () => {
  const editable = [
    element("INPUT"),
    element("INPUT", { type: "text" }),
    element("INPUT", { type: "date" }),
    element("TEXTAREA"),
    element("DIV", { isContentEditable: true }),
  ];
  const nonEditable = [
    null,
    element("BUTTON"),
    element("INPUT", { type: "checkbox" }),
    element("INPUT", { type: "radio" }),
  ];

  for (const target of editable) {
    assert.equal(matchAppShortcut(event({ key: "k", ctrlKey: true, target }), false), null);
    assert.equal(matchAppShortcut(event({ key: "o", ctrlKey: true, target }), false), null);
    assert.equal(
      matchAppShortcut(event({ key: "r", ctrlKey: true, shiftKey: true, target }), false),
      null,
    );
  }

  for (const target of nonEditable) {
    assert.equal(matchAppShortcut(event({ key: "k", ctrlKey: true, target }), false), "palette");
    assert.equal(
      matchAppShortcut(event({ key: "o", ctrlKey: true, target }), false),
      "open-workspace",
    );
    assert.equal(
      matchAppShortcut(event({ key: "r", ctrlKey: true, shiftKey: true, target }), false),
      "run",
    );
  }

  assert.equal(matchAppShortcut(event({ key: "k", metaKey: true }), false), null);
});

test("sidebar toggle uses the platform shortcut and preserves terminal input", () => {
  assert.equal(matchAppShortcut(event({ key: "b", metaKey: true }), true), "toggle-sidebar");
  assert.equal(matchAppShortcut(event({ key: "b", ctrlKey: true }), false), "toggle-sidebar");
  const target = element("TEXTAREA");
  assert.equal(matchAppShortcut(event({ key: "b", ctrlKey: true, target }), false), null);
});

test("matchAppShortcut rejects mismatched modifiers, repeats, and IME composition", () => {
  assert.equal(matchAppShortcut(event({ key: "k", metaKey: true, shiftKey: true }), true), null);
  assert.equal(matchAppShortcut(event({ key: "o", metaKey: true, shiftKey: true }), true), null);
  assert.equal(matchAppShortcut(event({ key: "r", metaKey: true }), true), null);
  assert.equal(matchAppShortcut(event({ key: "k", metaKey: true, altKey: true }), true), null);
  assert.equal(matchAppShortcut(event({ key: "k", metaKey: true, repeat: true }), true), null);
  assert.equal(matchAppShortcut(event({ key: "k", metaKey: true, isComposing: true }), true), null);
});
