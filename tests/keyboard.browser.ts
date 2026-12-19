import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, type Page } from "playwright-core";
import { createServer } from "vite";

test("keyboard navigation in the Web Demo", async (t) => {
  const server = await createServer({ server: { host: "127.0.0.1", port: 0 } });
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

  await t.test("holding Enter on Run Bazel does not submit its form", async () => {
    await search(">test");
    await page.keyboard.down("Enter");
    await focused('input[aria-label="Arguments"]');
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    assert.ok(await page.getByRole("dialog", { name: "Run Bazel" }).isVisible());
    await press("Enter");
    await page.locator('nav [aria-label="History"][aria-current="page"]').waitFor();
  });
});
