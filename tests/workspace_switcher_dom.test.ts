import assert from "node:assert/strict";
import { test } from "node:test";
import type { mockIPC } from "@tauri-apps/api/mocks";
import { createSvelteDom } from "./svelte-dom.ts";

interface SwitcherClient {
  flushSync: () => void;
  mockIPC: typeof mockIPC;
  mountSwitcher: (props: {
    workspace: string;
    opening: boolean;
    onswitch: (workspace: string) => void;
    onopennew: () => void;
  }) => () => Promise<void>;
}

test("WorkspaceSwitcher returns focus on Escape and delivers a workspace choice", async (t) => {
  let unmount: (() => Promise<void>) | undefined;
  t.after(() => unmount?.());
  const entry = new URL("./fixtures/workspace_switcher_client.js", import.meta.url);
  const { window, document, client } = await createSvelteDom<SwitcherClient>(t, entry);
  const current = "/workspace/current";
  const next = "/workspace/next";
  const onswitch = t.mock.fn((_workspace: string) => {});
  const onopennew = t.mock.fn();
  client.mockIPC((command) => {
    assert.equal(command, "list_workspaces");
    return [current, next];
  });
  unmount = client.mountSwitcher({ workspace: current, opening: false, onswitch, onopennew });

  const summary = document.querySelector('summary[aria-label="Switch workspace"]');
  const details = summary?.closest("details");
  assert.ok(summary instanceof window.HTMLElement);
  assert.ok(details instanceof window.HTMLDetailsElement);

  const button = (name: string) => {
    const item = Array.from(details.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === name,
    );
    assert.ok(item, `Missing workspace item "${name}"`);
    return item;
  };

  summary.click();
  await window.happyDOM.waitUntilComplete();
  assert.equal(details.open, true);
  assert.equal(button(current).disabled, true);
  const entryButton = button(next);
  entryButton.focus();
  assert.ok(document.activeElement === entryButton, "Focus the workspace entry before Escape");
  assert.equal(details.open, true);
  entryButton.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  client.flushSync();
  assert.equal(details.open, false);
  assert.ok(document.activeElement === summary, "Escape should return focus to the trigger");
  assert.equal(onswitch.mock.callCount(), 0);

  summary.click();
  await window.happyDOM.waitUntilComplete();
  const choice = button(next);
  const menu = choice.closest('[tabindex="-1"]');
  assert.ok(menu instanceof window.HTMLElement);
  menu.focus();
  assert.ok(document.activeElement === menu, "Focus the menu before selecting a workspace");
  assert.equal(details.open, true);
  choice.click();
  client.flushSync();
  assert.equal(details.open, false);
  assert.deepEqual(
    onswitch.mock.calls.map(({ arguments: [workspace] }) => workspace),
    [next],
  );
  assert.equal(onopennew.mock.callCount(), 0);
});
