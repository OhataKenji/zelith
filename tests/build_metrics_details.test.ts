import { test } from "node:test";
import assert from "node:assert/strict";
import type { HTMLElement } from "happy-dom";
import type { Bep } from "../src/lib/types.ts";
import { createSvelteHarness } from "./svelte.ts";
import { createHtmlParser } from "./svelte-dom.ts";

const EMPTY: Bep = { targets: [], tests: [], truncated: false };

test("BuildMetricsDetails renders only recorded BEP metric groups", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: BuildMetricsDetails } = await load(
    "/src/lib/invocation/BuildMetricsDetails.svelte",
  );

  const parseHtml = createHtmlParser(t);

  function output(bep: Bep | null | undefined, loading = false) {
    return parseHtml(render(BuildMetricsDetails, { props: { bep, loading } }).body);
  }
  function ok(partial: Partial<Bep>) {
    return output({ ...EMPTY, ...partial });
  }
  function group(view: ReturnType<typeof output>, title: string) {
    const heading = Array.from(view.querySelectorAll("h4")).find(
      (heading) => heading.textContent?.trim() === title,
    );
    const section = heading?.closest("section");
    assert.ok(section, `Missing group "${title}"`);
    return section;
  }
  function rows(view: ReturnType<typeof output>, title: string) {
    return Array.from(group(view, title).querySelectorAll("dt, dd"), (term) =>
      term.textContent?.trim(),
    );
  }

  function barWidths(view: ReturnType<typeof output>, title: string) {
    return Array.from(
      group(view, title).querySelectorAll("dd"),
      (cell) => cell.querySelector<HTMLElement>('[aria-hidden="true"]')?.style.width,
    );
  }

  await t.test("renders all recorded groups with formatted counts and pins Total last", () => {
    const view = ok({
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
    assert.deepEqual(rows(view, "Local action cache"), [
      "Hits",
      "6,787",
      "Misses",
      "19",
      "Digest mismatch",
      "19",
    ]);
    const missReason = group(view, "Local action cache").querySelector(
      'dt[title="DIGEST_MISMATCH"]',
    );
    assert.equal(missReason?.textContent?.trim(), "Digest mismatch");
    assert.deepEqual(rows(view, "Output artifacts from local action cache"), [
      "Files",
      "7",
      "Size",
      "2.00 KiB (2,048 B)",
    ]);
    assert.deepEqual(rows(view, "Runner count"), [
      "internal",
      "4",
      "darwin-sandbox",
      "5",
      "Total",
      "9",
    ]);
    assert.deepEqual(rows(view, "Test cache"), ["Cached test actions", "3", "Test attempts", "5"]);
    assert.deepEqual(rows(view, "Remote analysis cache"), ["Hits", "5", "Misses", "0"]);
  });

  await t.test("scales bars to the largest plotted count in each group", () => {
    const view = ok({
      cacheMetrics: {
        localActionCache: {
          hits: 8,
          misses: 4,
          missReasons: [{ name: "DIGEST_MISMATCH", count: 4 }],
        },
      },
      runnerCounts: [
        { name: "total", count: 16 },
        { name: "internal", count: 9 },
        { name: "remote cache hit", count: 1 },
        { name: "disk cache hit", count: 2 },
        { name: "local", count: 4 },
        { name: "remote", count: 0 },
      ],
    });
    assert.deepEqual(barWidths(view, "Local action cache"), ["100%", "50%", undefined]);
    assert.deepEqual(barWidths(view, "Runner count"), [
      undefined,
      "25%",
      "50%",
      "100%",
      undefined,
      undefined,
    ]);
  });

  await t.test("omits unrecorded groups and shows one empty message when none exist", () => {
    const empty = ok({});
    assert.match(empty.textContent ?? "", /No build metrics recorded\./);
    assert.ok(!empty.querySelector("h4"), "Empty metrics should not show a group heading");

    const partial = ok({
      cacheMetrics: { localActionCache: { hits: 0, misses: 0 } },
    });
    assert.deepEqual(rows(partial, "Local action cache"), ["Hits", "0", "Misses", "0"]);
    assert.deepEqual(barWidths(partial, "Local action cache"), [undefined, undefined]);
    assert.deepEqual(
      Array.from(partial.querySelectorAll("h4"), (heading) => heading.textContent),
      ["Local action cache"],
    );
  });

  await t.test("renders loading and omits heading when BEP is absent and idle", () => {
    assert.match(output(undefined, true).textContent ?? "", /Loading build metrics…/);
    assert.equal(output(undefined, false).textContent?.trim(), "");
    assert.equal(output(null, false).textContent?.trim(), "");
  });
});

test("InvocationView renders one BEP notice in Details without duplicate live regions", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: InvocationView } = await load("/src/lib/InvocationView.svelte");
  const parseHtml = createHtmlParser(t);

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
    return parseHtml(
      render(InvocationView, {
        props: {
          view: {
            state: { workspace: "/ws", scope: ["//..."], bazel: true },
            selectedInvocationId: record.id,
            invocation: { record },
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
      }).body,
    );
  }

  const details = renderView("Details");
  assert.equal(details.textContent?.match(/disk failure/g)?.length, 1);
  const alerts = details.querySelectorAll('[role="alert"]');
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].textContent ?? "", /disk failure/);
  assert.doesNotMatch(details.textContent ?? "", /Build metrics/);

  const all = renderView("All");
  const heading = Array.from(all.querySelectorAll("h2")).find(
    (heading) => heading.textContent?.trim() === "Details",
  );
  assert.ok(heading?.id);
  const section = heading.closest("section");
  assert.ok(section);
  assert.equal(section.getAttribute("aria-labelledby"), heading.id);
  assert.equal(section.textContent?.match(/disk failure/g)?.length, 1);
  assert.ok(!section.querySelector('[role="alert"], [aria-live]'));
});
