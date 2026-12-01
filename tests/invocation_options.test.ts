import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatOptions,
  MISSING_FLAGS_NOTICE,
  quoteShellArgument,
  rerunPrompt,
  stripZelithFlags,
} from "../src/lib/invocation/options.ts";

test("quotes every argv token without changing its shell argument boundary", () => {
  assert.equal(
    formatOptions([
      "--jobs=8",
      "--define=message=hello world",
      "",
      "--define=message=it's ready",
      "--define=message=$HOME `id`; echo unsafe",
      "--define=message=first\nsecond",
    ]),
    "--jobs=8 --define='message=hello world' '' --define='message=it'\\''s ready' " +
      "--define='message=$HOME `id`; echo unsafe' --define='message=first\nsecond'",
  );
});

test("quotes shell metacharacters and leaves empty option lists empty", () => {
  assert.equal(quoteShellArgument("a;b $HOME `id`"), "'a;b $HOME `id`'");
  assert.equal(quoteShellArgument("--keep_going"), "--keep_going");
  assert.equal(formatOptions([]), "");
});

test("strips only Zelith-injected flags while keeping user and external flags", () => {
  assert.deepEqual(
    stripZelithFlags([
      "--color=yes",
      "--curses=no",
      "--config=asan",
      "--color=no",
      "--curses=yes",
      "--bes_backend=grpc://127.0.0.1:4718",
      "--bes_proxy=",
      "--bes_upload_mode=wait_for_upload_complete",
      "--invocation_id=abc-123",
      "--tool_tag=zelith",
      "--bes_timeout=5s",
      "--experimental_build_event_upload_strategy=local",
    ]),
    [
      "--config=asan",
      "--color=no",
      "--curses=yes",
      "--bes_timeout=5s",
      "--experimental_build_event_upload_strategy=local",
    ],
  );
});

test("rerunPrompt distinguishes missing options from known-empty and user flags", () => {
  assert.deepEqual(rerunPrompt(undefined), { flags: "", notice: MISSING_FLAGS_NOTICE });
  assert.deepEqual(rerunPrompt({ explicitCmdLine: [] }), { flags: "" });
  assert.deepEqual(
    rerunPrompt({ explicitCmdLine: ["--color=yes", "--curses=no", "--tool_tag=zelith"] }),
    { flags: "" },
  );
  assert.deepEqual(
    rerunPrompt({ explicitCmdLine: ["--color=yes", "--config=asan", "--test_env=FOO=bar baz"] }),
    { flags: "--config=asan --test_env='FOO=bar baz'" },
  );
});
