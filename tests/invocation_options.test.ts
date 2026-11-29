import { test } from "node:test";
import assert from "node:assert/strict";
import { formatOptions, quoteShellArgument, rerunOptions } from "../src/lib/invocation/options.ts";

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

test("rerunOptions strips Zelith's injected terminal and BES flags while keeping user options", () => {
  const zelithTail = [
    "--bes_backend=grpc://127.0.0.1:4718",
    "--bes_proxy=",
    "--bes_upload_mode=wait_for_upload_complete",
    "--invocation_id=78be8048-2809-4464-9e95-e47888cec607",
    "--tool_tag=zelith",
  ];

  assert.deepEqual(rerunOptions(["--color=yes", "--curses=no", ...zelithTail]), []);

  assert.deepEqual(
    rerunOptions(["--color=yes", "--curses=no", "--define=qa_mode=enabled", ...zelithTail]),
    ["--define=qa_mode=enabled"],
  );

  // User overrides of color, curses, tool_tag, bes_proxy, bes_upload_mode, and test_arg stay intact.
  assert.deepEqual(
    rerunOptions([
      "--color=yes",
      "--curses=no",
      "--color=no",
      "--curses=yes",
      "--tool_tag=custom",
      "--bes_proxy=http://proxy.local",
      "--bes_upload_mode=async",
      "--test_arg=--invocation_id=app-arg",
      ...zelithTail,
    ]),
    [
      "--color=no",
      "--curses=yes",
      "--tool_tag=custom",
      "--bes_proxy=http://proxy.local",
      "--bes_upload_mode=async",
      "--test_arg=--invocation_id=app-arg",
    ],
  );
});

test("rerunOptions collapses previously duplicated Zelith flags and external BES identity flags", () => {
  const duplicated = [
    "--color=yes",
    "--curses=no",
    "--color=yes",
    "--curses=no",
    "--define=qa_mode=enabled",
    "--bes_backend=grpc://127.0.0.1:4718",
    "--bes_proxy=",
    "--bes_upload_mode=wait_for_upload_complete",
    "--invocation_id=old-id",
    "--tool_tag=zelith",
    "--bes_backend=grpc://127.0.0.1:4718",
    "--bes_proxy=",
    "--bes_upload_mode=wait_for_upload_complete",
    "--invocation_id=new-id",
    "--tool_tag=zelith",
  ];
  assert.deepEqual(rerunOptions(duplicated), ["--define=qa_mode=enabled"]);

  assert.deepEqual(
    rerunOptions([
      "--define=foo=bar",
      "--bes_backend=grpc://127.0.0.1:9999",
      "--invocation_id=ext-id",
    ]),
    ["--define=foo=bar"],
  );
});
