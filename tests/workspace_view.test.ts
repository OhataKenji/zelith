import { test } from "node:test";
import assert from "node:assert/strict";
import type { WorkspaceInfo } from "../src/lib/types.ts";
import { createSvelteDom } from "./svelte-dom.ts";
import { createSvelteHarness } from "./svelte.ts";

const INFO: WorkspaceInfo = {
  version: "8.0.0",
  entries: [
    { key: "workspace", value: "/ws" },
    { key: "output_base", value: "/cache/output_base" },
  ],
};

interface WorkspaceClient {
  mountWorkspace: (props: {
    workspace: string;
    info: WorkspaceInfo;
    loading: boolean;
    error: string | null;
    onretry: () => void;
  }) => () => Promise<void>;
}

test("WorkspaceView copy buttons write the value from their own info row", async (t) => {
  let unmount: (() => Promise<void>) | undefined;
  t.after(() => unmount?.());
  const entry = new URL("./fixtures/workspace_view_client.js", import.meta.url);
  const { window, document, client } = await createSvelteDom<WorkspaceClient>(t, entry);
  const writeText = t.mock.fn(async (_text: string) => {});
  Object.defineProperty(window.navigator, "clipboard", { value: { writeText } });

  unmount = client.mountWorkspace({
    workspace: "/ws",
    info: INFO,
    loading: false,
    error: null,
    onretry: () => {},
  });

  const workspaceCopy = document.querySelector('button[aria-label="Copy workspace value"]');
  const outputBaseCopy = document.querySelector('button[aria-label="Copy output_base value"]');
  assert.ok(workspaceCopy instanceof window.HTMLButtonElement);
  assert.ok(outputBaseCopy instanceof window.HTMLButtonElement);
  assert.equal(workspaceCopy.closest("tr")?.querySelector("td")?.textContent, "workspace");
  assert.equal(outputBaseCopy.closest("tr")?.querySelector("td")?.textContent, "output_base");
  assert.equal(workspaceCopy.title, "Copy workspace value");
  assert.doesNotMatch(document.body.textContent ?? "", /Click to copy/);

  workspaceCopy.click();
  outputBaseCopy.click();
  assert.deepEqual(
    writeText.mock.calls.map(({ arguments: [text] }) => text),
    ["/ws", "/cache/output_base"],
  );
});

test("Workspace shows Bazel info loading without settings", async (t) => {
  const { load, render } = await createSvelteHarness(t);
  const { default: WorkspaceView } = await load("/src/lib/WorkspaceView.svelte");
  const html = render(WorkspaceView, {
    props: {
      workspace: "/ws",
      info: null,
      loading: true,
      error: null,
      onretry: () => {},
    },
  }).body;

  assert.match(html, /Loading bazel info…/);
  assert.doesNotMatch(html, /Target patterns|\.bazelrc/);
});
