import assert from "node:assert/strict";
import { test } from "node:test";
import { highlightBuild } from "../src/lib/build-source.ts";

test("colors calls, named arguments and literals without changing source text", () => {
  const source =
    'my_rule(\r\n  srcs = glob(["*.py"]), # note\r\n  stamp = -1, testonly = False,\r\n)';
  const lines = highlightBuild(source);
  assert.equal(lines.length, 4);
  assert.equal(
    lines
      .flat()
      .map((part) => part.text)
      .join(""),
    source,
  );
  assert.deepEqual(
    lines
      .flat()
      .filter((part) => part.color !== "plain")
      .map((part) => [part.text, part.color]),
    [
      ["my_rule", "call"],
      ["srcs", "attribute"],
      ["glob", "call"],
      ['"*.py"', "string"],
      ["# note", "comment"],
      ["stamp", "attribute"],
      ["1", "number"],
      ["testonly", "attribute"],
      ["False", "keyword"],
    ],
  );
});

test("keeps escapes, comments and multiline strings distinct across definition lines", () => {
  const source = String.raw`"//pkg:a#b\"c" # "quoted"
"""first
# not a comment
last"""
`;
  const lines = highlightBuild(source);
  assert.equal(lines.length, 4);
  assert.equal(
    lines
      .flat()
      .map((part) => part.text)
      .join(""),
    source,
  );
  assert.deepEqual(
    lines[0].map((part) => part.color),
    ["string", "plain", "comment", "plain"],
  );
  assert.deepEqual(lines[2], [{ text: "# not a comment\n", color: "string" }]);
});
