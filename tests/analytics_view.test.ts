import assert from "node:assert/strict";
import { test } from "node:test";
import type { Element, HTMLSelectElement } from "happy-dom";
import type { InvocationSummary } from "../src/lib/analytics.ts";
import { DEFAULT_FILTER } from "../src/lib/invocation.ts";
import { createHtmlParser } from "./svelte-dom.ts";
import { createSvelteHarness } from "./svelte.ts";

test("invocation cards compare durations and counts in percent and success in points", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: Metrics } = await load("/src/lib/InvocationMetrics.svelte");
  const parseHtml = createHtmlParser(t);
  function cards(current: InvocationSummary, previous: InvocationSummary, inProgress: boolean) {
    const summary = {
      current,
      previous,
      previousStart: "2026-03-01",
      previousEnd: "2026-03-07",
      inProgress,
    };
    const view = parseHtml(render(Metrics, { props: { summary } }).body);
    return {
      caption: view.querySelector("p")!.textContent.replace(/\s+/g, " ").trim(),
      values: Array.from(view.querySelectorAll("dd"), (item) =>
        item.textContent?.trim().replace(/\s+/g, " "),
      ),
    };
  }

  const previous = {
    count: 100,
    timed: 100,
    ok: 85,
    failed: 15,
    totalMs: 150000,
    p50Ms: 500,
    p95Ms: 3000,
  };
  const current = {
    count: 108,
    timed: 107,
    ok: 90,
    failed: 10,
    totalMs: 120000,
    p50Ms: 500,
    p95Ms: 3200,
  };
  const today = cards(current, previous, true);
  assert.match(today.caption, /Compared with 2026-03-01 – 2026-03-07 · Today’s data is partial/);
  assert.deepEqual(today.values, [
    "108 ↑ 8%",
    "2m 0s ↓ 20%",
    "90% ↑ 5 pp",
    "500ms 0%",
    "3.2s ↑ 6.7%",
  ]);
  const empty = { count: 0, timed: 0, ok: 0, failed: 0, totalMs: 0, p50Ms: 0, p95Ms: 0 };
  const past = cards(empty, empty, false);
  assert.doesNotMatch(past.caption, /Today/);
  assert.deepEqual(past.values, ["0", "—", "—", "—", "—"]);
});

test("Analytics and Invocations offer shared workspace filters", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: AnalyticsView } = await load("/src/lib/AnalyticsView.svelte");
  const { default: Filters } = await load("/src/lib/InvocationFilters.svelte");
  const parseHtml = createHtmlParser(t);

  function output() {
    return parseHtml(
      render(AnalyticsView, {
        props: {
          value: DEFAULT_FILTER,
          breakdown: "result",
          onbreakdownchange: () => {},
          onchange: () => {},
          workspace: "/workspace",
          active: true,
          invocations: [],
        },
      }).body,
    );
  }

  function selector(view: Element, label: string) {
    const field = Array.from(view.querySelectorAll("label"))
      .find((candidate) => candidate.textContent?.trim().startsWith(label))
      ?.querySelector("select");
    assert.ok(field, `Missing selector labeled "${label}"`);
    return field;
  }

  const choices = (select: HTMLSelectElement) =>
    Array.from(select.options, (option) => option.textContent?.trim());

  await t.test("the selector defaults to Current repository and offers All workspaces", () => {
    const workspace = selector(output(), "Workspace");
    assert.equal(workspace.getAttribute("aria-label"), "Workspace path");
    assert.equal(workspace.selectedOptions[0]?.textContent?.trim(), "Current repository");
    assert.ok(choices(workspace).includes("All workspaces"));
  });

  await t.test("Git-relative path and Workspace keep all choices independently", () => {
    const workspace = { id: "3", path: "/main", rootRelpath: "." };
    const view = parseHtml(
      render(Filters, {
        props: {
          workspace: "/main/app",
          value: { ...DEFAULT_FILTER, rootRelpath: "app", workspace },
          workspaces: [
            { id: "1", path: "/main/app", rootRelpath: "app" },
            { id: "2", path: "/other/app", rootRelpath: "app" },
            workspace,
            { id: "4", path: "/unknown", rootRelpath: null },
            { id: "5", path: "/main/tools", rootRelpath: "tools" },
          ],
          onchange: () => {},
        },
      }).body,
    );
    const roots = selector(view, "Git-relative path");
    assert.deepEqual(
      new Set(choices(roots)),
      new Set(["All paths", "Unknown", "tools", ".", "app"]),
    );
    assert.equal(
      Array.from(roots.options).find((option) => option.textContent === "Unknown")?.value,
      "",
    );
    assert.equal(roots.options.length, 5);
    assert.equal(roots.querySelector("option[selected]")?.getAttribute("value"), "app");

    const workspaces = selector(view, "Workspace");
    assert.deepEqual(
      new Set(choices(workspaces)),
      new Set([
        "Current repository",
        "All workspaces",
        "/main",
        "/main/app",
        "/main/tools",
        "/other/app",
        "/unknown",
      ]),
    );
    assert.equal(workspaces.options.length, 7);
    assert.equal(workspaces.querySelector("option[selected]")?.getAttribute("value"), "3");
  });

  await t.test("offers the core command set alongside all and individual commands", () => {
    const view = output();
    const commands = selector(view, "Command");
    assert.equal(commands.selectedOptions[0]?.textContent?.trim(), "build / test / run");
    assert.equal(
      Array.from(commands.options)
        .find((option) => option.value === "*")
        ?.textContent?.trim(),
      "All commands",
    );
    assert.ok(choices(commands).includes("build"));
    assert.ok(
      !Array.from(view.querySelectorAll("label")).some((label) =>
        label.textContent?.trim().startsWith("Status"),
      ),
    );
  });

  await t.test("counts the date range once and keeps filter details inside the popover", () => {
    function compact(day: string | null, cmd: string | null = null) {
      const view = parseHtml(
        render(Filters, {
          props: {
            compact: true,
            workspace: "/workspace",
            value: { ...DEFAULT_FILTER, cmd, start: day, end: day },
            onchange: () => {},
          },
        }).body,
      );
      const popover = view.querySelector('[popover="auto"]');
      assert.ok(popover, "Filter fields should be inside a popover");
      assert.equal(popover.querySelectorAll('input[type="date"]').length, 2);
      for (const label of ["Git-relative path", "Status", "Workspace", "Command", "Result"]) {
        selector(popover, label);
      }

      assert.ok(
        Array.from(view.querySelectorAll("select")).every((field) => popover.contains(field)),
      );
      const trigger = Array.from(view.querySelectorAll("button")).find((button) =>
        button.textContent?.trim().startsWith("Filters"),
      );
      assert.ok(trigger && !popover.contains(trigger));
      return trigger.textContent?.trim();
    }
    assert.equal(compact(null), "Filters");
    assert.equal(compact(null, "*"), "Filters (1)");
    assert.equal(compact("2026-12-16", "build"), "Filters (2)");
    assert.equal(compact("2026-12-16"), "Filters (1)");
  });

  await t.test("omits the day-click hint and uses an icon refresh button in the header", () => {
    const view = output();
    assert.doesNotMatch(view.textContent ?? "", /Click any day to inspect/);
    const header = view.querySelector("header");
    assert.ok(header);
    const buttons = Array.from(header.querySelectorAll("button"));
    assert.ok(buttons.some((button) => button.textContent?.trim() === "Reset filters"));
    const refresh = buttons.find(
      (button) => button.getAttribute("aria-label") === "Refresh analytics",
    );
    assert.ok(refresh);
    assert.equal(refresh.title, "Refresh analytics");
    assert.ok(refresh.querySelector("svg"));
    assert.equal(refresh.textContent?.trim(), "");
  });
});
