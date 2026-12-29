import assert from "node:assert/strict";
import { test } from "node:test";
import { isBrowserPreview } from "../src/lib/preview-mode.ts";

const dev = { DEV: true, MODE: "development" };
const previewMode = { DEV: false, MODE: "preview" };

test("browser preview requires a browser even in preview mode", () => {
  assert.equal(isBrowserPreview(new URLSearchParams(), previewMode, false), true);
  assert.equal(isBrowserPreview(new URLSearchParams(), previewMode, true), false);
});

test("development preview parameter never enables autorun inside Tauri", () => {
  const params = new URLSearchParams("?preview");
  assert.equal(isBrowserPreview(params, dev, false), true);
  assert.equal(isBrowserPreview(params, dev, true), false);
});

test("development without the preview parameter is not a preview", () => {
  assert.equal(isBrowserPreview(new URLSearchParams(), dev, false), false);
});

test("production ignores the preview parameter", () => {
  const params = new URLSearchParams("?preview");
  assert.equal(isBrowserPreview(params, { DEV: false, MODE: "production" }, false), false);
});
