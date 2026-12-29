<script lang="ts">
  import { COMMANDS } from "./commands";
  import { invoke } from "./tracing";
  import type {
    ActionDetail,
    ActionKeyValue,
    ActionPage,
    ActionSummary,
    ArtifactPath,
  } from "./types";
  import { commandLine } from "./model";
  import { tick } from "svelte";
  import CopyButton from "./CopyButton.svelte";

  let {
    actions,
    error,
    oninputclick,
    showHeading = true,
    showOwner = false,
  }: {
    actions: ActionPage | null;
    error: string | null;
    oninputclick?: (path: string, owner: string) => void;
    showHeading?: boolean;
    showOwner?: boolean;
  } = $props();

  let rows = $derived(actions?.rows ?? []);
  let loading = $state(false);
  let pageError = $state("");
  let open = $state<boolean[]>([]);
  let inputsOpen = $state<boolean[]>([]);
  let highlighted = $state<number | null>(null);
  const details: HTMLDetailsElement[] = [];

  $effect.pre(() => {
    void actions;
    loading = false;
    pageError = "";
    open = [];
    inputsOpen = [];
    highlighted = null;
  });

  async function more(through = rows.length) {
    const current = actions;
    if (loading || !current) return;
    loading = true;
    pageError = "";
    try {
      while (rows.length <= Math.min(through, current.total - 1)) {
        const next = await invoke<ActionSummary[]>(COMMANDS.actionPage, {
          id: current.id,
          offset: rows.length,
        });
        if (actions !== current || !next.length) return;
        rows = rows.concat(next);
      }
    } catch (error) {
      if (actions === current) pageError = String(error);
    } finally {
      if (actions === current) loading = false;
    }
  }

  async function trace({ path, producer }: ArtifactPath, owner: string) {
    if (producer === undefined) {
      oninputclick?.(path, owner);
      return;
    }
    const current = actions;
    if (producer >= rows.length) await more(producer);
    if (actions !== current || producer >= rows.length) return;
    open[producer] = true;
    highlighted = producer;
    await tick();
    const row = details[producer];
    if (highlighted === producer && row?.isConnected) row.scrollIntoView({ block: "nearest" });
  }
</script>

{#snippet pairs(title: string, values: ActionKeyValue[])}
  {#if values.length}
    <section class="action-section">
      <h3 class="eyebrow">{title} ({values.length})</h3>
      <ul class="action-paths">
        {#each values as pair}
          <li><code>{pair.key}={pair.value}</code></li>
        {/each}
      </ul>
    </section>
  {/if}
{/snippet}

{#snippet content(title: string, value: string)}
  {#if value}
    <section class="action-section">
      <h3 class="eyebrow">{title}</h3>
      <pre class="action-command">{value}</pre>
    </section>
  {/if}
{/snippet}

{#snippet inputList(paths: ArtifactPath[], owner: string)}
  <ul class="action-paths">
    {#each paths as input}
      {const { path, tree } = $derived(input)}
      <li>
        {#if oninputclick}
          <button
            type="button"
            class="table-link"
            title="Trace producer"
            disabled={loading}
            onclick={() => trace(input, owner)}
          >
            <code title={path}>{path}</code>
          </button>
        {:else}
          <code title={path}>{path}</code>
        {/if}
        {#if tree}<span class="badge">Tree artifact</span>{/if}
      </li>
    {:else}
      <li class="dim">None</li>
    {/each}
  </ul>
{/snippet}

<section class="target-actions">
  {#if showHeading}
    <h2 class="row">
      Actions{#if actions}
        <span class="dim">{actions.total}</span>
      {/if}
    </h2>
  {/if}
  {#if error}
    <p class="dim">Could not load actions: {error}</p>
  {:else if !actions}
    <p class="dim">Loading actions…</p>
  {:else if actions.total === 0}
    <p class="dim">None</p>
  {:else}
    {#key actions}
      <div class="stack card">
        {#each rows as { mnemonic, output, extraOutputs, isTool }, index}
          <details
            bind:this={details[index]}
            bind:open={open[index]}
            class={["action-item", { highlighted: highlighted === index }]}
          >
            <summary class="row mono custom-summary action-summary">
              <span class="truncate action-mnemonic" title={mnemonic}>{mnemonic}</span>
              <span class="truncate action-output" title={output}>{output}</span>
              {#if extraOutputs > 0}
                <span
                  class="no-shrink dim"
                  title="{extraOutputs} additional output{extraOutputs === 1 ? '' : 's'}"
                >
                  +{extraOutputs}
                </span>
              {/if}
              {#if isTool}
                <span class="badge" title="Exec configuration">exec</span>
              {/if}
            </summary>
            {#if open[index]}
              {#await invoke<ActionDetail>(COMMANDS.actionDetail, { id: actions.id, index })}
                <p class="dim">Loading action…</p>
              {:then detail}
                {const { action, owner, ruleClass, configuration, outputs, inputs, aspects } =
                  $derived(detail)}
                {const command = $derived(commandLine(action))}
                <div class="stack action-details">
                  <section class="action-section">
                    <div class="row action-section-head">
                      <h3 class="eyebrow">Command</h3>
                      {#if action.arguments.length > 0}
                        <CopyButton text={command} label={`Copy ${action.mnemonic} command`} />
                      {/if}
                    </div>
                    {#if action.arguments.length > 0}
                      <pre class="action-command">{command}</pre>
                    {:else}
                      <p class="dim">No command line provided</p>
                    {/if}
                  </section>
                  <section class="action-section">
                    <h3 class="eyebrow">Outputs ({outputs.length})</h3>
                    {#if outputs.length > 0}
                      <ul class="action-paths">
                        {#each outputs as { path, tree }}
                          <li>
                            <code title={path}>{path}</code>
                            {#if tree}<span class="badge">Tree artifact</span>{/if}
                          </li>
                        {/each}
                      </ul>
                    {:else}
                      <p class="dim">None</p>
                    {/if}
                  </section>
                  <section class="action-section">
                    {#if !inputs.paths}
                      <p>Could not resolve inputs: {inputs.error}</p>
                    {:else if inputs.paths.length > 5}
                      <details bind:open={inputsOpen[index]}>
                        <summary class="eyebrow">
                          Inputs ({inputs.truncated ? "first " : ""}{inputs.paths.length})
                        </summary>
                        {#if inputsOpen[index]}
                          {@render inputList(inputs.paths, owner)}
                        {/if}
                      </details>
                    {:else}
                      <h3 class="eyebrow">
                        Inputs ({inputs.truncated ? "first " : ""}{inputs.paths.length})
                      </h3>
                      {@render inputList(inputs.paths, owner)}
                    {/if}
                  </section>
                  {@render pairs("Env", action.environmentVariables)}
                  {@render pairs("Execution info", action.executionInfo)}
                  {#each action.paramFiles as file}
                    <section class="action-section">
                      <h3 class="eyebrow">Param file</h3>
                      <code>{file.execPath}</code>
                      <pre class="action-command">{file.arguments.join("\n")}</pre>
                    </section>
                  {/each}
                  {@render content("Template", action.templateContent)}
                  {@render pairs("Substitutions", action.substitutions)}
                  {@render content("File contents", action.fileContents)}
                  {@render content("Symlink target", action.unresolvedSymlinkTarget)}
                  {#each action.aspectDescriptorIds as id}
                    {const aspect = $derived(aspects.find((item) => item.id === id))}
                    <section class="action-section">
                      <h3 class="eyebrow">Aspect</h3>
                      <code>{aspect?.name ?? id}</code>
                      {#if aspect}{@render pairs("Parameters", aspect.parameters)}{/if}
                    </section>
                  {/each}
                  <dl class="properties mono card relations">
                    {#if showOwner || ruleClass}
                      <dt>Target</dt>
                      <dd>{owner} {ruleClass ?? ""}</dd>
                    {/if}
                    {#if action.actionKey}
                      <dt>Action key</dt>
                      <dd>{action.actionKey}</dd>
                    {/if}
                    {#if configuration}
                      <dt>Configuration</dt>
                      <dd>{configuration.mnemonic} {configuration.platformName}</dd>
                      <dt>Checksum</dt>
                      <dd>{configuration.checksum}</dd>
                    {/if}
                    {#if action.executionPlatform}
                      <dt>Execution platform</dt>
                      <dd>{action.executionPlatform}</dd>
                    {/if}
                    <dt>Discovers inputs</dt>
                    <dd>{String(action.discoversInputs)}</dd>
                    <dt>Executable</dt>
                    <dd>{String(action.isExecutable)}</dd>
                  </dl>
                </div>
              {:catch reason}
                <p class="dim">Could not load action: {String(reason)}</p>
              {/await}
            {/if}
          </details>
        {/each}
      </div>
      {#if rows.length < actions.total}
        <div class="row action-pagination">
          <button
            type="button"
            class="button button-ghost"
            disabled={loading}
            onclick={() => more()}
          >
            Show more
          </button>
          <span class="dim">{rows.length} of {actions.total}</span>
        </div>
        {#if pageError}<p class="dim">Could not load actions: {pageError}</p>{/if}
      {/if}
    {/key}
  {/if}
</section>
