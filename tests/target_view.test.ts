import { test } from "node:test";
import assert from "node:assert/strict";
import type {
  BuildPlan,
  Target,
  TargetAction,
  TargetDetail,
  TargetIndex,
} from "../src/lib/types.ts";
import { buildTree, packageContents, splitLabel } from "../src/lib/model.ts";
import { createSvelteHarness } from "./svelte.ts";

const PARSER: Target = {
  label: "//app/lib:parser",
  pkg: "app/lib",
  name: "parser",
  ruleClass: "java_library",
  location: null,
};
const HELPER: Target = {
  label: "//app/lib:helper",
  pkg: "app/lib",
  name: "helper",
  ruleClass: "cc_library",
  location: null,
};
const INDEX: TargetIndex = {
  meta: { fetchedAt: 1, status: "ok" },
  targets: [PARSER, HELPER],
};
const DETAIL: TargetDetail = {
  target: PARSER,
  attributes: {},
  outputs: [],
  status: "ok",
};
const output = "bazel-out/k8-fastbuild/bin/app/lib/libparser.jar";
const CONFIGURED: BuildPlan = {
  configuration: { mnemonic: "k8-fastbuild", checksum: "0123456789abcdef0123" },
  transitions: {
    deps: [
      { label: "//app/lib:helper", attribute: "deps", transition: null },
      { label: "//tools:protoc", attribute: "tools", transition: "exec" },
    ],
    depsTruncated: false,
  },
  artifacts: {
    outputs: [[output, false]],
    runfiles: [["app/data.json", true]],
    outputCount: 1,
    runfileCount: 1,
    launcher: null,
  },
  actions: {
    actions: [
      makeAction({ inputs: ["app/Parser.java"] }),
      makeAction({ output: "aux.jar", mnemonic: "SourceJar" }),
    ],
    truncated: false,
  },
  warnings: [],
};

function makeAction(overrides: Partial<TargetAction> = {}): TargetAction {
  const output = overrides.output ?? "bazel-out/k8-fastbuild/bin/app/lib/libparser.jar";
  return {
    output,
    mnemonic: "Javac",
    owner: PARSER.label,
    arguments: [],
    inputs: [],
    inputsTruncated: false,
    outputs: [output],
    environmentVariables: [],
    configuration: null,
    executionPlatform: "",
    ...overrides,
  };
}

test("TargetView renders target details", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: TargetView } = await load("/src/lib/TargetView.svelte");

  interface ViewOptions {
    plan?: BuildPlan;
    planError?: string;
    flags?: string;
    history?: boolean;
    target?: Target;
    index?: TargetIndex;
    detail?: TargetDetail;
  }

  function view(options: ViewOptions = {}): string {
    return render(TargetView, {
      props: {
        targets: new Map((options.index ?? INDEX).targets.map((t) => [t.label, t])),
        detail: options.detail ?? { ...DETAIL, target: options.target ?? PARSER },
        plan: options.plan ?? null,
        planError: options.planError ?? null,
        loading: false,
        flags: options.flags ?? "",
        runs: options.history
          ? new Map([["build " + PARSER.label, [{ id: "last", exitCode: 0 }]]])
          : new Map(),
        wsRoot: "/ws",
        onselect: () => {},
        onrun: () => {},
        onopenflags: () => {},
        onapply: () => {},
      },
    }).body.replace(/<!--[\s\S]*?-->/g, "");
  }

  await t.test(
    "one surface connects the configured target to its actions and default outputs",
    () => {
      const html = view({ plan: CONFIGURED });
      assert.equal((html.match(/role="tab"/g) ?? []).length, 2);
      assert.match(html, /aria-selected="true"[^>]*>Build plan</);
      assert.match(html, /aria-selected="false"[^>]*>Definition</);
      assert.match(html, /1 of 2 loaded actions/);
      for (const part of [
        "Edit build flags",
        "k8-fastbuild",
        "Direct deps",
        "Action graph",
        "Parser.java",
        "Javac",
        "libparser.jar",
        "Default outputs",
        "Runfiles",
        "Java archive",
        "Browse loaded actions",
      ]) {
        assert.ok(html.includes(part), part);
      }
      assert.match(html, /aria-label="libparser.jar · Default output · Show details"/);
      assert.ok(html.indexOf("k8-fastbuild") < html.indexOf("Javac"));
      assert.ok(html.indexOf("Parser.java") < html.indexOf("Javac"));
      assert.ok(html.indexOf("Default outputs") < html.indexOf("Action graph"));
      assert.ok(html.indexOf(">Javac<") < html.lastIndexOf(">libparser.jar<"));
      assert.doesNotMatch(html, /data.json|SourceJar|Other actions/);
    },
  );

  await t.test("the initial plan leaves history and inspection controls out of the graph", () => {
    const html = view({ plan: CONFIGURED, history: true });
    assert.match(html, /Recent local build commands/);
    const plan = html.slice(html.indexOf('id="target-panel-plan"'));
    assert.doesNotMatch(
      plan,
      /Recent local|Last build|Default flags|0123456789|Copy configuration hash/,
    );
    assert.doesNotMatch(plan, /class="row wrap context|Click −|Select a file or action/);
    assert.match(plan, /Find a file or action/);
    assert.match(view({ plan: CONFIGURED, flags: "--config=opt" }), /--config=opt/);
  });

  await t.test("the plan omits empty dependency and runfile controls", () => {
    const html = view({
      plan: {
        ...CONFIGURED,
        transitions: { deps: [], depsTruncated: false },
        artifacts: { ...CONFIGURED.artifacts!, runfiles: [], runfileCount: 0 },
      },
    });
    assert.doesNotMatch(html, /Direct deps|Runfiles/);
    assert.match(html, /libparser.jar/);
  });

  await t.test("missing input records are identified even when none fit in the response", () => {
    const html = view({
      plan: {
        ...CONFIGURED,
        actions: { actions: [makeAction({ inputsTruncated: true })], truncated: false },
      },
    });
    assert.match(html, /Partial inputs/);
    assert.doesNotMatch(html, /0 inputs/);
  });

  await t.test("a broad fan-in keeps a graph with an explicit connection list", () => {
    const deps = Array.from({ length: 99 }, (_, i) =>
      makeAction({ output: `bazel-out/opt/${i}.o`, inputs: [`src/${i}.cc`] }),
    );
    const link = makeAction({ mnemonic: "CppLink", inputs: deps.map((a) => a.output) });
    const html = view({
      plan: { ...CONFIGURED, actions: { actions: [...deps, link], truncated: false } },
    });
    assert.match(html, /class="canvas/);
    assert.match(html, /5 of 100 loaded actions/);
    assert.match(html, /4 of 99 inputs shown/);
    assert.match(html, /Inputs &amp; uses/);
    assert.doesNotMatch(html, />Back<|Reset graph|class="ledger/);
  });

  await t.test("node details and branch expansion have independent buttons", () => {
    const link = makeAction({ mnemonic: "CppLink", inputs: ["bazel-out/app/lib.a", "main.cc"] });
    const html = view({ plan: { ...CONFIGURED, actions: { actions: [link], truncated: false } } });
    const buttons = html.match(/<button [^>]*aria-expanded="false"[^>]*>/g) ?? [];
    const labels = (name: string) =>
      buttons
        .map((tag) => tag.match(/aria-label="([^"]+)"/)?.[1])
        .filter((label) => label?.startsWith(name + " · "))
        .map((label) => label?.split(" · ").at(-1));
    assert.deepEqual(labels("lib.a"), ["Show details", "Show producer"]);
    assert.deepEqual(labels("CppLink"), ["Show details", "Show connections"]);
    assert.deepEqual(labels("main.cc"), ["Show details"]);
    assert.doesNotMatch(html, /aria-label="Node details"/);
    assert.doesNotMatch(html, />Back<|Reset graph|Collapse all/);
  });

  await t.test("targets without graph roots explain why and offer the available actions", () => {
    const artifacts = {
      outputs: [],
      outputCount: 0,
      runfileCount: 0,
      runfiles: [],
      launcher: null,
    };
    const html = view({ plan: { ...CONFIGURED, artifacts } });
    assert.match(html, /No default outputs reported/);
    assert.match(html, />Browse loaded actions</);
    const source = view({
      plan: {
        ...CONFIGURED,
        artifacts: { ...artifacts, outputs: [["config.json", true]], outputCount: 1 },
      },
    });
    assert.match(source, /Source files have no generating action/);
  });

  await t.test(
    "configuration progress, flags, partial plans and errors stay with the target",
    () => {
      assert.match(view(), /Resolving configuration/);
      assert.match(view({ flags: "--config=opt" }), /--config=opt/);
      assert.match(view({ planError: "bad flag" }), /bad flag/);
      const partial = view({
        plan: {
          ...CONFIGURED,
          configuration: null,
          actions: undefined,
          warnings: ["missing actions"],
        },
      });
      assert.match(partial, /No configuration/);
      assert.match(partial, /missing actions/);
      assert.match(partial, /libparser.jar/);
      assert.match(
        view({ plan: { ...CONFIGURED, actions: { actions: [], truncated: true } } }),
        /Only part of the action graph/,
      );
    },
  );

  await t.test("definition retains attributes and declared outs during analysis", () => {
    const html = view();
    assert.match(html, />Attributes</);
    assert.match(html, />outs</);
    assert.doesNotMatch(html, /flag-bar/);
    assert.doesNotMatch(html, /configured-section/);

    const withOuts = view({
      detail: {
        ...DETAIL,
        outputs: ["app/lib/libparser.jar"],
      },
    });
    assert.ok(withOuts.includes("libparser.jar"));
  });

  await t.test("Definition links each help button to its collapsed plain text", () => {
    const html = view({
      detail: {
        ...DETAIL,
        attributes: {
          srcs: {
            labels: [],
            files: ["app/lib/Parser.java"],
            doc: "Use <filename>.\n  Keep indentation.",
          },
          data: { labels: [], files: [], doc: "Runtime files." },
        },
      },
    });
    assert.match(
      html,
      /<dt>srcs\s*<button [^>]*aria-label="Documentation for srcs" aria-expanded="false" aria-controls="attribute-doc-srcs"/,
    );
    assert.match(
      html,
      /Parser\.java.*?id="attribute-doc-srcs"[^>]* hidden="">Use &lt;filename>\.\n  Keep indentation\.<\/div>/s,
    );
    assert.match(html, /id="attribute-doc-data"[^>]* hidden="">Runtime files\.<\/div>/);
    assert.doesNotMatch(html, /Documentation for (deps|outs)/);
    assert.doesNotMatch(view(), /attribute-doc/);
  });

  await t.test("header shows the label, rule class, and relative source location", () => {
    const html = view({
      target: {
        ...PARSER,
        location: { file: "/ws/app/lib/BUILD.bazel", line: 14 },
      },
    });
    assert.match(html, /<h1>\/\/app\/lib:parser<\/h1>/);
    assert.ok(html.includes(PARSER.ruleClass));
    assert.match(html, />\s*app\/lib\/BUILD\.bazel:14\s*</);

    assert.ok(!view().includes("BUILD.bazel"));
  });

  await t.test("a test_suite target offers Test as the primary action", () => {
    assert.match(view({ target: { ...PARSER, ruleClass: "test_suite" } }), />Test<\/button>/);
    assert.match(view({ target: { ...PARSER, ruleClass: "cc_library" } }), />Build<\/button>/);
  });

  await t.test("attributes render without the label filter and keep Show more", () => {
    const html = view({ plan: CONFIGURED });
    assert.ok(!html.includes("relation-filter"));
    assert.ok(!html.includes("Filter labels"));
    assert.ok(!html.includes("No matching"));
    assert.ok((html.match(/>None</g) ?? []).length >= 4);

    const deps = Array.from({ length: 14 }, (_, i) => ({
      label: `//dep:lib${String(i).padStart(2, "0")}`,
      pkg: "dep",
      name: `lib${String(i).padStart(2, "0")}`,
      ruleClass: "cc_library",
      location: null,
    }));
    const MANY: TargetDetail = {
      ...DETAIL,
      attributes: {
        attrdeps: { labels: deps.map((dep) => dep.label), files: [], doc: null },
        srcs: {
          labels: [],
          doc: null,
          files: Array.from(
            { length: 18 },
            (_, i) => `app/lib/file${String(i).padStart(2, "0")}.ts`,
          ),
        },
      },
    };
    const manyHtml = render(TargetView, {
      props: {
        targets: new Map([...INDEX.targets, ...deps].map((t) => [t.label, t])),
        detail: MANY,
        plan: null,
        planError: null,
        flags: "",
        wsRoot: "/ws",
        onselect: () => {},
        onapply: () => {},
      },
    }).body.replace(/<!--[\s\S]*?-->/g, "");

    function ddFor(name: string): string {
      const start = manyHtml.indexOf(`<dt>${name}</dt>`);
      assert.ok(start !== -1, `missing attribute ${name}`);
      const ddStart = manyHtml.indexOf("<dd>", start);
      const ddEnd = manyHtml.indexOf("</dd>", ddStart);
      return manyHtml.slice(ddStart, ddEnd);
    }

    const depsDd = ddFor("attrdeps");
    assert.equal((depsDd.match(/class="chip"/g) ?? []).length, 12);
    assert.match(depsDd, /\+2 more/);
    assert.match(depsDd, /aria-expanded="false"/);

    const srcsDd = ddFor("srcs");
    assert.equal((srcsDd.match(/<button class="chip" title="Trace /g) ?? []).length, 16);
    assert.match(srcsDd, /\+2 more/);
    assert.match(srcsDd, /aria-expanded="false"/);

    assert.match(ddFor("data"), />None</);
    assert.match(ddFor("deps"), />None</);
  });
});

test("Run dialog completes targets freely and explains only direct package wildcards", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: RunDialog } = await load("/src/lib/RunDialog.svelte");
  function dialog(pattern: string, notice?: string) {
    return render(RunDialog, {
      props: {
        cmd: "build",
        pattern,
        flags: "",
        notice,
        targetIndex: null,
        canRun: () => true,
        onrun: () => {},
        onclose: () => {},
      },
    }).body;
  }

  const html = dialog("//app/...");
  const field = html.match(/<input[^>]*aria-label="Target pattern"[^>]*>/)?.[0] ?? "";
  assert.match(field, /role="combobox"/);
  assert.ok(html.includes("bazel build //app/..."));
  assert.doesNotMatch(html, /class="button button-primary"[^>]*disabled/);
  assert.doesNotMatch(html, /notice--warning/);

  const withNotice = dialog("//app/...", "Recorded flags are unavailable.");
  assert.match(withNotice, /class="notice notice--warning"/);
  assert.ok(withNotice.includes("Recorded flags are unavailable."));

  for (const pattern of ["//:all", "//app:all", "//app:*", "//app:all-targets"]) {
    const html = dialog(pattern);
    assert.ok(
      html.includes(
        "Zelith only lists targets in your workspace scope. Bazel may build or test unlisted targets in this package.",
      ),
    );
  }
  for (const pattern of [
    "//...",
    "//app/...",
    "//...:all",
    "//app/...:all",
    "//app/...:*",
    "//app/...:all-targets",
    "//app:parser",
    "//app:individual/...",
  ]) {
    assert.doesNotMatch(dialog(pattern), /class="view-meta"/);
  }
});

test("PackageView lists direct package targets and hides actions for grouping folders", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: PackageView } = await load("/src/lib/PackageView.svelte");

  function indexedTarget(label: string, ruleClass = "cc_library"): Target {
    return { label, ...splitLabel(label), ruleClass, location: null };
  }

  // The view renders the same projection AppView builds from a tree node.
  function output(targets: readonly Target[], pkg = ""): string {
    const node = buildTree(targets).byPath.get(pkg);
    assert.ok(node, `no package node for //${pkg}`);
    return render(PackageView, {
      props: {
        pkg: packageContents(node),
        onfolder: () => {},
        onselect: () => {},
        onrun: () => {},
        onopenflags: () => {},
      },
    })
      .body.replace(/<!--[\s\S]*?-->/g, "")
      .replace(/\s+/g, " ");
  }

  const MIXED: Target[] = [
    indexedTarget("//app:all_tests", "test_suite"),
    indexedTarget("//app/lib:deep"),
    indexedTarget("//:root"),
  ];

  await t.test("the root lists only its direct targets", () => {
    const html = output(MIXED);
    assert.match(html, /<h1[^>]*>\/\/:all<\/h1>/);
    assert.match(html, />\s*1 discovered target\s*</);
    assert.ok(html.includes(">:root</button>"));
    assert.doesNotMatch(html, />:all_tests</);
    assert.doesNotMatch(html, />:deep</);
    assert.doesNotMatch(html, /sub-switch/);
    assert.doesNotMatch(html, /aria-pressed/);
    assert.match(html, />Build<\/button>/);
  });

  await t.test("a package lists direct targets and picks Test for a test_suite", () => {
    const html = output(MIXED, "app");
    assert.match(html, /<h1[^>]*>\/\/app:all<\/h1>/);
    assert.match(html, />\s*1 discovered target\s*</);
    assert.ok(
      html.includes(
        "Zelith only lists targets in your workspace scope. Bazel may build or test unlisted targets in this package.",
      ),
    );
    assert.ok(html.includes(">:all_tests</button>"));
    // //app/lib:deep is a descendant, not a direct target.
    assert.doesNotMatch(html, />:deep</);
    assert.doesNotMatch(html, />:root</);
    assert.doesNotMatch(html, /sub-switch/);
    assert.doesNotMatch(html, /aria-pressed/);
    assert.match(html, />Test<\/button>/);
  });

  await t.test("a grouping-only folder shows no rows or package actions", () => {
    const html = output([indexedTarget("//app/lib:deep"), indexedTarget("//app/web:ui")], "app");
    // //app:all may not name a real Bazel package, so no actions are offered.
    assert.match(html, /<h1[^>]*>\/\/app:all<\/h1>/);
    assert.match(html, />1 target in tree</);
    assert.match(html, /No targets discovered directly at this path\./);
    assert.ok(html.includes('title="//app/lib"'));
    assert.ok(html.includes('title="//app/web"'));
    assert.doesNotMatch(html, /<tr class="selectable"/);
    assert.doesNotMatch(html, /action-pair/);
    assert.doesNotMatch(html, />Build<\/button>|>Test<\/button>/);
    assert.doesNotMatch(html, />:deep</);
    assert.doesNotMatch(html, />:ui</);
  });

  await t.test("more than 500 rows truncate with a notice", () => {
    const targets = Array.from({ length: 501 }, (_, i) =>
      indexedTarget(`//app:t${String(i).padStart(4, "0")}`),
    );
    const html = output(targets, "app");
    assert.equal((html.match(/<tr class="selectable"/g) ?? []).length, 500);
    assert.match(
      html,
      /Showing first 500 of 501 targets — press (?:Ctrl\+K|⌘K) to find a target\./,
    );

    const exactHtml = output(targets.slice(0, 500), "app");
    assert.equal((exactHtml.match(/<tr class="selectable"/g) ?? []).length, 500);
    assert.doesNotMatch(exactHtml, /Showing first 500/);
  });
});

test("Tree lists collapsed directories before root targets", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: Tree } = await load("/src/lib/Tree.svelte");

  const index: TargetIndex = {
    meta: { fetchedAt: 1, status: "ok" },
    targets: [
      {
        label: "//outer/inner:t",
        ...splitLabel("//outer/inner:t"),
        ruleClass: "cc_library",
        location: null,
      },
      { label: "//real:t", ...splitLabel("//real:t"), ruleClass: "cc_library", location: null },
      { label: "//:r", ...splitLabel("//:r"), ruleClass: "cc_library", location: null },
    ],
  };
  const html = render(Tree, {
    props: { root: buildTree(index.targets).root, selection: null, onselect: () => {} },
  })
    .body.replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\s+/g, " ");

  // Collapsed dirs hide their children; the root package's own target still
  // renders as a depth-zero leaf.
  assert.equal((html.match(/tree-row target/g) ?? []).length, 1);
  assert.match(html, /<span class="dim">:<\/span>r/);
  assert.match(html, /\/\/:r \(cc_library\)/);
  assert.deepEqual(
    [...html.matchAll(/title="([^"]+)"/g)].map((match) => match[1]),
    ["//outer", "//real", "//:r (cc_library)"],
  );
});
