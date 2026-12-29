import assert from "node:assert/strict";
import { test } from "node:test";
import { invoke } from "@tauri-apps/api/core";
import { emptyModulesState, type ModulesState } from "../src/lib/modules.ts";
import type { AppState, ExtensionUsage, ModuleRepo, ModulesSnapshot } from "../src/lib/types.ts";
import { createSvelteHarness } from "./svelte.ts";

test("module page and browser preview", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: ModulesView } = await load("/src/lib/ModulesView.svelte");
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

  function output(overrides: Partial<ModulesState> = {}, bazelAvailable = true): string {
    return render(ModulesView, {
      props: {
        missingKey: null,
        view: { ...emptyModulesState(), ...overrides },
        bazelAvailable,
        onload: () => {},
        onselect: () => {},
        onread: () => {},
      },
    }).body.replace(/<!--[\s\S]*?-->/g, "");
  }

  await t.test("unloaded page offers explicit load, unavailable and retry states", () => {
    assert.match(output(), />\s*Load modules\s*<\/button>/);
    assert.doesNotMatch(output(), /<aside/);
    assert.match(output({}, false), /<button[^>]*disabled[^>]*>\s*Load modules/);
    const error = output({ loadError: "graph failed: <root>" });
    assert.match(
      error,
      /Could not load the module graph.*<details>.*Show details.*graph failed: &lt;root>.*<\/details>/s,
    );
    const stale = output({ snapshot, loadError: "refresh failed" });
    assert.match(stale, /Showing the previous module graph.*Show details.*refresh failed/s);
    assert.match(error, /role="alert"[^>]*>[\s\S]*graph failed[\s\S]*Retry/);
  });

  await t.test("only modules appear in the tree and only parents expand", () => {
    const html = output({ snapshot });
    assert.equal(html.match(/<th\b/g)?.length, 1);
    assert.match(html, /&lt;root><\/button>/);
    assert.match(html, /aria-label="Collapse &lt;root>/);
    assert.doesNotMatch(html, /dependencies|extensionUsages|used_repos|unexpanded|parcel_desk@/);
    assert.doesNotMatch(html, /Expand build_tools@_/);
  });

  await t.test("unnamed workspaces keep the root key as the label", () => {
    const root = { ...snapshot.root, name: "", version: "" };
    const html = output({ snapshot: { ...snapshot, root }, selected: root });
    assert.match(html, /&lt;root><\/button>/);
    assert.match(html, /&lt;root><\/h2>/);
  });

  await t.test("partial results show the module tree with its warning", () => {
    const html = output({
      snapshot: { ...snapshot, warning: "Graph extension failed" },
      selected: module,
    });
    const [main, aside] = html.split("</main>");
    assert.match(aside, /<aside[^>]*data-focus-region="content"[^>]*tabindex="-1"/);
    assert.match(main, /role="status"[^>]*>[\s\S]*Bazel returned a partial module graph/);
    assert.match(main, /<details[^>]*>[\s\S]*Show Bazel output[\s\S]*Graph extension failed/);
    assert.match(main, /<table[^>]*aria-label="Module graph"/);
    assert.equal(main.match(/data-list-row/g)?.length, snapshot.root.dependencies.length + 1);
    assert.ok(main.includes(`aria-label="Expand ${module.key}"`));
    assert.ok(main.includes(`>${module.key}</button>`));
    assert.equal(main.match(/aria-expanded="true"/g)?.length, 1);
    assert.match(main, /<button[^>]*data-list-row[^>]*aria-pressed="true"/);
  });

  await t.test("Explain appears below show_repo without replacing the graph", async () => {
    const selected = module.dependencies[0];
    const explanation = await invoke<ModulesSnapshot>("explain_module", {
      workspace,
      moduleKey: selected.key,
    });
    const [main, aside] = output({ snapshot, selected, explanation }).split("</main>");
    assert.equal(main, output({ snapshot, selected }).split("</main>")[0]);
    assert.doesNotMatch(main, /Explain/);
    assert.doesNotMatch(aside, /<table|>Explain<\/button>/);
    assert.match(aside, />show_repo<\/h3>.*>Explain<\/h3>/s);
    const paths = aside.split(">Explain</h3>")[1];
    assert.ok(paths.includes(module.key));
    assert.ok(paths.includes(selected.key));
    assert.doesNotMatch(output({ snapshot, selected: snapshot.root }), /Explain/);
  });

  await t.test("Explain keeps each requested version and marks indirect paths", () => {
    const selected = module.dependencies[0];
    const direct = { ...selected, dependencies: [], originalVersion: "1.0" };
    const indirect = { ...direct, originalVersion: "2.0", resolvedRequestedBy: ["other@1"] };
    const via = { ...module, dependencies: [], indirectDependencies: [indirect] };
    const explanation = {
      root: { ...snapshot.root, dependencies: [direct, via] },
      warning: "Extension failed",
    };
    const aside = output({ snapshot, selected, explanation }).split("</main>")[1];
    assert.match(aside, /Show Bazel output.*Extension failed/s);
    assert.match(
      aside,
      /Requested .*1\.0.*Indirect.*Requested .*2\.0.*resolvedRequestedBy.*other@1/s,
    );
  });

  await t.test("a new selection hides progress from the previous Explain request", () => {
    const html = output({ snapshot, selected: module, busy: "explanation" });
    assert.doesNotMatch(html, /Explain|bazel mod explain/);
  });

  await t.test("Explain shows progress and allows retry when show_repo succeeded", () => {
    const state = { snapshot, selected: module, repos: [repo] };
    const pending = output({ ...state, busy: "explanation" });
    assert.match(pending, /Running <code[^>]*>bazel mod explain<\/code>/);
    const failed = output({ ...state, explanation: { error: "denied" } }).split("</main>")[1];
    assert.ok(failed.includes(repo.apparentName ?? repo.canonicalName));
    assert.match(failed, /bazel mod explain<\/code> failed.*denied.*Retry/s);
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
    const aside = output({ snapshot, selected: root, repos: rows }).split("</main>")[1];
    assert.match(aside, />Module extensions<\/h3>/);
    assert.match(aside, />show_repo<\/h3>/);
    assert.doesNotMatch(aside, /<details\b/);
    assert.equal(aside.match(/aria-pressed="false"/g)?.length, usages.length + rows.length);
    for (const usage of usages) assert.ok(aside.includes(`>${usage.key}</span>`));
    for (const repo of rows) {
      assert.ok(aside.includes(`>${repo.apparentName ?? repo.canonicalName}</span>`));
    }
  });

  await t.test("repository reads need no start button, even without used repositories", () => {
    const { root } = snapshot;
    for (const extensionUsages of [root.extensionUsages, [{ key: "ext", used_repos: [] }], []]) {
      const selected = { ...root, extensionUsages };
      const aside = output({ snapshot, selected }).split("</main>")[1];
      assert.doesNotMatch(aside, />\s*bazel mod show_repo\s*<\/button>/);
    }
  });

  await t.test("repository reads show progress, empty results and retry on failure", () => {
    const aside = (overrides: Partial<ModulesState>) =>
      output({ snapshot, selected: snapshot.root, ...overrides }).split("</main>")[1];
    assert.match(aside({ busy: "repos" }), /Running <code[^>]*>bazel mod show_repo<\/code>/);
    assert.match(aside({ repos: [] }), /No repositories\./);
    const failed = aside({ repos: { error: "denied" } });
    assert.match(failed, /bazel mod show_repo<\/code> failed/);
    assert.match(failed, /Retry/);
  });

  await t.test("record details show usage fields and repository names", async () => {
    const { default: ModuleRecordDetails } = await load("/src/lib/ModuleRecordDetails.svelte");
    const details = (item: ExtensionUsage | ModuleRepo) =>
      render(ModuleRecordDetails, { props: { item, onclose: () => {} } }).body;
    const ext = details({
      key: "@@build_tools+//:extensions.bzl%tools",
      unexpanded: false,
      used_repos: ["ext_used"],
      unused_repos: ["ext_unused"],
    });
    assert.ok(ext.includes("@@build_tools+//:extensions.bzl%tools"));
    assert.match(ext, /unexpanded<\/dt>\s*<dd[^>]*>false<\/dd>/);
    assert.match(ext, />used_repos<\/dt>/);
    assert.match(ext, />unused_repos<\/dt>/);
    assert.ok(ext.includes("ext_used"));
    assert.ok(ext.includes("ext_unused"));

    const repoHtml = details(repo);
    assert.ok(repoHtml.includes(repo.apparentName ?? repo.canonicalName));
    assert.ok(repoHtml.includes(repo.repoRuleName));
    assert.match(repoHtml, /Canonical name<\/dt>/);

    const plain = details({
      ...repo,
      apparentName: "@bare",
      originalName: undefined,
    });
    assert.ok(plain.includes("@bare"));
    assert.doesNotMatch(plain, /Original name/);
  });
});
