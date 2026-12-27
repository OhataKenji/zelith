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

test("the Run dialog and direct invocations request a local compact execution log with BES", () => {
  assert.equal(
    zelithRunFlags("grpc://127.0.0.1:4718"),
    "--color=yes --curses=no --bes_backend=grpc://127.0.0.1:4718 --bes_proxy= " +
      "--bes_upload_mode=wait_for_upload_complete --tool_tag=zelith " +
      "--experimental_build_event_upload_strategy=local " +
      "--execution_log_compact_file=%workspace%/zelith_tmp_bazel_compact_exec_log.binpb.zst",
  );
  assert.equal(zelithRunFlags(null), "--color=yes --curses=no");
});

test("rerunPrompt keeps recorded flags verbatim except --invocation_id and warns when missing", () => {
  assert.deepEqual(rerunPrompt(undefined), { flags: "", notice: MISSING_FLAGS_NOTICE });
  assert.deepEqual(rerunPrompt({ explicitCmdLine: [] }), { flags: "" });
  assert.deepEqual(
    rerunPrompt({
      explicitCmdLine: [
        "--color=yes",
        "--curses=no",
        "--bes_backend=grpc://127.0.0.1:4718",
        "--execution_log_compact_file=/tmp/custom.binpb.zst",
        "--invocation_id=abc-123",
        "--config=asan",
        "--action_env=TOKEN=<REDACTED>",
        "--test_env=FOO=bar baz",
      ],
    }),
    {
      flags:
        "--color=yes --curses=no --bes_backend=grpc://127.0.0.1:4718 " +
        "--execution_log_compact_file=/tmp/custom.binpb.zst --config=asan " +
        "--action_env='TOKEN=<REDACTED>' --test_env='FOO=bar baz'",
    },
  );
});

test("Re-run keeps the masked cache URL and the following option editable", () => {
  assert.deepEqual(
    rerunPrompt({
      explicitCmdLine: ["--remote_cache=https://<REDACTED>@cache.example/", "--jobs=4"],
    }),
    { flags: "--remote_cache='https://<REDACTED>@cache.example/' --jobs=4" },
  );
});
