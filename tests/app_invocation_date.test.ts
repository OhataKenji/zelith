import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_FILTER, invocationStatus, localDay } from "../src/lib/invocation.ts";
import { createSession, emptyView } from "../src/lib/session.ts";
import type {
  AppState,
  ExplorerSelection,
  ZelithOwnedInvocation,
  TargetIndex,
  WorkspaceState,
} from "../src/lib/types.ts";
import { createSvelteHarness } from "./svelte.ts";
import { createHtmlParser } from "./svelte-dom.ts";

// Keep the dated fixtures inside the default 30-day window.
mock.method(Date, "now", () => 1_700_000_000_000);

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

test("AppView renders workspace navigation and invocation history", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: AppView } = await load("/src/AppView.svelte");
  const session = renderSession();
  const parseHtml = createHtmlParser(t);

  function output(startedAt: number | undefined): string {
    const day = localDay(startedAt);
    const record = { id: "invocation", cmd: "build", commandArguments: "//app:app", startedAt };
    const view = Object.assign(emptyView("history"), {
      core: CORE,
      state: WS,
      invocations: [record],
      invocationRows: [{ record }],
      invocationFilter: { ...DEFAULT_FILTER, start: day, end: day },
    });
    return render(AppView, { props: { view, session } }).body;
  }

  for (const startedAt of [undefined, NaN, Infinity, -Infinity, 8.64e15 + 1]) {
    await t.test(`${startedAt} renders the missing-time fallback`, () => {
      const html = output(startedAt);
      assert.match(html, /Time not recorded/);
      assert.doesNotMatch(html, /<time\b/);
    });
  }

  for (const [startedAt, expected] of [
    [0, "1970-01-01T00:00:00.000Z"],
    [1_700_000_000_000, "2023-11-14T22:13:20.000Z"],
    [8_640_000_000_000_000, "+275760-09-13T00:00:00.000Z"],
  ] as const) {
    await t.test(`${startedAt} renders a semantic time`, () => {
      const html = output(startedAt);
      assert.equal(parseHtml(html).querySelector("time")?.getAttribute("datetime"), expected);
      assert.doesNotMatch(html, /Time not recorded/);
    });
  }

  await t.test("names workspace rail domains accessibly", () => {
    const html = output(1_700_000_000_000);
    const nav = html.match(/<nav[^>]*aria-label="Pages"[^>]*>([\s\S]*?)<\/nav>/)?.[1];
    assert.ok(nav, "workspace rail navigation is missing");
    assert.match(nav, /Workspace/);
    assert.match(nav, /Targets/);
    assert.match(nav, /Modules/);
    assert.match(nav, /Query/);
    assert.match(nav, /Invocations/);
    assert.match(nav, /Analytics/);
    assert.match(nav, /aria-label="Settings"/);
  });

  await t.test("Settings lets users edit the current scope while workspace info loads", () => {
    const view = { ...emptyView("settings"), core: CORE, state: WS, workspaceInfoLoading: true };
    const { body } = render(AppView, { props: { view, session } });
    assert.match(body, /<textarea\b(?![^>]*\bdisabled\b)[^>]*>\/\/app\/\.\.\.<\/textarea>/);
    assert.match(body, /<button\b(?![^>]*\bdisabled\b)[^>]*type="submit"[^>]*>/);
  });

  const boundConfig =
    /<code>build --bes_backend=grpc:\/\/127\.0\.0\.1:4718\nbuild --experimental_build_event_upload_strategy=local\nbuild --bes_timeout=5s\nbuild --experimental_collect_system_network_usage\nbuild --execution_log_compact_file=%workspace%\/zelith_tmp_bazel_compact_exec_log\.binpb\.zst<\/code>/;

  for (const besEndpoint of [CORE.besEndpoint, "grpc://127.0.0.1:12345", null]) {
    await t.test(`CLI setup on open and in Settings for ${besEndpoint}`, () => {
      const core = { ...CORE, besEndpoint };
      for (const view of [
        { ...emptyView(), core },
        { ...emptyView("settings"), core, state: WS },
      ]) {
        const { body } = render(AppView, { props: { view, session } });
        assert.match(body, boundConfig);
        assert.match(body, /Copy \.bazelrc settings/);
        if (besEndpoint === "grpc://127.0.0.1:12345") {
          assert.match(body, /<code>--bes_backend=grpc:\/\/127\.0\.0\.1:12345<\/code>/);
          assert.match(body, /Copy session option/);
        } else {
          assert.doesNotMatch(body, /Copy session option/);
        }
      }
    });
  }

  await t.test("distinguishes simultaneous live rows by workspace", () => {
    const local: ZelithOwnedInvocation = {
      id: "local",
      workspace: WS.workspace,
      cmd: "run",
      commandArguments: "//app:app",
      startedAt: 1_700_000_000_000,
      console: true,
      stoppable: true,
      stopping: false,
    };
    const foreign = { ...local, id: "foreign", workspace: "/other/workspace" };
    const view = {
      ...emptyView("history"),
      core: CORE,
      state: WS,
      invocationRows: [
        { record: local, zelithOwnedInvocation: local },
        { record: foreign, zelithOwnedInvocation: foreign },
      ],
    };
    const html = render(AppView, { props: { view, session } }).body;
    assert.match(html, /aria-label="run \/\/app:app: ● running — \/workspace"/);
    assert.match(html, /aria-label="run \/\/app:app: ● running — \/other\/workspace"/);
    assert.match(html, />\/other\/workspace\s*<\/span>/);
  });

  await t.test("the detail header shows the recorded duration and workspace", async () => {
    const { default: InvocationHeader } = await load("/src/lib/InvocationHeader.svelte");
    const record = {
      id: "run",
      workspace: "/repo/app",
      startedAt: 0,
      finishedAt: 1200,
      exitCode: 0,
    };
    const { body } = render(InvocationHeader, {
      props: { record, status: invocationStatus(record), onstop: () => {} },
    });
    assert.match(body, /1\.2s/);
    assert.match(body, /title="\/repo\/app"/);
    assert.match(body, /datetime="1970-01-01T00:00:00.000Z"/);
    assert.doesNotMatch(body, /elapsed/);
  });

  await t.test("shows the owning workspace next to the Stop control", async () => {
    const { default: InvocationHeader } = await load("/src/lib/InvocationHeader.svelte");
    const record = { id: "foreign", cmd: "run", commandArguments: "//app:app" };
    const zelithOwnedInvocation: ZelithOwnedInvocation = {
      ...record,
      workspace: "/other/workspace",
      startedAt: 1_700_000_000_000,
      console: true,
      stoppable: true,
      stopping: false,
    };
    const html = render(InvocationHeader, {
      props: {
        record,
        status: invocationStatus(record, zelithOwnedInvocation),
        zelithOwnedInvocation,
        onstop: () => {},
      },
    }).body;
    assert.match(html, />Workspace \/other\/workspace<\/p>/);
    assert.match(html, /<button[^>]*aria-label="Stop in \/other\/workspace"/);
  });

  await t.test("shows active filters on the Invocations page", () => {
    const invocationFilter = {
      ...DEFAULT_FILTER,
      cmd: "build",
      status: "running" as const,
      commandArguments: "//:app",
    };
    const view = { ...emptyView("history"), core: CORE, state: WS, invocationFilter };
    const page = parseHtml(render(AppView, { props: { view, session } }).body);
    assert.equal(page.querySelector("h1")?.textContent?.trim(), "Invocations");
    const filters = Array.from(page.querySelectorAll("button")).find((button) =>
      /^Filters\s*\(3\)$/.test(button.textContent?.trim() ?? ""),
    );
    assert.ok(filters);
    assert.match(filters.title, /build.*app/);
    assert.ok(!filters.closest("[popover]"));
    assert.ok(
      !page.querySelector(
        'aside[data-focus-region="list"], [role="tablist"][aria-label="Invocation views"]',
      ),
    );
    const popover = page.querySelector("[popover]");
    assert.ok(popover);
    assert.ok(popover.querySelector('[aria-label="Workspace path"]'));
    assert.match(popover.textContent ?? "", /Start date/);
    assert.ok(
      Array.from(popover.querySelectorAll("option[selected]")).some(
        (option) => option.textContent?.trim() === "Running",
      ),
    );
    popover.remove();
    assert.doesNotMatch(page.textContent ?? "", /Status filter|Running/);
  });
});

test("AppView renders the target tree and snapshot errors", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: AppView } = await load("/src/AppView.svelte");
  const session = renderSession();
  const parseHtml = createHtmlParser(t);

  const CACHED: TargetIndex = {
    meta: { fetchedAt: 1, status: "ok" },
    targets: [
      {
        label: "//:cached",
        pkg: "",
        name: "cached",
        ruleClass: "cc_library",
        location: null,
      },
    ],
  };

  function output(
    snapshot: TargetIndex | null,
    snapshotError: string | null,
    selection: ExplorerSelection | null = null,
  ): string {
    const view = Object.assign(emptyView("targets"), {
      core: CORE,
      state: WS,
      content: { kind: "targets" },
      selection,
      snapshot,
      snapshotError,
      snapshotLoading: false,
      targetDetail: null,
      targetDetailError: null,
      targetTabData: null,
      targetTabError: null,
      invocations: [],
      invocationRows: [],
      invocationsError: null,
    });
    return render(AppView, { props: { view, session } }).body;
  }

  await t.test("no selection explains how to choose a target", () => {
    const html = output(CACHED, null).replace(/<!--.*?-->/gs, "");
    const buttons = Array.from(parseHtml(html).querySelectorAll("button"));
    for (const name of ["Go back", "Go forward"]) {
      assert.equal(
        buttons.find((button) => button.getAttribute("aria-label") === name)?.disabled,
        true,
      );
    }
    assert.ok(html.includes("//:cached"));
    assert.match(html, /<h2>Targets<\/h2>/);
    assert.match(html, /Select a target/);
    assert.match(html.replace(/\s+/g, " "), /definition, configuration, and actions/);
  });

  await t.test("missing destinations show Not Found while external targets can still load", () => {
    const target = (label: string) => output(CACHED, null, { kind: "target", label });
    assert.match(target("//:gone"), /Not Found — \/\/:gone/);
    assert.doesNotMatch(target("//:gone"), /Loading target details/);
    assert.match(output(CACHED, null, { kind: "package", path: "gone" }), /Not Found — \/\/gone/);
    assert.match(target("@repo//:external"), /Loading target details/);
  });

  await t.test("a refresh error keeps the previous tree visible", () => {
    const html = output(CACHED, "refresh test failure");
    assert.equal(html.match(/refresh test failure/g)?.length, 1);
    assert.equal(html.match(/>Retry</g)?.length, 1);
    assert.ok(html.includes("//:cached"));
  });

  await t.test("a partial snapshot reports its cause", () => {
    const html = output(
      { ...CACHED, meta: { fetchedAt: 2, status: "partial" } },
      "refresh test failure",
    );
    assert.ok(html.includes("Partial target list"));
    assert.equal(html.match(/refresh test failure/g)?.length, 1);
    assert.equal(html.match(/>Retry</g)?.length, 1);
  });

  await t.test("an error without a snapshot uses an alert", () => {
    const html = output(null, "refresh test failure");
    assert.ok(html.includes('role="alert"'));
    assert.equal(html.match(/refresh test failure/g)?.length, 1);
    assert.equal(html.match(/>Retry</g)?.length, 1);
    assert.ok(!html.includes("//:cached"));
    assert.match(html, /Could not load targets/);
    assert.ok(html.includes("//app/..."));
    assert.match(html, /Edit target patterns/);
    assert.match(html, /<details[^>]*>.*refresh test failure.*<\/details>/s);
  });
});

test("AppView renders the selected detail independently of the list", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: AppView } = await load("/src/AppView.svelte");
  const session = renderSession();
  const parseHtml = createHtmlParser(t);

  function output(over: Record<string, unknown>): string {
    const view = Object.assign(emptyView("history"), {
      core: CORE,
      state: WS,
      selectedInvocationId: "pending",
      invocations: [],
      invocationRows: [],
      invocationsError: null,
      detail: null,
      detailLoading: false,
      detailError: null,
      ...over,
    });
    return render(AppView, { props: { view, session } }).body;
  }

  await t.test("Back to Invocations precedes the sidebar list even without a match", () => {
    const html = output({});
    const page = parseHtml(html);
    const sidebar = page.querySelector('aside[data-focus-region="list"]');
    assert.ok(sidebar);
    const labels = Array.from(sidebar.querySelectorAll("[aria-label]"), (node) =>
      node.getAttribute("aria-label"),
    );
    const back = labels.indexOf("Back to Invocations");
    assert.ok(back >= 0 && labels.indexOf("Matching invocations") > back);
    assert.ok(
      !page.querySelector('[aria-label="Previous invocation"], [aria-label="Next invocation"]'),
    );
  });

  await t.test("a missing record names the selected invocation", () => {
    const html = output({});
    assert.doesNotMatch(html, /aria-label="Search invocations"|aria-label="Filtered summary"/);
    assert.match(html, /No invocation record found for/);
    assert.match(html, /pending/);
    assert.doesNotMatch(html, /role="tablist" aria-label="Invocation views"/);
  });

  await t.test("a different workspace reusing the selected ID has no active row", () => {
    const record = { id: "pending", cmd: "build", workspace: "/other" };
    const html = output({ invocationRows: [{ record }] });
    assert.doesNotMatch(html, /aria-current="true"/);
  });

  await t.test("a completed build leaves Running but its details stay open", () => {
    const record = { id: "pending", cmd: "build", commandArguments: "//app:app", exitCode: 0 };
    const html = output({
      invocationFilter: { ...DEFAULT_FILTER, status: "running" },
      invocation: { record },
      invocationRows: [{ record }],
    });
    assert.match(html, /No running build\/test\/run invocations/);
    assert.match(html, /succeeded/);
    assert.match(html, /role="tablist" aria-label="Invocation views"/);
  });

  await t.test("history loading shows a pending state instead of not-found", () => {
    const html = output({
      historyLoading: true,
      invocationFilter: { ...DEFAULT_FILTER, start: "2023-11-14", end: "2023-11-14" },
    });
    assert.match(html, /Loading invocation…/);
    assert.doesNotMatch(html, /No invocation record found/);
    assert.doesNotMatch(html, /role="tablist" aria-label="Invocation views"/);
  });

  await t.test("a failed history lookup surfaces the error", () => {
    const html = output({ invocationsError: "history unavailable" });
    assert.equal(html.match(/history unavailable/g)?.length, 1);
    assert.equal(html.match(/>Retry</g)?.length, 1);
    assert.doesNotMatch(html, /No invocation record found/);
    assert.doesNotMatch(html, /role="tablist" aria-label="Invocation views"/);
  });
});

test("AppView renders a diagnostic invocation's notice and process exit", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: AppView } = await load("/src/AppView.svelte");
  const session = renderSession();
  const parseHtml = createHtmlParser(t);

  function output(processExitCode: number | null): string {
    const diagnostic = {
      id: "diag-1",
      workspace: "/workspace",
      cmd: "build",
      commandArguments: "//app:app",
      startedAt: 1_700_000_000_000,
      processExitCode,
      output: "Another command is running. Exiting immediately.\n",
    };
    const record = {
      id: diagnostic.id,
      workspace: diagnostic.workspace,
      cmd: diagnostic.cmd,
      commandArguments: diagnostic.commandArguments,
      startedAt: diagnostic.startedAt,
    };
    const view = Object.assign(emptyView("history"), {
      core: CORE,
      state: WS,
      selectedInvocationId: diagnostic.id,
      invocations: [],
      invocationRows: [{ record, diagnostic }],
      invocation: { record, diagnostic },
      detail: null,
      detailLoading: false,
      detailError: null,
    });
    return render(AppView, { props: { view, session } }).body.replace(/<!--[\s\S]*?-->/g, "");
  }

  const exited = output(9);
  assert.match(exited, /No build event record\. Bazel process exit code: 9\./);
  assert.match(exited, /✗ process failed \(exit 9\)/);
  assert.match(exited, /Another command is running\. Exiting immediately\./);
  assert.ok(!parseHtml(exited).querySelector('[role="tablist"][aria-label="Invocation views"]'));

  const unknown = output(null);
  assert.match(unknown, /Bazel process exit code: unknown\./);
  assert.match(unknown, /\? outcome unknown/);
});

test("AppView shows history target buttons only for indexed targets in the open workspace", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: AppView } = await load("/src/AppView.svelte");
  const session = renderSession();
  const parseHtml = createHtmlParser(t);
  const snapshot: TargetIndex = {
    meta: { fetchedAt: 0, status: "ok" },
    targets: [
      { label: "//app:x", pkg: "app", name: "x", ruleClass: "java_binary", location: null },
    ],
  };

  function output(workspace: string): string {
    const record = {
      id: "inv-1",
      workspace,
      cmd: "build",
      commandArguments: "//app:x",
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_001_000,
      exitCode: 0,
    };
    const view = Object.assign(emptyView("history"), {
      core: CORE,
      state: WS,
      selectedInvocationId: "inv-1",
      invocations: [record],
      invocationRows: [{ record }],
      invocation: { record },
      snapshot,
      detail: {
        record,
        log: { status: "missing" },
        bep: {
          status: "ok",
          data: {
            targets: [
              { label: "@@//app:x", ok: true },
              { label: "//app:missing", ok: false },
            ],
            tests: [{ label: "//app:x", status: "PASSED" }],
            truncated: false,
          },
        },
      },
    });
    return render(AppView, { props: { view, session } }).body.replace(/<!--[\s\S]*?-->/g, "");
  }

  const own = parseHtml(output("/workspace"));
  const ownLabels = Array.from(own.querySelectorAll("main button"), (button) =>
    button.textContent?.trim(),
  );
  assert.ok(ownLabels.includes("@@//app:x"));
  assert.ok(ownLabels.includes("//app:x"));
  assert.ok(!ownLabels.includes("//app:missing"));
  assert.ok(
    Array.from(own.querySelectorAll("main code")).some(
      (entry) => entry.textContent === "//app:missing",
    ),
  );

  const foreign = parseHtml(output("/other"));
  const foreignLabels = Array.from(foreign.querySelectorAll("main button"), (button) =>
    button.textContent?.trim(),
  );
  assert.ok(!foreignLabels.includes("@@//app:x") && !foreignLabels.includes("//app:x"));
  assert.ok(
    Array.from(foreign.querySelectorAll("main code")).some(
      (entry) => entry.textContent === "@@//app:x",
    ),
  );
});

test("AppView shows pending or first-read All details without section flashes", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: AppView } = await load("/src/AppView.svelte");
  const session = renderSession();
  const parseHtml = createHtmlParser(t);
  const record = {
    id: "inv-1",
    workspace: "/workspace",
    cmd: "build",
    commandArguments: "//app:app",
    startedAt: 1_700_000_000_000,
  };

  function output(over: Record<string, unknown>): string {
    const view = Object.assign(emptyView("history"), {
      core: CORE,
      state: WS,
      selectedInvocationId: record.id,
      invocations: [record],
      invocationRows: [{ record }],
      invocation: { record },
      ...over,
    });
    return render(AppView, { props: { view, session } }).body.replace(/<!--[\s\S]*?-->/g, "");
  }

  function expectNoSections(html: string, panelMessage: string) {
    const main = parseHtml(html).querySelector("main");
    assert.ok(main);
    assert.equal(main.querySelector("h1")?.textContent?.trim(), "build //app:app");
    assert.ok(main.querySelector('[role="tablist"][aria-label="Invocation views"]'));
    assert.doesNotMatch(main.textContent ?? "", /No build events available yet\./);
    const panel = main.querySelector('[role="tabpanel"]');
    assert.ok(panel);
    assert.ok(
      !panel.querySelector('section, h1, h2, h3, h4, h5, h6, [role="heading"]'),
      "The panel should have no sections or headings while details are unavailable",
    );
    assert.equal(panel.textContent?.trim(), panelMessage);
    assert.ok(!main.querySelector('[role="alert"]'));
  }

  await t.test("a pending detail shows one neutral message", () => {
    const html = output({
      detail: {
        record,
        log: { status: "pending" },
        bep: { status: "pending" },
      },
    });
    expectNoSections(html, "Build details aren't available yet.");
    assert.equal(html.match(/Build details aren't available yet\./g)?.length, 1);
  });

  await t.test("the first detail read announces loading without sections", () => {
    const html = output({ detail: null, detailLoading: true });
    expectNoSections(html, "");
    assert.equal(html.match(/Loading invocation…/g)?.length, 1);
    assert.doesNotMatch(html, /Build details aren't available yet\./);
  });
});
