import assert from "node:assert/strict";
import { test } from "node:test";
import { invoke } from "@tauri-apps/api/core";
import type { AppState } from "../src/lib/types.ts";
import { createSvelteHarness } from "./svelte.ts";

test("stopping a preview aquery retires the undelivered action graph", async (t) => {
  const { load } = await createSvelteHarness(t);
  const { installPreview } = await load("/src/preview.ts");
  const { previewActions, previewPage } = await load("/src/preview/actions.ts");
  Object.assign(globalThis, { window: {}, location: new URL("http://localhost/") });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "location");
  });
  installPreview();
  const workspace = (await invoke<AppState>("get_state")).lastWorkspace;
  const before = previewActions([]);
  const request = { workspace, kind: "aquery", expr: "//...", output: "jsonproto" };
  const reply = invoke("run_query", { request });
  const [query] = (await invoke<AppState>("get_state")).invocations;
  await invoke("stop_invocation", { workspace, id: query.id });
  await assert.rejects(reply, /Query stopped/);
  assert.throws(() => previewPage(before.id + 1, 0));
  assert.deepEqual(previewPage(before.id, 0), []);
});
