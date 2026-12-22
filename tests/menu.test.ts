import assert from "node:assert/strict";
import { test } from "node:test";
import { navigationItems, type MenuAction } from "../src/lib/menu.ts";
import { pages, pageShortcut } from "../src/lib/pages.ts";

test("the native View menu follows rail order and dispatches each destination once", () => {
  const actions: MenuAction[] = [];
  const items = navigationItems((destination) => actions.push(destination));
  assert.deepEqual(
    items.map((item) => item.accelerator),
    ["1", "2", "3", "4", "5", "6", "7", "P", "Shift+P"].map((key) => "CmdOrCtrl+" + key),
  );
  for (const item of items) item.action?.("test");
  assert.deepEqual(actions, [...pages.map((page) => page.id), "quick-open", "commands"]);
  assert.equal(pageShortcut("targets", true), "⌘2");
  assert.equal(pageShortcut("history", false), "Ctrl+5");
});
