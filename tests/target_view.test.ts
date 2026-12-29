import { previewActions as actionPage } from "../src/preview/actions.ts";
import type { CapturedAction } from "../src/preview/actions.ts";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { SessionView } from "../src/lib/session.ts";
import type {
  ConfiguredTarget,
  PackageTarget,
  Target,
  TargetContext,
  TargetDetail,
  TargetIndex,
  TargetTabData,
  TargetTab,
} from "../src/lib/types.ts";
import { buildTree, packageContents, splitLabel } from "../src/lib/model.ts";
import { createHtmlParser } from "./svelte-dom.ts";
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
  ruleClassInfo: null,
  attributes: [],
  ruleOutput: [],
  status: "ok",
};
const RULE = {
  ruleName: "java_library",
  docString: "Compiles **Java**.",
  originKey: { name: "_java_library", file: "//rules:java.bzl" },
};
const NORMAL = { mnemonic: "k8-fastbuild", checksum: "0123456789abcdef0123", isTool: false };
const EXEC = { mnemonic: "k8-opt-exec", checksum: "a1b2c3def5678", isTool: true };
const CONFIGURED: ConfiguredTarget = {
  inputs: [
    { label: HELPER.label, ...NORMAL },
    { label: "//tools:protoc", ...EXEC },
  ],
  configuration: {
    id: 1,
    mnemonic: "k8-fastbuild",
    platformName: "k8",
    checksum: "0123456789abcdef0123",
    isTool: false,
    fragments: [],
    fragmentOptions: [],
  },
  attributes: [{ name: "stamp", value: -1 }],
};

function makeAction(overrides: Partial<CapturedAction> = {}): CapturedAction {
  const output = overrides.output ?? "bazel-out/k8-fastbuild/bin/app/lib/libparser.jar";
  return {
    output,
    mnemonic: "Javac",
    owner: PARSER.label,
    arguments: [],
    inputs: [],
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
    tabData?: TargetTabData | null;
    tabError?: string | null;
    tab?: TargetTab;
    targetBuild?: SessionView["targetBuild"];
    flags?: string;
    target?: Target;
    index?: TargetIndex;
    detail?: TargetDetail;
    canLoadExternal?: boolean;
  }

  const parse = createHtmlParser(t);
  function viewProps(options: ViewOptions) {
    return {
      target: options.detail?.target ?? options.target ?? PARSER,
      canLoadExternal: options.canLoadExternal,
      index: options.index ?? INDEX,
      detail: options.detail ?? { ...DETAIL, target: options.target ?? PARSER },
      tabData: options.tabData ?? null,
      tabError: options.tabError ?? null,
      tab: options.tab ?? "definition",
      targetBuild: options.targetBuild ?? null,
      flags: options.flags ?? "",
      wsRoot: "/ws",
      onselect: () => {},
      onrun: () => {},
      onopenflags: () => {},
      ontab: () => {},
      onshowbuild: () => {},
      onapply: () => {},
    };
  }

  function view(options: ViewOptions = {}): string {
    return render(TargetView, { props: viewProps(options) }).body.replace(/<!--[\s\S]*?-->/g, "");
  }

  interface TargetClient {
    flushSync(): void;
    mountTargetView(
      props: Omit<ReturnType<typeof viewProps>, "onselect"> & {
        onselect(label: string, context?: TargetContext): void;
      },
    ): () => Promise<void>;
  }
  async function loadTargetDom() {
    const { createSvelteDom } = await import("./svelte-dom.ts");
    return createSvelteDom<TargetClient>(
      t,
      new URL("./fixtures/target_view_client.js", import.meta.url),
    );
  }
  let mounted: ReturnType<typeof loadTargetDom> | undefined;
  async function showTarget(
    child: TestContext,
    options: ViewOptions,
    overrides: Partial<Parameters<TargetClient["mountTargetView"]>[0]> = {},
  ) {
    mounted ??= loadTargetDom();
    const dom = await mounted;
    child.after(dom.client.mountTargetView({ ...viewProps(options), ...overrides }));
    return dom;
  }

  function attributeRows(html: string) {
    return new Map(
      [...parse(html).querySelectorAll("dt")].map((term) => [
        term.firstChild?.textContent?.trim(),
        { term, value: term.nextElementSibling },
      ]),
    );
  }

  await t.test(
    "Definition links external dependencies without an indexed rule class",
    async (t) => {
      const deps = (canLoadExternal: boolean): ViewOptions => ({
        canLoadExternal,
        detail: {
          ...DETAIL,
          attributes: [
            {
              name: "deps",
              inputs: [{ label: "@@other+//:lib" }, { label: "//tools:protoc" }],
              explicitlySpecified: true,
            },
          ],
        },
      });
      const selected: string[] = [];
      const label = "@@other+//:lib";
      const tool = "//tools:protoc";
      const recordSelection = (label: string) => selected.push(label);

      await t.test("unavailable dependencies remain inert labels", async (t) => {
        const { document, window } = await showTarget(t, deps(false), {
          onselect: recordSelection,
        });
        for (const value of [label, tool]) {
          const chip = document.querySelector(`span[title="${value}"]`);
          assert.ok(chip instanceof window.HTMLElement);
          assert.equal(chip.textContent.trim(), value);
          chip.click();
        }
        assert.deepEqual(selected, []);
      });

      const { document, window } = await showTarget(t, deps(true), { onselect: recordSelection });
      const external = [...document.querySelectorAll("button")].find(
        (button) => button.title === label,
      );
      assert.ok(external);
      external.click();
      const unindexed = document.querySelector(`span[title="${tool}"]`);
      assert.ok(unindexed instanceof window.HTMLElement);
      assert.equal(unindexed.textContent.trim(), tool);
      unindexed.click();
      assert.deepEqual(selected, [label]);
    },
  );

  await t.test("Rule class precedes Definition, which remains selected by default", () => {
    const current = (html: string) =>
      parse(html)
        .querySelector('[role="tab"][aria-selected="true"]')
        ?.firstChild?.textContent?.trim();
    const definition = parse(view());
    assert.deepEqual(
      [...definition.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent.trim()),
      ["Rule class", "Definition", "Configured", "Actions"],
    );
    assert.equal(current(view()), "Definition");
    assert.match(definition.textContent, /Attributes/);
    assert.doesNotMatch(definition.textContent, /Direct dependencies/);
    assert.ok(
      ![...definition.querySelectorAll("h2")].some((heading) =>
        heading.textContent.trim().startsWith("Actions"),
      ),
    );
    assert.match(
      parse(view({ tab: "ruleClass" })).textContent,
      /Bazel did not return rule class information/,
    );
    const configured = view({ tab: "configured" });
    assert.equal(current(configured), "Configured");
    assert.match(parse(configured).textContent, /Loading configuration…/);

    const actions = view({ tab: "actions", tabData: { actions: actionPage([]) } });
    assert.equal(current(actions), "Actions");
    assert.match(parse(actions).textContent, /None/);
    assert.doesNotMatch(parse(actions).textContent, /Attributes/);
  });

  await t.test("Rule class preserves Bazel field names, nested values and attribute order", () => {
    const html = view({
      tab: "ruleClass",
      detail: {
        ...DETAIL,
        ruleClassInfo: {
          ...RULE,
          attribute: [
            { name: "tags", nativelyDefined: true },
            {
              name: "deps",
              type: "LABEL_LIST",
              nonconfigurable: true,
              providerNameGroup: [
                { providerName: ["JavaInfo"], originKey: [{ name: "JavaInfo", file: "<native>" }] },
              ],
              docString: "Use `JavaInfo`.",
            },
            { name: "exports", type: "LABEL_LIST" },
          ],
        },
      },
    });
    const panel = html.slice(html.indexOf('role="tabpanel"'));
    const text = panel.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
    assert.ok(text.includes("ruleName java_library docString"));
    assert.ok(panel.includes("Compiles <strong>Java</strong>."));
    assert.ok(panel.includes("Use <code>JavaInfo</code>."));
    assert.ok(text.includes("originKey name _java_library file //rules:java.bzl"));
    assert.ok(text.includes("attribute (3) name type"));
    assert.ok(text.includes("name tags nativelyDefined true name deps type LABEL_LIST"));
    assert.ok(text.includes("nonconfigurable true providerNameGroup providerName JavaInfo"));
    assert.ok(text.includes("originKey name JavaInfo file &lt;native>"));
    assert.ok(text.includes("name exports type LABEL_LIST"));
    assert.doesNotMatch(text, /\[\d+\]/);
    assert.equal(panel.match(/<details\b/g)?.length, 2);
    assert.doesNotMatch(panel, /flag-bar|Show defaults|Rule outputs|Defined in/);
  });

  await t.test("flag indicators mark the expensive tabs only when flags apply", () => {
    const markedTabs = (html: string) =>
      [...parse(html).querySelectorAll('[role="tab"]')]
        .filter((tab) => tab.querySelector('[aria-hidden="true"]')?.textContent.trim() === "•")
        .map((tab) => tab.firstChild?.textContent?.trim());
    assert.deepEqual(markedTabs(view({ tab: "configured" })), []);
    assert.deepEqual(markedTabs(view({ tab: "configured", flags: "--config=opt" })), [
      "Configured",
      "Actions",
    ]);
  });

  await t.test("definition keeps an empty Rule outputs section without tab reads", () => {
    const html = view();
    assert.match(html, />Attributes</);
    assert.doesNotMatch(html, /<dt>/);
    assert.match(html, />Rule outputs<\/h2>.*?>None</s);
    assert.doesNotMatch(html, /flag-bar/);
    assert.doesNotMatch(html, /Direct dependencies/);
  });

  await t.test("keeps out and outs attributes separate from rule output labels", () => {
    const html = view({
      detail: {
        ...DETAIL,
        attributes: [
          { name: "out", value: "//app/lib:one", explicitlySpecified: true },
          {
            name: "outs",
            value: ["//app/lib:two"],
            explicitlySpecified: true,
          },
        ],
        ruleOutput: ["//app/lib:one", "//app/lib:two"],
      },
    });
    const attributes = attributeRows(html);
    assert.match(attributes.get("out")?.value?.textContent ?? "", /app\/lib:one/);
    assert.match(attributes.get("outs")?.value?.textContent ?? "", /app\/lib:two/);
    const root = parse(html);
    assert.ok(
      [...root.querySelectorAll("h2")].some(
        (heading) => heading.textContent.trim() === "Rule outputs",
      ),
    );
    const labels = [...root.querySelectorAll("button")].map((button) =>
      button.getAttribute("aria-label"),
    );
    assert.deepEqual(
      labels.filter((label) => label?.startsWith("Copy output label ")),
      ["Copy output label //app/lib:one", "Copy output label //app/lib:two"],
    );
  });

  await t.test(
    "Definition copies absolute source paths and keeps external labels as text",
    async (t) => {
      const { document, window } = await showTarget(t, {
        detail: {
          ...DETAIL,
          attributes: [
            {
              name: "srcs",
              inputs: [{ file: "app/lib/Parser.java" }, { file: "@other//:a.txt" }],
              explicitlySpecified: true,
            },
            {
              name: "data",
              inputs: [{ file: "assets/test data.txt" }],
              explicitlySpecified: true,
            },
          ],
        },
      });
      const writeText = t.mock.method(
        window.navigator.clipboard,
        "writeText",
        async (_path: string) => {},
      );
      const buttons = [...document.querySelectorAll("button")];
      const first = buttons.find(
        (button) =>
          button.getAttribute("aria-label") === "Copy absolute path /ws/app/lib/Parser.java",
      );
      const second = buttons.find(
        (button) =>
          button.getAttribute("aria-label") === "Copy absolute path /ws/assets/test data.txt",
      );
      assert.ok(first && second);
      assert.equal(first.textContent.trim(), "Parser.java");
      first.click();
      second.click();
      assert.deepEqual(
        writeText.mock.calls.map(({ arguments: [path] }) => path),
        ["/ws/app/lib/Parser.java", "/ws/assets/test data.txt"],
      );
      assert.ok(document.querySelector('[title="@other//:a.txt"]'));
      assert.ok(!document.querySelector('button[title="@other//:a.txt"]'));
    },
  );

  await t.test("Definition offers inline help only for attributes", async (t) => {
    const { document, client } = await showTarget(t, {
      detail: {
        ...DETAIL,
        ruleClassInfo: {
          ...RULE,
          attribute: [
            { name: "srcs", type: "LABEL_LIST", docString: "Use <filename>.\n  Keep indentation." },
            { name: "malloc", type: "LABEL" },
            { name: "data", docString: "Runtime files." },
          ],
        },
        attributes: [
          {
            name: "srcs",
            inputs: [{ file: "app/lib/Parser.java" }],
            explicitlySpecified: true,
          },
          { name: "malloc", inputs: [], explicitlySpecified: true },
          { name: "data", inputs: [], explicitlySpecified: true },
        ],
      },
    });
    const help = [...document.querySelectorAll("button")].filter((button) =>
      button.getAttribute("aria-label")?.startsWith("Documentation for "),
    );
    assert.deepEqual(
      help.map((button) => button.getAttribute("aria-label")),
      ["Documentation for srcs", "Documentation for malloc", "Documentation for data"],
    );
    for (const [index, name, type, description] of [
      [0, "srcs", "LABEL_LIST", "Keep indentation."],
      [1, "malloc", "LABEL", ""],
      [2, "data", "", "Runtime files."],
    ] as const) {
      const button = help[index];
      const term = button.closest("dt");
      assert.equal(term?.firstChild?.textContent?.trim(), name);
      assert.equal(button.getAttribute("aria-expanded"), "false");
      const ids = button.getAttribute("aria-controls")?.split(/\s+/u) ?? [];
      const controlled = ids.map((id) => document.getElementById(id));
      assert.equal(controlled.length, Number(Boolean(type)) + Number(Boolean(description)));
      const typeHint = controlled.find((element) => element && term?.contains(element));
      const doc = controlled.find(
        (element) => element && term?.nextElementSibling?.contains(element),
      );
      assert.equal(typeHint?.textContent.trim() ?? "", type);
      if (description) assert.ok(doc, `Missing controlled documentation for ${name}`);
      assert.ok(controlled.every((element) => element?.hasAttribute("hidden")));

      button.click();
      client.flushSync();
      assert.equal(button.getAttribute("aria-expanded"), "true");
      assert.ok(controlled.every((element) => element?.hasAttribute("hidden") === false));
      if (description) assert.ok(doc?.textContent.includes(description));
    }
    assert.ok(
      ![...parse(view()).querySelectorAll("button")].some((button) =>
        button.getAttribute("aria-label")?.startsWith("Documentation for "),
      ),
    );
  });

  await t.test(
    "renders query values in order, including empty values and stamp documentation",
    () => {
      const html = view({
        detail: {
          ...DETAIL,
          ruleClassInfo: {
            ...RULE,
            attribute: [{ name: "stamp", type: "INT", docString: ":::{warning}\nCache hits\n:::" }],
          },
          attributes: [
            { name: "hidden", value: 0, explicitlySpecified: false },
            { name: "stamp", value: -1, explicitlySpecified: true },
            { name: "testonly", value: false, explicitlySpecified: true },
            {
              name: "env",
              value: { KEY: "<file>" },
              explicitlySpecified: true,
            },
            { name: "tags", value: [], explicitlySpecified: true },
            { name: "outs", value: ["out"], explicitlySpecified: true },
          ],
        },
      });
      const root = parse(html);
      const rows = attributeRows(html);
      assert.match(root.textContent, /Show defaults/);
      assert.equal(root.querySelectorAll("dt").length, rows.size);
      assert.deepEqual([...rows.keys()], ["stamp", "testonly", "env", "tags", "outs"]);
      assert.equal(rows.get("stamp")?.value?.textContent.trim().startsWith("-1"), true);
      assert.equal(rows.get("testonly")?.value?.textContent.trim(), "false");
      assert.match(rows.get("env")?.value?.textContent ?? "", /KEY.*<file>/s);
      assert.equal(rows.get("tags")?.value?.textContent.trim(), "[]");
      assert.doesNotMatch(root.textContent, /Cache hits/);
      assert.ok(!root.querySelector("aside"));
    },
  );

  const { default: TargetDoc } = await load("/src/lib/TargetDoc.svelte");
  function renderDoc(text: string) {
    return render(TargetDoc, { props: { text } }).body.replace(/<!--[\s\S]*?-->/g, "");
  }

  await t.test("keeps all six heading levels outside paragraphs and Markdown lists", () => {
    for (const tag of ["h1", "h2", "h3", "h4", "h5", "h6"]) {
      const heading = `<${tag} id="section" onclick="bad()">Title</${tag}>`;
      const expected = `<${tag}>Title</${tag}>`;
      assert.equal(renderDoc(`<p>Intro${heading}`).trim(), `<p>Intro</p>${expected}`);
      assert.equal(renderDoc(`- Item\n${heading}`).trim(), `<ul><li>Item</li></ul>\n${expected}`);
    }
    assert.equal(renderDoc("<h7>Other</h7>").trim(), "&lt;h7>Other&lt;/h7>");
  });

  await t.test("renders a heading followed by a list with nested inline markup", () => {
    const doc = renderDoc("<h4>Maps</h4>\n<ul><li><code><var>city</var>.svg</code></li></ul>");
    assert.match(doc, /<h4>Maps<\/h4>\s*<ul><li><code><var>city<\/var>.svg<\/code><\/li><\/ul>/);
  });

  await t.test("keeps table structure and discards source styles", () => {
    const doc = renderDoc(
      '<table class="palette"><thead><tr><th>Shade</th></tr></thead>' +
        '<tbody><tr><td style="color:red">Coral</td></tr></tbody></table>',
    );
    assert.equal(
      doc.trim(),
      "<table><thead><tr><th>Shade</th></tr></thead><tbody><tr><td>Coral</td></tr></tbody></table>",
    );
  });

  await t.test("separates Markdown emphasis, reference lists and fenced commands", () => {
    const doc = renderDoc(
      "***Tip:*** Try `ink`.\n\n**Colors**\n- [Blue]\n- [Gold]\n\n```\npaint sky\n```",
    );
    assert.ok(doc.includes("<strong><em>Tip:</em></strong> Try <code>ink</code>"));
    assert.match(
      doc,
      /<strong>Colors<\/strong>\s*<ul>\s*<li>\[Blue\]<\/li>\s*<li>\[Gold\]<\/li>\s*<\/ul>\s*<pre><code>\s*paint sky/,
    );
  });

  await t.test("preserves indentation and angle brackets across adjacent code fences", () => {
    const doc = renderDoc(
      "```output\nmaps/\n    bay.svg\n```\n```rust\nlet tiles: Vec<Tile> = vec![];\n```",
    );
    assert.match(
      doc,
      /<pre><code>\s*maps\/\n    bay.svg\s*<\/code><\/pre>\s*<pre><code>\s*let tiles: Vec&lt;Tile>/,
    );
  });

  await t.test("keeps multiline inline code separate from the next option", () => {
    const doc = renderDoc("Use `pip install\n**pkg**` with `index_url`.");
    assert.match(doc, /Use <code>pip install\s+\*\*pkg\*\*<\/code> with <code>index_url<\/code>\./);
  });

  await t.test("keeps markup and indentation literal inside fenced code", () => {
    const doc = renderDoc("```\n<b>example</b>\n  - **bold** `value`\n```");
    assert.match(
      doc,
      /<pre><code>\n?&lt;b>example&lt;\/b>\n  - \*\*bold\*\* `value`\n?<\/code><\/pre>/,
    );
  });

  await t.test("ends a Sphinx note at the first unindented line", () => {
    const doc = renderDoc(
      ".. note:: Use ``deps``.\r\n\r\n   **Keep** this.\r\n   Next line.\r\nOutside",
    );
    assert.match(
      doc,
      /<aside data-kind="note"><strong>note<\/strong>Use <code>deps<\/code>\.\s+<strong>Keep<\/strong> this\.\nNext line\.<\/aside>\s+Outside/,
    );
  });

  await t.test("renders MyST warnings and indented reStructuredText tips", () => {
    const doc = renderDoc(
      ":::{warning}\n- `srcs`\n- <script>hide</script>data\n:::\n.. tip::\n\n   See <b>deps</b>.",
    );
    const root = parse(doc);
    const notes = [...root.querySelectorAll("aside")];
    assert.deepEqual(
      notes.map((note) => note.querySelector("strong")?.textContent),
      ["warning", "tip"],
    );
    assert.deepEqual(
      [...notes[0].querySelectorAll("li")].map((item) => item.textContent),
      ["srcs", "data"],
    );
    assert.equal(notes[0].querySelector("code")?.textContent, "srcs");
    assert.ok(!root.querySelector("script"));
    assert.equal(notes[1].querySelector("b")?.textContent, "deps");
  });

  await t.test("distinguishes MyST backtick directives from code examples", () => {
    const doc = renderDoc(
      "```{important}\nRead this\n```\n```rst\n.. note:: Example\n```\n:::{note}\nUnclosed",
    );
    assert.ok(
      doc.includes('<aside data-kind="important"><strong>important</strong>Read this</aside>'),
    );
    assert.match(
      doc,
      /<pre><code>\s*\.\. note:: Example\s*<\/code><\/pre>\s*:::\{note\}\nUnclosed/,
    );
  });

  await t.test("renders MyST references and version history", () => {
    const doc = renderDoc(
      ":::{seealso}\n{obj}`MapInfo` and {flag}`--draw-grid`\n:::\n:::{versionadded} 1.1.0\n:::\n:::{versionchanged} 2.3.2\nUpdated\n:::",
    );
    assert.ok(
      doc.includes("<strong>See also</strong><code>MapInfo</code> and <code>--draw-grid</code>"),
    );
    assert.equal(
      renderDoc("{any}`Palette` from {rule}`draw_map`").trim(),
      "<code>Palette</code> from <code>draw_map</code>",
    );
    assert.ok(doc.includes("<strong>Added in 1.1.0</strong></aside>"));
    assert.ok(doc.includes("<strong>Changed in 2.3.2</strong>Updated</aside>"));
  });

  await t.test("formats Markdown list items without activating links", () => {
    const doc = renderDoc("- **Build**\n- *Test*\n\n1. `run`\n2. [Docs](https://example.org)");
    assert.match(
      doc,
      /<ul>\s*<li><strong>Build<\/strong><\/li>\s*<li><em>Test<\/em><\/li>\s*<\/ul>/,
    );
    assert.match(doc, /<ol>\s*<li><code>run<\/code><\/li>\s*<li>[^<]*Docs[^<]*<\/li>\s*<\/ol>/);
    assert.doesNotMatch(doc, /<a\b/);
  });

  await t.test("keeps Bazel names and globs literal next to emphasis", () => {
    const doc = renderDoc(
      "**/*.java and **/*.cs :__pkg__ __init__.py **Use `** <b>sample</b>` now**",
    );
    assert.ok(
      doc.includes(
        "**/*.java and **/*.cs :__pkg__ __init__.py <strong>Use <code>** &lt;b>sample&lt;/b></code> now</strong>",
      ),
    );
  });

  await t.test("resumes Markdown after HTML code and hidden content", () => {
    const doc = renderDoc("<pre>**one</pre> then **two**<script>`</script>Visible `index_url`");
    assert.ok(
      doc.includes("<pre>**one</pre> then <strong>two</strong>Visible <code>index_url</code>"),
    );
  });

  await t.test("renders nested formatting and keeps placeholders literal", () => {
    const doc = renderDoc(
      '<ul><li><a href="url"><b>Keep</b></a> <File-Name> and </File-Name>.</li></ul><pre>a\n  b</pre>',
    );
    assert.ok(
      doc.includes(
        "<ul><li><b>Keep</b> &lt;File-Name> and &lt;/File-Name>.</li></ul><pre>a\n  b</pre>",
      ),
    );
  });

  await t.test("closes omitted paragraphs and unfinished inline formatting", () => {
    const doc = renderDoc("<p>First<p>Second<p><code>x</p><p>y<ul><li>z</ul>After");
    assert.ok(
      doc.includes(
        "<p>First</p><p>Second</p><p><code>x</code></p><p>y</p><ul><li>z</li></ul>After",
      ),
    );
  });

  await t.test("closes list items within their own list", () => {
    const doc = renderDoc("<ul><li>A<li>B<ol><li>C<li>D</ol>E</ul>After");
    assert.ok(doc.includes("<ul><li>A</li><li>B<ol><li>C</li><li>D</li></ol>E</li></ul>After"));
  });

  await t.test("excludes comments and stray closing breaks from documentation", () => {
    assert.ok(renderDoc("A<!-- <p>\nignored -->B</br>C").trim() === "ABC");
  });

  await t.test("only emits supported elements without attributes", () => {
    const doc = renderDoc(
      '<strong onclick="bad()" data-a="1" aria-label="bad">First.</strong> ' +
        '<script>bad()</script><img src="url"><iframe src="url"></iframe>' +
        '<code style="color:red" id="bad">Next</code>',
    );
    assert.ok(doc.includes("<strong>First.</strong> <code>Next</code>"));
    assert.doesNotMatch(doc, /bad\(\)|<script|<img|<iframe/);
  });

  await t.test("keeps decoded markup and inline code inert", () => {
    const example = renderDoc("Use `--<lang>_out`<br/>2<sup>3</sup> &lt;img&gt;");
    assert.match(example, /Use <code>--&lt;lang>_out<\/code><br\s*\/?>2<sup>3<\/sup> &lt;img>/);
    const doc = renderDoc("&lt;img src=x&gt; `<script>code</script>`<custom onclick=bad>");
    assert.doesNotMatch(doc, /<img|<script|<custom/);
    assert.ok(doc.includes("<code>&lt;script>code&lt;/script></code>"));
    assert.ok(renderDoc("<b>".repeat(10000) + "end").includes("end"));
  });

  await t.test("the shared flags bar shows Default or the applied flags", () => {
    const plain = view({ tab: "actions" });
    assert.match(plain, /Options:/);
    assert.match(plain, />Default</);
    assert.match(plain, /\+ Options/);
    assert.doesNotMatch(plain, /flag-warning/);

    const custom = view({ tab: "actions", flags: "--config=opt --cpu=k8" });
    assert.ok(custom.includes("--config=opt --cpu=k8"));
    assert.match(custom, /title="--config=opt --cpu=k8"/);
    assert.match(custom, />Edit</);
    assert.match(custom, /aria-label="Reset options"/);
    // The collapsed bar never materializes the editor or its warning.
    assert.doesNotMatch(custom, /flag-bar-edit/);
    assert.doesNotMatch(custom, /flag-warning/);
  });

  await t.test(
    "configured shows the configuration, resolved values and direct dependencies",
    () => {
      const html = view({ tab: "configured", tabData: { configured: CONFIGURED } });
      assert.match(html, /k8-fastbuild/);
      assert.ok(html.includes("0123456789ab"));
      assert.match(html, /title="Copy configuration checksum 0123456789abcdef0123"/);
      assert.match(html, /aria-label="Copy configuration checksum 0123456789abcdef0123"/);
      assert.match(html, /Platform.*?>k8</s);
      assert.doesNotMatch(html, /Show defaults/);
      assert.match(html, /<dt>stamp.*?>-1</s);
      assert.match(html, /Direct dependencies \(2\)/);
      assert.match(html, /<button[^>]*title="\/\/app\/lib:helper"[^>]*>\s*<span>:helper<\/span>/);
      assert.match(html, /\/\/tools:protoc.*?k8-opt-exec.*?a1b2c3d exec/s);
      assert.doesNotMatch(html, /Outputs|Transitions|Providers/);
      assert.match(html, /<summary>Configuration details<\/summary>/);
      assert.doesNotMatch(html, /<select/);
    },
  );

  await t.test("configured links distinguish direct inputs with the same label", async (t) => {
    const configured = {
      ...CONFIGURED,
      attributes: [{ name: "tools", inputs: [{ label: HELPER.label }] }],
      inputs: [NORMAL, EXEC].map((config) => ({ label: HELPER.label, ...config })),
    };
    const selected: Array<{ label: string; context?: TargetContext }> = [];
    const { document } = await showTarget(
      t,
      { tab: "configured", tabData: { configured } },
      {
        onselect: (label, context) => selected.push({ label, context: structuredClone(context) }),
      },
    );
    const buttons = [...document.querySelectorAll("button")].filter(
      (button) => button.title === HELPER.label,
    );
    assert.equal(buttons.length, 2);
    for (const button of buttons) button.click();
    assert.deepEqual(selected, [
      { label: HELPER.label, context: { root: PARSER.label, checksum: NORMAL.checksum } },
      { label: HELPER.label, context: { root: PARSER.label, checksum: EXEC.checksum } },
    ]);
    assert.match(document.body.textContent, /0123456.*a1b2c3d exec/s);
  });

  await t.test(
    "configured values reuse documentation by name, independent of attribute position",
    () => {
      const html = view({
        tab: "configured",
        detail: {
          ...DETAIL,
          ruleClassInfo: {
            ...RULE,
            attribute: [{ name: "stamp", type: "INT", docString: "Choose stamping." }],
          },
          attributes: [
            { name: "tags", value: [], explicitlySpecified: false },
            { name: "stamp", value: 0, explicitlySpecified: true },
          ],
        },
        tabData: { configured: CONFIGURED },
      });
      const rows = attributeRows(html);
      const stamp = rows.get("stamp");
      assert.ok(stamp);
      assert.ok(stamp.term.querySelector('button[aria-label="Documentation for stamp"]'));
      assert.equal(stamp.value?.textContent.trim().startsWith("-1"), true);
      assert.doesNotMatch(parse(html).textContent, /Choose stamping/);
      assert.equal(rows.has("tags"), false);
    },
  );

  await t.test("configured lists report full counts and can expand", async (t) => {
    const { client, document } = await showTarget(t, {
      tab: "configured",
      tabData: {
        configured: {
          ...CONFIGURED,
          inputs: Array.from({ length: 205 }, (_, i) => ({
            ...NORMAL,
            label: `//lib:d${i}`,
          })),
        },
      },
    });
    assert.match(document.body.textContent, /Direct dependencies \(205\)/);
    assert.ok(document.querySelector('[title="//lib:d19"]'));
    assert.ok(!document.querySelector('[title="//lib:d20"]'));
    const more = [...document.querySelectorAll("button")].find(
      (button) => button.textContent.trim() === "+185 more",
    );
    assert.ok(more);
    more.click();
    client.flushSync();
    assert.equal(more.getAttribute("aria-expanded"), "true");
    assert.ok(document.querySelector('[title="//lib:d204"]'));
  });

  await t.test("configured loading, error, and empty states", () => {
    assert.match(view({ tab: "configured" }), /Loading configuration…/);
    assert.match(
      view({ tab: "configured", tabError: "cquery failed" }),
      /Could not load configuration: cquery failed/,
    );
    const empty = view({
      tab: "configured",
      tabData: {
        configured: {
          configuration: null,
          inputs: [],
          attributes: [],
        },
      },
    });
    assert.match(empty, /No configuration/);
    assert.match(empty, /Direct dependencies \(0\)/);
    assert.match(empty, />None</);
  });

  await t.test("action summaries pair mnemonic with the full Bazel output path", () => {
    const html = view({
      tab: "actions",
      tabData: {
        actions: actionPage([
          makeAction({
            output: "bazel-out/k8-fastbuild/bin/app/lib/libparser.jar",
            mnemonic: "Javac",
          }),
          makeAction({
            output: "bazel-out/k8-fastbuild/bin/app/lib/libparser-src.jar",
            mnemonic: "SourceJar",
            owner: "//tools:gen",
          }),
        ]),
      },
    });
    const root = parse(html);
    const rows = [...root.querySelectorAll('[role="tabpanel"] section details')];
    assert.equal(rows.length, 2);
    const summaries = rows.map((row) => row.querySelector("summary")?.textContent ?? "");
    assert.match(summaries[0], /Javac.*bazel-out\/k8-fastbuild\/bin\/app\/lib\/libparser\.jar/s);
    assert.match(
      summaries[1],
      /SourceJar.*bazel-out\/k8-fastbuild\/bin\/app\/lib\/libparser-src\.jar/s,
    );
    assert.ok(root.querySelector('[title="bazel-out/k8-fastbuild/bin/app/lib/libparser.jar"]'));
    for (const row of rows) {
      assert.equal(row.hasAttribute("open"), false);
      assert.equal(row.children.length, 1);
    }
  });

  await t.test("exec badge and extra-output count survive long paths", () => {
    const long = `bazel-out/k8-fastbuild/bin/app/lib/${"x".repeat(80)}.jar`;
    const html = view({
      tab: "actions",
      tabData: {
        actions: actionPage([
          makeAction({
            output: long,
            outputs: [long, `${long}.src`, `${long}.tests`],
            configuration: {
              mnemonic: "Javac",
              platformName: "@local_config_platform//:host",
              checksum: "abc123",
              isTool: true,
            },
          }),
        ]),
      },
    });
    const summary = parse(html).querySelector('[role="tabpanel"] section details > summary');
    assert.ok(summary);
    assert.equal(summary.querySelector('[title="Exec configuration"]')?.textContent.trim(), "exec");
    assert.match(summary.textContent, /\+2/);
    assert.ok(summary.querySelector('[title="2 additional outputs"]'));
  });

  await t.test("actions loading, empty, and error states", () => {
    assert.match(view({ tab: "actions" }), /Loading actions…/);
    assert.match(view({ tab: "actions", tabData: { actions: actionPage([]) } }), />None</);
    assert.match(
      view({ tab: "actions", tabError: "aquery failed" }),
      /Could not load actions: aquery failed/,
    );
  });

  await t.test("renders the first 100 actions and reports the full count", () => {
    const actions = actionPage(
      Array.from({ length: 101 }, (_, i) =>
        makeAction({ output: `out${i}`, outputs: [`out${i}`] }),
      ),
    );
    const html = view({ tab: "actions", tabData: { actions } });
    assert.equal(
      parse(html).querySelectorAll('[role="tabpanel"] section details > summary').length,
      100,
    );
    assert.match(html, />Show more<.*?>100 of 101</s);
    assert.doesNotMatch(html, /title="out100"/);
    assert.equal(actions.rows.length, 100);
    assert.match(html, /\(101\)<\/span>/);
    assert.doesNotMatch(html, /Could not resolve inputs|Showing first/);

    const exact = view({
      tab: "actions",
      tabData: { actions: { ...actions, total: 100 } },
    });
    assert.equal(
      parse(exact).querySelectorAll('[role="tabpanel"] section details > summary').length,
      100,
    );
    assert.doesNotMatch(exact, />Show more</);
  });

  await t.test("Definition defaults to attributes and offers BUILD without a file location", () => {
    assert.match(view(), /aria-pressed="true">Attributes/);
    const restored = view({ targetBuild: { phase: "ready", value: "java_library()" } });
    assert.match(restored, /aria-pressed="true"[^>]*>BUILD/);
    assert.match(restored, /java_library/);
    assert.match(view({ targetBuild: { phase: "loading", value: null } }), /Loading BUILD/);
    const failed = view({ targetBuild: { phase: "failed", value: null, error: "Query failed" } });
    assert.match(failed, /role="alert">Query failed/);
    assert.doesNotMatch(view({ tab: "configured" }), /Definition view/);
  });

  await t.test("header offers the Rule class tab even without rule metadata", () => {
    const html = view({
      target: {
        ...PARSER,
        location: { file: "/ws/app/lib/BUILD.bazel", line: 14 },
      },
    });
    assert.match(html, /<h1\b[^>]*>\/\/app\/lib:parser<\/h1>/);
    assert.match(html, /<button[^>]*title="Open Rule class tab"[^>]*>\s*java_library\s*<\/button>/);
    assert.match(html, />\s*app\/lib\/BUILD\.bazel:14\s*</);

    assert.ok(html.includes('aria-label="Copy absolute path /ws/app/lib/BUILD.bazel"'));
    assert.doesNotMatch(html, /aria-haspopup="dialog"/);
    assert.ok(!view().includes("BUILD.bazel"));
  });

  await t.test("a test_suite target offers Test as the primary action", () => {
    assert.match(view({ target: { ...PARSER, ruleClass: "test_suite" } }), />Test<\/button>/);
    assert.match(view({ target: { ...PARSER, ruleClass: "cc_library" } }), />Build<\/button>/);
  });

  await t.test("attributes render without the label filter and keep Show more", async (t) => {
    const labelFilter = '[placeholder="Filter labels"], [aria-label="Filter labels"]';
    const empty = parse(view({ tabData: { actions: actionPage([]) } }));
    assert.ok(!empty.querySelector(labelFilter));
    assert.doesNotMatch(empty.textContent, /Filter labels|No matching/);
    assert.ok(!empty.querySelector("dt"));

    const deps = Array.from({ length: 18 }, (_, i) => ({
      label: `//dep:lib${String(i).padStart(2, "0")}`,
      pkg: "dep",
      name: `lib${String(i).padStart(2, "0")}`,
      ruleClass: "cc_library",
      location: null,
    }));
    const MANY: TargetDetail = {
      ...DETAIL,
      attributes: [
        {
          name: "attrdeps",
          inputs: deps.map(({ label }) => ({ label })),
          explicitlySpecified: true,
        },
        {
          name: "srcs",
          explicitlySpecified: true,
          inputs: Array.from({ length: 18 }, (_, i) => ({
            file: `app/lib/file${String(i).padStart(2, "0")}.ts`,
          })),
        },
      ],
    };
    const { client, document } = await showTarget(t, {
      index: { ...INDEX, targets: [...INDEX.targets, ...deps] },
      detail: MANY,
      tabData: { actions: actionPage([]) },
    });
    assert.ok(!document.querySelector(labelFilter));
    const terms = [...document.querySelectorAll("dt")];
    assert.deepEqual(
      terms.map((term) => term.textContent.trim()),
      ["attrdeps", "srcs"],
    );
    const groups = terms.map((term) => term.nextElementSibling);
    assert.ok(groups[0] && groups[1]);
    for (const group of [groups[0], groups[1]]) {
      const more = [...group.querySelectorAll("button")].find(
        (button) => button.getAttribute("aria-expanded") === "false",
      );
      assert.ok(more && more.textContent.trim() === "+2 more");
      assert.equal(group.querySelectorAll("button").length, 17);
      more.click();
      client.flushSync();
      assert.equal(more.getAttribute("aria-expanded"), "true");
      assert.equal(group.querySelectorAll("button").length, 19);
    }
  });
});

test("Run dialog shows target scope and option warnings", async (t) => {
  const parse = createHtmlParser(t);
  const { load, render } = await createSvelteHarness(t);
  const { default: RunDialog } = await load("/src/lib/RunDialog.svelte");
  function dialog(
    pattern: string,
    overrides: { workspace?: string; flags?: string; notice?: string } = {},
  ) {
    return render(RunDialog, {
      props: {
        workspace: "/workspace/demo",
        cmd: "build",
        pattern,
        flags: "",
        ...overrides,
        targetIndex: null,
        canRun: () => true,
        onrun: () => {},
        onclose: () => {},
      },
    }).body;
  }

  function assertRunAvailable(view: ReturnType<typeof parse>) {
    const button = view.querySelector('button[type="submit"]');
    assert.ok(button);
    assert.equal(button.textContent.trim(), "Run");
    assert.equal(button.hasAttribute("disabled"), false);
  }

  const root = parse(dialog("//app/..."));
  assert.ok(root.querySelector('input[aria-label="Target pattern"][role="combobox"]'));
  assert.match(root.textContent, /Workspace\s*\/workspace\/demo/);
  assert.ok(root.textContent.includes("bazel build //app/..."));
  assertRunAvailable(root);
  assert.ok(!root.querySelector(".notice--warning"));
  assert.doesNotMatch(root.textContent, /Bazel will receive|Recorded flags are unavailable/);

  const escaped = parse(dialog("//app/...", { workspace: '/workspace/<script>&"demo"' }));
  assert.ok(escaped.textContent.includes('/workspace/<script>&"demo"'));
  assert.equal(escaped.querySelector("script"), null);

  const withNotice = parse(dialog("//app/...", { notice: "Recorded flags are unavailable." }));
  assert.match(
    withNotice.querySelector(".notice--warning")?.textContent ?? "",
    /Recorded flags are unavailable\./,
  );

  const redacted = parse(
    dialog("//app/...", {
      flags: "--remote_cache='https://<REDACTED>@cache.example/'",
    }),
  );
  const flags = redacted.querySelector('input[aria-label="Options and arguments"]');
  assert.ok(flags);
  const descriptions = flags.getAttribute("aria-describedby")?.trim().split(/\s+/) ?? [];
  const redaction = /Bazel will receive <REDACTED> as a literal value/;
  assert.ok(
    [...redacted.querySelectorAll(".notice--warning[id]")].some(
      (notice) => descriptions.includes(notice.id) && redaction.test(notice.textContent),
    ),
    "The options input should reference the redacted-value warning",
  );
  assertRunAvailable(redacted);

  const unredacted = parse(dialog("//app/...", { flags: "--test_env=MODE=dev" }));
  assert.ok(!unredacted.querySelector(".notice--warning"));
  assert.doesNotMatch(unredacted.textContent, /Bazel will receive/);

  const warning =
    "Workspace target patterns limit the sidebar. Bazel may build or test other targets in this package.";
  for (const pattern of ["//:all", "//app:all", "//app:*", "//app:all-targets"]) {
    assert.ok(parse(dialog(pattern)).textContent.includes(warning), pattern);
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
    assert.ok(!parse(dialog(pattern)).textContent.includes(warning), pattern);
  }
});

test("PackageView shows all query target types and keeps actions on rules", async (t) => {
  const parse = createHtmlParser(t);
  const { load, render } = await createSvelteHarness(t);
  const { default: PackageView } = await load("/src/lib/PackageView.svelte");
  const pkg = packageContents(buildTree([PARSER]).byPath.get("app/lib")!);
  const rule = { type: "RULE", rule: { name: PARSER.label, ruleClass: PARSER.ruleClass } } as const;
  function output(targets: PackageTarget[] | null, error: string | null = null) {
    return render(PackageView, {
      props: {
        pkg,
        targets,
        error,
        onretry: () => {},
        onselect: () => {},
        onrun: () => {},
        onopenflags: () => {},
      },
    })
      .body.replace(/<!--[\s\S]*?-->/g, "")
      .replace(/\s+/g, " ");
  }

  const html = output([
    rule,
    { type: "SOURCE_FILE", sourceFile: { name: "//app/lib:BUILD" } },
    {
      type: "GENERATED_FILE",
      generatedFile: { name: "//app/lib:parser.jar", generatingRule: PARSER.label },
    },
    { type: "PACKAGE_GROUP", packageGroup: { name: "//app/lib:friends" } },
    { type: "ENVIRONMENT_GROUP", environmentGroup: { name: "//app/lib:platforms" } },
  ]);
  assert.ok(html.includes("//app/lib</h1>"));
  assert.doesNotMatch(html, /bazel query|--output=proto/);
  assert.match(html, />Build<\/button>/);
  assert.doesNotMatch(html, /All \(|<th>Type<\/th>/);
  const rulesOnly = output([rule]);
  for (const type of [
    "Rule",
    "Source file",
    "Generated file",
    "Package group",
    "Environment group",
  ]) {
    assert.ok(html.includes(type + "s (1)"));
    if (type !== "Rule") assert.ok(rulesOnly.includes(type + "s (0)"));
  }
  assert.ok(!html.includes(":parser.jar"));
  assert.ok(html.includes("java_library"));
  assert.ok(html.includes("Fields for //app/lib:parser"));
  assert.match(output(null), /Loading package targets/);
  assert.match(output(null, "query failed"), /query failed.*Retry/);

  const manyRules = Array.from({ length: 501 }, (_, i) => ({
    ...rule,
    rule: { ...rule.rule, name: "//app/lib:t" + i },
  }));
  const large = parse(output(manyRules));
  const rows = Array.from(large.querySelectorAll('table[aria-label="Rules"] tbody tr'));
  assert.deepEqual(
    rows.map((row) => row.querySelector("td button:not([aria-expanded])")?.textContent.trim()),
    manyRules.map(({ rule }) => rule.name),
  );
  assert.doesNotMatch(large.textContent, /Show more/);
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
  const parse = createHtmlParser(t);
  const root = parse(
    render(Tree, {
      props: { root: buildTree(index.targets).root, selection: null, onselect: () => {} },
    }).body,
  );

  const disclosures = [...root.querySelectorAll('button[aria-label^="Expand //"]')];
  assert.deepEqual(
    disclosures.map((button) => [
      button.getAttribute("aria-label"),
      button.getAttribute("aria-expanded"),
    ]),
    [
      ["Expand //outer", "false"],
      ["Expand //real", "false"],
    ],
  );
  const destinations = [...root.querySelectorAll("button[title]")];
  assert.deepEqual(
    destinations.map((button) => button.getAttribute("title")),
    ["//outer", "//real", "//:r (cc_library)"],
  );
  assert.equal(destinations[0].getAttribute("aria-expanded"), "false");
  assert.equal(destinations[1].getAttribute("aria-expanded"), null);
  assert.equal(destinations[2].textContent.trim(), ":r");
});
