import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTree, packageContents } from "../src/lib/model.ts";
import { emptyModulesState } from "../src/lib/modules.ts";
import { canRunPackage, createSession, emptyView } from "../src/lib/session.ts";
import type { AppState, WorkspaceState } from "../src/lib/types.ts";
import { createSvelteHarness } from "./svelte.ts";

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

test("each page exposes its visible focus regions in F6 order", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: AppView } = await load("/src/AppView.svelte");
  const session = renderSession();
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
    const html = render(AppView, { props: { view, session } }).body;
    const regions = Array.from(html.matchAll(/<[^>]*data-focus-region="(\w+)"[^>]*>/g))
      .filter(([tag]) => !/\shidden\b/.test(tag))
      .map(([, region]) => region);
    assert.deepEqual(regions, ["toolbar", "navigation", ...regionsAfterNavigation], id);
  }
});

test("AppView keeps a named focusable main landmark while loading a selected target", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: AppView } = await load("/src/AppView.svelte");
  const session = renderSession();

  const loadingView = Object.assign(emptyView("targets"), {
    core: CORE,
    state: WS,
    snapshot: SNAPSHOT,
    selection: { kind: "target" as const, label: "//app:server" },
    targetDetail: null,
  });
  const loadingHtml = render(AppView, { props: { view: loadingView, session } }).body;
  const loadingMain = loadingHtml.match(/<main\b[^>]*>/)?.[0] ?? "";
  assert.match(loadingMain, /\btabindex="-1"/);
  assert.match(loadingMain, /\baria-label="\/\/app:server"/);
  assert.match(loadingHtml, /Loading target details…/);

  const header =
    loadingHtml.match(/<header class="row wrap target-head">([\s\S]*?)<\/header>/)?.[1] ?? "";
  assert.match(header, />Run<\/button>/);
  assert.match(header, />\s*Build\s*<\/button>/);
  assert.doesNotMatch(header, /disabled/);
  assert.doesNotMatch(loadingHtml, /aria-label="Target views"/);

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
  const nextHtml = render(AppView, { props: { view: next, session } }).body;
  assert.match(nextHtml, /Partial target list[\s\S]*?>Retry<\/button>/);
  assert.match(nextHtml, /<h1\b[^>]*>\/\/app:lib<\/h1>[\s\S]*?>Build<\/button>/);
  assert.doesNotMatch(nextHtml, /aria-label="Target views"/);

  const workspaceView = { ...loadingView, page: "workspace" as const };
  const workspaceMain =
    render(AppView, { props: { view: workspaceView, session } }).body.match(/<main\b[^>]*>/)?.[0] ??
    "";
  assert.match(workspaceMain, /\btabindex="-1"/);
  assert.doesNotMatch(workspaceMain, /\baria-label=/);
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

  assert.match(html, /role="combobox"/);
  assert.match(html, /aria-expanded="true"/);
  assert.match(html, /aria-autocomplete="list"/);
  const active = html.match(/aria-activedescendant="([^"]+-opt-0)"/)?.[1];
  assert.ok(active);
  assert.match(html, /maxlength="512"/);
  assert.match(html, /role="listbox"/);
  assert.match(html, /role="group"/);
  assert.match(html, />Commands</);
  assert.doesNotMatch(html, />Invocations</);
  assert.match(html, />Go to Targets</);
  assert.match(html, />Run Bazel…</);
  assert.match(html, />Ctrl\+Shift\+R</);
  const options = html.match(/role="option"/g) ?? [];
  assert.equal(options.length, 10);
  assert.match(html, />Go to Settings</);
  const selected = html.match(/<button\b[^>]*aria-selected="true"[^>]*>/g) ?? [];
  assert.equal(selected.length, 1);
  assert.ok(selected[0]?.includes(`id="${active}"`));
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
  assert.match(html, /aria-expanded="false"/);
  assert.doesNotMatch(html, /role="option"/);
  assert.doesNotMatch(html, /role="group"/);
});
