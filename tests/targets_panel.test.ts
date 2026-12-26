import { test } from "node:test";
import assert from "node:assert/strict";
import type { Bep, Section } from "../src/lib/types.ts";
import { createSvelteHarness } from "./svelte.ts";

test("TargetsPanel distinguishes same-label results by aspect and configuration", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: TargetsPanel } = await load("/src/lib/invocation/TargetsPanel.svelte");

  function output(
    targets: Bep["targets"],
    tests: Bep["tests"] = [],
    extra: Record<string, unknown> = {},
  ): string {
    const section: Section<Bep> = {
      status: "ok",
      data: { targets, tests, truncated: false },
    };
    return render(TargetsPanel, { props: { section, ...extra } }).body.replace(
      /<!--[\s\S]*?-->/g,
      "",
    );
  }

  function rows(html: string): string[] {
    return Array.from(html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g), ([, content]) =>
      content
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    );
  }

  await t.test("same-label results keep their full identity in each row", () => {
    const html = output([
      { label: "//pkg:lib", ok: true, configuration: "cfg-a" },
      { label: "//pkg:lib", ok: true, aspect: "rustfmt", configuration: "cfg-a" },
      { label: "//pkg:lib", ok: false, aspect: "clippy", configuration: "cfg-a" },
      { label: "//pkg:lib", ok: true, configuration: "cfg-b" },
    ]);
    assert.deepEqual(rows(html), [
      "✓ //pkg:lib Configuration: cfg-a Completed",
      "✓ //pkg:lib Aspect: rustfmt Configuration: cfg-a Completed",
      "✗ //pkg:lib Aspect: clippy Configuration: cfg-a Failed",
      "✓ //pkg:lib Configuration: cfg-b Completed",
    ]);
  });

  await t.test("missing aspect and configuration render no placeholder metadata", () => {
    const html = output([
      { label: "//pkg:bare", ok: true },
      { label: "//pkg:aspect-only", ok: false, aspect: "ObjcProtoAspect" },
    ]);
    assert.deepEqual(rows(html), [
      "✓ //pkg:bare Completed",
      "✗ //pkg:aspect-only Aspect: ObjcProtoAspect Failed",
    ]);
  });

  await t.test("aspect values are rendered escaped", () => {
    const html = output([{ label: "//pkg:x", ok: true, aspect: "<script>alert(1)</script>" }]);
    assert.doesNotMatch(html, /<script>alert/);
    assert.match(html, /&lt;script>alert\(1\)&lt;\/script>/);
  });
  await t.test("failed test rows render a Re-run button inheriting explicit flags", () => {
    const section: Section<Bep> = {
      status: "ok",
      data: {
        targets: [],
        tests: [
          { label: "//pkg:pass_test", status: "PASSED" },
          { label: "@@//pkg:fail_test", status: "FAILED" },
          { label: "//pkg:slow_test", status: "TIMEOUT" },
        ],
        truncated: false,
      },
    };
    const html = render(TargetsPanel, {
      props: {
        section,
        canRerunTest: (pattern: string) => pattern !== "//pkg:slow_test",
        onreruntest: () => {},
      },
    }).body.replace(/<!--[\s\S]*?-->/g, "");

    assert.doesNotMatch(html, /aria-label="Re-run \/\/pkg:pass_test"/);
    assert.match(
      html,
      /<button(?=[^>]*aria-label="Re-run @@\/\/pkg:fail_test")(?![^>]*disabled)[^>]*>\s*Re-run…\s*<\/button>/,
    );
    assert.match(
      html,
      /<button(?=[^>]*aria-label="Re-run \/\/pkg:slow_test")(?=[^>]*disabled)[^>]*>\s*Re-run…\s*<\/button>/,
    );
  });

  await t.test("shows View log on failed tests when invocation context is present", () => {
    const withContext = output(
      [],
      [
        { label: "//pkg:fail_test", status: "FAILED" },
        { label: "//pkg:pass_test", status: "PASSED" },
      ],
      { workspace: "/ws", invocationId: "inv-1" },
    );
    assert.deepEqual(rows(withContext), [
      "✗ //pkg:fail_test View log FAILED",
      "✓ //pkg:pass_test PASSED",
    ]);

    const withoutContext = output([], [{ label: "//pkg:fail_test", status: "FAILED" }]);
    assert.deepEqual(rows(withoutContext), ["✗ //pkg:fail_test FAILED"]);
  });

  await t.test("a restored log never opens a passing row or a different configuration", () => {
    const label = "//pkg:check";
    const html = output(
      [],
      [
        { label, configuration: "none", status: "PASSED" },
        { label, configuration: "cfg-b", status: "FAILED" },
        { label, status: "FAILED" },
      ],
      { workspace: "/ws", invocationId: "inv-1", testLog: { label, configuration: "none" } },
    );
    assert.deepEqual(rows(html), [
      "✓ //pkg:check Configuration: none PASSED",
      "✗ //pkg:check Configuration: cfg-b View log FAILED",
      "✗ //pkg:check View log FAILED",
    ]);
    assert.doesNotMatch(html, /role="region"/);
  });

  await t.test("All surfaces failing tests before build results and keeps logs opt-in", () => {
    const targets = [{ label: "//pkg:app", ok: true }];
    const tests = [
      { label: "//pkg:pass", status: "PASSED" },
      { label: "//pkg:flaky", status: "FLAKY" },
      { label: "//pkg:timeout", status: "TIMEOUT" },
      { label: "//pkg:fail", status: "FAILED" },
      { label: "//pkg:fail", configuration: "", status: "FAILED" },
    ];
    const html = output(targets, tests, {
      workspace: "/ws",
      invocationId: "inv-1",
      failuresFirst: true,
    });
    assert.match(html, /5 · 2 failed/);
    assert.deepEqual(rows(html), [
      "✗ //pkg:timeout View log TIMEOUT",
      "✗ //pkg:fail View log FAILED",
      "✗ //pkg:fail FAILED",
      "✗ //pkg:flaky View log FLAKY",
      "✓ //pkg:pass PASSED",
      "✓ //pkg:app Completed",
    ]);
    assert.doesNotMatch(html, /role="region"/);
    assert.equal(rows(output(targets, tests))[0], "✓ //pkg:app Completed");
  });

  await t.test("partial results prioritize visible failures without an exact count", () => {
    const targets = [{ label: "//pkg:app", ok: true }];
    const tests = [{ label: "//pkg:fail", status: "FAILED" }];
    for (const status of ["incomplete", "ok"]) {
      const html = output([], [], {
        failuresFirst: true,
        section: { status, data: { targets, tests, truncated: status === "ok" }, note: "Partial" },
      });
      assert.doesNotMatch(html, /1 failed/);
      assert.equal(rows(html)[0], "✗ //pkg:fail FAILED");
    }
  });

  await t.test("a flaky test alone keeps build results first on All", () => {
    const html = output(
      [{ label: "//pkg:app", ok: true }],
      [{ label: "//pkg:flaky", status: "FLAKY" }],
      { failuresFirst: true, workspace: "/ws", invocationId: "inv-1" },
    );
    assert.deepEqual(rows(html), ["✓ //pkg:app Completed", "✗ //pkg:flaky View log FLAKY"]);
  });

  await t.test("only the first failure per configuration offers the saved log", () => {
    const label = "//pkg:check";
    const html = output(
      [],
      [
        { label, configuration: "a", status: "PASSED" },
        { label, configuration: "b", status: "FAILED" },
        { label, configuration: "a", status: "FAILED" },
        { label, configuration: "b", status: "TIMEOUT" },
      ],
      { workspace: "/ws", invocationId: "inv-1" },
    );
    assert.deepEqual(rows(html), [
      "✓ //pkg:check Configuration: a PASSED",
      "✗ //pkg:check Configuration: b View log FAILED",
      "✗ //pkg:check Configuration: a View log FAILED",
      "✗ //pkg:check Configuration: b TIMEOUT",
    ]);
  });

  await t.test("shows cached indicator on cached test rows", () => {
    const html = output(
      [],
      [
        { label: "//pkg:single", status: "PASSED", totalNumCached: 1, totalRunCount: 1 },
        { label: "//pkg:retried", status: "PASSED", totalNumCached: 1, totalRunCount: 2 },
        { label: "//pkg:sharded", status: "PASSED", totalNumCached: 2, totalRunCount: 4 },
        { label: "//pkg:fresh", status: "PASSED", totalNumCached: 0, totalRunCount: 1 },
      ],
    );
    assert.deepEqual(rows(html), [
      "✓ //pkg:single cached PASSED",
      "✓ //pkg:retried cached PASSED",
      "✓ //pkg:sharded 2 cached PASSED",
      "✓ //pkg:fresh PASSED",
    ]);
  });
});
