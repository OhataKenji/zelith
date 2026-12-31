import { test } from "node:test";
import assert from "node:assert/strict";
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

  function table(view: ReturnType<typeof output>, name: string) {
    const tables = group(view, "action_summary").querySelectorAll("table");
    const match = Array.from(tables).find(
      (el) => (el.caption?.textContent ?? el.getAttribute("aria-label")) === name,
    );
    assert.ok(match, `Missing table "${name}"`);
    return Array.from(match.rows, (row) =>
      Array.from(row.cells, (cell) => cell.textContent.trim()),
    );
  }

  await t.test("renders the other metric groups without an action summary", () => {
    const view = ok({
      cacheMetrics: {
        reusedArtifacts: { files: 7, bytes: 2048 },
        remoteAnalysisCache: { hits: 5, misses: 0 },
      },
      tests: [
        { label: "//pkg:a", status: "PASSED", totalNumCached: 2, totalRunCount: 4 },
        { label: "//pkg:b", status: "PASSED", totalNumCached: 1, totalRunCount: 1 },
      ],
    });
    assert.doesNotMatch(view.textContent, /action_summary/);
    assert.deepEqual(rows(view, "Output artifacts from local action cache"), [
      "Files",
      "7",
      "Size",
      "2.00 KiB (2,048 B)",
    ]);
    assert.deepEqual(rows(view, "Test cache"), ["Cached test actions", "3", "Test attempts", "5"]);
    assert.deepEqual(rows(view, "Remote analysis cache"), ["Hits", "5", "Misses", "0"]);
  });

  await t.test("shows the reported action counters and runner rows in BEP order", () => {
    const view = ok({
      actionSummary: {
        actionsCreated: "12",
        actionsCreatedNotIncludingAspects: "10",
        actionsExecuted: "5",
        actionData: [],
        runnerCount: [
          { name: "total", count: 5, execKind: "" },
          { name: "disk cache hit", count: 2, execKind: "Remote" },
          { name: "internal", count: 1 },
          { name: "local", count: 6, execKind: "Local" },
        ],
      },
    });
    assert.deepEqual(rows(view, "action_summary"), [
      "actions_created",
      "12",
      "actions_created_not_including_aspects",
      "10",
      "actions_executed",
      "5",
    ]);
    assert.deepEqual(table(view, "runner_count"), [
      ["name", "count", "exec_kind"],
      ["total", "5", "—"],
      ["disk cache hit", "2", "Remote"],
      ["internal", "1", "—"],
      ["local", "6", "Local"],
    ]);
    assert.doesNotMatch(view.textContent, /action_cache_statistics|action_data|No build metrics/);
  });

  await t.test("keeps action data and repeated miss details under their BEP fields", () => {
    const view = ok({
      actionSummary: {
        actionsExecuted: "1",
        runnerCount: [],
        actionData: [
          {
            mnemonic: "Genrule",
            actionsExecuted: "1",
            firstStartedMs: "1700000000000",
            lastEndedMs: "1700000000010",
            userTime: "0.001s",
            actionsCreated: "4",
          },
        ],
        actionCacheStatistics: {
          hits: 0,
          misses: 3,
          sizeInBytes: "9007199254740993",
          missDetails: [
            { reason: "NOT_CACHED", count: 1 },
            { reason: 99, count: 0 },
            { reason: "NOT_CACHED", count: 2 },
          ],
        },
      },
    });
    const summary = group(view, "action_summary");
    assert.equal(summary.querySelector("h5")?.textContent, "action_cache_statistics");
    assert.match(summary.textContent, /9,007,199,254,740,993/);
    assert.doesNotMatch(summary.textContent, /runner_count/);
    assert.deepEqual(table(view, "miss_details"), [
      ["reason", "count"],
      ["NOT_CACHED", "1"],
      ["99", "0"],
      ["NOT_CACHED", "2"],
    ]);
    assert.deepEqual(table(view, "action_data")[1], [
      "Genrule",
      "1",
      "1700000000000",
      "1700000000010",
      "—",
      "0.001s",
      "4",
    ]);
  });

  await t.test("shows one empty message when no metrics exist", () => {
    const empty = ok({});
    assert.match(empty.textContent, /No build metrics recorded\./);
    assert.ok(!empty.querySelector("h4"));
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
