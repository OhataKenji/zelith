<script lang="ts">
  import { onMount } from "svelte";
  import { preventRepeatedEnter } from "./focus";
  import Notice from "./Notice.svelte";
  import SearchInput from "./SearchInput.svelte";
  import type { SearchIndex } from "./search";
  import { packageScopeNote, targetError } from "./target";
  import type { BazelCommand } from "./types";

  const REDACTED = "<REDACTED>";

  let {
    workspace,
    cmd,
    pattern,
    flags,
    notice,
    targetIndex,
    canRun,
    onrun,
    onclose,
  }: {
    workspace: string;
    cmd: BazelCommand;
    pattern: string;
    flags: string;
    notice?: string;
    targetIndex: SearchIndex | null;
    canRun: (target: string) => boolean;
    onrun: (cmd: BazelCommand, pattern: string, flags: string) => void;
    onclose: () => void;
  } = $props();

  let dialog: HTMLDialogElement;
  let flagsInput: HTMLInputElement;
  const error = $derived(pattern === "" ? null : targetError(pattern));
  const scopeNote = $derived(packageScopeNote(pattern));
  const hasRedactedValue = $derived(flags.includes(REDACTED));
  const preview = $derived(
    `bazel ${cmd} ${pattern.trim() || "//..."}${flags.trim() ? ` ${flags.trim()}` : ""}`,
  );
  const submittable = $derived(pattern.trim() !== "" && error === null && canRun(pattern));

  onMount(() => {
    dialog.showModal();
    flagsInput.focus();
    return () => {
      if (dialog.open) dialog.close();
    };
  });

  function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!submittable) return;
    dialog.close();
    onrun(cmd, pattern.trim(), flags.trim());
  }
</script>

<dialog
  class="modal"
  bind:this={dialog}
  aria-label="Run Bazel"
  onclose={onclose}
  onkeydown={preventRepeatedEnter}
  onclick={(e) => {
    if (e.target === dialog) dialog.close();
  }}
>
  <div class="row modal-head">
    <span>Run Bazel</span>
    <button
      type="button"
      class="button button-ghost icon-button"
      aria-label="Close"
      onclick={() => dialog.close()}>✕</button
    >
  </div>
  <form class="stack modal-body" onsubmit={submit}>
    <div class="stack">
      <span class="label">Workspace</span>
      <code class="mono text-sm breakable">{workspace}</code>
    </div>
    <div class="run-row">
      <select class="field select" aria-label="Bazel command" bind:value={cmd}>
        <option value="build">build</option>
        <option value="test">test</option>
        <option value="run">run</option>
      </select>
      <SearchInput
        class="input mono"
        aria-label="Target pattern"
        aria-invalid={!!error}
        placeholder="Search targets or enter a pattern"
        index={targetIndex}
        value={pattern}
        oninput={(value) => (pattern = value)}
      />
    </div>
    {#if error}
      <p class="field-error" role="status">{error}</p>
    {:else if scopeNote}
      <div class="view-meta">{scopeNote}</div>
    {/if}
    {#if notice}
      <Notice tone="warning">{notice}</Notice>
    {/if}
    {#if hasRedactedValue}
      <Notice id="redacted-options" tone="warning">
        Bazel will receive {REDACTED} as a literal value. Replace it with the actual value or remove the option.
      </Notice>
    {/if}
    <input
      bind:this={flagsInput}
      class="input mono"
      type="text"
      aria-label="Options and arguments"
      aria-describedby={hasRedactedValue ? "redacted-options" : undefined}
      placeholder="Options and arguments, e.g. --config=opt --test_output=errors"
      spellcheck={false}
      autocomplete="off"
      bind:value={flags}
    />
    <pre class="code-block code-box">{preview}</pre>
    <div class="row">
      <button type="button" class="button" onclick={() => dialog.close()}>Cancel</button>
      <button type="submit" class="button button-primary" disabled={!submittable}>Run</button>
    </div>
  </form>
</dialog>
