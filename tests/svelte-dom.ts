import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { Window } from "happy-dom";
import { sveltePhosphorOptimize } from "phosphor-svelte/vite";
import { build } from "vite";

export async function createSvelteDom<Entry>(
  t: TestContext,
  entry: URL,
): Promise<{ window: Window; document: Window["document"]; client: Entry }> {
  const cacheDir = await mkdtemp(join(tmpdir(), "zelith-svelte-dom-"));
  t.after(() => rm(cacheDir, { recursive: true, force: true }));
  const result = await build({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    cacheDir,
    plugins: [svelte(), sveltePhosphorOptimize()],
    logLevel: "error",
    build: {
      write: false,
      minify: false,
      lib: { entry: fileURLToPath(entry), name: "ZelithTest", formats: ["iife"] },
    },
  });

  assert.ok(Array.isArray(result) && result.length === 1 && "output" in result[0]);
  const script = result[0].output.find((output) => output.type === "chunk" && output.isEntry);
  assert.ok(script?.type === "chunk", "Vite must produce a client entry");
  const window = new Window({
    settings: {
      enableJavaScriptEvaluation: true,
      disableJavaScriptFileLoading: true,
      // Only the locally built test entry is evaluated. External resources are disabled.
      suppressInsecureJavaScriptEnvironmentWarning: true,
      fetch: {
        interceptor: {
          async beforeAsyncRequest() {
            throw new Error("DOM tests must not access external resources");
          },
          beforeSyncRequest() {
            throw new Error("DOM tests must not access external resources");
          },
        },
      },
    },
  });
  t.after(() => window.happyDOM.close());

  // Evaluate only the local test entry compiled with the application sources.
  const client = window.eval(script.code + "\nZelithTest") as Entry;
  return { window, document: window.document, client };
}

export function createHtmlParser(t: TestContext): (html: string) => Window["document"]["body"] {
  const window = new Window();
  t.after(() => window.happyDOM.close());
  return (html) => {
    const body = window.document.createElement("body");
    body.innerHTML = html;
    return body;
  };
}
