import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, type Page } from "playwright-core";
import { createServer } from "vite";

test("keyboard navigation in the Web Demo", async (t) => {
  const server = await createServer({ server: { host: "127.0.0.1", port: 0, watch: null } });
  t.after(() => server.close());
  await server.listen();
  const url = server.resolvedUrls?.local[0];
  assert.ok(url);
  const browser = await chromium.launch({ channel: "chrome", args: ["--use-mock-keychain"] });
  t.after(() => browser.close());

  let page: Page;
  t.beforeEach(async () => {
    page = await browser.newPage();
    await page.goto(url + "?preview&view=targets");
    await page.getByTitle("//api", { exact: true }).waitFor();
  });
  t.afterEach(() => page.close());

  const press = (key: string) => page.keyboard.press(key);
  const focused = (selector: string) => page.locator(selector + ":focus").waitFor();
  async function search(query: string) {
    await page.getByRole("button", { name: "Search targets and invocations" }).press("Enter");
    await page.getByRole("dialog").getByRole("combobox").fill(query);
  }

  await t.test("Go to commands focus the destination on each page", async () => {
    for (const [name, destination] of [
      ["Workspace", "main"],
      ["Modules", 'main button:has-text("Load modules")'],
      ["Query", "main"],
      ["History", ".invocation-row"],
      ["Analytics", "main"],
      ["Targets", 'button[title="//api"]'],
    ]) {
      await search(">go to " + name);
      await press("Enter");
      await page.locator(`nav [aria-current="page"][aria-label="${name}"]`).waitFor();
      await focused(destination);
    }
  });

  await t.test("arrows move focus, Space previews, Enter opens and Escape returns", async () => {
    await page.getByTitle("//api", { exact: true }).focus();
    await press("ArrowRight");
    await press("ArrowRight");
    await focused('button[title^="//api:"]');
    await press("ArrowLeft");
    await focused('button[title="//api"]');
    await press("ArrowLeft");
    await page.getByLabel("Expand //api", { exact: true }).waitFor();
    await press("Space");
    await focused('button[title="//api"][aria-current="true"]');
    await press("ArrowDown");
    await focused('button[title^="//api:"]');
    assert.equal(
      await page.getByTitle("//api", { exact: true }).getAttribute("aria-current"),
      "true",
    );
    await press("Enter");
    await focused("main");
    await press("Escape");
    await focused('button[title^="//api:"][aria-current="true"]');
  });

  await t.test("F6 leaves and closes the workspace switcher", async () => {
    await page.getByLabel("Switch workspace").press("Enter");
    const open = page.getByRole("button", { name: "Open workspace…" });
    await open.waitFor();
    await press("F6");
    await focused('nav [aria-current="page"]');
    assert.equal(await open.isVisible(), false);
  });

  await t.test("F6 skips the hidden sidebar and Escape reopens it", async () => {
    await page.getByTitle("//api", { exact: true }).focus();
    await press("ControlOrMeta+b");
    await focused("main");
    await press("Shift+F6");
    await focused('nav [aria-current="page"]');
    await press("F6");
    await focused("main");
    await press("Escape");
    await focused('button[title="//api"]');
  });

  await t.test("Shift+F6 returns to the same invocation after a new run arrives", async () => {
    await search(">go to history");
    await press("Enter");
    await focused(".invocation-row");
    await press("ArrowDown");
    await press("Enter");
    await focused("main");
    const selected = await page.locator('.invocation-row[aria-current="true"]').elementHandle();
    await page.evaluate(async () => {
      const { __TAURI_INTERNALS__ } = window as typeof window & {
        __TAURI_INTERNALS__: { invoke: typeof import("@tauri-apps/api/core").invoke };
      };
      const { lastWorkspace } = await __TAURI_INTERNALS__.invoke<{ lastWorkspace: string }>(
        "get_state",
      );
      await __TAURI_INTERNALS__.invoke("start_invocation", {
        workspace: lastWorkspace,
        cmd: "run",
        pattern: "//api:background",
      });
    });
    await page.locator(".invocation-row").first().getByText("//api:background").waitFor();
    await focused("main");
    await press("Shift+F6");
    await focused(".invocation-row");
    assert.ok(await selected.evaluate((row) => row === document.activeElement));
  });

  await t.test("holding Enter on Run Bazel does not submit its form", async () => {
    await search(">test");
    await page.keyboard.down("Enter");
    await focused('input[aria-label="Arguments"]');
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    assert.ok(await page.getByRole("dialog", { name: "Run Bazel" }).isVisible());
    await press("F6");
    await focused('input[aria-label="Arguments"]');
    await press("Enter");
    await page.locator('nav [aria-label="History"][aria-current="page"]').waitFor();
  });
});
