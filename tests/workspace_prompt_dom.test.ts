import assert from "node:assert/strict";
import { test } from "node:test";
import type { TargetScope } from "../src/lib/types.ts";
import type { mockIPC } from "@tauri-apps/api/mocks";
import { createSvelteDom } from "./svelte-dom.ts";

interface PromptClient {
  flushSync: () => void;
  mockIPC: typeof mockIPC;
  mountPrompt: (props: {
    initialScope: TargetScope;
    bazelAvailable: boolean;
    besEndpoint: string | null;
    onopen: (path: string, scope: TargetScope) => Promise<boolean>;
    onclose: () => void;
  }) => () => Promise<void>;
}

test("WorkspacePrompt submits an edited folder selection and can retry after failure", async (t) => {
  let unmount: (() => Promise<void>) | undefined;
  t.after(() => unmount?.());
  const entry = new URL("./fixtures/workspace_prompt_client.js", import.meta.url);
  const { window, document, client } = await createSvelteDom<PromptClient>(t, entry);
  let rejectFirstOpen!: (error: Error) => void;
  const firstOpen = new Promise<boolean>((_resolve, reject) => {
    rejectFirstOpen = reject;
  });
  const onopen = t.mock.fn(async (_path: string, _scope: TargetScope) => true);
  onopen.mock.mockImplementationOnce(() => firstOpen);
  const onclose = t.mock.fn();

  const chooseFolder = t.mock.fn((_command: string, _payload?: unknown) => "/chosen");
  client.mockIPC(chooseFolder);

  unmount = client.mountPrompt({
    initialScope: { include: ["//..."] },
    bazelAvailable: true,
    besEndpoint: null,
    onopen,
    onclose,
  });

  const path = document.querySelector("input[type=text]");
  const patterns = document.querySelector("textarea");
  const choose = Array.from(document.querySelectorAll("button")).find((button) =>
    button.textContent?.includes("Choose folder"),
  );
  const submit = document.querySelector("button[type=submit]");
  assert.ok(path instanceof window.HTMLInputElement);
  assert.ok(patterns instanceof window.HTMLTextAreaElement);
  assert.ok(choose instanceof window.HTMLButtonElement);
  assert.ok(submit instanceof window.HTMLButtonElement);

  assert.equal(submit.disabled, true);
  choose.click();
  await window.happyDOM.waitUntilComplete();
  assert.equal(chooseFolder.mock.callCount(), 1);
  const [command, payload] = chooseFolder.mock.calls[0].arguments;
  assert.equal(command, "plugin:dialog|open");
  assert.partialDeepStrictEqual(structuredClone(payload), {
    options: { directory: true, multiple: false },
  });
  assert.equal(path.value, "/chosen");
  assert.equal(submit.disabled, false);

  submit.click();
  client.flushSync();
  assert.equal(submit.disabled, true);
  rejectFirstOpen(new Error('Could not open "/chosen"'));
  await window.happyDOM.waitUntilComplete();
  assert.match(document.body.textContent ?? "", /Could not open "\/chosen"/);
  assert.equal(onclose.mock.callCount(), 0);
  assert.equal(submit.disabled, false);

  path.value = " /chosen/app ";
  path.dispatchEvent(new window.Event("input", { bubbles: true }));
  patterns.value = "//app/...";
  patterns.dispatchEvent(new window.Event("input", { bubbles: true }));
  client.flushSync();
  submit.click();
  await window.happyDOM.waitUntilComplete();

  assert.deepEqual(
    onopen.mock.calls.map(({ arguments: [path, scope] }) => [path, structuredClone(scope)]),
    [
      ["/chosen", { include: ["//..."] }],
      ["/chosen/app", { include: ["//app/..."] }],
    ],
  );
  assert.doesNotMatch(document.body.textContent ?? "", /Could not open/);
  assert.equal(onclose.mock.callCount(), 1);
});
