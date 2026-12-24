import { test } from "node:test";
import assert from "node:assert/strict";
import { comparisonLabels, comparisonRows } from "../src/lib/invocation-diff.ts";
import type { ComparisonInvocation, ComparisonPart } from "../src/lib/invocation-diff.ts";
import type { Bep, InvocationRecord, Section } from "../src/lib/types.ts";

function invocation(
  record: Partial<InvocationRecord> = {},
  bep: Section<Bep> = { status: "missing" },
): ComparisonInvocation {
  return { record: { id: "invocation", ...record }, bep };
}

function options(overrides: Partial<NonNullable<Bep["options"]>> = {}) {
  const merged: NonNullable<Bep["options"]> = {
    startupOptions: [],
    explicitStartupOptions: [],
    cmdLine: [],
    explicitCmdLine: [],
    ...overrides,
  };
  return {
    status: "ok" as const,
    data: { targets: [], tests: [], truncated: false, options: merged },
  };
}

function row(rows: ReturnType<typeof comparisonRows>, label: string) {
  const found = rows.find((candidate) => candidate.label === label);
  assert.ok(found, `missing row ${label}`);
  return found;
}

function text(parts: ComparisonPart[]): string {
  return parts.map((part) => part.text).join("");
}

function changedText(parts: ComparisonPart[]): string {
  return text(parts.filter((part) => part.changed));
}

test("maps each facet to its record or BEP source", () => {
  const detail = invocation(
    {
      id: "run",
      cmd: "build",
      commandArguments: "//app:all",
      exitCode: 0,
      startedAt: 1000,
      finishedAt: 2500,
    },
    options({
      cmdLine: ["--cmd-full"],
      explicitCmdLine: ["--cmd-explicit"],
      startupOptions: ["--startup-full"],
      explicitStartupOptions: ["--startup-explicit"],
    }),
  );
  const rows = comparisonRows(detail, structuredClone(detail));
  assert.deepEqual(
    rows.map((candidate) => [candidate.label, candidate.left, candidate.right]),
    [
      ["Duration", "1.500s", "1.500s"],
      ["Spawn cache hits", "Not recorded", "Not recorded"],
      ["Exit code", "0", "0"],
      ["Invocation ID", "run", "run"],
      ["Command", "build", "build"],
      ["Command arguments", "//app:all", "//app:all"],
      ["Workspace", "Not recorded", "Not recorded"],
      ["Start date", new Date(1000).toLocaleString(), new Date(1000).toLocaleString()],
      ["Explicit command options", "--cmd-explicit", "--cmd-explicit"],
      ["Effective command options", "--cmd-full", "--cmd-full"],
      ["Explicit startup options", "--startup-explicit", "--startup-explicit"],
      ["Effective startup options", "--startup-full", "--startup-full"],
    ],
  );
  assert.equal(row(rows, "Spawn cache hits").status, "unknown");
  assert.equal(row(rows, "Workspace").status, "unknown");
  assert.ok(
    rows
      .filter(
        (candidate) => candidate.label !== "Spawn cache hits" && candidate.label !== "Workspace",
      )
      .every((candidate) => candidate.status === "same"),
  );
  assert.ok(
    rows.every(
      (candidate) =>
        candidate.leftParts.every((part) => !part.changed) &&
        candidate.rightParts.every((part) => !part.changed),
    ),
  );
});

test("incomplete BEP data leaves option rows unknown and plain", () => {
  const rows = comparisonRows(
    invocation({ id: "x", cmd: "build" }, options({ cmdLine: ["--known"] })),
    invocation(
      { id: "x", cmd: "test" },
      {
        status: "incomplete",
        data: options({ cmdLine: ["--different"] }).data,
        note: "saved prefix missing",
      },
    ),
  );
  assert.equal(row(rows, "Command").status, "changed");
  const full = row(rows, "Effective command options");
  assert.equal(full.status, "unknown");
  assert.equal(full.left, "--known");
  assert.equal(full.right, "Not recorded");
  assert.ok(full.leftParts.every((part) => !part.changed));
  assert.ok(full.rightParts.every((part) => !part.changed));
});

test("matching options with redacted values remain visible but compare as unknown", () => {
  const detail = invocation(
    {},
    options({ explicitCmdLine: ["--jobs=8", "--action_env=FOO=<REDACTED>"] }),
  );
  const rows = comparisonRows(detail, structuredClone(detail));
  const explicit = row(rows, "Explicit command options");
  assert.equal(explicit.status, "unknown");
  assert.ok(explicit.hasRedactions);
  assert.equal(explicit.left, "--jobs=8\n--action_env='FOO=<REDACTED>'");
  assert.equal(explicit.right, explicit.left);
  assert.equal(changedText(explicit.leftParts), "");
  assert.equal(changedText(explicit.rightParts), "");
  assert.equal(row(rows, "Effective command options").status, "same");
});

test("redaction on one side leaves matching options unknown in either direction", () => {
  function checkBoth(maskedFlags: string[], clearFlags: string[], expected: "unknown" | "changed") {
    const masked = invocation({}, options({ cmdLine: maskedFlags }));
    const clear = invocation({}, options({ cmdLine: clearFlags }));
    assert.equal(row(comparisonRows(clear, masked), "Effective command options").status, expected);
    assert.equal(row(comparisonRows(masked, clear), "Effective command options").status, expected);
  }

  const env = ["--action_env=MODE=<REDACTED>", "--jobs=8"];
  checkBoth(env, ["--action_env=MODE=old", "--jobs=8"], "unknown");
  checkBoth(env, ["--action_env=OTHER=old", "--jobs=8"], "changed");
  checkBoth(env, ["--action_env=MODE=old", "--jobs=4"], "changed");

  const cache = [
    "--remote_cache=grpcs://<REDACTED>@cache.example:8443/project?<REDACTED>#<REDACTED>",
  ];
  checkBoth(cache, ["--remote_cache=grpcs://user@cache.example:8443/project?q=1#part"], "unknown");
  checkBoth(cache, ["--remote_cache=grpcs://user@other.example:8443/project?q=1#part"], "changed");
  checkBoth(cache, ["--remote_cache=grpcs://user@cache.example:8443/project?q=1"], "changed");
  checkBoth(
    cache,
    ["--remote_cache=grpcs://user@cache.example:8443/project?q=1#extra#x"],
    "unknown",
  );

  const split = ["--remote_cache", "grpcs://<REDACTED>@cache.example"];
  checkBoth(split, ["--remote_cache=grpcs://user@cache.example"], "unknown");
  checkBoth(split, ["--remote_cache=grpcs://other.example/v1/@cache.example"], "changed");
  checkBoth(split, ["--remote_cache=grpcs://other.example?q=@cache.example"], "changed");
  checkBoth(["--x=@<REDACTED>@"], ["--x=@"], "changed");
  checkBoth(split, ["--remote_executor=grpcs://user@cache.example"], "changed");
  checkBoth(split, ["--remote_cache=grpcs://<REDACTED>@another.example"], "changed");
  checkBoth(
    ["--build_metadata=REPO_URL=<REDACTED>@Host:org/repo.git"],
    ["--build_metadata=REPO_URL=git@Host:org/repo.git"],
    "unknown",
  );
  checkBoth(
    ["--host_jvm_args=-Djavax.net.ssl.trustStorePassword=<REDACTED>"],
    ["--host_jvm_args=-Djavax.net.ssl.trustStorePassword=demo"],
    "unknown",
  );

  const registry = "--module_mirrors=https://registry.example=";
  const mirrors = [`${registry}https://one.example?<REDACTED>,https://two.example`];
  const first = `${registry}https://one.example?key=demo`;
  checkBoth(mirrors, [`${first},https://two.example`], "unknown");
  checkBoth(mirrors, [`${first},https://other.example`], "changed");
  checkBoth(mirrors, [first], "changed");
  checkBoth(mirrors, ["--module_mirrors=<REDACTED>"], "unknown");
  checkBoth(
    ["--module_mirrors=https://<REDACTED>@one.example,https://<REDACTED>@two.example"],
    ["--module_mirrors=https://alice@one.example,https://bob@two.example"],
    "unknown",
  );
  checkBoth(
    ["--module_mirrors=https://<REDACTED>@one.example,https://bob@two.example"],
    ["--module_mirrors=https://alice@one.example,https://<REDACTED>@two.example"],
    "unknown",
  );
});

test("Compare keeps clear history visible and treats a masked pair as one option", () => {
  const rows = comparisonRows(
    invocation({}, options({ cmdLine: ["--test_env", "TOKEN=old", "--jobs=4"] })),
    invocation({}, options({ cmdLine: ["--test_env=TOKEN=<REDACTED>", "--jobs=4"] })),
  );
  const optionsRow = row(rows, "Effective command options");
  assert.equal(optionsRow.status, "unknown");
  assert.equal(optionsRow.left, "--test_env\nTOKEN=old\n--jobs=4");
});

test("a space or tab can separate a flag from its masked assignment", () => {
  const masked = invocation({}, options({ cmdLine: ["--test_env=TOKEN=<REDACTED>"] }));
  for (const flag of ["--test_env TOKEN=demo", "--test_env \t TOKEN=demo"]) {
    const clear = invocation({}, options({ cmdLine: [flag] }));
    const full = row(comparisonRows(clear, masked), "Effective command options");
    assert.equal(full.status, "unknown");
    assert.equal(full.left, `'${flag}'`);
    assert.equal(changedText(full.leftParts), "");
  }
  const other = invocation({}, options({ cmdLine: ["--test_env OTHER=demo"] }));
  assert.equal(row(comparisonRows(masked, other), "Effective command options").status, "changed");
});

test("moving a masked option marks the row, not the values", () => {
  const env = "--action_env=MODE=<REDACTED>";
  const rows = comparisonRows(
    invocation({}, options({ cmdLine: [env, "--jobs=4"] })),
    invocation({}, options({ cmdLine: ["--jobs=4", env] })),
  );
  const full = row(rows, "Effective command options");
  assert.equal(full.status, "changed");
  assert.ok(full.orderOnly);
  assert.equal(changedText(full.leftParts), "");
  assert.equal(changedText(full.rightParts), "");
});

test("Compare cannot establish equality from a marker on an unfamiliar option", () => {
  const detail = invocation({}, options({ cmdLine: ["--other_option=TAG=<REDACTED>"] }));
  assert.equal(row(comparisonRows(detail, detail), "Effective command options").status, "unknown");
});

test("a change to jobs does not highlight an incomparable environment value", () => {
  const rows = comparisonRows(
    invocation({}, options({ cmdLine: ["--test_env=TOKEN=demo", "--jobs=4"] })),
    invocation({}, options({ cmdLine: ["--test_env=TOKEN=<REDACTED>", "--jobs=8"] })),
  );
  const full = row(rows, "Effective command options");
  assert.equal(full.status, "changed");
  assert.ok(full.hasRedactions);
  assert.equal(changedText(full.leftParts), "4");
  assert.equal(changedText(full.rightParts), "8");
  assert.equal(text(full.leftParts), "--test_env=TOKEN=demo\n--jobs=4");
  assert.equal(text(full.rightParts), "--test_env='TOKEN=<REDACTED>'\n--jobs=8");
});

test("an added flag does not turn a split, redacted option into a change", () => {
  const rows = comparisonRows(
    invocation({}, options({ cmdLine: ["--jobs=4", "--test_env=TOKEN=<REDACTED>"] })),
    invocation({}, options({ cmdLine: ["--jobs=4", "--keep_going", "--test_env", "TOKEN=demo"] })),
  );
  const full = row(rows, "Effective command options");
  assert.equal(full.status, "changed");
  assert.ok(!full.orderOnly);
  assert.equal(changedText(full.leftParts), "");
  assert.equal(changedText(full.rightParts).trim(), "--keep_going");
  assert.equal(text(full.leftParts), full.left);
  assert.equal(text(full.rightParts), "--jobs=4\n--keep_going\n--test_env\nTOKEN=demo");
});

test("visible option differences still count as changes alongside redactions", () => {
  const masked = "--test_env=FOO=<REDACTED>";
  const rows = comparisonRows(
    invocation({}, options({ cmdLine: [masked, "--jobs=8"], explicitCmdLine: [masked] })),
    invocation(
      {},
      options({ cmdLine: [masked, "--jobs=4"], explicitCmdLine: ["--test_env=BAR=<REDACTED>"] }),
    ),
  );
  const full = row(rows, "Effective command options");
  assert.equal(full.status, "changed");
  assert.equal(changedText(full.leftParts), "8");
  assert.equal(changedText(full.rightParts), "4");
  assert.equal(row(rows, "Explicit command options").status, "changed");
});

test("option arrays preserve order and duplicates", () => {
  const rows = comparisonRows(
    invocation({ id: "x" }, options({ cmdLine: ["a", "b", "a"] })),
    invocation({ id: "x" }, options({ cmdLine: ["b", "a", "a"] })),
  );
  const full = row(rows, "Effective command options");
  assert.equal(full.status, "changed");
  assert.equal(full.left, "a\nb\na");
  assert.equal(full.right, "b\na\na");
});

test("option arrays compare element counts", () => {
  const rows = comparisonRows(
    invocation({ id: "x" }, options({ cmdLine: ["a", "a"] })),
    invocation({ id: "x" }, options({ cmdLine: ["a"] })),
  );
  assert.equal(row(rows, "Effective command options").status, "changed");
});

test("empty option arrays differ from absent options", () => {
  const rows = comparisonRows(
    invocation({ id: "x" }, options({ cmdLine: [] })),
    invocation({ id: "x" }, { status: "ok", data: { targets: [], tests: [], truncated: false } }),
  );
  const full = row(rows, "Effective command options");
  assert.equal(full.left, "No options");
  assert.equal(full.right, "Not recorded");
  assert.equal(full.status, "unknown");
  assert.ok(full.leftParts.every((part) => !part.changed));
  assert.ok(full.rightParts.every((part) => !part.changed));
});

test("empty options highlight only the recorded side", () => {
  const rows = comparisonRows(
    invocation({ id: "x" }, options({ cmdLine: [] })),
    invocation({ id: "x" }, options({ cmdLine: ["--only"] })),
  );
  const full = row(rows, "Effective command options");
  assert.equal(full.status, "changed");
  assert.deepEqual(full.leftParts, [{ text: "No options", changed: false }]);
  assert.deepEqual(full.rightParts, [{ text: "--only", changed: true }]);
});

test("duration is unknown when an endpoint is missing", () => {
  const rows = comparisonRows(
    invocation({ id: "x", startedAt: 1000 }),
    invocation({ id: "x", finishedAt: 2500 }),
  );
  const duration = row(rows, "Duration");
  assert.equal(duration.left, "Not recorded");
  assert.equal(duration.right, "Not recorded");
  assert.equal(duration.status, "unknown");
});

test("duration is unknown for a negative span", () => {
  const rows = comparisonRows(
    invocation({ id: "x", startedAt: 2500, finishedAt: 1000 }),
    invocation({ id: "x", startedAt: 1000, finishedAt: 2500 }),
  );
  const duration = row(rows, "Duration");
  assert.equal(duration.left, "Not recorded");
  assert.equal(duration.status, "unknown");
});

test("zero duration is a known value", () => {
  const rows = comparisonRows(
    invocation({ id: "x", startedAt: 1000, finishedAt: 1000 }),
    invocation({ id: "x", startedAt: 1000, finishedAt: 1001 }),
  );
  const duration = row(rows, "Duration");
  assert.equal(duration.left, "0.000s");
  assert.equal(duration.right, "0.001s");
  assert.equal(duration.status, "changed");
});

test("raw differences with colliding display stay unhighlighted", () => {
  const rows = comparisonRows(
    invocation({ id: "x", startedAt: 1700000000100, finishedAt: 1700000001100 }),
    invocation({ id: "x", startedAt: 1700000000200, finishedAt: 1700000001200 }),
  );
  const start = row(rows, "Start date");
  assert.equal(start.status, "changed");
  assert.equal(start.left, start.right);
  assert.ok(start.leftParts.every((part) => !part.changed));
  assert.ok(start.rightParts.every((part) => !part.changed));
});

test("changed rows mark only the differing characters", () => {
  const rows = comparisonRows(
    invocation({ id: "x" }, options({ cmdLine: ["--jobs=8"] })),
    invocation({ id: "x" }, options({ cmdLine: ["--jobs=16"] })),
  );
  const full = row(rows, "Effective command options");
  assert.equal(full.status, "changed");
  assert.equal(changedText(full.leftParts), "8");
  assert.equal(changedText(full.rightParts), "16");
  assert.equal(text(full.leftParts), full.left);
  assert.equal(text(full.rightParts), full.right);
});

test("inline diff parts reconstruct multiline displays", () => {
  const rows = comparisonRows(
    invocation({ id: "x" }, options({ cmdLine: ["--a=1", "--b=2"] })),
    invocation({ id: "x" }, options({ cmdLine: ["--a=1", "--b=3", "--c=4"] })),
  );
  const full = row(rows, "Effective command options");
  assert.equal(full.status, "changed");
  assert.equal(text(full.leftParts), full.left);
  assert.equal(text(full.rightParts), full.right);
  assert.ok(full.leftParts.some((part) => part.changed));
  assert.ok(full.rightParts.some((part) => part.changed));
});

test("raw values matching sentinel text still diff inline", () => {
  const rows = comparisonRows(
    invocation({ id: "x", commandArguments: "No options" }),
    invocation({ id: "x", commandArguments: "More options" }),
  );
  const commandArguments = row(rows, "Command arguments");
  assert.equal(commandArguments.status, "changed");
  assert.ok(commandArguments.leftParts.some((part) => part.changed));
  assert.ok(commandArguments.rightParts.some((part) => part.changed));
  assert.equal(text(commandArguments.leftParts), "No options");
  assert.equal(text(commandArguments.rightParts), "More options");
});

test("diff parts keep surrogate pairs intact", () => {
  const unpaired = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  const rows = comparisonRows(
    invocation({ id: "x", commandArguments: "//😀:target" }),
    invocation({ id: "x", commandArguments: "//😃:target" }),
  );
  const commandArguments = row(rows, "Command arguments");
  assert.equal(commandArguments.status, "changed");
  assert.ok(commandArguments.leftParts.every((part) => !unpaired.test(part.text)));
  assert.ok(commandArguments.rightParts.every((part) => !unpaired.test(part.text)));
  assert.equal(text(commandArguments.leftParts), commandArguments.left);
  assert.equal(text(commandArguments.rightParts), commandArguments.right);
});

test("unloaded sides render placeholders without highlights", () => {
  const detail = invocation({ id: "r", cmd: "test" });

  const leftMissing = row(comparisonRows(null, detail), "Command");
  assert.equal(leftMissing.status, "unknown");
  assert.equal(leftMissing.left, "—");
  assert.equal(leftMissing.right, "test");
  assert.ok(leftMissing.leftParts.every((part) => !part.changed));
  assert.ok(leftMissing.rightParts.every((part) => !part.changed));

  const rightMissing = row(comparisonRows(detail, null), "Command");
  assert.equal(rightMissing.status, "unknown");
  assert.equal(rightMissing.right, "—");
  assert.equal(rightMissing.left, "test");
  assert.ok(rightMissing.leftParts.every((part) => !part.changed));
  assert.ok(rightMissing.rightParts.every((part) => !part.changed));
});

test("Compare distinguishes failures of the same label in different configurations", () => {
  function failure(configuration: string) {
    const tests = [{ label: "//pkg:check", configuration, status: "FAILED" }];
    return invocation({}, { status: "ok", data: { targets: [], tests, truncated: false } });
  }
  const tests = row(comparisonRows(failure("cfg-a"), failure("cfg-b")), "Tests");
  assert.equal(tests.status, "changed");
  assert.equal(tests.left, "0/1 passed\n//pkg:check [cfg-a] (FAILED)");
  assert.equal(tests.right, "0/1 passed\n//pkg:check [cfg-b] (FAILED)");
});

test("spawn cache hits and tests row", () => {
  const left = invocation(
    { id: "cur", cmd: "test", commandArguments: "//app:t", exitCode: 3, startedAt: 3000 },
    {
      status: "ok",
      data: {
        targets: [],
        tests: [
          { label: "//app:a", status: "PASSED" },
          { label: "//app:b", status: "FAILED" },
        ],
        truncated: false,
        runnerCounts: [
          { name: "remote cache hit", count: 1 },
          { name: "linux-sandbox", count: 3 },
        ],
      },
    },
  );
  const right = invocation(
    { id: "prev", cmd: "test", commandArguments: "//app:t", exitCode: 0, startedAt: 2000 },
    {
      status: "ok",
      data: {
        targets: [],
        tests: [
          { label: "//app:a", status: "PASSED" },
          { label: "//app:b", status: "PASSED" },
        ],
        truncated: false,
        runnerCounts: [],
      },
    },
  );
  const rows = comparisonRows(left, right);
  assert.equal(row(rows, "Spawn cache hits").left, "25% (1/4)");
  assert.equal(row(rows, "Spawn cache hits").right, "0 spawns");
  assert.equal(row(rows, "Tests").left, "1/2 passed\n//app:b (FAILED)");
  assert.equal(row(rows, "Tests").right, "2/2 passed");
});

test("comparison labels disambiguate invocations with the same ID prefix", () => {
  const records = ["preview-a", "preview-b", "123456789"].map((id) => ({
    cmd: "build",
    commandArguments: "//:x",
    id,
  }));
  assert.deepEqual(comparisonLabels(records), [
    "build //:x (preview-a)",
    "build //:x (preview-b)",
    "build //:x (12345678)",
  ]);
});
