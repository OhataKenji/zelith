import assert from "node:assert/strict";
import { test } from "node:test";
import { createExplorerHistory } from "../src/lib/explorer-history.ts";

function target(index: number) {
  return {
    label: `//${index}:lib`,
    pkg: String(index),
    name: "lib",
    ruleClass: "cc_library",
    location: null,
  };
}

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

test("reselecting updates the tree selection without losing forward history", () => {
  const history = createExplorerHistory();
  history.visit(pkg(1));
  history.visit(pkg(2));
  history.move("back");
  const repeat = pkg(1);
  assert.equal(history.visit(repeat), false);
  assert.equal(history.current, repeat);
  assert.equal(history.canGoBack, false);
  assert.deepEqual(history.move("forward"), pkg(2));
});

test("filtering a wrapped history preserves both sides of a removed selection", () => {
  const history = createExplorerHistory();
  for (let i = 0; i <= 103; i++) history.visit(pkg(i));
  history.move("back");
  history.move("back");
  history.reconcile(Array.from({ length: 52 }, (_, i) => target(i * 2)));
  assert.equal(history.current, null);
  assert.deepEqual(history.move("back"), pkg(100));
  assert.deepEqual(history.move("forward"), pkg(102));
  assert.equal(history.canGoForward, false);
});

test("visiting the previous package after removal drops forward history without a duplicate", () => {
  const history = createExplorerHistory();
  for (const i of [0, 1, 2, 3]) history.visit(pkg(i));
  assert.deepEqual(history.move("back"), pkg(2));
  history.reconcile([target(0), target(1), target(3)]);
  assert.equal(history.current, null);
  assert.equal(history.canGoForward, true);

  history.visit(pkg(1));
  assert.equal(history.canGoForward, false);
  assert.deepEqual(history.move("back"), pkg(0));
});

test("refresh merges adjacent duplicates without moving the current selection", () => {
  for (const stepsBack of [0, 2, 3]) {
    const history = createExplorerHistory();
    for (const i of [0, 1, 2, 1]) history.visit(pkg(i));
    for (let i = 0; i < stepsBack; i++) history.move("back");
    history.reconcile([target(0), target(1)]);
    if (stepsBack === 3) {
      assert.deepEqual(history.current, pkg(0));
      assert.deepEqual(history.move("forward"), pkg(1));
    } else {
      assert.deepEqual(history.current, pkg(1));
    }
    assert.equal(history.canGoForward, false);
    assert.deepEqual(history.move("back"), pkg(0));
    assert.equal(history.canGoBack, false);
  }
});

test("refresh checks labels and parent folders in one pass and preserves external targets", () => {
  const history = createExplorerHistory();
  const external = { kind: "target", label: "@repo//lib:dep" } as const;
  history.visit(external);
  history.visit(pkg(3));
  history.visit(pkg(4));
  history.visit({ kind: "target", label: "//4/sub:lib" });
  history.visit({ kind: "target", label: "//missing:lib" });
  let reads = 0;
  const targets = ["30", "4/sub"].map((pkg) => ({
    ...target(0),
    pkg,
    get label() {
      reads++;
      return `//${pkg}:lib`;
    },
  }));
  history.reconcile(targets);
  assert.equal(history.current, null);
  assert.equal(reads, targets.length);
  assert.deepEqual(history.move("back"), { kind: "target", label: "//4/sub:lib" });
  assert.deepEqual(history.move("back"), pkg(4));
  assert.deepEqual(history.move("back"), external);
  assert.equal(history.canGoBack, false);
});
