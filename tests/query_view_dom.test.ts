import assert from "node:assert/strict";
import { test } from "node:test";
import type { mockIPC } from "@tauri-apps/api/mocks";
import { createSvelteDom } from "./svelte-dom.ts";

interface QueryClient {
  flushSync: () => void;
  mockIPC: typeof mockIPC;
  mountQueryView: () => () => Promise<void>;
}

test("switching Query commands revalidates the open Builder expression", async (t) => {
  let unmount: (() => Promise<void>) | undefined;
  t.after(() => unmount?.());
  const entry = new URL("./fixtures/query_view_client.svelte.js", import.meta.url);
  const { window, document, client } = await createSvelteDom<QueryClient>(t, entry);
  const invoke = t.mock.fn((_command: string, _payload?: unknown) => ({
    exitCode: 2,
    stdout: "",
    stderrTail: "Invalid target",
    stdoutTruncated: false,
    truncated: false,
    actions: null,
  }));
  client.mockIPC(invoke);
  unmount = client.mountQueryView();

  function button(name: string) {
    const found = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === name,
    );
    assert.ok(found, `Missing button "${name}"`);
    return found;
  }

  const code = document.querySelector('textarea[aria-label="Bazel query expression"]');
  assert.ok(code instanceof window.HTMLTextAreaElement);
  code.value = "deps(buildfiles(//pkg:t))";
  code.dispatchEvent(new window.Event("input", { bubbles: true }));
  client.flushSync();
  button("Builder").click();
  client.flushSync();
  assert.equal(button("Builder").getAttribute("aria-selected"), "true");
  assert.equal(button("Run").disabled, false);

  button("cquery").click();
  client.flushSync();
  assert.match(document.body.textContent ?? "", /buildfiles is not available in cquery/);
  assert.equal(button("Run").disabled, true);
  button("Run").click();
  assert.equal(invoke.mock.callCount(), 0);

  button("query").click();
  client.flushSync();
  assert.doesNotMatch(document.body.textContent ?? "", /buildfiles is not available in cquery/);
  assert.equal(button("Run").disabled, false);
  button("Run").click();
  await window.happyDOM.waitUntilComplete();
  assert.equal(invoke.mock.callCount(), 1);
  const [command, payload] = invoke.mock.calls[0].arguments;
  assert.equal(command, "run_query");
  assert.partialDeepStrictEqual(structuredClone(payload), {
    request: { workspace: "/workspace", kind: "query", expr: "deps(buildfiles(//pkg:t))" },
  });
  assert.match(document.body.textContent ?? "", /Query failed \(exit 2\).*Invalid target/s);
});
