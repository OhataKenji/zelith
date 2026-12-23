import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatOptions,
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
  assert.deepEqual(rerunPrompt(undefined), { flags: "", notice: "missing" });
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

test("rerunPrompt omits redacted options and preserves the order and quoting of the rest", () => {
  assert.deepEqual(
    rerunPrompt({
      explicitCmdLine: [
        "--config=opt",
        "--action_env=FOO=<REDACTED>",
        "--run_env=MODE=<REDACTED>",
        "--test_env=INHERITED",
        "--remote_cache=grpcs://<REDACTED>@cache.example:8443/project?<REDACTED>#<REDACTED>",
        "--bes_backend=grpc://127.0.0.1:4718",
        "--bes_header=<REDACTED>",
        "--invocation_id=abc-123",
        "--default_override=<REDACTED>",
        "--define=message=two words",
        "--config=opt",
      ],
    }),
    {
      flags:
        "--config=opt --test_env=INHERITED --bes_backend=grpc://127.0.0.1:4718 " +
        "--define='message=two words' --config=opt",
      notice: {
        omitted: [
          "--action_env=FOO=<REDACTED>",
          "--run_env=MODE=<REDACTED>",
          "--remote_cache=grpcs://<REDACTED>@cache.example:8443/project?<REDACTED>#<REDACTED>",
          "--bes_header=<REDACTED>",
          "--default_override=<REDACTED>",
        ],
      },
    },
  );
});

test("Re-run lists masked pairs without passing any part of them to Bazel", () => {
  assert.deepEqual(
    rerunPrompt({
      explicitCmdLine: [
        "--build_metadata=EXPLICIT_COMMAND_LINE=<REDACTED>",
        "--test_env",
        "TOKEN=<REDACTED>",
      ],
    }),
    {
      flags: "",
      notice: {
        omitted: [
          "--build_metadata=EXPLICIT_COMMAND_LINE=<REDACTED>",
          "--test_env=TOKEN=<REDACTED>",
        ],
      },
    },
  );
});

test("Re-run never submits recorded markers, even on unfamiliar options", () => {
  assert.deepEqual(
    rerunPrompt({
      explicitCmdLine: [
        "--keep_going",
        "--define=TAG=<REDACTED>",
        "--test_env",
        "MODE=release",
        "--other_option",
        "name=<REDACTED>",
        "--invocation_id",
        "abc-123",
        "--jobs=4",
      ],
    }),
    {
      flags: "--keep_going --test_env MODE=release --jobs=4",
      notice: { omitted: ["--define=TAG=<REDACTED>", "--other_option=name=<REDACTED>"] },
    },
  );
});

test("Re-run omits a split cache URL without consuming the next option", () => {
  assert.deepEqual(
    rerunPrompt({
      explicitCmdLine: ["--remote_cache", "https://<REDACTED>@cache.example", "--jobs=4"],
    }),
    {
      flags: "--jobs=4",
      notice: { omitted: ["--remote_cache=https://<REDACTED>@cache.example"] },
    },
  );
});

test("Re-run lists masked metadata and properties without parsing their keys again", () => {
  const omitted = [
    "--registry=https://registry.example?<REDACTED>",
    "--build_metadata=\u0085volatile_repo_url=https://<REDACTED>@git.example",
    "--build_metadata=stable_explicit_command_line=<REDACTED>",
    "--remote_default_exec_properties=container-registry-password=<REDACTED>",
    "--remote_default_platform_properties=<REDACTED>",
  ];
  assert.deepEqual(
    rerunPrompt({
      explicitCmdLine: [...omitted, "--remote_default_exec_properties=Arch=arm64"],
    }),
    { flags: "--remote_default_exec_properties=Arch=arm64", notice: { omitted } },
  );
});
