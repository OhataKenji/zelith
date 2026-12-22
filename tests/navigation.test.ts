import assert from "node:assert/strict";
import { test } from "node:test";
import {
  current,
  createNavigation,
  move,
  push,
  replace,
  selectTarget,
  type TargetsDestination,
} from "../src/lib/navigation.ts";

function destination(workspace: string): TargetsDestination {
  return {
    workspace,
    page: "targets",
    selection: { kind: "target", label: "//:same" },
    tab: "definition",
    showBuild: false,
  };
}

test("the current visit shares the 101-entry bound with Back and Forward", () => {
  let navigation = createNavigation("/ws", "targets");
  assert.equal(move(navigation, "back"), navigation);
  assert.equal(move(navigation, "forward"), navigation);
  for (let i = 0; i < 110; i++) navigation = push(navigation, destination("/ws" + i));
  assert.equal(navigation.back.length, 100);
  assert.equal(move(navigation, "forward"), navigation);
  for (let i = 109; i >= 9; i--) {
    assert.equal(current(navigation).workspace, "/ws" + i);
    navigation = move(navigation, "back");
  }
  assert.equal(move(navigation, "back"), navigation);
  assert.equal(current(navigation).workspace, "/ws9");
  const branch = push(navigation, destination("/new"));
  assert.deepEqual(branch.back, [destination("/ws9")]);
  assert.equal(move(branch, "forward"), branch);
  assert.deepEqual(current(branch), destination("/new"));
});

test("replacing a visit leaves the forward branch and previous state intact", () => {
  const first = destination("/a");
  const second = destination("/b");
  const back = move(push(replace(createNavigation("/a", "targets"), first), second), "back");
  const changed = replace(back, { ...first, showBuild: true });
  assert.deepEqual(current(changed), { ...first, showBuild: true });
  assert.equal(current(back), first);
  assert.equal(current(move(changed, "forward")), second);
});

test("the same target label in another workspace starts on Definition", () => {
  const first = { ...destination("/a"), tab: "actions" } as const;
  const nav = replace(createNavigation("/a", "targets"), first);
  const next = push(nav, { workspace: "/b", page: "workspace" });
  const target = selectTarget(next, { kind: "target", label: "//:same" });
  assert.deepEqual(target, destination("/b"));
});
