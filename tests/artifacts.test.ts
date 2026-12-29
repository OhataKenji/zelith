import assert from "node:assert/strict";
import { test } from "node:test";
import { groupPaths } from "../src/lib/invocation/artifacts.ts";
import type { Artifacts, Section } from "../src/lib/types.ts";
import { createHtmlParser } from "./svelte-dom.ts";
import { createSvelteHarness } from "./svelte.ts";

const file = { name: "app/a b", pathPrefix: ["bazel-out", "opt", "bin"] };
const group = {
  name: "default",
  incomplete: false,
  fileSets: [{ id: "root" }],
  inlineFiles: [file],
};

test("a group lists each path once across inline files and shared, nested sets", () => {
  const sets = new Map([
    ["root", { id: "root", files: [file], fileSets: [{ id: "child" }, { id: "missing" }] }],
    [
      "child",
      { id: "child", files: [{ name: "app/conf", pathPrefix: [] }], fileSets: [{ id: "root" }] },
    ],
  ]);
  assert.deepEqual(groupPaths({ ...group, fileSets: [...group.fileSets, { id: "child" }] }, sets), {
    paths: ["bazel-out/opt/bin/app/a b", "app/conf"],
    missing: ["missing"],
  });
});

test("Artifacts starts with all targets collapsed and configurations hidden", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const parse = createHtmlParser(t);
  const { default: ArtifactsPanel } = await load("/src/lib/invocation/ArtifactsPanel.svelte");
  function panel(section: Section<Artifacts>) {
    return parse(render(ArtifactsPanel, { props: { section } }).body);
  }
  const target = {
    label: "//app:bundle",
    configuration: "opt",
    ok: false,
    outputGroup: [group],
    directoryOutput: [],
  };
  const data = {
    targets: [target, { ...target, configuration: "debug", aspect: "lint" }],
    namedSetOfFiles: [],
  };
  const root = panel({ status: "incomplete", data, note: "Stream ended" });
  assert.match(root.textContent, /Stream ended/);
  const targets = [...root.querySelectorAll("details")];
  assert.equal(targets.length, 2);
  assert.ok(targets.every((target) => !target.open));
  assert.match(targets[0].querySelector("summary")?.textContent ?? "", /\/\/app:bundle.*Failed/s);
  assert.match(targets[1].querySelector("summary")?.textContent ?? "", /\/\/app:bundle.*lint/s);
  assert.doesNotMatch(root.textContent, /Configuration:|Output group/);
  assert.match(
    panel({ status: "ok", data: { targets: [], namedSetOfFiles: [] } }).textContent,
    /No artifacts recorded/,
  );
});
