import assert from "node:assert/strict";
import { test } from "node:test";
import { groupPaths } from "../src/lib/invocation/artifacts.ts";
import type { Artifacts, Section } from "../src/lib/types.ts";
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
  const { default: ArtifactsPanel } = await load("/src/lib/invocation/ArtifactsPanel.svelte");
  function panel(section: Section<Artifacts>) {
    return render(ArtifactsPanel, { props: { section } }).body.replace(/<!--[\s\S]*?-->/g, "");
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
  const html = panel({ status: "incomplete", data, note: "Stream ended" });
  assert.match(html, /Stream ended.*\/\/app:bundle.*Failed.*\/\/app:bundle.*lint/s);
  assert.doesNotMatch(html, /<details[^>]*\bopen\b|Configuration:|Output group/);
  assert.match(
    panel({ status: "ok", data: { targets: [], namedSetOfFiles: [] } }),
    /No artifacts recorded/,
  );
});
