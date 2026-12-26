<script lang="ts">
  import BesSetup from "./BesSetup.svelte";
  import Notice from "./Notice.svelte";
  import type { TargetScope } from "./types";

  let {
    workspace,
    scope,
    besEndpoint,
    executionLogPath,
    onsavescope,
  }: {
    workspace: string;
    scope: TargetScope;
    besEndpoint: string | null;
    executionLogPath?: string;
    onsavescope: (scope: TargetScope) => Promise<boolean>;
  } = $props();

  const persistedPatterns = $derived(scope.include.join("\n"));
  let includeText = $derived(persistedPatterns);
  type ScopeSave = { kind: "idle" } | { kind: "saving" } | { kind: "failed"; error: string };
  let save = $state<ScopeSave>({ kind: "idle" });
  const saving = $derived(save.kind === "saving");

  async function saveScope(event: SubmitEvent) {
    event.preventDefault();
    if (saving || includeText.trim() === "") return;
    save = { kind: "saving" };
    try {
      await onsavescope({ include: includeText.split("\n") });
      save = { kind: "idle" };
    } catch (e) {
      save = { kind: "failed", error: String(e) };
    }
  }
</script>

<div class="row view-head">
  <div>
    <h1 class="view-title">Settings</h1>
    <div class="view-meta mono">{workspace}</div>
  </div>
</div>

<section class="section">
  <div class="row section-head">
    <h2>Scope</h2>
  </div>
  <form class="stack-spaced" onsubmit={saveScope}>
    <p class="caption flush scope-help" id="settings-scope-help">
      Enter one Bazel target pattern per line to choose which rules appear in the target tree and search.
    </p>
    <textarea
      class="input mono text-sm scope-input"
      rows="3"
      aria-label="Target patterns"
      aria-describedby="settings-scope-help"
      spellcheck={false}
      bind:value={includeText}
      disabled={saving}
    ></textarea>
    {#if save.kind === "failed" && save.error}<Notice tone="error">{save.error}</Notice>{/if}
    <div>
      <button type="submit" class="button" disabled={saving || includeText.trim() === ""}>
        {saving ? "Saving…" : "Save target patterns"}
      </button>
    </div>
  </form>
</section>

<section class="section">
  <div class="row section-head">
    <h2>Local BES Receiver</h2>
  </div>
  <BesSetup endpoint={besEndpoint} {executionLogPath} />
</section>
