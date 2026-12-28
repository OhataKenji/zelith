import assert from "node:assert/strict";
import { test } from "node:test";
import { invoke } from "@tauri-apps/api/core";
import { emptyModulesState, type ModulesState } from "../src/lib/modules.ts";
import type { AppState, ModuleExplanation, ModuleRepo, ModulesSnapshot } from "../src/lib/types.ts";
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
  const explanation = await invoke<ModuleExplanation>("explain_module", {
    workspace,
    moduleKey: module.key,
  });
  assert.ok(explanation.text.includes(module.key));
  assert.equal(explanation.warning, null);

  await t.test(
    "preview rejects unopened workspaces, malformed keys and unknown modules",
    async () => {
      for (const command of ["get_modules", "explain_module", "get_module_repos"]) {
        await assert.rejects(
          invoke(command, { workspace: "/unknown", moduleKey: module.key }),
          /workspace/i,
        );
      }
      for (const moduleKey of ["--flag", "x".repeat(257), "x\n", ""]) {
        await assert.rejects(invoke("explain_module", { workspace, moduleKey }), /invalid/i);
      }
      await assert.rejects(
        invoke("explain_module", { workspace, moduleKey: "unknown@1" }),
        /unknown/i,
      );
    },
  );

  function output(overrides: Partial<ModulesState> = {}, bazelAvailable = true): string {
    return render(ModulesView, {
      props: {
        missingKey: null,
        view: { ...emptyModulesState(), ...overrides },
        bazelAvailable,
        onload: () => {},
        onselect: () => {},
        onexplain: () => {},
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

  await t.test("partial results show the module tree and explanation with their warnings", () => {
    const html = output({
      snapshot: { ...snapshot, warning: "Graph extension failed" },
      selected: module,
      explanation: { text: "<root> -> dependency@1", warning: "Explain extension failed" },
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
    assert.match(aside, /role="status"[^>]*>[\s\S]*Bazel returned a partial explanation/);
    assert.match(aside, /<details[^>]*>[\s\S]*Show Bazel output[\s\S]*Explain extension failed/);
    assert.match(aside, /<pre[^>]*>&lt;root> -> dependency@1<\/pre>/);
  });

  await t.test("inspector lists direct dependencies and escapes explanations", () => {
    const html = output({
      snapshot,
      selected: module,
      explanation: { text: "<script>example</script>", warning: null },
    });
    const aside = html.match(/<\/main>\s*(<aside[\s\S]*?<\/aside>)/)?.[1];
    assert.ok(aside);
    assert.doesNotMatch(aside, /Reverse dependencies|Transitive dependency/);
    assert.ok(aside.includes(`${module.dependencies[0].key}</button>`));
    assert.match(aside, /<pre[^>]*>&lt;script/);
  });

  await t.test(
    "module extensions link to repository details only for unique used_repos matches",
    async () => {
      const { root } = snapshot;
      const aside = output({ snapshot, selected: root }).split("</main>")[1];
      assert.match(aside, /&lt;root><\/h2>/);
      assert.match(aside, />Dependencies<\/h3>.*build_tools@_.*>Module extensions<\/h3>/s);
      assert.doesNotMatch(aside, /<details\b[^>]*\sopen\b/);
      assert.match(
        aside,
        /@@build_tools\+\/\/:extensions.bzl%tools.*unexpanded: true.*used_repos.*jq_linux_arm64/s,
      );
      assert.doesNotMatch(aside, /bazel mod show_repo<\/button>/);
      const loading = output({ snapshot, selected: root, busy: "repos" }).split("</main>")[1];
      assert.match(loading, /Running .*bazel mod show_repo.*jq_linux_arm64/s);
      const unused = {
        ...root,
        extensionUsages: [{ key: "tools", used_repos: [], unused_repos: ["jq"] }],
      };
      assert.doesNotMatch(output({ snapshot, selected: unused, busy: "repos" }), /show_repo/);
      assert.doesNotMatch(aside, /Explain|tablist|Apparent name|Repository rule/);
      const repos = await invoke<ModuleRepo[]>("get_module_repos", {
        workspace,
        moduleKey: root.key,
      });
      function panel(result: ModulesState["repos"], usages = root.extensionUsages) {
        return output({
          snapshot,
          selected: { ...root, extensionUsages: usages },
          repos: result,
        }).split("</main>")[1];
      }
      const html = panel(repos);
      assert.match(html, />used_repos<\/h4>/);
      assert.doesNotMatch(html, /<table|Repository details|http_file/);
      assert.match(html, /@@build_tools\+\/\/:extensions.bzl%tools/);
      assert.match(html, /<button[^>]*aria-pressed="false"[^>]*>\s*<span[^>]*>jq_linux_arm64/);
      const unmatched = panel([]);
      assert.match(unmatched, /jq_linux_arm64/);
      assert.doesNotMatch(unmatched, /aria-pressed/);
      const error = panel({ error: "unavailable" });
      assert.match(error, /Retry/);
      assert.match(error, /jq_linux_arm64/);
      assert.doesNotMatch(error, /http_file/);
      const ambiguous = panel(repos, [
        ...root.extensionUsages!,
        { key: "other", used_repos: ["jq_linux_arm64"] },
      ]);
      assert.match(ambiguous, /Multiple matches/);
      assert.doesNotMatch(ambiguous, /aria-pressed/);
      assert.doesNotMatch(panel([...repos, ...repos]), /aria-pressed/);
      const tools = snapshot.root.dependencies.find((n) => n.key === "build_tools@_");
      assert.ok(tools);
      const sub = await invoke<ModuleRepo[]>("get_module_repos", {
        workspace,
        moduleKey: tools.key,
      });
      const both = panel(
        [...repos, ...sub],
        [{ key: "tools", used_repos: ["jq_linux_arm64", "jq_linux_amd64"] }],
      );
      assert.equal(both.match(/aria-pressed="false"/g)?.length, 2);
      const extras = panel(sub, tools.extensionUsages);
      assert.match(extras, /jq_linux_amd64.*unused_repos.*jq_linux_s390x/s);
      assert.equal(extras.match(/aria-pressed=/g)?.length, 1);
    },
  );

  await t.test("repository details show the original name and show_repo fields", async () => {
    const { default: RepositoryDetails } = await load("/src/lib/RepositoryDetails.svelte");
    const [repo] = await invoke<ModuleRepo[]>("get_module_repos", {
      workspace,
      moduleKey: snapshot.root.key,
    });
    const { body } = render(RepositoryDetails, { props: { repo, onclose: () => {} } });
    assert.match(body, /aria-label="Repository details"/);
    assert.match(
      body,
      /jq_linux_arm64<\/h2>.*@jq.*http_file.*build_tools\+\+tools\+jq_linux_arm64.*http.bzl/s,
    );
  });
});
