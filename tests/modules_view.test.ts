import assert from "node:assert/strict";
import { test } from "node:test";
import { invoke } from "@tauri-apps/api/core";
import { emptyModulesState, type ModulesState } from "../src/lib/modules.ts";
import type { AppState, ModuleRepo, ModulesSnapshot } from "../src/lib/types.ts";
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

  await t.test("preview rejects unopened workspaces and unknown modules", async () => {
    for (const command of ["get_modules", "get_module_repos"]) {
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
        onrepos: () => {},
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
    assert.equal(main.match(/aria-pressed=/g)?.length, snapshot.root.dependencies.length + 1);
    assert.ok(main.includes(`aria-label="Expand ${module.key}"`));
    assert.ok(main.includes(`>${module.key}</button>`));
    assert.equal(main.match(/aria-expanded="true"/g)?.length, 1);
    assert.match(main, /<button[^>]*data-list-row[^>]*aria-pressed="true"/);
  });

  await t.test("inspector lists direct dependencies without an explanation section", () => {
    const html = output({
      snapshot,
      selected: module,
    });
    const aside = html.match(/<\/main>\s*(<aside[\s\S]*?<\/aside>)/)?.[1];
    assert.ok(aside);
    assert.doesNotMatch(aside, /Reverse dependencies|Transitive dependency/);
    assert.doesNotMatch(aside, /explain/i);
    assert.ok(aside.includes(`${module.dependencies[0].key}</button>`));
  });

  await t.test("extension usages and repository records are selectable peer rows", async () => {
    const { root } = snapshot;
    const repos = await invoke<ModuleRepo[]>("get_module_repos", {
      workspace,
      moduleKey: root.key,
    });
    const [first] = repos;
    assert.ok(first);
    // Rows come from records, not names: a shared originalName and a missing
    // one must not collapse or hide rows.
    const rows = [
      ...repos,
      { ...first, apparentName: "@alias", canonicalName: "alias++x" },
      { ...first, apparentName: "@bare", canonicalName: "bare++x", originalName: undefined },
    ];
    const usages = root.extensionUsages ?? [];
    const aside = output({ snapshot, selected: root, repos: rows }).split("</main>")[1];
    assert.match(aside, />Module extensions<\/h3>/);
    assert.match(aside, />Repositories<\/h3>/);
    assert.doesNotMatch(aside, /<details\b/);
    assert.equal(aside.match(/aria-pressed="false"/g)?.length, usages.length + rows.length);
    for (const usage of usages) assert.ok(aside.includes(`>${usage.key}</span>`));
    for (const repo of rows) {
      assert.ok(aside.includes(`>${repo.apparentName ?? repo.canonicalName}</span>`));
    }
  });

  await t.test("repository read keeps manual, busy, error and retry states", () => {
    const { root } = snapshot;
    const noUsed = {
      ...root,
      extensionUsages: (root.extensionUsages ?? []).map((u) => ({ ...u, used_repos: [] })),
    };
    const aside = (overrides: Partial<ModulesState>) =>
      output({ snapshot, selected: noUsed, ...overrides }).split("</main>")[1];
    assert.match(aside({ repos: null }), />\s*bazel mod show_repo\s*<\/button>/);
    assert.match(
      aside({ repos: null, busy: "repos" }),
      /Running <code[^>]*>bazel mod show_repo<\/code>/,
    );
    const failed = aside({ repos: { error: "denied" } });
    assert.match(failed, /bazel mod show_repo<\/code> failed/);
    assert.match(failed, /Retry/);
    const auto = output({ snapshot, selected: root, repos: null }).split("</main>")[1];
    assert.doesNotMatch(auto, />\s*bazel mod show_repo\s*<\/button>/);
  });

  await t.test("record details show usage fields and repository names", async () => {
    const { default: ModuleRecordDetails } = await load("/src/lib/ModuleRecordDetails.svelte");
    const usage = snapshot.root.dependencies
      .flatMap((node) => node.extensionUsages ?? [])
      .find((u) => u.unused_repos?.length);
    assert.ok(usage);
    assert.ok(usage.key.includes("build_tools"));
    const ext = render(ModuleRecordDetails, {
      props: { item: usage, onclose: () => {} },
    }).body;
    assert.ok(ext.includes(usage.key));
    assert.match(ext, /unexpanded<\/dt>\s*<dd[^>]*>false<\/dd>/);
    assert.match(ext, /used_repos<\/dt>/);
    assert.match(ext, /unused_repos<\/dt>/);

    const [repo] = await invoke<ModuleRepo[]>("get_module_repos", {
      workspace,
      moduleKey: snapshot.root.key,
    });
    const rep = render(ModuleRecordDetails, {
      props: { item: repo, onclose: () => {} },
    }).body;
    assert.ok(rep.includes(repo.apparentName ?? repo.canonicalName));
    assert.ok(rep.includes(repo.repoRuleName));
    assert.match(rep, /Canonical name<\/dt>/);

    const bare = { ...repo, apparentName: "@bare", originalName: undefined };
    const plain = render(ModuleRecordDetails, {
      props: { item: bare, onclose: () => {} },
    }).body;
    assert.ok(plain.includes("@bare"));
    assert.doesNotMatch(plain, /Original name/);
  });
});
