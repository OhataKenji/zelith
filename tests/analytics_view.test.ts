import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";

test("AnalyticsView offers a workspace selector defaulting to all workspaces", async (t) => {
  const cacheDir = await mkdtemp(join(tmpdir(), "zelith-analytics-view-"));
  let server: ViteDevServer | undefined;
  try {
    server = await createServer({
      root: fileURLToPath(new URL("..", import.meta.url)),
      configFile: false,
      cacheDir,
      plugins: [svelte()],
      appType: "custom",
      logLevel: "silent",
      server: { middlewareMode: true, watch: null, ws: false },
      optimizeDeps: { noDiscovery: true, include: [] },
      ssr: { optimizeDeps: { exclude: ["svelte"] } },
    });
    const { default: AnalyticsView } = await server.ssrLoadModule("/src/lib/AnalyticsView.svelte");
    const { render } = await server.ssrLoadModule("svelte/server");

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
  } finally {
    await server?.close();
    await rm(cacheDir, { recursive: true, force: true });
  }
});
