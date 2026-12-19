import assert from "node:assert/strict";
import { test } from "node:test";
import { nextRegion, rowDestination } from "../src/lib/focus.ts";

test("F6 and Shift+F6 enter and wrap in visible region order", () => {
  const regions = ["toolbar", "navigation", "sidebar", "content"];
  assert.equal(nextRegion(regions, undefined, false), "toolbar");
  assert.equal(nextRegion(regions, undefined, true), "content");
  assert.equal(nextRegion(regions, "content", false), "toolbar");
  assert.equal(nextRegion(regions, "toolbar", true), "content");
  assert.equal(nextRegion(regions, "sidebar", false), "content");
  assert.equal(nextRegion(regions, "content", true), "sidebar");
  assert.equal(nextRegion(["navigation", "content"], "content", true), "navigation");
  assert.equal(nextRegion([], undefined, true), undefined);
});

test("row movement stops at boundaries and respects visible tree depth", () => {
  const depths = [0, 1, 2, 2, 1, 0];
  for (const [key, from, to] of [
    ["ArrowUp", 0, 0],
    ["ArrowDown", 5, 5],
    ["ArrowUp", 2, 1],
    ["ArrowDown", 3, 4],
    ["Home", 3, 0],
    ["End", 1, 5],
    ["ArrowLeft", 3, 1],
    ["ArrowLeft", 4, 0],
    ["ArrowLeft", 5, 5],
    ["ArrowRight", 0, 1],
    ["ArrowRight", 2, 2],
  ] as const)
    assert.equal(rowDestination(key, from, depths), to);
});
