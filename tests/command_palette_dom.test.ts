import assert from "node:assert/strict";
import { test } from "node:test";
import type { PaletteAction } from "../src/lib/palette.ts";
import { createSvelteDom } from "./svelte-dom.ts";

interface PaletteClient {
  flushSync: () => void;
  mountPalette: (
    onselect: (action: PaletteAction) => void,
    onclose: () => void,
  ) => () => Promise<void>;
}

test("keyboard navigation updates the named option and selects it on a fresh Enter", async (t) => {
  let unmount: (() => Promise<void>) | undefined;
  t.after(() => unmount?.());
  const entry = new URL("./fixtures/command_palette_client.svelte.js", import.meta.url);
  const { window, document, client } = await createSvelteDom<PaletteClient>(t, entry);
  const events: Array<PaletteAction | string> = [];
  unmount = client.mountPalette(
    (action) => events.push(structuredClone(action)),
    () => events.push("close"),
  );

  const input = document.querySelector('[role="combobox"]');
  const dialog = document.querySelector('dialog[aria-label="Command Palette"]');
  assert.ok(input instanceof window.HTMLInputElement);
  assert.ok(dialog instanceof window.HTMLDialogElement);
  assert.equal(dialog.open, true);
  assert.ok(document.activeElement === input, "Opening the palette should focus its search field");

  const activeOption = () => {
    const id = input.getAttribute("aria-activedescendant");
    assert.ok(id, "The search field should name its active option");
    const option = document.getElementById(id);
    assert.equal(option?.getAttribute("aria-selected"), "true");
    return option;
  };

  const options = Array.from(document.querySelectorAll('[role="listbox"] [role="option"]'));
  assert.ok(options.length > 1, "Navigation needs at least two options");
  assert.ok(activeOption() === options[0], "The first displayed option should be selected");
  input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  client.flushSync();
  assert.ok(activeOption() === options[1], "ArrowDown should select the next displayed option");

  input.value = ">Go to Targets";
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
  client.flushSync();
  assert.equal(activeOption()?.textContent?.trim(), "Go to Targets");

  input.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, repeat: true }),
  );
  client.flushSync();
  assert.equal(dialog.open, true);
  assert.deepEqual(events, []);

  input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  client.flushSync();
  assert.equal(dialog.open, false);
  assert.deepEqual(events, ["close", { kind: "page", page: "targets" }]);
});
