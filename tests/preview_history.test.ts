import assert from "node:assert/strict";
import { test } from "node:test";
import { capturedRecord, findReplay, type CapturedInvocation } from "../src/preview/history.ts";
import { previewAnalytics } from "../src/preview/analytics.ts";
import queries from "../src/preview/queries.json" with { type: "json" };
import history from "../src/preview/history.json" with { type: "json" };
import workspace from "../src/preview/workspace.json" with { type: "json" };

const captures: CapturedInvocation[] = history;

test("failed test counts distinguish configurations and missing summaries", () => {
  const item = captures[0];
  const count = (tests: CapturedInvocation["bep"]["tests"], truncated = false) =>
    capturedRecord({ ...item, bep: { ...item.bep, tests, truncated } }, "/demo", 0).failedTestCount;
  const label = "//:rates";
  assert.equal(count([]), undefined);
  assert.equal(count([{ label, status: "FAILED" }], true), undefined);
  assert.equal(count([{ label, status: "PASSED" }]), 0);
  assert.equal(
    count([
      { label, configuration: "a", status: "FAILED" },
      { label, configuration: "a", status: "FAILED" },
      { label, configuration: "b", status: "TIMEOUT" },
      { label, status: "FLAKY" },
    ]),
    2,
  );
});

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
      item.bep.runnerCounts?.filter((r) => r.name !== "total" && r.name !== "internal") ?? [];
    assert.equal(
      row.spawnTotal ?? 0,
      spawns.reduce((sum, r) => sum + r.count, 0),
    );
  }
});

test("a replay uses the newest exact command and never substitutes another target", () => {
  const label = "//dispatch:quote";
  const build = findReplay(captures, "build", label, "");
  assert.ok(build);
  assert.equal(build.record.exitCode, 0);
  assert.equal(findReplay(captures.toReversed(), "build", label, ""), build);
  assert.equal(findReplay(captures, "build", label, "--other"), undefined);
  assert.equal(findReplay(captures, "test", label, ""), undefined);
  assert.equal(findReplay(captures, "build", "//missing:target", ""), undefined);
});

test("preview module explanations and test logs refer to the selected label", () => {
  const explanations: Record<string, string> = workspace.explanations;
  for (const { key } of workspace.modules.modules) {
    assert.ok(explanations[key].includes(key));
  }
  for (const item of captures) {
    for (const test of item.bep.tests) {
      const entry = item.testLogs?.find(
        ({ label, configuration }) => label === test.label && configuration === test.configuration,
      );
      assert.ok(entry?.log.includes(test.label));
    }
  }
});

test("public preview fixtures omit workstation paths, host versions and capture identifiers", () => {
  const data = JSON.stringify([history, workspace, queries]);
  const forbidden = [
    /\/(?:Users|home|private\/(?:tmp|var)|var\/(?:tmp|folders)|tmp|Applications|opt\/homebrew)\//i,
    /(?:macosx|xcode(?: version)?[ =-]|xcode-locator |macosx-version-min=)\d/i,
    /(?:localhost|127\.0\.0\.1):\d+|\b[\w.-]+\.local\b/i,
    /\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d/,
    /\b(?!00000000-0000-4000-8000-)[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/i,
  ];
  for (const pattern of forbidden) {
    assert.ok(!pattern.test(data), `Remove local metadata matching ${pattern} before publishing`);
  }
  for (const action of workspace.actions) {
    assert.ok(action.environmentVariables.length === 0, "Remove captured environment variables");
    assert.ok(
      /^c0ffee[0-9a-f]0{57}$/.test(action.configuration.checksum),
      "Replace the captured configuration checksum",
    );
  }
});
