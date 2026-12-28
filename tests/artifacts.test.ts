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

test("Artifacts shows copyable paths under their target and output group", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: ArtifactsPanel } = await load("/src/lib/invocation/ArtifactsPanel.svelte");
  function panel(section: Section<Artifacts>) {
    return render(ArtifactsPanel, { props: { section } }).body.replace(/<!--[\s\S]*?-->/g, "");
  }
  const target = {
    label: "//app:bundle",
    configuration: "opt",
    ok: false,
    outputGroup: [{ ...group, incomplete: true, inlineFiles: [] }],
    directoryOutput: [{ name: "tree", pathPrefix: ["out"] }],
  };
  const data = {
    targets: [target, { ...target, configuration: "debug", aspect: "lint" }],
    namedSetOfFiles: [{ id: "root", files: [file], fileSets: [{ id: "missing" }] }],
  };
  const html = panel({ status: "incomplete", data, note: "Stream ended" });
  assert.match(
    html,
    /Stream ended.*\/\/app:bundle.*Failed.*opt.*default.*Incomplete.*Missing file sets.*missing/s,
  );
  assert.match(html, /aria-label="Copy path bazel-out\/opt\/bin\/app\/a b"/);
  assert.match(html, /Directory outputs.*Copy path out\/tree.*\/\/app:bundle.*lint.*debug/s);
  assert.match(
    panel({ status: "ok", data: { targets: [], namedSetOfFiles: [] } }),
    /No artifacts recorded/,
  );
});
