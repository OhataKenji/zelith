import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTree, packageContents } from "../src/lib/model.ts";
import { emptyModulesState } from "../src/lib/modules.ts";
import { canRunPackage, createSession, emptyView } from "../src/lib/session.ts";
import type { AppState, WorkspaceState } from "../src/lib/types.ts";
import { createSvelteHarness } from "./svelte.ts";
import { createHtmlParser } from "./svelte-dom.ts";

const WS: WorkspaceState = {
  workspace: "/workspace",
  scope: { include: ["//app/..."] },
};

const CORE: AppState = {
  revision: 1,
  besError: null,
  besEndpoint: "grpc://127.0.0.1:4718",
  bazel: "/bin/bazel",
  lastWorkspace: "/workspace",
  workspaces: [WS],
  invocations: [],
};

const SNAPSHOT = {
  meta: { fetchedAt: 1, status: "ok" as const },
  targets: [
    {
      label: "//app:server",
      pkg: "app",
      name: "server",
      ruleClass: "java_binary",
      location: null,
    },
  ],
};

function renderSession() {
  return createSession(
    {
      invoke: async () => {
        throw new Error("render tests do not call the core");
      },
      listen: async () => () => {},
    },
    () => {},
  );
}

test("Run Bazel is available for packages with direct targets only", () => {
  const view = { ...emptyView("targets"), core: CORE, state: WS };
  const { byPath } = buildTree([
    { ...SNAPSHOT.targets[0], label: "//app/api:server", pkg: "app/api" },
  ]);
  const folder = byPath.get("app");
  const pkg = byPath.get("app/api");
  assert.ok(folder && pkg);
  assert.equal(canRunPackage(view, packageContents(folder)), false);
  assert.equal(canRunPackage(view, packageContents(pkg)), true);
});

test("AppView shows the palette trigger only with a workspace", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: AppView } = await load("/src/AppView.svelte");
  const session = renderSession();

  const view = Object.assign(emptyView("targets"), {
    core: CORE,
    state: WS,
    snapshot: SNAPSHOT,
    invocations: [],
    invocationRows: [],
  });
  const html = render(AppView, { props: { view, session } }).body;
  assert.match(html, /<button[^>]*aria-label="Find target or invocation"/);
  assert.match(html, /Find target or invocation…/);
  assert.doesNotMatch(html, /Ctrl\+K|⌘K/);

  const empty = render(AppView, { props: { view: emptyView("targets"), session } }).body;
  assert.doesNotMatch(empty, /aria-label="Find target or invocation"/);
});

test("each page renders its visible focus regions in traversal order", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: AppView } = await load("/src/AppView.svelte");
  const session = renderSession();
  const parseHtml = createHtmlParser(t);
  for (const [id, ...regionsAfterNavigation] of [
    ["workspace", "content"],
    ["targets", "list", "content"],
    ["modules", "list"],
    ["query", "content"],
    ["history", "list"],
    ["analytics", "content"],
    ["settings", "content"],
  ] as const) {
    const view = { ...emptyView(id), core: CORE, state: WS, modules: emptyModulesState() };
    const html = parseHtml(render(AppView, { props: { view, session } }).body);
    const regions = Array.from(html.querySelectorAll("[data-focus-region]"))
      .filter((region) => !region.closest("[hidden]"))
      .map((region) => region.getAttribute("data-focus-region"));
    assert.deepEqual(regions, ["toolbar", "navigation", ...regionsAfterNavigation], id);
  }
});

test("AppView keeps a named focusable main landmark while loading a selected target", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: AppView } = await load("/src/AppView.svelte");
  const session = renderSession();
  const parseHtml = createHtmlParser(t);

  const loadingView = Object.assign(emptyView("targets"), {
    core: CORE,
    state: WS,
    snapshot: SNAPSHOT,
    selection: { kind: "target" as const, label: "//app:server" },
    targetDetail: null,
  });
  const loadingHtml = parseHtml(render(AppView, { props: { view: loadingView, session } }).body);
  const loadingMain = loadingHtml.querySelector("main");
  assert.ok(loadingMain, "The loading target should have a main landmark");
  assert.equal(loadingMain.getAttribute("tabindex"), "-1");
  assert.equal(loadingMain.getAttribute("aria-label"), "//app:server");
  assert.match(loadingMain.textContent ?? "", /Loading target details…/);
  const loadingButtons = Array.from(loadingMain.querySelectorAll("button"));
  for (const label of ["Run", "Build"]) {
    const button = loadingButtons.find((button) => button.textContent?.trim() === label);
    assert.equal(button?.disabled, false);
  }
  assert.ok(!loadingMain.querySelector('[aria-label="Target views"]'));

  const library = {
    ...SNAPSHOT.targets[0],
    label: "//app:lib",
    name: "lib",
    ruleClass: "java_library",
  };
  const next = {
    ...loadingView,
    selection: { kind: "target", label: library.label },
    snapshot: { meta: { fetchedAt: 2, status: "partial" }, targets: [library] },
    targetDetail: { target: SNAPSHOT.targets[0] },
  };
  const nextHtml = parseHtml(render(AppView, { props: { view: next, session } }).body);
  const notice = Array.from(nextHtml.querySelectorAll('[role="status"]')).find((status) =>
    status.textContent?.includes("Partial target list"),
  );
  assert.ok(notice);
  assert.equal(notice.querySelector("button")?.textContent?.trim(), "Retry");
  assert.equal(nextHtml.querySelector("main h1")?.textContent?.trim(), "//app:lib");
  assert.ok(
    Array.from(nextHtml.querySelectorAll("main button")).some(
      (button) => button.textContent?.trim() === "Build",
    ),
  );
  assert.ok(!nextHtml.querySelector('[aria-label="Target views"]'));

  const workspaceView = { ...loadingView, page: "workspace" as const };
  const workspaceMain = parseHtml(
    render(AppView, { props: { view: workspaceView, session } }).body,
  ).querySelector("main");
  assert.ok(workspaceMain);
  assert.equal(workspaceMain.getAttribute("tabindex"), "-1");
  assert.equal(workspaceMain.getAttribute("aria-label"), null);
});

test("CommandPalette renders an accessible combobox listbox with grouped options", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: CommandPalette } = await load("/src/lib/CommandPalette.svelte");

  const invocations = [
    {
      record: {
        id: "run-1",
        cmd: "build",
        commandArguments: "//app:server",
        startedAt: 1,
        finishedAt: 2,
        exitCode: 0,
      },
    },
  ];
  const html = render(CommandPalette, {
    props: {
      open: true,
      query: ">",
      targetIndex: null,
      invocations,
      canRun: true,
      canRefresh: true,
      isMac: false,
      onselect: () => {},
      onclose: () => {},
    },
  }).body;

  const view = createHtmlParser(t)(html);
  const input = view.querySelector('input[role="combobox"]');
  assert.ok(input);
  assert.equal(input.getAttribute("aria-expanded"), "true");
  assert.equal(input.getAttribute("aria-autocomplete"), "list");
  assert.equal(input.getAttribute("maxlength"), "512");

  const list = view.querySelector('[role="listbox"]');
  assert.ok(list?.id);
  assert.equal(input.getAttribute("aria-controls"), list.id);
  const groups = Array.from(list.querySelectorAll('[role="group"]'));
  assert.equal(groups.length, 1);
  const labelId = groups[0].getAttribute("aria-labelledby");
  assert.ok(labelId);
  const label = Array.from(groups[0].querySelectorAll("[id]")).find((item) => item.id === labelId);
  assert.equal(label?.textContent?.trim(), "Commands");
  const options = Array.from(list.querySelectorAll('[role="option"]'));
  for (const name of ["Go to Targets", "Go to Settings", "Run Bazel…"]) {
    assert.ok(
      options.some((option) => option.textContent?.includes(name)),
      `Missing command "${name}"`,
    );
  }
  assert.match(list.textContent ?? "", /Ctrl\+Shift\+R/);
  const selected = options.filter((option) => option.getAttribute("aria-selected") === "true");
  assert.equal(selected.length, 1);
  assert.ok(selected[0].id);
  assert.equal(input.getAttribute("aria-activedescendant"), selected[0].id);
});

test("a closed CommandPalette renders no options", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: CommandPalette } = await load("/src/lib/CommandPalette.svelte");
  const html = render(CommandPalette, {
    props: {
      open: false,
      targetIndex: null,
      invocations: [
        {
          record: {
            id: "run-1",
            cmd: "build",
            commandArguments: "//app:server",
            startedAt: 1,
            finishedAt: 2,
            exitCode: 0,
          },
        },
      ],
      canRun: true,
      canRefresh: true,
      isMac: false,
      onselect: () => {},
      onclose: () => {},
    },
  }).body;
  const view = createHtmlParser(t)(html);
  assert.equal(view.querySelector('[role="combobox"]')?.getAttribute("aria-expanded"), "false");
  assert.ok(!view.querySelector('[role="option"], [role="group"]'));
});
