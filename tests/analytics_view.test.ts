import { DEFAULT_FILTER } from "../src/lib/invocation.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { sveltePhosphorOptimize } from "phosphor-svelte/vite";

test("Analytics and Invocations offer shared workspace filters", async (t) => {
  const cacheDir = await mkdtemp(join(tmpdir(), "zelith-analytics-view-"));
  let server: ViteDevServer | undefined;
  try {
    server = await createServer({
      root: fileURLToPath(new URL("..", import.meta.url)),
      configFile: false,
      cacheDir,
      plugins: [svelte(), sveltePhosphorOptimize()],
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
        props: {
          value: DEFAULT_FILTER,
          breakdown: "result",
          onbreakdownchange: () => {},
          onchange: () => {},
          workspace: "/workspace",
          hasRepository: true,
          active: true,
          invocations: [],
        },
      }).body.replace(/<!--[\s\S]*?-->/g, "");
    }

    function tag(html: string, pattern: RegExp): string {
      const match = html.match(pattern);
      assert.ok(match, `missing element matching ${pattern}`);
      return match[0];
    }

    await t.test("the selector defaults to Current repository and offers All workspaces", () => {
      const html = output();
      assert.match(html, /<label[^>]*>\s*Workspace\s*<select[^>]*aria-label="Workspace path"/);
      const select = tag(html, /<select[^>]*aria-label="Workspace path"[\s\S]*?<\/select>/);
      assert.match(select, /<option[^>]*selected=""[^>]*>Current repository<\/option>/);
      assert.match(select, /<option[^>]*>All workspaces<\/option>/);
    });

    await t.test("without an origin the default is the current path, shown once", async () => {
      const { default: Filters } = await server!.ssrLoadModule("/src/lib/InvocationFilters.svelte");
      const html = render(Filters, {
        props: {
          workspace: "/local",
          hasRepository: false,
          workspaces: [
            { id: "1", path: "/local", rootRelpath: null },
            { id: "2", path: "/other", rootRelpath: "." },
          ],
          value: DEFAULT_FILTER,
          onchange: () => {},
        },
      }).body.replace(/<!--[\s\S]*?-->/g, "");
      const select = tag(html, /<select[^>]*aria-label="Workspace path"[\s\S]*?<\/select>/);
      assert.doesNotMatch(select, /Current repository/);
      assert.match(select, /selected=""[^>]*>\/local<\/option>/);
      assert.match(select, />\/other<\/option>/);
      assert.match(select, />All workspaces<\/option>/);
      assert.equal(select.match(/<option/g)?.length, 3);
    });

    await t.test("the Invocations popover retains All workspaces during loading", async () => {
      const { default: Filters } = await server!.ssrLoadModule("/src/lib/InvocationFilters.svelte");
      const html = render(Filters, {
        props: {
          compact: true,
          workspace: "/local",
          hasRepository: true,
          value: { ...DEFAULT_FILTER, workspace: "all" },
          onchange: () => {},
        },
      }).body.replace(/<!--[\s\S]*?-->/g, "");
      assert.match(html, /Filters\s*\(1\)/);
      assert.match(html, /<option[^>]*selected=""[^>]*>All workspaces<\/option>/);
    });

    await t.test("Git-relative path and Workspace keep all choices independently", async () => {
      const { default: Filters } = await server!.ssrLoadModule("/src/lib/InvocationFilters.svelte");
      const workspace = { id: "3", path: "/main", rootRelpath: "." };
      const html = render(Filters, {
        props: {
          workspace: "/main/app",
          hasRepository: true,
          value: { ...DEFAULT_FILTER, rootRelpath: "app", workspace },
          workspaces: [
            { id: "1", path: "/main/app", rootRelpath: "app" },
            { id: "2", path: "/other/app", rootRelpath: "app" },
            workspace,
            { id: "4", path: "/unknown", rootRelpath: null },
            { id: "5", path: "/main/tools", rootRelpath: "tools" },
          ],
          onchange: () => {},
        },
      }).body.replace(/<!--[\s\S]*?-->/g, "");
      const roots = tag(html, /Git-relative path\s*<select[\s\S]*?<\/select>/);
      assert.equal(roots.match(/<option/g)?.length, 5);
      assert.match(roots, />All paths<\/option>/);
      assert.match(roots, /value=""[^>]*>Unknown<\/option>/);
      assert.match(roots, />tools<\/option>/);
      assert.match(roots, />\.<\/option>/);
      assert.match(roots, /selected=""[^>]*>app<\/option>/);
      const choices = tag(html, /<select[^>]*aria-label="Workspace path"[\s\S]*?<\/select>/);
      assert.equal(choices.match(/<option/g)?.length, 7);
      assert.match(choices, /selected=""[^>]*>\/main<\/option>/);
      assert.match(choices, /\/unknown/);
      assert.match(choices, /\/main\/app/);
      assert.match(choices, /\/other\/app/);
    });

    await t.test("offers the core command set alongside all and individual commands", () => {
      const html = output();
      assert.doesNotMatch(html, /Clear Command|Clear Result|Clear Target|>Status/);
      assert.match(html, /<option[^>]*selected=""[^>]*>build \/ test \/ run<\/option>/);
      assert.match(html, /<option[^>]*value="\*"[^>]*>All commands<\/option>/);
      assert.match(html, /<option[^>]*>build<\/option>/);
    });

    await t.test(
      "counts the date range once and keeps filter details inside the popover",
      async () => {
        const { default: Filters } = await server!.ssrLoadModule(
          "/src/lib/InvocationFilters.svelte",
        );
        const sidebar = (day: string | null, cmd: string | null = null) =>
          render(Filters, {
            props: {
              compact: true,
              workspace: "/workspace",
              hasRepository: true,
              value: { ...DEFAULT_FILTER, cmd, start: day, end: day },
              onchange: () => {},
            },
          })
            .body.split("<div popover")[0]
            .replace(/<!--[\s\S]*?-->/g, "")
            .replace(/<[^>]+>/g, "");
        assert.doesNotMatch(sidebar(null), /build|Filters\s*\(/);
        assert.match(sidebar(null, "*"), /Filters\s*\(1\)/);
        assert.match(sidebar("2026-12-16", "build"), /Filters\s*\(2\)/);
        assert.doesNotMatch(sidebar(null), /Last 30 days|All commands/);
        assert.match(sidebar("2026-12-16"), /Filters\s*\(1\)/);
        assert.doesNotMatch(sidebar("2026-12-16"), /2026-12-16|Running|Failed/);
      },
    );

    await t.test("omits the day-click hint and uses an icon refresh button in the header", () => {
      const html = output();
      assert.doesNotMatch(html, /Click any day to inspect/);
      const header = tag(html, /<header\b[\s\S]*?<\/header>/);
      assert.match(header, /<button[^>]*>\s*Reset filters\s*<\/button>/);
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
