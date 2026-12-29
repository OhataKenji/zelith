import assert from "node:assert/strict";
import { test } from "node:test";
import type { mockIPC } from "@tauri-apps/api/mocks";
import type { Bep, Section } from "../src/lib/types.ts";
import { createSvelteDom } from "./svelte-dom.ts";

interface TargetsClient {
  flushSync: () => void;
  mockIPC: typeof mockIPC;
  mountTargetsPanel: (options: {
    section: Section<Bep>;
    workspace: string;
    invocationId: string;
  }) => () => Promise<void>;
}

test("opening a failed test log retries its exact configuration after a read error", async (t) => {
  let unmount: (() => Promise<void>) | undefined;
  t.after(() => unmount?.());
  const entry = new URL("./fixtures/targets_panel_client.svelte.js", import.meta.url);
  const { window, document, client } = await createSvelteDom<TargetsClient>(t, entry);
  const label = "//pkg:check";
  const output = "<b>test output</b>";
  let rejectLog!: (error: Error) => void;
  const firstLog = new Promise<Section<string>>((_resolve, reject) => {
    rejectLog = reject;
  });
  const invoke = t.mock.fn(
    async (_command: string, _payload?: unknown): Promise<Section<string>> => ({
      status: "ok",
      data: output,
    }),
  );
  invoke.mock.mockImplementationOnce(() => firstLog);
  client.mockIPC(invoke);
  unmount = client.mountTargetsPanel({
    section: {
      status: "ok",
      data: {
        targets: [],
        tests: [
          { label, status: "FAILED", configuration: "cfg-a" },
          { label, status: "FAILED", configuration: "cfg-b" },
        ],
        truncated: false,
      },
    },
    workspace: "/workspace",
    invocationId: "inv-1",
  });

  function button(action: "View" | "Hide") {
    const item = Array.from(document.querySelectorAll("button")).find(
      (button) => button.getAttribute("aria-label") === `${action} log for ${label} [cfg-b]`,
    );
    assert.ok(item, `Missing ${action} log button for cfg-b`);
    return item;
  }

  function drawer() {
    return document.querySelector('[role="region"][aria-label="Test log for //pkg:check [cfg-b]"]');
  }

  assert.equal(invoke.mock.callCount(), 0);
  button("View").click();
  client.flushSync();
  assert.match(drawer()?.textContent ?? "", /Loading invocation output/);
  rejectLog(new Error("permission denied"));
  await window.happyDOM.waitUntilComplete();
  assert.match(drawer()?.querySelector('[role="alert"]')?.textContent ?? "", /permission denied/);

  button("Hide").click();
  client.flushSync();
  assert.equal(drawer(), null);
  button("View").click();
  await window.happyDOM.waitUntilComplete();

  assert.match(drawer()?.textContent ?? "", /<b>test output<\/b>/);
  assert.equal(drawer()?.querySelector("b"), null);
  assert.equal(drawer()?.querySelector('[role="alert"]'), null);
  const request = { workspace: "/workspace", id: "inv-1", label, configuration: "cfg-b" };
  assert.deepEqual(
    invoke.mock.calls.map(({ arguments: args }) => structuredClone(args)),
    [
      ["get_test_log", request],
      ["get_test_log", request],
    ],
  );
});
