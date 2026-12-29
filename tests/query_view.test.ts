import { test } from "node:test";
import assert from "node:assert/strict";
import { createSvelteHarness } from "./svelte.ts";
import { createHtmlParser } from "./svelte-dom.ts";
import { makeCall, target, validate } from "../src/lib/query.ts";

test("QueryView initial editor and Run availability", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: QueryView } = await load("/src/lib/QueryView.svelte");

  const parseHtml = createHtmlParser(t);

  function output(bazelAvailable: boolean) {
    return parseHtml(
      render(QueryView, {
        props: {
          kind: "query",
          onkindchange: () => {},
          targetIndex: null,
          workspace: "/workspace",
          bazelAvailable,
        },
      }).body,
    );
  }

  await t.test("Code is the selected editor initially", () => {
    const view = output(true);
    const tabs = Array.from(view.querySelectorAll('[aria-label="Query mode"] [role="tab"]'));
    assert.deepEqual(
      tabs.map((tab) => [tab.textContent?.trim(), tab.getAttribute("aria-selected")]),
      [
        ["Code", "true"],
        ["Builder", "false"],
      ],
    );
    assert.ok(view.querySelector('textarea[aria-label="Bazel query expression"]'));
    assert.ok(
      Array.from(view.querySelectorAll("summary")).some(
        (summary) => summary.textContent?.trim() === "Examples",
      ),
    );
  });

  function runButton(view: ReturnType<typeof output>) {
    const run = Array.from(view.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Run",
    );
    assert.ok(run, "Run button should be rendered");
    return run;
  }

  await t.test("missing Bazel disables Run and explains why", () => {
    const run = runButton(output(false));
    assert.equal(run.disabled, true);
    assert.match(run.title, /Bazel is not available/);
  });

  await t.test("available Bazel leaves Run enabled with no reason", () => {
    const run = runButton(output(true));
    assert.equal(run.disabled, false);
    assert.equal(run.title, "Run query");
  });

  await t.test("the query heading labels the editor and the command tabs are available", () => {
    const view = output(true);
    const headings = view.querySelectorAll("h1");
    assert.equal(headings.length, 1);
    assert.equal(headings[0].textContent?.trim(), "Query");
    assert.ok(headings[0].id, "The Query heading should have a referenceable ID");
    const editor = view.querySelector("textarea");
    assert.ok(editor);
    assert.equal(
      editor.closest("section[aria-labelledby]")?.getAttribute("aria-labelledby"),
      headings[0].id,
    );
    const tabs = view.querySelectorAll('[aria-label="Query command"] [role="tab"]');
    assert.deepEqual(
      Array.from(tabs, (tab) => tab.textContent?.trim()),
      ["query", "cquery", "aquery"],
    );
  });
});

test("a nested unsupported cquery function renders disabled with its validation error", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: QueryExpr } = await load("/src/lib/QueryExpr.svelte");
  const node = makeCall("deps", makeCall("buildfiles", target("//pkg:t")));
  const html = render(QueryExpr, {
    props: {
      node,
      queryKind: "cquery",
      errors: validate(node, "cquery"),
      searchIndex: null,
      kindIndex: null,
      attrIndex: null,
    },
  }).body;
  const view = createHtmlParser(t)(html);
  const unsupported = view.querySelector('option[value="buildfiles"]');
  assert.ok(unsupported, "The existing Builder function should remain visible");
  assert.equal(unsupported.hasAttribute("disabled"), true);
  assert.match(view.textContent ?? "", /buildfiles is not available in cquery/);
  assert.equal(view.querySelector('option[value="loadfiles"]'), null);
});
