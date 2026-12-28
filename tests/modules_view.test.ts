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
  const module = snapshot.modules.find((node) => node.direct && node.dependencies.length);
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

  await t.test(
    "Module extensions counts usages per module, including those without use_repo",
    () => {
      const root = {
        ...snapshot.root,
        dependencies: [module.key],
        extensionUsages: [{ key: "tools", used_repos: ["a", "b", "c"] }, { key: "other" }],
      };
      const html = output({ snapshot: { ...snapshot, root } });
      assert.match(html, />Module extensions<\/th>/);
      assert.match(html, />root<\/td>\s*<td[^>]*>1<\/td>\s*<td[^>]*>2<\/td>/);
      assert.match(html, />direct<\/td>\s*<td[^>]*>\d+<\/td>\s*<td[^>]*>0<\/td>/);
    },
  );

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
    assert.match(main, /<table[^>]*aria-label="Module dependencies"/);
    assert.equal(main.match(/data-list-row/g)?.length, snapshot.root.dependencies.length + 1);
    assert.ok(main.includes(`aria-label="Expand ${module.key}"`));
    assert.ok(main.includes(`>${module.key}</button>`));
    assert.equal(main.match(/aria-expanded="true"/g)?.length, 1);
    assert.match(main, /<button[^>]*data-list-row[^>]*aria-pressed="true"/);
    assert.match(aside, /role="status"[^>]*>[\s\S]*Bazel returned a partial explanation/);
    assert.match(aside, /<details[^>]*>[\s\S]*Show Bazel output[\s\S]*Explain extension failed/);
    assert.match(aside, /<pre[^>]*>&lt;root> -> dependency@1<\/pre>/);
  });

  await t.test("inspector links to the root, including a cycle back to root", () => {
    const root = { ...snapshot.root, key: "workspace@1", name: "my_project", version: "1.2.3" };
    const selected = {
      ...module,
      requiredBy: [root.key],
      dependencies: [...module.dependencies, root.key],
    };
    const html = output({
      snapshot: { ...snapshot, root, modules: [selected] },
      selected,
      explanation: { text: "<script>example</script>", warning: null },
    });
    const aside = html.match(/<\/main>\s*(<aside[\s\S]*?<\/aside>)/)?.[1];
    assert.ok(aside);
    assert.equal(aside.match(/>my_project@1\.2\.3<\/button>/g)?.length, 2);
    assert.ok(aside.includes(`${module.dependencies[0]}</button>`));
    assert.match(aside, /<pre[^>]*>&lt;script/);
  });

  await t.test(
    "root inspector and extension rows use the captured Bazel names and rule",
    async () => {
      const { root } = snapshot;
      const aside = output({ snapshot, selected: root }).split("</main>")[1];
      assert.match(aside, /parcel_desk@0.1.0/);
      assert.match(aside, />Module extensions<\/button>/);
      assert.doesNotMatch(aside, /Explain/);
      const { default: Extensions } = await load("/src/lib/ModuleExtensions.svelte");
      const repos = await invoke<ModuleRepo[]>("get_module_repos", {
        workspace,
        moduleKey: root.key,
      });
      function panel(result: ModulesState["repos"], usages = root.extensionUsages) {
        return render(Extensions, {
          props: {
            view: {
              ...emptyModulesState(),
              selected: { ...root, extensionUsages: usages },
              repos: result,
            },
            disabled: false,
            onrepos: () => {},
          },
        }).body;
      }
      const html = panel(repos);
      assert.match(html, />use_repo<\/h3>/);
      assert.match(html, /Original name.*Apparent name.*Repository rule/s);
      assert.match(html, /@@build_tools\+\/\/:extensions.bzl%tools/);
      assert.match(
        html,
        /jq_linux_arm64.*@jq.*http_file.*build_tools\+\+tools\+jq_linux_arm64.*http.bzl/s,
      );
      const error = panel({ error: "unavailable" });
      assert.match(error, /Retry/);
      assert.match(error, /jq_linux_arm64/);
      assert.doesNotMatch(error, /http_file/);
      const ambiguous = panel(repos, [
        ...root.extensionUsages!,
        { key: "other", used_repos: ["jq_linux_arm64"] },
      ]);
      assert.match(ambiguous, /Multiple matches/);
      assert.doesNotMatch(ambiguous, /@jq|http_file/);
      assert.doesNotMatch(panel([...repos, ...repos]), /@jq|http_file/);
      const tools = snapshot.modules.find((n) => n.key === "build_tools@_");
      assert.ok(tools);
      const sub = await invoke<ModuleRepo[]>("get_module_repos", {
        workspace,
        moduleKey: tools.key,
      });
      assert.match(
        panel(sub, tools.extensionUsages),
        /@jq_linux_amd64.*unused_repos.*jq_linux_s390x/s,
      );
    },
  );
});
