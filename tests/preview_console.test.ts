import { test } from "node:test";
import assert from "node:assert/strict";
import { interpretConsoleInput } from "../src/preview/console.ts";
import { invoke } from "@tauri-apps/api/core";
import { createSvelteHarness } from "./svelte.ts";

test("preview console accumulates and echoes input across writes", () => {
  const first = interpretConsoleInput("", "1");
  assert.deepEqual(first, { input: "1", output: "1", exitCode: null });
  assert.deepEqual(interpretConsoleInput(first.input, "2"), {
    input: "12",
    output: "2",
    exitCode: null,
  });
});

test("preview console edits the input without fabricating program output", () => {
  assert.deepEqual(interpretConsoleInput("12", "\x7f3\r\nignored"), {
    input: "13",
    output: "\b \b3\r\n",
    exitCode: 0,
  });
});

test("preview console accepts a newline on an empty line", () => {
  assert.deepEqual(interpretConsoleInput("", "\n"), {
    input: "",
    output: "\r\n",
    exitCode: 0,
  });
});

test("preview console echoes backspace even when input is empty", () => {
  assert.deepEqual(interpretConsoleInput("", "\x7f"), {
    input: "",
    output: "\b \b",
    exitCode: null,
  });
});

test("preview console interrupts on Ctrl-C without consuming following input", () => {
  assert.deepEqual(interpretConsoleInput("1", "2\x03ignored"), {
    input: "12",
    output: "2^C\r\n",
    exitCode: 130,
  });
});

test("preview console ends on Ctrl-D with the existing interrupted status", () => {
  assert.deepEqual(interpretConsoleInput("12", "\x04\n"), {
    input: "12",
    output: "^D\r\n",
    exitCode: 130,
  });
});

test("preview console deletes one Unicode code point", () => {
  assert.equal(interpretConsoleInput("あ😀", "\x7f").input, "あ");
  assert.equal(interpretConsoleInput("😀あ", "\x7f").input, "😀");
});

test("preview console preserves split UTF-8 across writes independently per invocation", async (t) => {
  const { load } = await createSvelteHarness(t);
  const { installPreview } = await load("/src/preview.ts");
  Object.assign(globalThis, { window: {}, location: new URL("http://localhost/") });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "location");
  });
  installPreview();
  const { lastWorkspace: workspace } = await invoke<{ lastWorkspace: string }>("get_state");
  const start = async () => {
    const { id } = await invoke<{ id: string }>("start_invocation", {
      workspace,
      cmd: "run",
      pattern: "//:unrecorded",
    });
    const { offset } = await invoke<{ offset: number }>("read_console", { workspace, id });
    return {
      write: (data: Uint8Array) =>
        invoke("write_console", { workspace, id, data: Array.from(data) }),
      read: async () => {
        const { data } = await invoke<{ data: number[] }>("read_console", {
          workspace,
          id,
          offset,
        });
        return new TextDecoder().decode(Uint8Array.from(data));
      },
    };
  };
  const first = await start();
  const second = await start();
  const input = "a".repeat(8191) + "あ😀";
  const bytes = new TextEncoder().encode(input);
  await first.write(bytes.slice(0, 8192));
  await second.write(new TextEncoder().encode("中"));
  await first.write(bytes.slice(8192));
  assert.equal((await first.read()).slice(8191), "あ😀");
  assert.equal(await second.read(), "中");
});
