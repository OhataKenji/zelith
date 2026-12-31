import assert from "node:assert/strict";
import { test } from "node:test";
import { capturedRecord, findReplay, type CapturedInvocation } from "../src/preview/history.ts";
import { previewAnalytics } from "../src/preview/analytics.ts";
import { EXAMPLES } from "../src/lib/query.ts";
import queries from "../src/preview/queries.json" with { type: "json" };
import history from "../src/preview/history.json" with { type: "json" };
import workspace from "../src/preview/workspace.json" with { type: "json" };

const captures: CapturedInvocation[] = history;

test("history records preserve captured results and measured durations", () => {
  const now = Date.UTC(2026, 5, 20, 12);
  const shift = now - Math.max(...captures.map((item) => item.record.finishedAt));
  const rows = captures.map((item) => capturedRecord(item, "/demo/parcel-desk", shift));
  const { days } = previewAnalytics(rows, {}, now);
  assert.equal(
    days.reduce((n, d) => n + d.count, 0),
    captures.length,
  );
  assert.equal(
    days.reduce((n, d) => n + d.totalMs, 0),
    captures.reduce((n, { record }) => n + record.finishedAt - record.startedAt, 0),
  );
  for (const item of captures) {
    const row = capturedRecord(item, "/demo/parcel-desk", shift);
    assert.equal(row.analysisMs, item.timing?.analysisMs);
    assert.equal(row.executionMs, item.timing?.executionMs);
    assert.equal(row.exitCode, item.record.exitCode);
    const spawns =
      item.bep.actionSummary?.runnerCount.filter(
        (r) => r.name !== "total" && r.name !== "internal",
      ) ?? [];
    assert.equal(
      row.spawnTotal ?? 0,
      spawns.reduce((sum, r) => sum + r.count, 0),
    );
  }
});

test("replay selects the latest recording when the command matches twice", () => {
  const label = "//dispatch:quote";
  const capture = captures.find(
    ({ record }) => record.cmd === "build" && record.commandArguments === label,
  );
  assert.ok(capture);
  const earlier = {
    ...capture,
    record: {
      ...capture.record,
      id: "finished-first",
      startedAt: 2_000,
      finishedAt: 3_000,
    },
  };
  const later = {
    ...capture,
    record: {
      ...capture.record,
      id: "finished-last",
      startedAt: 1_000,
      finishedAt: 4_000,
    },
  };
  assert.equal(findReplay([earlier, later], "build", label, "")?.record.id, "finished-last");
  assert.equal(findReplay([later, earlier], "build", label, "")?.record.id, "finished-last");
});

test("replay requires matching commands, targets, and arguments", () => {
  const label = "//dispatch:quote";
  assert.equal(findReplay(captures, "build", label, "")?.record.exitCode, 0);
  assert.equal(findReplay(captures, "build", label, "--other"), undefined);
  assert.equal(findReplay(captures, "test", label, ""), undefined);
  assert.equal(findReplay(captures, "build", "//missing:target", "")?.record.exitCode, 1);
  assert.equal(findReplay(captures, "build", "//packing:packing_lib", ""), undefined);
});

test("preview test logs match recorded labels and configurations", () => {
  const summaries = captures.flatMap((item) => item.bep.tests.map((test) => ({ item, test })));
  assert.ok(summaries.length > 0, "the preview must contain test summaries");
  for (const { item, test } of summaries) {
    const entry = item.testLogs?.find(
      ({ label, configuration }) => label === test.label && configuration === test.configuration,
    );
    assert.ok(entry?.log.includes(test.label), `missing log for ${item.record.id}: ${test.label}`);
  }
});

test("failed test invocations keep their failing test output", () => {
  const failures = captures.filter(
    ({ record, testLogs }) =>
      record.cmd === "test" &&
      record.commandArguments === "//dispatch:quote_contract_test" &&
      record.exitCode === 3 &&
      testLogs?.length,
  );
  assert.equal(failures.length, 2);
  for (const item of failures) {
    const log = item.testLogs?.find(
      (entry) => entry.label === "//dispatch:quote_contract_test",
    )?.log;
    assert.ok(log?.includes("FAILED (failures=1)"));
    assert.ok(log?.includes("AssertionError"));
    assert.ok(!log?.includes("\nOK\n"));
  }
});

test("history spreads captures across plausible work sessions", () => {
  const dayMs = 24 * 60 * 60 * 1000;
  const activeDays = new Set(captures.map(({ record }) => Math.floor(record.startedAt / dayMs)));
  const minutes = new Set(
    captures.map(({ record }) => Math.floor(record.startedAt / 60000) % (24 * 60)),
  );
  assert.ok(activeDays.size >= 10, `expected at least 10 active days, got ${activeDays.size}`);
  assert.ok(minutes.size >= 10, `expected varied times of day, got ${minutes.size}`);
  for (let index = 1; index < captures.length; index++) {
    assert.ok(captures[index].record.startedAt > captures[index - 1].record.startedAt);
  }
});

function sidebarCaptures(kind: keyof typeof EXAMPLES) {
  const examples = Object.values(EXAMPLES[kind]).flat();
  assert.ok(examples.length > 0, `Missing sidebar examples for ${kind}`);
  return examples.map(({ expr }) => {
    const preset = queries.find((candidate) => candidate.kind === kind && candidate.expr === expr);
    assert.ok(preset, `Missing ${kind} preset for ${expr}`);
    return preset;
  });
}

test("sidebar query examples have label and graph output", () => {
  for (const preset of sidebarCaptures("query")) {
    assert.ok(preset.label, `Missing label output for ${preset.expr}`);
    assert.ok(preset.graph?.includes("digraph"), `Missing graph output for ${preset.expr}`);
  }
});

test("sidebar cquery examples have label and transition output", () => {
  for (const preset of sidebarCaptures("cquery")) {
    assert.ok(preset.label, `Missing label output for ${preset.expr}`);
    assert.ok(preset.transitions, `Missing transitions output for ${preset.expr}`);
  }
});

test("sidebar aquery examples have action output", () => {
  for (const preset of sidebarCaptures("aquery")) {
    assert.ok(preset.actionOutputs?.length, `Missing actions for ${preset.expr}`);
  }
});

test("the preview landing query has captured output", () => {
  const preset = queries.find(({ kind, expr }) => kind === "query" && expr === "//...");
  assert.ok(preset?.label?.includes("//rates:rate_server"));
  assert.ok(preset?.label?.includes("//dispatch:quote_contract_test"));
  assert.ok(preset?.graph?.includes('"//ops:release_manifest" -> "//rates:rate_server"'));
});

test("preview target and configuration fixtures retain real Bazel detail", () => {
  const labels = workspace.targets.map(({ label }) => label).sort();
  assert.deepEqual(Object.keys(workspace.targetDetails).sort(), labels);
  assert.deepEqual(Object.keys(workspace.configured).sort(), labels);
  for (const { configuration, inputs } of Object.values(workspace.configured)) {
    assert.ok(Object.hasOwn(workspace.configurations, configuration));
    for (const { checksum } of inputs) assert.ok(Object.hasOwn(workspace.configurations, checksum));
  }
  const detail = workspace.targetDetails["//rates:rate_server"];
  assert.equal(detail.target.ruleClass, "cc_binary");
  assert.ok(workspace.ruleClasses.cc_binary.attribute.length > 10);
  assert.ok(detail.attributes.some((attribute) => attribute.explicitlySpecified));

  const configured = workspace.configured["//ops:release_smoke_test"];
  const configurations: Record<
    string,
    {
      mnemonic: string;
      fragments?: unknown[];
      fragmentOptions?: { name: string; options?: unknown[] }[];
    }
  > = workspace.configurations;
  const selected = configurations[configured.configuration];
  assert.ok(selected.fragments && selected.fragments.length > 5);
  assert.ok(selected.fragmentOptions && selected.fragmentOptions.length > 5);
  for (const configuration of Object.values(configurations)) {
    assert.ok(configuration.fragmentOptions?.every((group) => Array.isArray(group.options)));
  }
  assert.ok(
    configured.inputs.some(({ checksum }) => configurations[checksum]?.mnemonic === "k8-opt-exec"),
  );
  assert.ok(workspace.actions.some((action) => action.mnemonic === "CppCompile"));
});

test("public preview fixtures omit workstation paths, host versions and capture identifiers", () => {
  const data = JSON.stringify([history, workspace, queries]);
  const forbidden = [
    /\/(?:Users|home|private\/(?:tmp|var)|var\/(?:tmp|folders)|tmp|Applications|opt\/homebrew)\//i,
    /(?:macosx|xcode(?: version)?[ =-]|xcode-locator |macosx-version-min=)\d/i,
    /(?:localhost|127\.0\.0\.1):\d+|\b[\w.-]+\.local\b/i,
    /\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d/,
  ];
  for (const pattern of forbidden) {
    assert.ok(!pattern.test(data), `Remove local metadata matching ${pattern} before publishing`);
  }
  for (const action of workspace.actions) {
    assert.ok(
      action.environmentVariables.every(({ key, value }) => {
        if (["HOME", "USER", "LOGNAME", "TMPDIR"].includes(key)) return false;
        return !forbidden.slice(0, 3).some((pattern) => pattern.test(value));
      }),
      "Remove captured local environment variables",
    );
    assert.ok(
      /^[0-9a-f]{64}$/.test(action.configuration.checksum),
      "Keep Bazel's configuration checksum shape",
    );
  }
});
