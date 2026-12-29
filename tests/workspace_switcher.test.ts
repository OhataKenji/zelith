import { test } from "node:test";
import assert from "node:assert/strict";
import { createSvelteHarness } from "./svelte.ts";
import { createHtmlParser } from "./svelte-dom.ts";

test("WorkspaceSwitcher renders a single trigger and split actions", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: WorkspaceSwitcher } = await load("/src/lib/WorkspaceSwitcher.svelte");
  const parseHtml = createHtmlParser(t);

  function output(props: Record<string, unknown>) {
    return parseHtml(
      render(WorkspaceSwitcher, {
        props: {
          workspace: "/work/cool-mono",
          opening: false,
          onswitch: () => {},
          onopennew: () => {},
          ...props,
        },
      }).body,
    );
  }

  function openButton(view: ReturnType<typeof output>) {
    const button = Array.from(view.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Open workspace…",
    );
    assert.ok(button, "Missing Open workspace button");
    return button;
  }

  function returnButton(view: ReturnType<typeof output>) {
    const button = Array.from(view.querySelectorAll("button")).find(
      (button) => button.getAttribute("aria-label") === "Return to workspace",
    );
    assert.ok(button, "Missing Return to workspace button");
    return button;
  }

  await t.test("one summary trigger shows the basename and full path title", () => {
    const view = output({});
    const triggers = view.querySelectorAll("summary");
    assert.equal(triggers.length, 1);
    const trigger = triggers[0];
    assert.equal(trigger.getAttribute("aria-label"), "Switch workspace");
    assert.equal(trigger.getAttribute("title"), "/work/cool-mono");
    assert.equal(trigger.textContent?.trim(), "cool-mono");
    assert.ok(trigger.querySelector('svg[aria-hidden="true"]'));
    assert.ok(openButton(view).closest("details"));
  });

  await t.test("the menu container opts out of sequential focus", () => {
    const view = output({});
    const menu = openButton(view).closest("[tabindex]");
    assert.ok(menu, "The menu should supply a focusable ancestor for its buttons");
    assert.equal(menu.getAttribute("tabindex"), "-1");
  });

  await t.test("missing workspace falls back to the Zelith label", () => {
    const view = output({ workspace: null });
    assert.equal(
      view.querySelector('summary[aria-label="Switch workspace"]')?.textContent?.trim(),
      "Zelith",
    );
  });

  await t.test("opening disables the Open workspace footer", () => {
    assert.equal(openButton(output({ opening: true })).disabled, true);
    assert.equal(openButton(output({})).disabled, false);
  });

  await t.test("return mode is a single accessible button without a dropdown", () => {
    const view = output({ onreturn: () => {} });
    assert.equal(view.querySelector("details, summary"), null);
    assert.equal(view.querySelectorAll("button").length, 1);
    const button = returnButton(view);
    assert.equal(button.title, "Return to workspace");
    assert.equal(button.disabled, false);
    assert.equal(button.textContent?.trim(), "cool-mono");
  });

  await t.test("return mode disables the button while opening", () => {
    assert.equal(returnButton(output({ onreturn: () => {}, opening: true })).disabled, true);
  });
});
