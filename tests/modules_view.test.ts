import assert from "node:assert/strict";
import { test } from "node:test";
import { invoke } from "@tauri-apps/api/core";
import type { Element } from "happy-dom";
import { emptyModulesState, type ModulesState } from "../src/lib/modules.ts";
import type {
  AppState,
  ExtensionUsage,
  ModuleExplanation,
  ModuleRepo,
  ModulesSnapshot,
} from "../src/lib/types.ts";
import { createSvelteHarness } from "./svelte.ts";
import { createHtmlParser } from "./svelte-dom.ts";

test("module page and browser preview", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: ModulesView } = await load("/src/lib/ModulesView.svelte");
  const parseHtml = createHtmlParser(t);
  const { installPreview } = await load("/src/preview.ts");
  Object.assign(globalThis, { window: {}, location: new URL("http://localhost/") });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "location");
  });
  installPreview();
  const workspace = (await invoke<AppState>("get_state")).lastWorkspace;
  const snapshot = await invoke<ModulesSnapshot>("get_modules", { workspace });
  const module = snapshot.root.dependencies.find((node) => node.dependencies.length);
  assert.ok(module);
  const repos = await invoke<ModuleRepo[]>("get_module_repos", {
    workspace,
    moduleKey: snapshot.root.key,
  });
  const [repo] = repos;
  assert.ok(repo);

  await t.test("preview rejects unopened workspaces and unknown modules", async () => {
    for (const command of ["get_modules", "get_module_repos", "explain_module"]) {
      await assert.rejects(
        invoke(command, { workspace: "/unknown", moduleKey: module.key }),
        /workspace/i,
      );
    }
    for (const moduleKey of ["--flag", "x".repeat(257), "x\n", "", "unknown@1"]) {
      await assert.rejects(invoke("get_module_repos", { workspace, moduleKey }), /unknown/i);
    }
  });

  function output(overrides: Partial<ModulesState> = {}, bazelAvailable = true) {
    return parseHtml(
      render(ModulesView, {
        props: {
          missingKey: null,
          view: { ...emptyModulesState(), ...overrides },
          bazelAvailable,
          onload: () => {},
          onselect: () => {},
          onread: () => {},
        },
      }).body,
    );
  }

  function buttonNamed(scope: Element, label: string) {
    return Array.from(scope.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === label,
    );
  }

  function inspector(view: Element) {
    const pane = view.querySelector('aside[aria-label="Module details"]');
    assert.ok(pane, "Module details pane should be visible");
    return pane;
  }

  function tree(view: Element) {
    const graph = view.querySelector('table[aria-label="Module graph"]');
    assert.ok(graph, "Module graph table should be visible");
    return graph;
  }

  function assertDisclosure(notice: Element, summary: string, text: string) {
    const details = notice.querySelector("details");
    assert.ok(details, "Bazel diagnostics should be in a disclosure");
    assert.equal(details.open, false);
    assert.equal(details.querySelector(":scope > summary")?.textContent?.trim(), summary);
    assert.equal(details.querySelector("pre")?.textContent?.trim(), text);
  }

  await t.test("unloaded page offers explicit load, unavailable and retry states", () => {
    const initial = output();
    assert.equal(buttonNamed(initial, "Load modules")?.disabled, false);
    assert.ok(!initial.querySelector('aside[aria-label="Module details"]'));
    assert.equal(buttonNamed(output({}, false), "Load modules")?.disabled, true);

    const error = output({ loadError: "graph failed: <root>" }).querySelector('[role="alert"]');
    assert.ok(error);
    assert.match(error.textContent ?? "", /Could not load the module graph/);
    assertDisclosure(error, "Show details", "graph failed: <root>");
    assert.ok(buttonNamed(error, "Retry"));

    const stale = output({ snapshot, loadError: "refresh failed" });
    assert.match(
      stale.querySelector('[role="status"]')?.textContent ?? "",
      /Showing the previous module graph.*refresh failed/s,
    );
    assert.ok(tree(stale));
  });

  await t.test("only modules appear in the tree and only parents expand", () => {
    const graph = tree(output({ snapshot }));
    assert.equal(graph.querySelectorAll("th").length, 1);
    assert.ok(buttonNamed(graph, "<root>"));
    assert.ok(graph.querySelector('button[aria-label="Collapse <root>"]'));
    assert.doesNotMatch(
      graph.textContent ?? "",
      /dependencies|extensionUsages|used_repos|unexpanded|parcel_desk@/,
    );
    assert.ok(!graph.querySelector('button[aria-label="Expand build_tools@_"]'));
  });

  await t.test("unnamed workspaces keep the root key as the label", () => {
    const root = { ...snapshot.root, name: "", version: "" };
    const view = output({ snapshot: { ...snapshot, root }, selected: root });
    assert.ok(buttonNamed(tree(view), "<root>"));
    assert.equal(inspector(view).querySelector("h2")?.textContent?.trim(), "<root>");
  });

  await t.test("partial results show the module tree with its warning", () => {
    const view = output({
      snapshot: { ...snapshot, warning: "Graph extension failed" },
      selected: module,
    });
    const pane = inspector(view);
    assert.equal(pane.getAttribute("data-focus-region"), "content");
    assert.equal(pane.getAttribute("tabindex"), "-1");
    const warning = view.querySelector('[role="status"]');
    assert.ok(warning);
    assert.match(warning.textContent, /Bazel returned a partial module graph/);
    assertDisclosure(warning, "Show Bazel output", "Graph extension failed");
    const graph = tree(view);
    assert.equal(graph.querySelectorAll("tbody tr").length, snapshot.root.dependencies.length + 1);
    assert.ok(graph.querySelector(`button[aria-label="Expand ${module.key}"]`));
    assert.equal(buttonNamed(graph, module.key)?.getAttribute("aria-pressed"), "true");
    assert.equal(graph.querySelectorAll('button[aria-expanded="true"]').length, 1);
  });

  await t.test("Explain appears below show_repo without replacing the graph", async () => {
    const selected = module.dependencies[0];
    const explanation = await invoke<ModuleExplanation>("explain_module", {
      workspace,
      moduleKey: selected.key,
    });
    const view = output({ snapshot, selected, explanation });
    const graph = tree(view);
    const originalGraph = tree(output({ snapshot, selected }));
    assert.deepEqual(
      Array.from(graph.querySelectorAll("tr"), (row) => row.textContent),
      Array.from(originalGraph.querySelectorAll("tr"), (row) => row.textContent),
    );
    const aside = inspector(view);
    const headings = Array.from(aside.querySelectorAll("h3"), (heading) =>
      heading.textContent?.trim(),
    );
    assert.deepEqual(
      headings.filter((heading) => heading === "show_repo" || heading === "Explain"),
      ["show_repo", "Explain"],
    );
    const paths = aside.querySelector("pre");
    assert.ok(paths);
    assert.ok(paths.textContent?.includes(module.key));
    assert.ok(paths.textContent.includes(selected.key));
    assert.doesNotMatch(
      inspector(output({ snapshot, selected: snapshot.root })).textContent ?? "",
      /Explain/,
    );
  });

  await t.test("Explain preserves Bazel's spacing and escapes markup even with a warning", () => {
    const explanation = {
      text: "<root>\n└───a@1\n    └───b@2 (was 1)\n<script>alert(1)</script>\n",
      warning: "Extension failed",
    };
    const aside = inspector(output({ snapshot, selected: module, explanation }));
    assert.match(aside.textContent ?? "", /Show Bazel output.*Extension failed/s);
    assert.ok(
      Array.from(aside.querySelectorAll("pre")).some((pre) => pre.textContent === explanation.text),
    );
    assert.ok(!aside.querySelector("script"));
  });

  await t.test("a selection waiting for repos does not display stale Explain progress", () => {
    const pane = inspector(output({ snapshot, selected: module, busy: "explanation" }));
    assert.doesNotMatch(pane.textContent ?? "", /Explain|bazel mod explain/);
  });

  await t.test("Explain shows progress and a retry button when show_repo succeeded", () => {
    const state = { snapshot, selected: module, repos: [repo] };
    const pending = inspector(output({ ...state, busy: "explanation" }));
    assert.match(
      pending.querySelector('[role="status"]')?.textContent ?? "",
      /Running bazel mod explain/,
    );
    const failed = inspector(output({ ...state, explanation: { error: "denied" } }));
    assert.ok(failed.textContent?.includes(repo.apparentName ?? repo.canonicalName));
    const notice = Array.from(failed.querySelectorAll('[role="status"]')).find((status) =>
      status.textContent?.includes("bazel mod explain"),
    );
    assert.ok(notice);
    assert.ok(notice.textContent?.includes("denied"));
    assert.equal(notice.querySelector("button")?.textContent?.trim(), "Retry");
  });

  await t.test("extension usages and repository records are selectable peer rows", () => {
    const { root } = snapshot;
    // Rows come from records, not names: a shared originalName and a missing
    // one must not collapse or hide rows.
    const rows = [
      ...repos,
      { ...repo, apparentName: "@alias", canonicalName: "alias++x" },
      { ...repo, apparentName: "@bare", canonicalName: "bare++x", originalName: undefined },
    ];
    const usages = root.extensionUsages ?? [];
    const aside = inspector(output({ snapshot, selected: root, repos: rows }));
    const headings = Array.from(aside.querySelectorAll("h3"), (heading) =>
      heading.textContent?.trim(),
    );
    assert.ok(headings.includes("Module extensions"));
    assert.ok(headings.includes("show_repo"));
    assert.ok(!aside.querySelector("details"));
    const buttons = Array.from(aside.querySelectorAll('button[aria-pressed="false"]'), (button) =>
      button.textContent?.trim(),
    );
    assert.deepEqual(buttons, [
      ...usages.map((usage) => usage.key),
      ...rows.map((repo) => repo.apparentName ?? repo.canonicalName),
    ]);
  });

  await t.test("repository reads need no start button, even without used repositories", () => {
    const { root } = snapshot;
    for (const extensionUsages of [root.extensionUsages, [{ key: "ext", used_repos: [] }], []]) {
      const selected = { ...root, extensionUsages };
      const aside = inspector(output({ snapshot, selected }));
      assert.ok(!buttonNamed(aside, "bazel mod show_repo"));
    }
  });

  await t.test("repository reads show progress, empty results and retry on failure", () => {
    const aside = (overrides: Partial<ModulesState>) =>
      inspector(output({ snapshot, selected: snapshot.root, ...overrides }));
    assert.match(
      aside({ busy: "repos" }).querySelector('[role="status"]')?.textContent ?? "",
      /Running bazel mod show_repo/,
    );
    assert.match(aside({ repos: [] }).textContent ?? "", /No repositories\./);
    const failed = aside({ repos: { error: "denied" } }).querySelector('[role="status"]');
    assert.ok(failed);
    assert.match(failed.textContent ?? "", /bazel mod show_repo failed/);
    assert.ok(buttonNamed(failed, "Retry"));
  });

  await t.test("record details show usage fields and repository names", async () => {
    const { default: ModuleRecordDetails } = await load("/src/lib/ModuleRecordDetails.svelte");
    const details = (item: ExtensionUsage | ModuleRepo) =>
      parseHtml(render(ModuleRecordDetails, { props: { item, onclose: () => {} } }).body);
    const fields = (scope: Element) =>
      new Map(
        Array.from(scope.querySelectorAll("dt"), (term) => [
          term.textContent?.trim(),
          term.nextElementSibling?.textContent?.trim(),
        ]),
      );
    const ext = details({
      key: "@@build_tools+//:extensions.bzl%tools",
      unexpanded: false,
      used_repos: ["ext_used"],
      unused_repos: ["ext_unused"],
    });
    assert.ok(ext.textContent?.includes("@@build_tools+//:extensions.bzl%tools"));
    const attributes = fields(ext);
    assert.equal(attributes.get("unexpanded"), "false");
    assert.equal(attributes.get("used_repos"), "ext_used");
    assert.equal(attributes.get("unused_repos"), "ext_unused");

    const repoView = details(repo);
    assert.ok(repoView.textContent?.includes(repo.apparentName ?? repo.canonicalName));
    assert.ok(repoView.textContent?.includes(repo.repoRuleName));
    assert.equal(fields(repoView).get("Canonical name"), repo.canonicalName);

    const plain = details({
      ...repo,
      apparentName: "@bare",
      originalName: undefined,
    });
    assert.ok(plain.textContent?.includes("@bare"));
    assert.equal(fields(plain).has("Original name"), false);
  });
});
