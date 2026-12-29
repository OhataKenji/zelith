import { test } from "node:test";
import assert from "node:assert/strict";
import type { HTMLDivElement } from "happy-dom";
import type { Section } from "../src/lib/types.ts";
import { LOG_LINE_HEIGHT } from "../src/lib/terminal_style.ts";
import { createSvelteHarness } from "./svelte.ts";
import { createHtmlParser } from "./svelte-dom.ts";

test("LogPanel displays the available log and its section status", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: LogPanel } = await load("/src/lib/invocation/LogPanel.svelte");
  const parseHtml = createHtmlParser(t);

  function output(section: Section<string> | undefined, loading = false) {
    return parseHtml(render(LogPanel, { props: { section, loading } }).body);
  }

  const logSelector = '[role="textbox"][aria-label="Invocation output"]';

  await t.test("incomplete logs show the saved prefix and the missing-tail notice", () => {
    const view = output({
      status: "incomplete",
      data: "saved prefix",
      note: "event tail is missing",
    });
    const notice = view.querySelector('[role="status"]');
    assert.ok(notice);
    // Warning and info share a status role. The tone class distinguishes their appearance.
    assert.ok(notice.classList.contains("notice--warning"));
    assert.match(notice.textContent, /incomplete — event tail is missing/);
    assert.equal(view.querySelector(logSelector)?.textContent?.trim(), "saved prefix");
  });

  await t.test("an empty incomplete log still explains the missing data", () => {
    const view = output({ status: "incomplete", data: "", note: "invalid last event" });
    assert.match(
      view.querySelector('[role="status"]')?.textContent ?? "",
      /incomplete — invalid last event/,
    );
    assert.ok(view.querySelector(logSelector));
  });

  await t.test("truncated logs show an info notice without an error prefix", () => {
    const view = output({
      status: "truncated",
      data: "tail line",
      note: "Showing the tail — the full log did not fit in storage.",
    });
    const notice = view.querySelector('[role="status"]');
    assert.ok(notice);
    assert.ok(notice.classList.contains("notice--info"));
    assert.match(notice.textContent, /Showing the tail — the full log did not fit in storage\./);
    assert.doesNotMatch(notice.textContent, /incomplete —/);
    assert.equal(view.querySelector(logSelector)?.textContent?.trim(), "tail line");
  });

  await t.test("complete logs have no warning", () => {
    const view = output({ status: "ok", data: "complete output" });
    assert.equal(view.querySelector(logSelector)?.textContent?.trim(), "complete output");
    assert.ok(!view.querySelector('[role="status"], [role="alert"]'));
    assert.doesNotMatch(view.textContent ?? "", /Loading invocation output/);
  });

  await t.test("an outstanding log request shows the loading message", () => {
    const view = output(undefined, true);
    assert.match(view.textContent ?? "", /Loading invocation output…/);
    assert.ok(!view.querySelector(`${logSelector}, [role="status"], [role="alert"]`));
  });

  await t.test("a long log mounts only the first window of lines", () => {
    const lines = Array.from({ length: 5000 }, (_, i) => `line ${i}`);
    lines[4500] = "offscreen-widest-line".padEnd(200, "x");
    const log = output({ status: "ok", data: lines.join("\n") }).querySelector(logSelector);
    assert.ok(log);
    const children = Array.from(log.querySelectorAll<HTMLDivElement>(":scope > div"));
    const mounted = children.filter((child) => child.textContent?.trim());

    assert.doesNotMatch(log.textContent ?? "", /line 4999|offscreen-widest-line/);
    assert.ok(mounted.length > 1 && mounted.length < lines.length);
    assert.deepEqual(
      mounted.map((line) => line.textContent),
      lines.slice(0, mounted.length),
    );
    assert.ok(children.some((child) => child.style.width === "200ch"));
    const unmountedHeight = (lines.length - mounted.length) * LOG_LINE_HEIGHT;
    assert.ok(children.some((child) => child.style.height === `${unmountedHeight}px`));
  });

  await t.test("an unreadable log shows its error without inventing log content", () => {
    const view = output({ status: "read_error", note: "permission denied" });
    assert.match(
      view.querySelector('[role="alert"]')?.textContent ?? "",
      /read error — permission denied/,
    );
    assert.ok(!view.querySelector(logSelector));
    assert.doesNotMatch(view.textContent ?? "", /Loading invocation output/);
  });
});
