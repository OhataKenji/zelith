import { test } from "node:test";
import assert from "node:assert/strict";
import { load, render } from "../svelte.ts";

test("AnalyticsView offers a workspace selector defaulting to all workspaces", async (t) => {
  const { default: AnalyticsView } = await load("/src/lib/AnalyticsView.svelte");

  function output(): string {
    return render(AnalyticsView, {
      props: { workspace: "/workspace", active: true, invocations: [] },
    }).body.replace(/<!--[\s\S]*?-->/g, "");
  }

  function tag(html: string, pattern: RegExp): string {
    const match = html.match(pattern);
    assert.ok(match, `missing element matching ${pattern}`);
    return match[0];
  }

  await t.test("the selector is labeled and defaults to every workspace", () => {
    const html = output();
    assert.match(html, /<label[^>]*>\s*Workspace\s*<select[^>]*aria-label="Workspace path"/);
    const select = tag(html, /<select[^>]*aria-label="Workspace path"[\s\S]*?<\/select>/);
    const option = tag(select, /<option[^>]*>All workspaces<\/option>/);
    assert.match(option, /value=""/);
    assert.match(option, /selected=""/);
    assert.equal(select.match(/<option/g)?.length, 1);
  });

  await t.test("omits the day-click hint and uses an icon refresh button in the header", () => {
    const html = output();
    assert.doesNotMatch(html, /Click any day to inspect/);
    const header = tag(html, /<header[^>]*class="view-head\b[^"]*"[\s\S]*?<\/header>/);
    const refresh = tag(header, /<button[^>]*aria-label="Refresh analytics"[\s\S]*?<\/button>/);
    assert.match(refresh, /title="Refresh analytics"/);
    assert.match(refresh, /<svg\b/);
    assert.doesNotMatch(refresh, />Refresh</);
  });
});
