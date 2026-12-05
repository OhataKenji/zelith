import { test } from "node:test";
import assert from "node:assert/strict";
import { formatDoc } from "../src/lib/doc.ts";

test("rule docs use the first paragraph and preserve paragraph boundaries", () => {
  const doc = formatDoc(
    "<p>First <strong>paragraph</strong>.</p><p>Second paragraph<br>with a line.</p>",
  );
  assert.equal(doc.summary, "First paragraph.");
  assert.equal(doc.full, "First paragraph.\n\nSecond paragraph\nwith a line.");
});

test("a long single rule paragraph shortens to one or two sentences", () => {
  const first = `A first sentence ${"with detail ".repeat(8)}.`;
  const doc = formatDoc(
    `${first} Second sentence adds context. Third sentence is omitted ${"with filler ".repeat(20)}.`,
  );
  assert.equal(doc.summary, `${first} Second sentence adds context.`);
  assert.notEqual(doc.summary, doc.full);
});

test("attribute docs use only the first sentence, not the whole paragraph", () => {
  const doc = formatDoc("<p>First sentence. Rest of the paragraph.\n\nSecond paragraph.</p>", true);
  assert.equal(doc.summary, "First sentence.");
  assert.equal(doc.full, "First sentence. Rest of the paragraph.\n\nSecond paragraph.");
});

test("attribute docs without a sentence terminator stop at the first paragraph", () => {
  const doc = formatDoc("<p>Whole first paragraph\n\nSecond paragraph.</p>", true);
  assert.equal(doc.summary, "Whole first paragraph");
});

test("HTML conversion strips tags and scripts without erasing comparisons", () => {
  const doc = formatDoc(
    "<style>bad</style><p>Use x < y and z <= 3.</p><script>document.write(1)</script>",
  );
  assert.equal(doc.full, "Use x < y and z <= 3.");
  assert.equal(doc.summary, doc.full);
});

test("Bazel link directives disappear while anchor text remains", () => {
  const doc = formatDoc(
    '<a href="${link common-definitions#configurable-attributes}">nonconfigurable</a>; ${link stale/reference}',
  );
  assert.equal(doc.full, "nonconfigurable;");
  assert.equal(formatDoc("Before\n\n${link foo}After").full, "Before\n\nAfter");
});

test("other dollar-brace text and indentation are preserved", () => {
  assert.equal(
    formatDoc("Sets ${FOO} and ${foo}.\n\n<pre>run\n  ${HOME}/bin</pre>").full,
    "Sets ${FOO} and ${foo}.\n\nrun\n  ${HOME}/bin",
  );
});

test("basic entities decode exactly once after tags are stripped", () => {
  assert.equal(formatDoc("&lt;tag&gt; &amp;lt; &quot;q&quot; &#39;").full, `<tag> &lt; "q" '`);
  assert.equal(formatDoc("&amp;#39;").full, "&#39;");
});

test("list items keep trailing text on separate lines", () => {
  assert.equal(formatDoc("<ul><li>one</li><li>two trailing</li></ul>").full, "one\ntwo trailing");
});

test("table cells stay separated and pre indentation survives", () => {
  const table = formatDoc("<table><tr><td>one</td><td>two</td></tr></table>");
  assert.equal(table.full, "one two");
  const pre = formatDoc("<pre>rule(\n    name = 'x',\n)</pre>");
  assert.equal(pre.full, "rule(\n    name = 'x',\n)");
});

test("blank documentation produces no display text", () => {
  assert.deepEqual(formatDoc(" <p> \n</p> "), { full: "", summary: "" });
});
