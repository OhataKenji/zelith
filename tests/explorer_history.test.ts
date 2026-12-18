import assert from "node:assert/strict";
import { test } from "node:test";
import { createExplorerHistory } from "../src/lib/explorer-history.ts";

function pkg(index: number) {
  return { kind: "package", path: String(index) } as const;
}

test("history retains 100 previous selections across multiple wraps", () => {
  const history = createExplorerHistory();
  for (let i = 0; i <= 304; i++) history.visit(pkg(i));
  for (let i = 303; i >= 204; i--) assert.deepEqual(history.move("back"), pkg(i));
  assert.equal(history.canGoBack, false);
  assert.equal(history.move("back"), null);
  for (let i = 205; i <= 304; i++) assert.deepEqual(history.move("forward"), pkg(i));
  assert.equal(history.canGoForward, false);
  assert.equal(history.move("forward"), null);

  history.move("back");
  history.move("back");
  history.visit(pkg(305));
  assert.equal(history.canGoForward, false);
  assert.deepEqual(history.move("back"), pkg(302));
  assert.deepEqual(history.move("forward"), pkg(305));
});

test("filtering a wrapped history preserves both sides of a removed selection", () => {
  const history = createExplorerHistory();
  for (let i = 0; i <= 103; i++) history.visit(pkg(i));
  history.move("back");
  history.move("back");
  const current = history.retain((item) => item.kind === "package" && Number(item.path) % 2 === 0);
  assert.equal(current, null);
  assert.deepEqual(history.move("back"), pkg(100));
  assert.deepEqual(history.move("forward"), pkg(102));
  assert.equal(history.canGoForward, false);
});
