<script lang="ts">
  import type { TargetAction } from "./types";
  import { commandLine, shortOutputPath } from "./model";
  import CopyButton from "./CopyButton.svelte";

  let {
    action,
    showOwner,
    oninputclick,
  }: {
    action: TargetAction;
    showOwner: boolean;
    oninputclick?: (path: string, owner: string) => void;
  } = $props();
  const command = $derived(commandLine(action));
  const meta = $derived(actionMeta(action));

  function actionMeta(action: TargetAction): { text: string; title: string } | null {
    const parts: string[] = [];
    // QueryView lists actions from many owners, so the owner stays visible
    // there; in the target view the owner is already the selected target.
    if (showOwner) parts.push(action.owner);
    const mnemonic = action.configuration?.mnemonic;
    if (mnemonic) parts.push(mnemonic);
    const platform = action.executionPlatform || action.configuration?.platformName;
    if (platform) parts.push(platform);
    if (parts.length === 0) return null;
    const text = parts.join(" · ");
    const checksum = action.configuration?.checksum;
    return { text, title: checksum ? `${text} · ${checksum}` : text };
  }
</script>

{#snippet inputList()}
  <ul class="action-paths">
    {#each action.inputs as path}
      <li>
        {#if oninputclick}
          <button
            type="button"
            class="button button-ghost action-input"
            title="Trace producer"
            onclick={() => oninputclick?.(path, action.owner)}
            ><code title={path}>{shortOutputPath(path)}</code></button
          >
        {:else}
          <code title={path}>{shortOutputPath(path)}</code>
        {/if}
      </li>
    {/each}
  </ul>
{/snippet}

<div class="stack action-details">
  <section class="action-section">
    <div class="row action-section-head">
      <h3 class="eyebrow">Command</h3>
      {#if action.arguments.length > 0}
        <CopyButton
          text={command}
          label={`Copy ${action.mnemonic} command`}
        />
      {/if}
    </div>
    {#if action.arguments.length > 0}
      <pre class="action-command">{command}</pre>
    {:else}
      <p class="dim">No command line provided</p>
    {/if}
  </section>
  <section class="action-section">
    <h3 class="eyebrow">Outputs ({action.outputs.length})</h3>
    {#if action.outputs.length > 0}
      <ul class="action-paths">
        {#each action.outputs as path}<li
            ><code title={path}>{shortOutputPath(path)}</code></li
          >{/each}
      </ul>
    {:else}
      <p class="dim">None</p>
    {/if}
  </section>
  <section class="action-section">
    {#if action.inputs.length > 5}
      <details>
        <summary class="eyebrow"
          >Inputs ({action.inputs.length}{action.inputsTruncated
            ? "+"
            : ""})</summary
        >
        {@render inputList()}
      </details>
    {:else}
      <h3 class="eyebrow">
        Inputs ({action.inputs.length}{action.inputsTruncated ? "+" : ""})
      </h3>
      {#if action.inputs.length > 0}
        {@render inputList()}
      {:else if !action.inputsTruncated}
        <p class="dim">None</p>
      {/if}
    {/if}
    {#if action.inputsTruncated}
      <p class="dim">Additional inputs not shown.</p>
    {/if}
  </section>
  {#if action.environmentVariables.length > 0}
    <section class="action-section">
      <h3 class="eyebrow">Env ({action.environmentVariables.length})</h3>
      <ul class="action-paths">
        {#each action.environmentVariables as pair}<li
            ><code title="{pair.key}={pair.value}"
              >{pair.key}={pair.value}</code
            ></li
          >{/each}
      </ul>
    </section>
  {/if}
  {#if meta}
    <p class="truncate flush label mono" title={meta.title}>{meta.text}</p>
  {/if}
</div>
