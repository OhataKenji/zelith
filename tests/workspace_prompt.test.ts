import { test } from "node:test";
import assert from "node:assert/strict";
import type { TargetScope } from "../src/lib/types.ts";
import { createSvelteHarness } from "./svelte.ts";
import { createHtmlParser } from "./svelte-dom.ts";

const SCOPE: TargetScope = { include: ["//..."] };

test("WorkspacePrompt presents the workspace form and availability states", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: WorkspacePrompt } = await load("/src/lib/WorkspacePrompt.svelte");
  const { default: CopyButton } = await load("/src/lib/CopyButton.svelte");
  const parseHtml = createHtmlParser(t);

  function output(
    initial: string,
    include = SCOPE.include,
    bazelAvailable = true,
    opening = false,
  ) {
    return parseHtml(
      render(WorkspacePrompt, {
        props: {
          initial,
          initialScope: { include },
          bazelAvailable,
          besEndpoint: null,
          onopen: async () => true,
          onclose: () => {},
          opening,
        },
      }).body,
    );
  }

  function workspaceField(view: ReturnType<typeof output>) {
    const input = Array.from(view.querySelectorAll("label"))
      .find((label) => label.textContent?.trim() === "Workspace")
      ?.querySelector("input");
    assert.ok(input, "Workspace path input should be rendered");
    return input;
  }

  function buttonNamed(view: ReturnType<typeof output>, text: string) {
    const button = Array.from(view.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === text,
    );
    assert.ok(button, `Missing button "${text}"`);
    return button;
  }

  function targetPatterns(view: ReturnType<typeof output>) {
    const field = Array.from(view.querySelectorAll("label"))
      .find((label) => label.textContent?.trim().startsWith("Target patterns"))
      ?.querySelector("textarea");
    assert.ok(field, "Target patterns should label a textarea");
    return field;
  }

  function scopeDescriptions(view: ReturnType<typeof output>) {
    const ids = targetPatterns(view).getAttribute("aria-describedby")?.split(/\s+/) ?? [];
    const content = new Map(
      Array.from(view.querySelectorAll("[id]"), (node) => [node.id, node.textContent]),
    );
    return ids.map((id) => {
      const text = content.get(id)?.trim();
      assert.ok(text, `Missing description "${id}"`);
      return text;
    });
  }

  await t.test("an empty form leaves its path and picker enabled and Open disabled", () => {
    const view = output("");
    const input = workspaceField(view);
    assert.equal(input.disabled || input.readOnly, false);
    const choose = buttonNamed(view, "Choose folder…");
    assert.equal(choose.type, "button");
    assert.equal(choose.disabled, false);
    const submit = buttonNamed(view, "Open workspace");
    assert.equal(submit.type, "submit");
    assert.equal(submit.disabled, true);
    assert.match(
      view.textContent ?? "",
      /Choose a Bazel workspace to explore its targets and invocation history/,
    );
    assert.match(view.textContent ?? "", /Do not open an untrusted workspace/);
    assert.equal(view.querySelector("h1")?.textContent?.trim(), "Open a workspace");
    assert.equal(targetPatterns(view).value, "//...");
  });

  await t.test("an initial workspace fills the path input and enables open", () => {
    const view = output("/workspace");
    const input = workspaceField(view);
    assert.equal(input.value, "/workspace");
    assert.equal(input.disabled || input.readOnly, false);
    assert.equal(buttonNamed(view, "Open workspace").disabled, false);
    assert.doesNotMatch(view.textContent ?? "", /restart Zelith/);
  });

  await t.test("a whitespace-only path disables open but stays editable", () => {
    const view = output("   ");
    const input = workspaceField(view);
    assert.equal(input.value, "   ");
    assert.equal(input.disabled || input.readOnly, false);
    assert.equal(buttonNamed(view, "Open workspace").disabled, true);
  });

  await t.test("an external workspace open locks every form action", () => {
    const view = output("/workspace", SCOPE.include, true, true);
    assert.equal(workspaceField(view).disabled, true);
    assert.equal(buttonNamed(view, "Choose folder…").disabled, true);
    assert.equal(buttonNamed(view, "Open workspace").disabled, true);
    assert.equal(targetPatterns(view).disabled, true);
    assert.equal(buttonNamed(view, "Cancel").disabled, true);
  });

  await t.test("session BES flag has a non-submitting copy button", () => {
    const view = parseHtml(
      render(WorkspacePrompt, {
        props: {
          initial: "",
          initialScope: SCOPE,
          bazelAvailable: true,
          besEndpoint: "grpc://127.0.0.1:12345",
          onopen: async () => true,
        },
      }).body,
    );
    assert.ok(
      Array.from(view.querySelectorAll("code")).some(
        (code) => code.textContent === "--bes_backend=grpc://127.0.0.1:12345",
      ),
    );
    const button = Array.from(view.querySelectorAll("button")).find(
      (button) => button.getAttribute("aria-label") === "Copy session option",
    );
    assert.ok(button);
    assert.equal(button.type, "button");
    assert.equal(button.title, "Copy session option");
    assert.equal(button.disabled, false);
    assert.equal(button.textContent?.trim(), "");
    assert.ok(button.querySelector("svg"), "The icon-only copy button needs an icon");
  });

  await t.test("copy button can be disabled", () => {
    const view = parseHtml(
      render(CopyButton, {
        props: { text: "build //...", label: "Copy settings", disabled: true },
      }).body,
    );
    const button = view.querySelector("button");
    assert.ok(button);
    assert.equal(button.disabled, true);
  });

  await t.test("the default workspace-wide scope shows an advisory warning", () => {
    const view = output("/workspace");
    const descriptions = scopeDescriptions(view).join(" ");
    assert.match(descriptions, /One Bazel target pattern per line/);
    assert.match(descriptions, /may be slow in large workspaces/);
    assert.match(descriptions, /Consider using a narrower scope/);
    assert.equal(buttonNamed(view, "Open workspace").disabled, false);
  });

  for (const include of [[" \t//... \t"], ["//app/...", "", " //... ", "//tools:all"]]) {
    await t.test(`workspace-wide patterns warn after trimming: ${JSON.stringify(include)}`, () => {
      const view = output("/workspace", include);
      const descriptions = scopeDescriptions(view).join(" ");
      assert.match(descriptions, /One Bazel target pattern per line/);
      assert.match(descriptions, /may be slow in large workspaces/);
      assert.equal(buttonNamed(view, "Open workspace").disabled, false);
    });
  }

  for (const include of [["//app/..."], ["//app:all"], ["", " \t", ""]]) {
    await t.test(`narrow or blank patterns do not warn: ${JSON.stringify(include)}`, () => {
      const view = output("/workspace", include);
      assert.doesNotMatch(view.textContent ?? "", /may be slow in large workspaces/);
      assert.match(scopeDescriptions(view).join(" "), /One Bazel target pattern per line/);
    });
  }

  await t.test("missing Bazel disables Open while leaving the path and picker enabled", () => {
    const view = output("/workspace", SCOPE.include, false);
    assert.match(view.textContent ?? "", /Bazel or Bazelisk was not found on your PATH/);
    const input = workspaceField(view);
    assert.equal(input.disabled || input.readOnly, false);
    assert.equal(input.value, "/workspace");
    assert.equal(buttonNamed(view, "Choose folder…").disabled, false);
    assert.equal(buttonNamed(view, "Open workspace").disabled, true);
  });
});
