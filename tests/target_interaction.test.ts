import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const chrome = process.env.ZELITH_TEST_CHROME;
const label = "//api:python";
const generated = "bazel-out/bin/api/generated.txt";
const missing = "api/missing.txt";

function action(mnemonic: string, output: string, outputs: string[], inputs: string[]) {
  return {
    mnemonic,
    owner: label,
    output,
    outputs,
    inputs,
    inputsTruncated: false,
    arguments: ["/bin/echo", output],
    environmentVariables: [],
    executionPlatform: "",
    configuration: null,
  };
}

const detail = {
  target: {
    label,
    location: { file: "/demo/parcel-desk/api/BUILD", line: 39 },
    name: "python",
    pkg: "api",
    ruleClass: "py_library",
  },
  edges: [{ attr: "deps", from: label, to: "//api:rates_proto" }],
  files: [{ owner: label, path: "api/__init__.py", role: "srcs" }],
  instantiationStack: [
    "/demo/parcel-desk/api/BUILD:39:9: <toplevel>",
    "/demo/parcel-desk/defs.bzl:8:3 my_macro",
  ],
  ruleClassInfo: {
    originKey: { file: "//:defs.bzl", name: "my_library" },
    docString: "<p>Rule summary.</p><p>Rule details follow.</p>",
    attributeDocs: {
      srcs: "Source summary. Source detail.",
      outs: "Synthetic outputs never render this.",
    },
  },
  status: "ok",
};

const actionsPayload = {
  actions: [
    action("Generate", generated, [generated], ["api/preinput.txt"]),
    action(
      "FinalCompile",
      "bazel-out/bin/api/python.o",
      ["bazel-out/bin/api/python.o"],
      [generated, missing],
    ),
  ],
  truncated: false,
};

test("target documentation and producer handoff interactions", { skip: !chrome }, async (t) => {
  const server = await createServer({
    mode: "preview",
    server: { host: "127.0.0.1", port: 0, open: false },
    logLevel: "error",
  });
  t.after(() => server.close());
  await server.listen();
  const url = server.resolvedUrls?.local[0];
  assert.ok(url);
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(new URL("/?preview", url).href);
    await page.getByRole("button", { name: "Expand //api" }).waitFor();
    await page.evaluate(
      ({ detail, actionsPayload }) => {
        const internals = (
          window as unknown as {
            __TAURI_INTERNALS__: {
              invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
            };
          }
        ).__TAURI_INTERNALS__;
        const original = internals.invoke.bind(internals);
        (window as unknown as { __runQueryCount: number }).__runQueryCount = 0;
        internals.invoke = async (cmd, args) => {
          if (cmd === "run_query") {
            (window as unknown as { __runQueryCount: number }).__runQueryCount += 1;
          }
          if (cmd === "get_target_detail" && args?.label === detail.target.label) {
            return structuredClone(detail);
          }
          if (
            cmd === "read_target" &&
            args?.label === detail.target.label &&
            args.step === "actions"
          ) {
            return structuredClone(actionsPayload);
          }
          return original(cmd, args);
        };
      },
      { detail, actionsPayload },
    );

    await page.getByRole("button", { name: "Expand //api" }).click();
    await page.getByRole("button", { name: ":python" }).click();
    await page.getByRole("button", { name: "Show full rule docs" }).waitFor();

    assert.equal(await page.getByText("Rule summary.").isVisible(), true);
    assert.equal(await page.getByText("Rule details follow.").count(), 0);
    await page.getByRole("button", { name: "Show full rule docs" }).click();
    assert.equal(await page.getByText("Rule details follow.").isVisible(), true);
    assert.equal(
      await page.getByRole("button", { name: "Show less" }).getAttribute("aria-expanded"),
      "true",
    );

    assert.equal(await page.getByText("Source summary.", { exact: true }).isVisible(), true);
    assert.equal(await page.getByText("Source detail.").count(), 0);
    await page.getByRole("button", { name: "more", exact: true }).click();
    assert.equal(await page.getByText("Source detail.").isVisible(), true);
    await page.getByRole("button", { name: "Show less" }).click();
    assert.equal(await page.getByText("Rule details follow.").count(), 0);
    assert.equal(await page.getByText("Source detail.").isVisible(), true);
    await page.getByRole("button", { name: "less", exact: true }).click();
    assert.equal(await page.getByText("Source detail.").count(), 0);

    await page.getByRole("tab", { name: "Actions" }).click();
    await page.getByRole("button", { name: "+ Flags" }).click();
    await page.getByLabel("Build flags").fill("--config=applied");
    await page.getByRole("button", { name: "Apply" }).click();
    await page.getByText("--config=applied").waitFor();
    await page.getByRole("button", { name: "Edit" }).click();
    await page.getByLabel("Build flags").fill("--config=draft");

    await page.locator(".action-summary", { hasText: "FinalCompile" }).click();
    await page.locator(".action-input", { hasText: "generated.txt" }).click();
    assert.equal(
      (await page.locator(".rail-btn[aria-current='page']").innerText()).trim(),
      "Targets",
    );
    assert.equal(
      await page.locator(".action-item.highlighted", { hasText: "Generate" }).count(),
      1,
    );

    await page.locator(".action-input", { hasText: "missing.txt" }).click();
    await page.getByLabel("Bazel query expression").waitFor();
    assert.equal(
      (await page.locator(".rail-btn[aria-current='page']").innerText()).trim(),
      "Query",
    );
    assert.equal(
      await page.getByRole("tab", { name: "aquery" }).getAttribute("aria-selected"),
      "true",
    );
    assert.equal(
      await page.getByRole("tab", { name: "Table" }).getAttribute("aria-selected"),
      "true",
    );
    assert.equal(
      await page.getByLabel("Bazel query expression").inputValue(),
      'outputs("^api/missing\\.txt$", deps(//api:python))',
    );
    assert.equal(await page.getByLabel("Build flags").inputValue(), "--config=applied");
    assert.equal(
      await page.evaluate(() => (window as unknown as { __runQueryCount: number }).__runQueryCount),
      0,
    );
  } finally {
    await browser.close();
  }
});
