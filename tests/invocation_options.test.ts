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

test("rerunPrompt distinguishes missing options from an empty list or an invocation ID alone", () => {
  assert.deepEqual(rerunPrompt(undefined), { flags: "", notice: MISSING_FLAGS_NOTICE });
  assert.deepEqual(rerunPrompt({ explicitCmdLine: [] }), { flags: "" });
  assert.deepEqual(rerunPrompt({ explicitCmdLine: ["--invocation_id=abc-123"] }), { flags: "" });
  assert.deepEqual(rerunPrompt({ explicitCmdLine: ["--invocation_id", "abc-123"] }), { flags: "" });
});

test("rerunPrompt keeps unredacted flags except --invocation_id", () => {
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

test("Re-run prefills recorded markers in order without a warning", () => {
  assert.deepEqual(
    rerunPrompt({
      explicitCmdLine: [
        "--config=opt",
        "--action_env=FOO=<REDACTED>",
        "--invocation_id=abc-123",
        "--define=TAG=<REDACTED>",
        "--test_arg=two words",
        "--config=opt",
      ],
    }),
    {
      flags:
        "--config=opt --action_env='FOO=<REDACTED>' --define='TAG=<REDACTED>' " +
        "--test_arg='two words' --config=opt",
    },
  );
});

test("Re-run keeps split options intact except for the previous invocation ID", () => {
  assert.deepEqual(
    rerunPrompt({
      explicitCmdLine: ["--test_env", "TOKEN=<REDACTED>", "--invocation_id", "abc-123", "--jobs=4"],
    }),
    { flags: "--test_env 'TOKEN=<REDACTED>' --jobs=4" },
  );
});

test("Re-run keeps the masked cache URL and the following option editable", () => {
  assert.deepEqual(
    rerunPrompt({
      explicitCmdLine: ["--remote_cache", "https://<REDACTED>@cache.example", "--jobs=4"],
    }),
    { flags: "--remote_cache 'https://<REDACTED>@cache.example' --jobs=4" },
  );
});
