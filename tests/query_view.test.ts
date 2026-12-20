import { test } from "node:test";
import assert from "node:assert/strict";
import { createSvelteHarness } from "./svelte.ts";
import { makeCall, target, validate } from "../src/lib/query.ts";

test("QueryView initial editor and Execute availability", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: QueryView } = await load("/src/lib/QueryView.svelte");

  function output(bazelAvailable: boolean): string {
    return render(QueryView, {
      props: {
        kind: "query",
        onkindchange: () => {},
        targetIndex: null,
        workspace: "/workspace",
        bazelAvailable,
      },
    }).body;
  }

  await t.test("Code starts selected before Builder and Examples", () => {
    const html = output(true);
    assert.match(html, /aria-selected="true">Code<.*aria-selected="false">Builder<.*>Examples</s);
    assert.match(html, /<textarea[^>]*aria-label="Bazel query expression"/);
  });

  await t.test("missing Bazel disables Execute and explains why", () => {
    const html = output(false);
    assert.match(html, /class="button button-primary"[^>]*disabled/);
    assert.match(html, /Bazel is not available/);
  });

  await t.test("available Bazel leaves Execute enabled with no reason", () => {
    const html = output(true);
    assert.match(html, /class="button button-primary" title="Execute query"/);
    assert.doesNotMatch(html, /class="button button-primary"[^>]*disabled/);
    assert.doesNotMatch(html, /query-busy/);
    assert.equal(html.match(/<h1[\s>]/g)?.length, 1);
    assert.match(html, /<h1[^>]*id="query-heading"[^>]*>Query<\/h1>/);
    assert.doesNotMatch(html, />Bazel query</);
    assert.match(html, /aria-labelledby="query-heading"/);
    for (const kind of ["query", "cquery", "aquery"]) {
      assert.match(html, new RegExp(`role="tab"[^>]*>${kind}</button>`));
    }
  });
});

test("a graph change keeps a disabled option and validation error on a nested unsupported card", async (t) => {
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
  assert.match(html, /<option value="buildfiles"[^>]*disabled/);
  assert.match(html, /buildfiles is not available in cquery/);
  assert.doesNotMatch(html, /value="loadfiles"/);
});
