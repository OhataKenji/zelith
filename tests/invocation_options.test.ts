import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatOptions,
  MISSING_FLAGS_NOTICE,
  quoteShellArgument,
  rerunPrompt,
  zelithRunFlags,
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

test("zelithRunFlags builds explicit color and BES flags for the Run dialog and direct invocations", () => {
  assert.equal(
    zelithRunFlags("grpc://127.0.0.1:4718"),
    "--color=yes --curses=no --bes_backend=grpc://127.0.0.1:4718 --bes_proxy= --bes_upload_mode=wait_for_upload_complete --tool_tag=zelith",
  );
  assert.equal(zelithRunFlags(null), "--color=yes --curses=no");
});

test("rerunPrompt keeps unmasked flags verbatim except --invocation_id and warns when missing", () => {
  assert.deepEqual(rerunPrompt(undefined), { flags: "", notice: MISSING_FLAGS_NOTICE });
  assert.deepEqual(rerunPrompt({ explicitCmdLine: [] }), { flags: "" });
  assert.deepEqual(
    rerunPrompt({
      explicitCmdLine: [
        "--color=yes",
        "--curses=no",
        "--bes_backend=grpc://127.0.0.1:4718",
        "--invocation_id=abc-123",
        "--config=asan",
        "--test_env=FOO=bar baz",
      ],
    }),
    {
      flags:
        "--color=yes --curses=no --bes_backend=grpc://127.0.0.1:4718 --config=asan --test_env='FOO=bar baz'",
    },
  );
});

test("rerunPrompt omits masked assignments and keeps inherited variables", () => {
  const prompt = rerunPrompt({
    explicitCmdLine: [
      "--test_env=TOKEN=[REDACTED]",
      "--action_env",
      "USER=[REDACTED]",
      "--repo_env=PATH",
      "--jobs=8",
    ],
  });
  assert.equal(prompt.flags, "--repo_env=PATH --jobs=8");
  assert.match(prompt.notice ?? "", /environment variables/);
});
