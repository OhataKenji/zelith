import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionView } from "../src/lib/session.ts";
import type { BazelCommand, InvocationRecord, WorkspaceState } from "../src/lib/types.ts";
import { createSvelteDom } from "./svelte-dom.ts";

interface InvocationClient {
  mountInvocation: (
    view: Partial<SessionView>,
    onrerun: (command: BazelCommand, pattern: string, flags: string, notice?: string) => void,
  ) => () => Promise<void>;
}

test("re-running a failed test forwards its normalized label and recorded options", async (t) => {
  let unmount: (() => Promise<void>) | undefined;
  t.after(() => unmount?.());
  const entry = new URL("./fixtures/invocation_view_client.js", import.meta.url);
  const { window, document, client } = await createSvelteDom<InvocationClient>(t, entry);
  const workspace = "/workspace";
  const state: WorkspaceState = { workspace, scope: { include: ["//pkg/..."] } };
  const record: InvocationRecord = {
    id: "run-1",
    workspace,
    cmd: "test",
    commandArguments: "//pkg:all",
    exitCode: 1,
  };
  const rerun = t.mock.fn(
    (_command: BazelCommand, _pattern: string, _flags: string, _notice?: string) => {},
  );

  unmount = client.mountInvocation(
    {
      core: {
        revision: 1,
        lastWorkspace: workspace,
        workspaces: [state],
        bazel: "/bin/bazel",
        besError: null,
        besEndpoint: "grpc://127.0.0.1:4718",
        invocations: [],
      },
      state,
      selectedInvocationId: record.id,
      invocation: { record },
      detail: {
        record,
        bep: {
          status: "ok",
          data: {
            targets: [],
            tests: [
              { label: "//pkg:other_failed_test", status: "FAILED" },
              { label: "@@//pkg:failed_test", status: "FAILED" },
            ],
            truncated: false,
            options: {
              startupOptions: [],
              explicitStartupOptions: [],
              cmdLine: [],
              explicitCmdLine: ["--test_arg=two words", "--invocation_id=old", "--keep_going"],
            },
          },
        },
        log: { status: "missing" },
        artifacts: { status: "missing" },
      },
    },
    rerun,
  );

  const button = document.querySelector('button[aria-label="Re-run @@//pkg:failed_test"]');
  assert.ok(button instanceof window.HTMLButtonElement);
  assert.equal(button.disabled, false);
  button.click();
  assert.equal(rerun.mock.callCount(), 1);
  const [command, pattern, flags, notice] = rerun.mock.calls[0].arguments;
  assert.equal(command, "test");
  assert.equal(pattern, "//pkg:failed_test");
  assert.equal(flags, "--test_arg='two words' --keep_going");
  assert.equal(notice, undefined);
});
