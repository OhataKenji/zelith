import { test } from "node:test";
import assert from "node:assert/strict";
import type { Bep, InvocationDetail, InvocationRecord, Section } from "../src/lib/types.ts";
import { createHtmlParser, createSvelteDom } from "./svelte-dom.ts";
import { createSvelteHarness } from "./svelte.ts";
interface ComparisonClient {
  flushSync(): void;
  mockIPC: typeof import("@tauri-apps/api/mocks").mockIPC;
  mountComparison(props: {
    left: InvocationDetail;
    leftLoading: boolean;
    leftError: string | null;
    workspace: string;
    runningIds: string[];
    targetId: string;
    oncompare(id: string): void;
  }): () => Promise<void>;
}

function detail(
  record: Partial<InvocationRecord> = {},
  bep: Section<Bep> = { status: "ok", data: { targets: [], tests: [], truncated: false } },
): InvocationDetail {
  return {
    record: { id: "left-id", ...record },
    log: { status: "missing" },
    artifacts: { status: "missing" },
    bep,
  };
}

function comparisonInput(root: ReturnType<ReturnType<typeof createHtmlParser>>) {
  const labels = [...root.querySelectorAll("label")].filter(
    (label) => label.textContent.trim() === "Comparison invocation",
  );
  assert.equal(labels.length, 1, "the comparison input must have one label");
  const [label] = labels;
  assert.ok(label.htmlFor, "the comparison input needs an associated label");
  const input = [...root.querySelectorAll("input")].find((input) => input.id === label.htmlFor);
  assert.ok(input, "the comparison label must point to an input");
  return input;
}

test("ComparisonPanel renders the comparison form for the selected invocation", async (t) => {
  const parse = createHtmlParser(t);
  const { load, render } = await createSvelteHarness(t);
  const { default: ComparisonPanel } = await load("/src/lib/invocation/ComparisonPanel.svelte");

  function output(overrides: Record<string, unknown> = {}): string {
    return render(ComparisonPanel, {
      props: {
        left: detail(),
        leftLoading: false,
        leftError: null,
        workspace: "/workspace",
        runningIds: [],
        ...overrides,
      },
    }).body.replace(/<!--[\s\S]*?-->/g, "");
  }

  await t.test("shows the selected ID with a labeled, enabled input", () => {
    const root = parse(output());
    const table = root.querySelector("table");
    assert.ok(table);
    assert.match(table.textContent, /left-id/);
    assert.equal(table.getAttribute("aria-label"), "Invocation comparison");
    assert.equal(
      table.querySelector("caption"),
      null,
      "the accessible name is already on the table",
    );
    const input = comparisonInput(root);
    assert.equal(input.disabled, false);
    assert.ok(input.placeholder);
  });

  await t.test("keeps the comparison table at the root and labels its duration row", () => {
    const root = parse(output());
    const table = root.querySelector("table");
    assert.ok(table);
    // InvocationView owns scrolling. The comparison panel contributes the table directly.
    assert.equal(table.parentElement, root);
    const headings = [...table.querySelectorAll('th[scope="row"]')];
    assert.ok(headings.some((heading) => heading.textContent.trim() === "Duration"));
  });

  await t.test("disables the input while the left detail is loading", () => {
    const root = parse(output({ left: null, leftLoading: true }));
    assert.equal(comparisonInput(root).disabled, true);
    assert.match(root.textContent, /Loading…/);
  });

  await t.test("disables the input when the left detail failed", () => {
    const root = parse(output({ leftError: "read failed" }));
    assert.equal(comparisonInput(root).disabled, true);
    assert.match(root.textContent, /read failed/);
  });

  await t.test("disables the input while the compared invocation is running", () => {
    const root = parse(output({ runningIds: ["left-id"] }));
    assert.equal(comparisonInput(root).disabled, true);
    assert.match(root.textContent, /Comparison is available/);
  });

  await t.test("keeps the input enabled when a different invocation is running", () => {
    const root = parse(output({ runningIds: ["other-id"] }));
    assert.equal(comparisonInput(root).disabled, false);
  });

  await t.test(
    "requests the remembered baseline and renders the result",
    { timeout: 10_000 },
    async (t) => {
      const { client, document } = await createSvelteDom<ComparisonClient>(
        t,
        new URL("./fixtures/comparison_panel_client.js", import.meta.url),
      );
      const requests: unknown[] = [];
      let deliver!: (value: InvocationDetail) => void;
      const reply = new Promise<InvocationDetail>((resolve) => {
        deliver = resolve;
      });
      let applied!: (id: string) => void;
      const picked = new Promise<string>((resolve) => {
        applied = resolve;
      });
      client.mockIPC((command, args) => {
        requests.push({ command, args: structuredClone(args) });
        return reply;
      });
      t.after(
        client.mountComparison({
          left: detail({ cmd: "build", commandArguments: "//app:current" }),
          leftLoading: false,
          leftError: null,
          workspace: "/workspace",
          runningIds: [],
          targetId: "prev-chosen-id",
          oncompare: applied,
        }),
      );
      assert.equal(comparisonInput(document.body).disabled, true);
      assert.deepEqual(requests, [
        {
          command: "get_comparison",
          args: { workspace: "/workspace", leftId: "left-id", rightId: "prev-chosen-id" },
        },
      ]);
      deliver(detail({ id: "prev-chosen-id", cmd: "test", commandArguments: "//app:baseline" }));
      assert.equal(await picked, "prev-chosen-id");
      client.flushSync();

      const input = comparisonInput(document.body);
      assert.equal(input.value, "prev-chosen-id");
      assert.equal(input.disabled, false);
      const values = [...document.querySelectorAll("tbody td:last-child")].map(
        (cell) => cell.textContent,
      );
      assert.ok(
        values.includes("//app:baseline"),
        "the retrieved baseline must appear in the right column",
      );
    },
  );

  await t.test("escapes option values in the rendered HTML", () => {
    const html = output({
      left: detail(
        {},
        {
          status: "ok",
          data: {
            targets: [],
            tests: [],
            truncated: false,
            options: {
              startupOptions: [],
              explicitStartupOptions: [],
              cmdLine: ["<script>alert(1)</script>"],
              explicitCmdLine: [],
            },
          },
        },
      ),
    });
    assert.doesNotMatch(html, /<script>alert/);
    assert.match(html, /&lt;script>alert\(1\)&lt;\/script>/);
  });

  await t.test("surfaces a non-ok BEP section as a notice", () => {
    const html = output({
      left: detail(
        {},
        {
          status: "incomplete",
          data: { targets: [], tests: [], truncated: false },
          note: "saved prefix missing",
        },
      ),
    });
    assert.ok(html.includes("saved prefix missing"));
  });

  await t.test("InvocationView shows the Compare tab without the form on All", async () => {
    const { emptyView } = await load("/src/lib/session.ts");
    const { default: InvocationView } = await load("/src/lib/InvocationView.svelte");
    const left = detail();
    const view = {
      ...emptyView(),
      content: { kind: "invocation" as const, id: "left-id", page: "targets" as const },
      invocations: [left.record],
      invocation: { record: left.record },
      detail: left,
    };
    const html = render(InvocationView, {
      props: {
        view,
        reload: () => {},
        onstop: () => {},
        onconsole: () => {},
      },
    }).body.replace(/<!--[\s\S]*?-->/g, "");
    const root = parse(html);
    const tabs = [...root.querySelectorAll('[role="tab"]')];
    assert.ok(tabs.some((tab) => tab.textContent.trim() === "Compare"));
    assert.ok(
      ![...root.querySelectorAll("label")].some(
        (label) => label.textContent.trim() === "Comparison invocation",
      ),
    );
    const active = tabs.find((tab) => tab.getAttribute("aria-selected") === "true");
    assert.equal(active?.textContent.trim(), "All");
    const panel = root.querySelector('[role="tabpanel"]');
    assert.ok(panel);
    assert.equal(panel.getAttribute("aria-labelledby"), active?.id);
    const headings = [...panel.querySelectorAll("h2, h3")].map((heading) =>
      heading.textContent.trim(),
    );
    for (const section of ["Targets", "Artifacts", "Details", "Logs", "Timing"]) {
      assert.ok(headings.includes(section), `missing section heading ${section}`);
    }
  });

  await t.test("InvocationHeader leads the h1 with the command", async () => {
    const { default: InvocationHeader } = await load("/src/lib/InvocationHeader.svelte");
    const { invocationStatus } = await load("/src/lib/invocation.ts");

    function header(record: InvocationRecord): string {
      return render(InvocationHeader, {
        props: { record, status: invocationStatus(record, null), onstop: () => {} },
      }).body.replace(/<!--[\s\S]*?-->/g, "");
    }

    function h1Text(html: string): string {
      const heading = parse(html).querySelector("h1");
      assert.ok(heading);
      return heading.textContent.replace(/\s+/g, " ").trim();
    }

    const withCmd = header({ id: "run-id", cmd: "build", commandArguments: "//app:server" });
    assert.equal(h1Text(withCmd), "build //app:server");
    assert.equal(
      h1Text(header({ id: "run-id", commandArguments: "//app:server" })),
      "//app:server",
    );
    assert.equal(h1Text(header({ id: "run-id", cmd: "build" })), "build run-id");
  });

  await t.test(
    "InvocationHeader disables Re-run when the invocation cannot run again",
    async () => {
      const { default: InvocationHeader } = await load("/src/lib/InvocationHeader.svelte");
      const { invocationStatus } = await load("/src/lib/invocation.ts");
      const record: InvocationRecord = { id: "run-id", cmd: "test", commandArguments: "//pkg:all" };
      function rerun(canRerun: boolean) {
        const html = render(InvocationHeader, {
          props: {
            record,
            status: invocationStatus(record, null),
            canRerun,
            onstop: () => {},
            onrerun: () => {},
          },
        }).body;
        const buttons = [...parse(html).querySelectorAll("button")];
        const action = buttons.find((button) => button.textContent.trim() === "Re-run…");
        assert.ok(action);
        assert.ok(!buttons.some((button) => button.textContent.includes("Edit flags")));
        return action;
      }

      assert.equal(rerun(true).disabled, false);
      assert.equal(rerun(false).disabled, true);
    },
  );
});
