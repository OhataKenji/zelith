import assert from "node:assert/strict";
import { test } from "node:test";
import { createSvelteDom } from "./svelte-dom.ts";
import type { Artifacts, Section } from "../src/lib/types.ts";

interface Client {
  flushSync(): void;
  mountArtifacts(props: { section: Section<Artifacts> }): () => Promise<void>;
}

test("opening an artifact target exposes its configuration, missing sets, and copyable paths", async (t) => {
  const { window, document, client } = await createSvelteDom<Client>(
    t,
    new URL("./fixtures/artifacts_client.js", import.meta.url),
  );
  const copied: string[] = [];
  Object.defineProperty(window.navigator, "clipboard", {
    value: {
      async writeText(text: string) {
        copied.push(text);
      },
    },
  });
  const dispose = client.mountArtifacts({
    section: {
      status: "ok",
      data: {
        targets: [
          {
            label: "//app:bundle",
            configuration: "opt",
            ok: false,
            outputGroup: [
              {
                name: "default",
                incomplete: true,
                fileSets: [{ id: "root" }],
                inlineFiles: [],
              },
            ],
            directoryOutput: [{ name: "tree", pathPrefix: ["out"] }],
          },
          {
            label: "//app:bundle",
            configuration: "debug",
            aspect: "lint",
            ok: true,
            outputGroup: [],
            directoryOutput: [],
          },
        ],
        namedSetOfFiles: [
          {
            id: "root",
            files: [{ name: "app/a b", pathPrefix: ["bazel-out", "opt", "bin"] }],
            fileSets: [{ id: "missing" }],
          },
        ],
      },
    },
  });
  t.after(dispose);

  const [target, sibling] = document.querySelectorAll("details");
  assert.ok(target && sibling);
  assert.equal(target.open, false);
  assert.equal(sibling.open, false);

  // Simulate the browser's native summary activation and flush Svelte's binding.
  const summary = target.querySelector("summary");
  assert.ok(summary);
  summary.click();
  client.flushSync();
  assert.equal(target.open, true);
  assert.equal(sibling.open, false);
  assert.match(target.textContent, /Configuration:\s*opt/);
  assert.match(target.textContent, /Output group\s*default\s*Incomplete/);
  assert.match(target.textContent, /Missing file sets:\s*missing/);
  assert.doesNotMatch(sibling.textContent, /Configuration:/);

  const path = "bazel-out/opt/bin/app/a b";
  const paths = [...target.querySelectorAll("button")];
  const files = [path, "out/tree"].map((path) =>
    paths.find((button) => button.getAttribute("aria-label") === `Copy path ${path}`),
  );
  assert.ok(files[0]);
  assert.ok(files[1]);
  files[0].click();
  files[1].click();
  assert.deepEqual(copied, [path, "out/tree"]);
});
