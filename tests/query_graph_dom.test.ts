import assert from "node:assert/strict";
import { test } from "node:test";
import type { mockIPC } from "@tauri-apps/api/mocks";
import { createSvelteDom } from "./svelte-dom.ts";

interface QueryClient {
  flushSync: () => void;
  mockIPC: typeof mockIPC;
  mountQueryView: () => () => Promise<void>;
}

test("Query recovers from Worker setup failure and copies the graph as SVG and DOT", async (t) => {
  let unmount: (() => Promise<void>) | undefined;
  t.after(() => unmount?.());
  const entry = new URL("./fixtures/query_view_client.svelte.js", import.meta.url);
  const { window, document, client } = await createSvelteDom<QueryClient>(t, entry);
  const dot = "digraph G {}\n";
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
  const layouts: string[] = [];
  const queryOutputs: string[] = [];
  let attempts = 0;
  class LayoutWorker {
    onmessage: ((event: MessageEvent<{ svg: string }>) => void) | null = null;

    constructor() {
      attempts++;
      if (attempts === 1) throw new Error("Worker not available");
    }

    postMessage(input: string) {
      layouts.push(input);
      queueMicrotask(() => {
        this.onmessage?.(new MessageEvent("message", { data: { svg } }));
      });
    }

    terminate() {}
  }
  Object.defineProperty(window, "Worker", { value: LayoutWorker });

  client.mockIPC((command, payload) => {
    assert.equal(command, "run_query");
    const { output } = (payload as { request: { output: string } }).request;
    queryOutputs.push(output);
    return {
      exitCode: 0,
      stdout: output === "graph" ? dot : "//pkg:target",
      stderrTail: "",
      stdoutTruncated: false,
      truncated: false,
      actions: null,
    };
  });
  unmount = client.mountQueryView();

  function button(name: string) {
    const item = Array.from(document.querySelectorAll("button")).find(
      (button) => (button.getAttribute("aria-label") ?? button.textContent?.trim()) === name,
    );
    assert.ok(item, `Missing button "${name}"`);
    return item;
  }

  button("Run").click();
  await window.happyDOM.waitUntilComplete();
  assert.match(document.body.textContent ?? "", /\/\/pkg:target/);
  assert.deepEqual(queryOutputs, ["label", "graph"]);

  button("Graph").click();
  await window.happyDOM.waitUntilComplete();
  assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", /Worker not available/);
  assert.equal(document.querySelector('[aria-label="Copy as SVG"]'), null);
  button("Copy as DOT").click();
  assert.equal(await window.navigator.clipboard.readText(), dot);

  button("Raw").click();
  client.flushSync();
  assert.match(document.body.textContent ?? "", /\/\/pkg:target/);

  button("Graph").click();
  await window.happyDOM.waitUntilComplete();
  assert.equal(attempts, 2);
  assert.deepEqual(layouts, [dot]);
  assert.deepEqual(queryOutputs, ["label", "graph"]);
  assert.ok(button("Open viewer"));
  assert.doesNotMatch(document.body.textContent ?? "", /Worker not available/);

  button("Copy as SVG").click();
  assert.equal(await window.navigator.clipboard.readText(), svg);
  button("Copy as DOT").click();
  assert.equal(await window.navigator.clipboard.readText(), dot);
});
