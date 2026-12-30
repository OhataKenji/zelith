import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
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

async function mountApp(t: TestContext) {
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
  let rejectMetrics!: (error: Error) => void;
  const metrics = new Promise<never>((_, reject) => {
    rejectMetrics = reject;
  });

  const invoke = t.mock.fn(async (command: string, args?: Record<string, unknown>) => {
    switch (command) {
      case "get_state":
        return core;
      case "refresh":
        return { snapshot, error: null };
      case "list_invocations":
      case "list_history":
        return { saved: { Ok: [record] }, diagnostics: [] };
      case "get_invocation_metrics":
        return metrics;
      case "get_invocation":
        assert.equal(args?.id, record.id);
        return detail;
      case "get_modules":
        return {
          root: { key: "<root>", name: "project", version: "1", dependencies: [] },
          warning: null,
        };
      case "get_module_repos":
        return [{ canonicalName: "alpha+", repoRuleName: "local_repository" }];
      case "get_target_detail":
        assert.equal(args?.label, label);
        return { target, status: "ok", attributes: [], ruleOutput: [] };
      default:
        assert.fail(`Unexpected command ${command}`);
    }
  });
  unmount = client.mountAppView(invoke, since + 1_000);
  await window.happyDOM.waitUntilComplete();

  return { window, document, label, rejectMetrics };
}

test("the history list stays available while metrics load and after they fail", async (t) => {
  const { window, document, rejectMetrics } = await mountApp(t);
  const row = document.querySelector('[data-invocation-id="run-1"]');
  assert.ok(row);
  assert.ok(document.querySelector('[aria-label="Invocation metrics"][aria-busy="true"]'));
  rejectMetrics(new Error("metrics unavailable"));
  await window.happyDOM.waitUntilComplete();
  assert.match(document.body.textContent, /Unable to load invocation metrics/);
  assert.ok(row.isConnected);
});

test("module panes share one workspace column and leave it available for Invocations", async (t) => {
  const { window, document } = await mountApp(t);
  window.happyDOM.setViewport({ width: 1220, height: 780 });
  const style = document.createElement("style");
  style.textContent = readFileSync(new URL("../src/styles/shell.css", import.meta.url), "utf8");
  document.head.append(style);
  const shell = document.querySelector(".lens-workspace");
  assert.ok(shell instanceof window.HTMLElement);
  const initial = window.getComputedStyle(shell).gridTemplateColumns;
  assert.ok(initial);

  async function click(name: string) {
    const button = Array.from(document.querySelectorAll("button")).find(
      (item) => item.textContent?.trim() === name,
    );
    assert.ok(button, `Missing button "${name}"`);
    button.click();
    await window.happyDOM.waitUntilComplete();
  }

  await click("Modules");
  await click("Load modules");
  await click("<root>");
  await click("alpha+");
  const pane = document.querySelector('aside[aria-label="Repository details"]');
  assert.ok(pane);
  assert.equal(window.getComputedStyle(shell).gridTemplateColumns, initial);
  pane.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await window.happyDOM.waitUntilComplete();
  assert.equal(pane.isConnected, false);
  await click("Invocations");
  assert.ok(document.querySelector('[aria-label="Invocation timeline"]'));
  assert.equal(window.getComputedStyle(shell).gridTemplateColumns, initial);
});

test("a saved target link opens its explorer where F6 moves focus through the visible regions", async (t) => {
  const { window, document, label } = await mountApp(t);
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
