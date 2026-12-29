import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  AppState,
  InvocationDetail,
  InvocationRecord,
  TargetIndex,
} from "../src/lib/types.ts";
import { createSvelteDom } from "./svelte-dom.ts";

interface AppClient {
  mountAppView: (
    invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>,
    now: number,
  ) => () => Promise<void>;
}

test("a saved target link opens its explorer where F6 moves focus through the visible regions", async (t) => {
  let unmount: (() => Promise<void>) | undefined;
  t.after(() => unmount?.());
  const entry = new URL("./fixtures/app_view_client.svelte.js", import.meta.url);
  const { window, document, client } = await createSvelteDom<AppClient>(t, entry);

  const workspace = "/workspace";
  const label = "//app:server";
  const core: AppState = {
    revision: 1,
    bazel: "/bin/bazel",
    besError: null,
    besEndpoint: "grpc://127.0.0.1:4718",
    lastWorkspace: workspace,
    workspaces: [{ workspace, scope: { include: ["//app/..."] } }],
    invocations: [],
  };
  const since = 1_700_000_000_000;
  const record: InvocationRecord = {
    id: "run-1",
    workspace,
    cmd: "build",
    commandArguments: label,
    startedAt: since,
    finishedAt: since + 10,
    exitCode: 0,
  };
  const target = { label, pkg: "app", name: "server", ruleClass: "java_binary", location: null };
  const snapshot: TargetIndex = { meta: { fetchedAt: since, status: "ok" }, targets: [target] };
  const detail: InvocationDetail = {
    record,
    log: { status: "missing" },
    artifacts: { status: "missing" },
    bep: {
      status: "ok",
      data: { targets: [{ label: "@@//app:server", ok: true }], tests: [], truncated: false },
    },
  };

  const invoke = t.mock.fn(async (command: string, args?: Record<string, unknown>) => {
    switch (command) {
      case "get_state":
        return core;
      case "refresh":
        return { snapshot, error: null };
      case "list_invocations":
      case "list_history":
        return { saved: { Ok: [record] }, diagnostics: [] };
      case "get_invocation":
        assert.equal(args?.id, record.id);
        return detail;
      case "get_target_detail":
        assert.equal(args?.label, label);
        return { target, status: "ok", attributes: [], ruleOutput: [] };
      default:
        assert.fail(`Unexpected command ${command}`);
    }
  });
  unmount = client.mountAppView(invoke, since + 1_000);
  await window.happyDOM.waitUntilComplete();

  const invocation = Array.from(document.querySelectorAll("button[data-list-row]")).find((button) =>
    button.getAttribute("aria-label")?.includes(`build ${label}`),
  );
  assert.ok(
    invocation instanceof window.HTMLButtonElement,
    "The saved invocation should be in the history list",
  );
  invocation.click();
  await window.happyDOM.waitUntilComplete();

  const targetLink = Array.from(document.querySelectorAll("main button")).find(
    (button) => button.textContent?.trim() === "@@//app:server",
  );
  assert.ok(
    targetLink instanceof window.HTMLButtonElement,
    "The saved Bazel label should link to the explorer",
  );
  targetLink.click();
  await window.happyDOM.waitUntilComplete();

  const nav = document.querySelector('nav [aria-current="page"]');
  const selected = document.querySelector(
    '[data-focus-region="list"] [data-list-row][aria-current="true"]',
  );
  const main = document.querySelector(`main[aria-label="${label}"]`);
  assert.ok(nav instanceof window.HTMLElement);
  assert.match(nav.textContent ?? "", /Targets/);
  assert.ok(selected instanceof window.HTMLElement);
  assert.ok(main instanceof window.HTMLElement);
  assert.equal(main.querySelector("h1")?.textContent?.trim(), label);

  nav.focus();
  nav.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "F6", bubbles: true, cancelable: true }),
  );
  assert.ok(document.activeElement === selected, "F6 should enter the selected target row");
  selected.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "F6", bubbles: true, cancelable: true }),
  );
  assert.ok(document.activeElement === main, "F6 should move from the tree to target details");
  main.dispatchEvent(
    new window.KeyboardEvent("keydown", {
      key: "F6",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  assert.ok(document.activeElement === selected, "Shift+F6 should return to the target row");
});
