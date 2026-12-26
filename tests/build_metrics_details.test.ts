import { test } from "node:test";
import assert from "node:assert/strict";
import type { Bep } from "../src/lib/types.ts";
import { createSvelteHarness } from "./svelte.ts";

const EMPTY: Bep = { targets: [], tests: [], truncated: false };

function visibleText(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

test("BuildMetricsDetails renders only recorded BEP metric groups", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: BuildMetricsDetails } = await load(
    "/src/lib/invocation/BuildMetricsDetails.svelte",
  );

  function output(bep: Bep | null | undefined, loading = false): string {
    return render(BuildMetricsDetails, { props: { bep, loading } }).body.replace(
      /<!--[\s\S]*?-->/g,
      "",
    );
  }
  function ok(partial: Partial<Bep>): string {
    return output({ ...EMPTY, ...partial });
  }
  function groupText(html: string, title: string): string {
    const match = html.match(new RegExp(`<h4>${title}</h4>([\\s\\S]*?)</section>`));
    assert.ok(match, `missing group ${title}`);
    return visibleText(match[1]);
  }

  await t.test("renders all recorded groups with formatted counts and pins Total last", () => {
    const html = ok({
      cacheMetrics: {
        localActionCache: {
          hits: 6787,
          misses: 19,
          missReasons: [{ name: "DIGEST_MISMATCH", count: 19 }],
        },
        reusedArtifacts: { files: 7, bytes: 2048 },
        remoteAnalysisCache: { hits: 5, misses: 0 },
      },
      runnerCounts: [
        { name: "total", count: 9 },
        { name: "internal", count: 4 },
        { name: "darwin-sandbox", count: 5 },
      ],
      tests: [
        { label: "//pkg:a", status: "PASSED", totalNumCached: 2, totalRunCount: 4 },
        { label: "//pkg:b", status: "PASSED", totalNumCached: 1, totalRunCount: 1 },
      ],
    });
    assert.equal(groupText(html, "Local action cache"), "Hits 6,787 Misses 19 Digest mismatch 19");
    assert.match(
      html,
      /<dt title="DIGEST_MISMATCH" class="build-metrics-subkey">Digest mismatch<\/dt>/,
    );
    assert.equal(
      groupText(html, "Output artifacts from local action cache"),
      "Files 7 Size 2.00 KiB (2,048 B)",
    );
    assert.equal(groupText(html, "Runner count"), "internal 4 darwin-sandbox 5 Total 9");
    assert.equal(groupText(html, "Test cache"), "Cached test actions 3 Test attempts 5");
    assert.equal(groupText(html, "Remote analysis cache"), "Hits 5 Misses 0");
  });

  await t.test("omits unrecorded groups and shows one empty message when none exist", () => {
    const empty = ok({});
    assert.match(empty, /No build metrics recorded\./);
    assert.ok(!empty.includes("<h4>"));

    const partial = ok({
      cacheMetrics: { localActionCache: { hits: 0, misses: 0 } },
    });
    assert.equal(groupText(partial, "Local action cache"), "Hits 0 Misses 0");
    assert.ok(!partial.includes("Remote analysis cache"));
    assert.ok(!partial.includes("Test cache"));
  });

  await t.test("renders loading and omits heading when BEP is absent and idle", () => {
    assert.match(output(undefined, true), /Loading build metrics…/);
    assert.equal(visibleText(output(undefined, false)), "");
    assert.equal(visibleText(output(null, false)), "");
  });
});

test("InvocationView renders one BEP notice in Details without duplicate live regions", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: InvocationView } = await load("/src/lib/InvocationView.svelte");

  function renderView(tab: "Details" | "All") {
    const record = {
      id: "inv-1",
      cmd: "build" as const,
      patterns: ["//..."],
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_001_000,
      exitCode: 0,
      workspace: "/ws",
    };
    const detail = {
      record,
      bep: { status: "read_error" as const, note: "disk failure" },
      console: { status: "missing" as const },
      profile: { status: "missing" as const },
    };
    return render(InvocationView, {
      props: {
        view: {
          state: { workspace: "/ws", scope: ["//..."], bazel: true },
          selectedInvocationId: record.id,
          invocation: { record },
          invocationFilter: { workspace: "repository" },
          invocationTab: tab,
          invocations: [record],
          historyLoading: false,
          invocationsError: null,
          detail,
          detailLoading: false,
          detailError: null,
          executions: [],
          diagnostics: [],
        },
        reload: () => {},
        onstop: () => {},
        ontab: () => {},
      },
    }).body;
  }

  const detailsHtml = renderView("Details");
  assert.equal((detailsHtml.match(/disk failure/g) ?? []).length, 1);
  assert.equal((detailsHtml.match(/role="alert"/g) ?? []).length, 1);
  assert.ok(!detailsHtml.includes("Build metrics"));

  const allHtml = renderView("All");
  const detailsBlock =
    allHtml.match(/id="invocation-heading-Details"[\s\S]*?<\/section>/)?.[0] ?? "";
  assert.equal((detailsBlock.match(/disk failure/g) ?? []).length, 1);
  assert.equal((detailsBlock.match(/role="alert"/g) ?? []).length, 0);
});
