import assert from "node:assert/strict";
import { test } from "node:test";
import { nextRegion, preventRepeatedEnter, rowDestination } from "../src/lib/focus.ts";

test("only a held Enter is suppressed after focus moves to an action", () => {
  function prevented(key: string, repeat: boolean, isComposing = false) {
    const event = Object.assign(new Event("keydown", { cancelable: true }), {
      key,
      repeat,
      isComposing,
    });
    preventRepeatedEnter(event as KeyboardEvent);
    return event.defaultPrevented;
  }
  assert.equal(prevented("Enter", true), true);
  assert.equal(prevented("Enter", false), false);
  assert.equal(prevented("Enter", true, true), false);
  assert.equal(prevented("ArrowDown", true), false);
});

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

test("Home and End start at the root, arrows start at the row and stop at boundaries", () => {
  const list = {} as Node;
  const first = {} as Node;
  const last = {} as Node;
  const walker = {
    currentNode: list,
    firstChild: () => (walker.currentNode === list ? first : null),
    lastChild: () => (walker.currentNode === list ? last : null),
    previousNode: () => (walker.currentNode === last ? first : null),
    nextNode: () => (walker.currentNode === first ? last : null),
  } as TreeWalker;
  assert.equal(rowDestination("Tab", walker, first), null);
  assert.equal(rowDestination("ArrowLeft", walker, last), null);
  assert.equal(rowDestination("Home", walker, last), first);
  assert.equal(rowDestination("End", walker, first), last);
  assert.equal(rowDestination("ArrowDown", walker, first), last);
  assert.equal(rowDestination("ArrowDown", walker, last), last);
  assert.equal(rowDestination("ArrowUp", walker, last), first);
  assert.equal(rowDestination("ArrowUp", walker, first), first);
});
