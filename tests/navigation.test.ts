import assert from "node:assert/strict";
import { test } from "node:test";
import {
  current,
  createNavigation,
  move,
  push,
  replace,
  sameSelection,
  type TargetsDestination,
} from "../src/lib/navigation.ts";

function destination(workspace: string): TargetsDestination {
  return {
    workspace,
    page: "targets",
    selection: { kind: "target", label: "//:same" },
    tab: "definition",
    showBuild: false,
    flags: "",
  };
}

test("a configured target visit identifies both the root and the selected checksum", () => {
  const base = { kind: "target", label: "//:tool" } as const;
  const context = { root: "//:app", checksum: "1234abc" };
  const tool = { ...base, context };
  assert.equal(sameSelection(tool, { ...base, context: { ...context } }), true);
  assert.equal(sameSelection(tool, base), false);
  assert.equal(sameSelection(tool, { ...base, context: { ...context, root: "//:other" } }), false);
  assert.equal(
    sameSelection(tool, { ...base, context: { ...context, checksum: "fffffff" } }),
    false,
  );
});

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
