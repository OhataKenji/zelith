import { previewActions as actionPage } from "../src/preview/actions.ts";
import type { CapturedAction } from "../src/preview/actions.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { SessionView } from "../src/lib/session.ts";
import type {
  ConfiguredTarget,
  Target,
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

  function view(options: ViewOptions = {}): string {
    return render(TargetView, {
      props: {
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
      },
    }).body.replace(/<!--[\s\S]*?-->/g, "");
  }

  function actionSummaries(html: string): string[][] {
    return Array.from(
      html.matchAll(/<summary class="[^"]*\baction-summary\b[^"]*">([\s\S]*?)<\/summary>/g),
      ([, summary]) =>
        Array.from(
          summary.matchAll(
            /<span class="[^"]*\baction-(?:mnemonic|output)\b[^"]*"[^>]*>([\s\S]*?)<\/span>/g,
          ),
          ([, text]) => text.replace(/<[^>]*>/g, "").trim(),
        ),
    );
  }

  await t.test("Definition links external dependencies without an indexed rule class", () => {
    const renderDeps = (canLoadExternal: boolean) =>
      view({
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
    const html = renderDeps(true);
    assert.match(renderDeps(false), /<span[^>]*title="@@other\+\/\/:lib"/);
    assert.match(html, /<button[^>]*title="@@other\+\/\/:lib"/);
    assert.match(html, /<span[^>]*title="\/\/tools:protoc"/);
  });

  await t.test("Rule class precedes Definition, which remains selected by default", () => {
    const html = view();
    assert.deepEqual(
      Array.from(html.matchAll(/role="tab"[^>]*>([^<]+)/g), (m) => m[1]),
      ["Rule class", "Definition", "Configured", "Actions"],
    );
    assert.match(view({ tab: "ruleClass" }), /Bazel did not return rule class information/);
    assert.match(html, /id="target-tab-definition"[^>]*aria-selected="true"/);
    assert.match(html, /id="target-tab-configured"[^>]*aria-selected="false"/);
    assert.match(html, /id="target-tab-actions"[^>]*aria-selected="false"/);
    assert.match(html, />Attributes</);
    assert.doesNotMatch(html, /class="[^"]*\baction-summary\b[^"]*"/);
    assert.doesNotMatch(html, /Direct dependencies/);

    const configured = view({ tab: "configured" });
    assert.match(configured, /id="target-tab-configured"[^>]*aria-selected="true"/);
    assert.match(configured, /Loading configuration…/);

    const actions = view({
      tab: "actions",
      tabData: { actions: actionPage([]) },
    });
    assert.match(actions, /id="target-tab-actions"[^>]*aria-selected="true"/);
    assert.match(actions, />None</);
    assert.doesNotMatch(actions, />Attributes</);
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
    const plain = view({ tab: "configured" });
    assert.equal((plain.match(/tab-flag/g) ?? []).length, 0);
    const flagged = view({ tab: "configured", flags: "--config=opt" });
    assert.equal((flagged.match(/tab-flag/g) ?? []).length, 2);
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
    const [attributes, outputs] = html.split(">Rule outputs</h2>");
    assert.match(attributes!, /<dt>out<.*?app\/lib:one.*?<dt>outs<.*?app\/lib:two/s);
    assert.match(
      outputs!,
      /Copy output label \/\/app\/lib:one.*?Copy output label \/\/app\/lib:two/s,
    );
  });

  await t.test("Definition copies absolute source paths and keeps external labels as text", () => {
    const html = view({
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
    assert.ok(html.includes('aria-label="Copy absolute path /ws/app/lib/Parser.java"'));
    assert.ok(html.includes(">Parser.java</span>"));
    assert.ok(html.includes('aria-label="Copy absolute path /ws/assets/test data.txt"'));
    assert.ok(html.includes('<span class="chip" title="@other//:a.txt">'));
    assert.ok(!html.includes("/ws/@other"));
  });

  await t.test("Definition offers inline help only for attributes", () => {
    const html = view({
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
    assert.doesNotMatch(html, /Documentation for java_library|rule-doc/);
    assert.match(
      html,
      /aria-label="Documentation for malloc" aria-expanded="false" aria-controls="attribute-type-definition-1"/,
    );
    assert.match(html, /id="attribute-type-definition-1" hidden="">LABEL<\/small>/);
    assert.doesNotMatch(html, /attribute-doc-definition-1/);
    assert.match(
      html,
      /<dt>srcs\s*<button [^>]*aria-label="Documentation for srcs" aria-expanded="false" aria-controls="attribute-type-definition-0 attribute-doc-definition-0"/,
    );
    assert.match(
      html,
      /id="attribute-type-definition-0" hidden="">LABEL_LIST<\/small>\s*<\/dt>.*?Parser\.java.*?id="attribute-doc-definition-0"[^>]* hidden="">\s*<\/div>/s,
    );
    assert.match(html, /id="attribute-doc-definition-2"[^>]* hidden="">\s*<\/div>/);
    assert.doesNotMatch(html, /Documentation for (deps|outs)/);
    assert.doesNotMatch(view(), /target-doc|doc-help/);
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
      assert.match(html, /Show defaults/);
      assert.doesNotMatch(html, /<dt>hidden/);
      assert.match(
        html,
        /<dt>stamp.*?>-1<.*?attribute-doc-definition-1.*?<dt>testonly.*?>false<.*?<dt>env.*?KEY.*?&lt;file>.*?<dt>tags.*?>\[\]</s,
      );
      assert.doesNotMatch(html, /Cache hits|<aside/);
      assert.equal(html.match(/<dt>outs/g)?.length, 1);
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
    assert.match(
      doc,
      /<aside data-kind="warning"><strong>warning<\/strong><ul>\s*<li><code>srcs<\/code><\/li>\s*<li>data<\/li>\s*<\/ul><\/aside>/,
    );
    assert.ok(doc.includes('<aside data-kind="tip"><strong>tip</strong>See <b>deps</b>.</aside>'));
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

  await t.test("configured links distinguish direct inputs with the same label", () => {
    const configured = {
      ...CONFIGURED,
      attributes: [{ name: "tools", inputs: [{ label: HELPER.label }] }],
      inputs: [NORMAL, EXEC].map((config) => ({ label: HELPER.label, ...config })),
    };
    const html = view({ tab: "configured", tabData: { configured } });
    const [attributes, dependencies] = html.split("Direct dependencies");
    assert.match(attributes!, /<span class="chip" title="\/\/app\/lib:helper">:helper<\/span>/);
    assert.doesNotMatch(attributes!, /<button[^>]*title="\/\/app\/lib:helper"/);
    assert.equal(dependencies!.match(/<button[^>]*title="\/\/app\/lib:helper"/g)?.length, 2);
    assert.match(dependencies!, /0123456.*?a1b2c3d exec/s);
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
      assert.match(html, /attribute-doc-configured-0.*?>-1</s);
      assert.doesNotMatch(html, /Choose stamping/);
      assert.doesNotMatch(html, /<dt>tags/);
    },
  );

  await t.test("configured lists report full counts and can expand", () => {
    const html = view({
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
    assert.match(html, /Direct dependencies \(205\).*?d19.*?\+185 more/s);
    assert.doesNotMatch(html, /d20</);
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
    assert.deepEqual(actionSummaries(html), [
      ["Javac", "bazel-out/k8-fastbuild/bin/app/lib/libparser.jar"],
      ["SourceJar", "bazel-out/k8-fastbuild/bin/app/lib/libparser-src.jar"],
    ]);
    // The full path stays available as the title.
    assert.ok(html.includes('title="bazel-out/k8-fastbuild/bin/app/lib/libparser.jar"'));
    // Closed rows do not materialize command details or input paths.
    assert.equal((html.match(/<details class="action-item"/g) ?? []).length, 2);
    assert.doesNotMatch(html, /class="[^"]*\baction-details\b[^"]*"/);
    assert.doesNotMatch(html, /<details[^>]*\bopen\b/);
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
    assert.match(html, /<span class="badge" title="Exec configuration">exec<\/span>/);
    assert.match(html, /\+2<\/span>/);
    assert.match(html, /2 additional outputs/);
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
    assert.equal(actionSummaries(html).length, 100);
    assert.match(html, />Show more<.*?>100 of 101</s);
    assert.doesNotMatch(html, /title="out100"/);
    assert.equal(actions.rows.length, 100);
    assert.match(html, /\(101\)<\/span>/);
    assert.doesNotMatch(html, /Could not resolve inputs|Showing first/);

    const exact = view({
      tab: "actions",
      tabData: { actions: { ...actions, total: 100 } },
    });
    assert.equal(actionSummaries(exact).length, 100);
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

  await t.test("attributes render without the label filter and keep Show more", () => {
    const html = view({ tabData: { actions: actionPage([]) } });
    assert.ok(!html.includes("relation-filter"));
    assert.ok(!html.includes("Filter labels"));
    assert.ok(!html.includes("No matching"));
    assert.doesNotMatch(html, /<dt>/);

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
    const manyHtml = render(TargetView, {
      props: {
        index: { ...INDEX, targets: [...INDEX.targets, ...deps] },
        target: MANY.target,
        detail: MANY,
        tabData: { actions: actionPage([]) },
        tabError: null,
        tab: "definition",
        targetBuild: null,
        flags: "",
        wsRoot: "/ws",
        onselect: () => {},
        ontab: () => {},
        onshowbuild: () => {},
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
    assert.equal((depsDd.match(/class="chip"/g) ?? []).length, 16);
    assert.match(depsDd, /\+2 more/);
    assert.match(depsDd, /aria-expanded="false"/);

    const srcsDd = ddFor("srcs");
    assert.equal((srcsDd.match(/<button [^>]*class="chip"/g) ?? []).length, 16);
    assert.match(srcsDd, /\+2 more/);
    assert.match(srcsDd, /aria-expanded="false"/);

    assert.doesNotMatch(manyHtml, /<dt>(data|deps)<\/dt>/);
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
    "Zelith only lists targets in your workspace scope. Bazel may build or test unlisted targets in this package.";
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

test("PackageView lists direct package targets and hides actions for grouping folders", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: PackageView } = await load("/src/lib/PackageView.svelte");

  function indexedTarget(label: string, ruleClass = "cc_library"): Target {
    return { label, ...splitLabel(label), ruleClass, location: null };
  }

  // The view renders the same projection AppView builds from a tree node.
  function output(targets: readonly Target[], pkg: string): string {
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

  await t.test("a library package offers Build", () => {
    const html = output(MIXED, "app/lib");
    assert.ok(html.includes(">:deep</button>"));
    assert.match(html, />Build<\/button>/);
  });

  await t.test("a package lists direct targets and picks Test for a test_suite", () => {
    const html = output(MIXED, "app");
    assert.match(html, /<h1[^>]*>\/\/app:all<\/h1>/);
    assert.match(html, />\s*1 target in scope\s*</);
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
    assert.match(html, /No targets found directly at this path\./);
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
    assert.match(html, /Showing first 500 of 501 targets — use Command Palette to find a target\./);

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
