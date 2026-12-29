import assert from "node:assert/strict";
import { test } from "node:test";
import { invoke } from "@tauri-apps/api/core";
import type { QueryOutput } from "../src/lib/query.ts";
import type {
  ActionDetail,
  AppState,
  ConfiguredTarget,
  TargetDetail,
  TargetTabData,
} from "../src/lib/types.ts";
import { createSvelteHarness } from "./svelte.ts";

test("preview target detail and configured tabs expose the real capture", async (t) => {
  const { load } = await createSvelteHarness(t);
  const { installPreview } = await load("/src/preview.ts");
  Object.assign(globalThis, { window: {}, location: new URL("http://localhost/") });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "location");
  });
  installPreview();
  const workspace = (await invoke<AppState>("get_state")).lastWorkspace;

  const detail = await invoke<TargetDetail>("get_target_detail", {
    workspace,
    label: "//rates:rate_server",
  });
  assert.equal(detail.ruleClassInfo?.ruleName, "cc_binary");
  assert.ok(detail.attributes.some((attribute) => attribute.explicitlySpecified));

  const data = await invoke<TargetTabData>("read_target", {
    workspace,
    label: "//ops:release_smoke_test",
    tab: "configured",
  });
  assert.ok("configured" in data);
  const configured: ConfiguredTarget = data.configured;
  assert.ok(configured.configuration?.fragments.length);
  assert.ok(configured.configuration?.fragmentOptions.length);
  assert.ok(configured.inputs.some((input) => input.isTool));

  const unconfigured = await invoke<TargetDetail>("get_target_detail", {
    workspace,
    label: "//ops:release_smoke_test",
  });
  const baseVisibility = unconfigured.attributes.find(
    (attribute) => attribute.name === "visibility",
  );
  const configuredVisibility = configured.attributes.find(
    (attribute) => attribute.name === "visibility",
  );
  assert.ok(baseVisibility && "value" in baseVisibility);
  assert.ok(configuredVisibility && "value" in configuredVisibility);
  assert.deepEqual(baseVisibility.value, ["//visibility:private"]);
  assert.deepEqual(configuredVisibility.value, []);

  const actions = await invoke<TargetTabData>("read_target", {
    workspace,
    label: "//dispatch:quote",
    tab: "actions",
  });
  assert.ok("actions" in actions);
  const { id, rows } = actions.actions;
  const index = rows.findIndex((row) => row.mnemonic === "RunfilesTree");
  const runfiles = await invoke<ActionDetail>("action_detail", { id, index });
  assert.ok(runfiles.inputs.paths?.length && runfiles.inputs.truncated);
  await invoke("release_actions", { id });

  // This target also has an action in the exec configuration.
  const label = "//tools:manifest_writer";
  const tool = await invoke<TargetTabData>("read_target", { workspace, label, tab: "configured" });
  assert.ok("configured" in tool && tool.configured.configuration);
  const query = await invoke<QueryOutput>("run_query", {
    request: { workspace, kind: "cquery", expr: label, output: "label" },
  });
  assert.equal(
    query.stdout.trim(),
    `${label} (${tool.configured.configuration.checksum.slice(0, 7)})`,
  );
});
