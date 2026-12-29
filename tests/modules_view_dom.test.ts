import assert from "node:assert/strict";
import { test } from "node:test";
import type { mockIPC } from "@tauri-apps/api/mocks";
import type { ModuleRepo, ModulesSnapshot } from "../src/lib/types.ts";
import { createSvelteDom } from "./svelte-dom.ts";

interface ModulesClient {
  flushSync: () => void;
  mockIPC: typeof mockIPC;
  mountModulesView: (workspace: string) => () => Promise<void>;
}

test("selecting a dependency reads its repositories before automatically explaining it", async (t) => {
  let unmount: (() => Promise<void>) | undefined;
  t.after(() => unmount?.());
  const entry = new URL("./fixtures/modules_view_client.svelte.js", import.meta.url);
  const { window, document, client } = await createSvelteDom<ModulesClient>(t, entry);
  const workspace = "/workspace";
  const dependency = { key: "alpha@1", name: "alpha", version: "1", dependencies: [] };
  const snapshot: ModulesSnapshot = {
    root: { key: "<root>", name: "project", version: "1", dependencies: [dependency] },
    warning: null,
  };
  const explanation = "<root>\n└───alpha@1\n";
  let resolveRepos!: (repos: ModuleRepo[]) => void;
  const repos = new Promise<ModuleRepo[]>((resolve) => {
    resolveRepos = resolve;
  });
  let rejectExplain!: (error: Error) => void;
  const firstExplain = new Promise<never>((_resolve, reject) => {
    rejectExplain = reject;
  });
  const invoke = t.mock.fn((_command: string, _payload?: unknown): unknown => ({
    text: explanation,
    warning: null,
  }));
  invoke.mock.mockImplementationOnce(() => snapshot, 0);
  invoke.mock.mockImplementationOnce(() => repos, 1);
  invoke.mock.mockImplementationOnce(() => firstExplain, 2);
  client.mockIPC(invoke);
  unmount = client.mountModulesView(workspace);

  function button(name: string) {
    const item = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === name,
    );
    assert.ok(item, `Missing button "${name}"`);
    return item;
  }

  button("Load modules").click();
  await window.happyDOM.waitUntilComplete();
  button(dependency.key).click();
  client.flushSync();
  assert.equal(button(dependency.key).getAttribute("aria-pressed"), "true");
  assert.equal(invoke.mock.callCount(), 2);
  assert.match(document.body.textContent ?? "", /Running bazel mod show_repo/);
  assert.doesNotMatch(document.body.textContent ?? "", /Running bazel mod explain/);

  resolveRepos([]);
  await window.happyDOM.waitUntilComplete();
  assert.equal(invoke.mock.callCount(), 3);
  assert.match(document.body.textContent ?? "", /Running bazel mod explain/);
  rejectExplain(new Error("Explain unavailable"));
  await window.happyDOM.waitUntilComplete();
  assert.match(document.body.textContent ?? "", /Explain unavailable/);

  button("Retry").click();
  await window.happyDOM.waitUntilComplete();
  assert.equal(
    document.querySelector('aside[aria-label="Module details"] pre')?.textContent,
    explanation,
  );
  assert.equal(button(dependency.key).getAttribute("aria-pressed"), "true");

  const detail = { workspace, moduleKey: dependency.key };
  assert.deepEqual(
    invoke.mock.calls.map(({ arguments: args }) => structuredClone(args)),
    [
      ["get_modules", { workspace }],
      ["get_module_repos", detail],
      ["explain_module", detail],
      ["explain_module", detail],
    ],
  );
});
