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
        .replace(/<span\b[^>]*data-status="([^"]+)"[^>]*>/g, "$1 ")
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
      "succeeded //pkg:lib Configuration: cfg-a Completed",
      "succeeded //pkg:lib Aspect: rustfmt Configuration: cfg-a Completed",
      "failed //pkg:lib Aspect: clippy Configuration: cfg-a Failed",
      "succeeded //pkg:lib Configuration: cfg-b Completed",
    ]);
  });

  await t.test("missing aspect and configuration render no placeholder metadata", () => {
    const html = output([
      { label: "//pkg:bare", ok: true },
      { label: "//pkg:aspect-only", ok: false, aspect: "ObjcProtoAspect" },
    ]);
    assert.deepEqual(rows(html), [
      "succeeded //pkg:bare Completed",
      "failed //pkg:aspect-only Aspect: ObjcProtoAspect Failed",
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
      "failed //pkg:fail_test View log FAILED",
      "succeeded //pkg:pass_test PASSED",
    ]);

    const withoutContext = output([], [{ label: "//pkg:fail_test", status: "FAILED" }]);
    assert.deepEqual(rows(withoutContext), ["failed //pkg:fail_test FAILED"]);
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
      "succeeded //pkg:check Configuration: none PASSED",
      "failed //pkg:check Configuration: cfg-b View log FAILED",
      "failed //pkg:check View log FAILED",
    ]);
    assert.doesNotMatch(html, /role="region"/);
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
      "succeeded //pkg:check Configuration: a PASSED",
      "failed //pkg:check Configuration: b View log FAILED",
      "failed //pkg:check Configuration: a View log FAILED",
      "failed //pkg:check Configuration: b TIMEOUT",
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
      "succeeded //pkg:single cached PASSED",
      "succeeded //pkg:retried cached PASSED",
      "succeeded //pkg:sharded 2 cached PASSED",
      "succeeded //pkg:fresh PASSED",
    ]);
  });
});
