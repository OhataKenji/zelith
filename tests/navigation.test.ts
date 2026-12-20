import assert from "node:assert/strict";
import { test } from "node:test";
import {
  current,
  EMPTY_NAVIGATION,
  move,
  push,
  replace,
  type TargetsDestination,
  type Navigation,
} from "../src/lib/navigation.ts";

function destination(workspace: string): TargetsDestination {
  return {
    workspace,
    page: "targets",
    selection: { kind: "target", label: "//:same" },
    tab: "definition",
    showSource: false,
  };
}

test("the current visit shares the 101-entry bound with Back and Forward", () => {
  let navigation: Navigation = EMPTY_NAVIGATION;
  assert.equal(move(navigation, "back"), navigation);
  assert.equal(move(navigation, "forward"), navigation);
  for (let i = 0; i < 110; i++) navigation = push(navigation, destination("/ws" + i));
  assert.equal(navigation.entries.length, 101);
  assert.equal(move(navigation, "forward"), navigation);
  for (let i = 109; i >= 9; i--) {
    assert.equal(current(navigation)?.workspace, "/ws" + i);
    navigation = move(navigation, "back");
  }
  assert.equal(move(navigation, "back"), navigation);
  assert.equal(current(navigation)?.workspace, "/ws9");
  const branch = push(navigation, destination("/new"));
  assert.deepEqual(branch.entries, [destination("/ws9"), destination("/new")]);
});

test("replacing a visit leaves the forward branch and previous state intact", () => {
  const first = destination("/a");
  const second = destination("/b");
  const back = move(push(push(EMPTY_NAVIGATION, first), second), "back");
  const changed = replace(back, { ...first, showSource: true });
  assert.deepEqual(current(changed), { ...first, showSource: true });
  assert.equal(current(back), first);
  assert.equal(current(move(changed, "forward")), second);
});
