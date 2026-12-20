<script lang="ts">
  import { highlightBuild, type SourcePart } from "./build-source";
  import { SvelteSet } from "svelte/reactivity";
  import { ArrowRight, Question } from "phosphor-svelte";
  import type {
    BazelCommand,
    TargetDetail,
    TargetAttribute,
    TargetIndex,
    TargetInput,
    TargetPhaseData,
    TargetTab,
  } from "./types";
  import {
    displayLabel,
    displayPath,
    isTestRule,
  } from "./model";
  import { isExternalTarget } from "./target";
  import AttributeDoc from "./AttributeDoc.svelte";
  import { tabKeydown } from "./tabs";
  import ActionPair from "./ActionPair.svelte";
  import ActionsSection from "./TargetActions.svelte";
  import CopyButton from "./CopyButton.svelte";

  let {
    index,
    target,
    detail,
    canLoadExternal = true,
    phaseData,
    phaseError,
    tab,
    showBuild,
    buildText,
    buildError,
    flags,
    wsRoot,
    canRun = true,
    onselect,
    onrun,
    onopenflags,
    ontab,
    onshowbuild,
    onapply,
  }: {
    index: TargetIndex;
    target: TargetDetail["target"];
    detail: TargetDetail | null;
    canLoadExternal?: boolean;
    phaseData: TargetPhaseData | null;
    phaseError: string | null;
    tab: TargetTab;
    showBuild: boolean;
    buildText: string | null;
    buildError: string | null;
    flags: string;
    wsRoot: string;
    canRun?: boolean;
    onselect: (label: string) => void;
    onrun?: (cmd: BazelCommand, pattern: string) => void;
    onopenflags?: (cmd: BazelCommand, pattern: string) => void;
    ontab: (tab: TargetTab) => void;
    onshowbuild: (show: boolean) => void;
    onapply: (flags: string) => void;
  } = $props();
  const configured = $derived(
    phaseData && "configured" in phaseData ? phaseData.configured : null,
  );
  const actions = $derived(
    phaseData && "actions" in phaseData ? phaseData.actions : null,
  );
  let sourceOpen = $state(false);
  function openSource(sourceDialog: HTMLDialogElement) {
    sourceDialog.showModal();
    const mark = sourceDialog.querySelector("mark");
    mark?.scrollIntoView({ block: "center" });
  }

  const customFlags = $derived(flags.trim() !== "");
  const tabs = [
    { id: "definition" as const, label: "Definition" },
    { id: "configured" as const, label: "Configured" },
    { id: "actions" as const, label: "Actions" },
  ];
  const primary = $derived.by((): { cmd: BazelCommand; label: string } => {
    if (isTestRule(target.ruleClass)) return { cmd: "test", label: "Test" };
    if (target.ruleClass.endsWith("_binary")) return { cmd: "run", label: "Run" };
    return { cmd: "build", label: "Build" };
  });
  const targets = $derived(
    new Map(index.targets.map((target) => [target.label, target])),
  );
  let showDefaults = $state(false);
  const definitions = $derived(new Map(detail?.attributes.map((attr) => [attr.name, attr])));
  const expanded = new SvelteSet<string>();
  function toggle(id: string) {
    if (expanded.has(id)) expanded.delete(id);
    else expanded.add(id);
  }
  // The flags editor holds a nullable draft: null is the collapsed bar,
  // a string is the in-progress edit. Apply only fires from Enter or the
  // button; nothing runs on draft changes or blur.
  let flagsDraft = $state<string | null>(null);
  const root = $derived(wsRoot.replace(/\/$/u, ""));
  function absolutePath(path: string) {
    return path.startsWith("/") ? path : `${root}/${path}`;
  }
  function applyFlags(event: SubmitEvent) {
    event.preventDefault();
    const flags = flagsDraft?.trim();
    // A blank draft never applies: clearing flags is the explicit ✕ reset.
    if (!flags) return;
    flagsDraft = null;
    onapply(flags);
  }
  function flagKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      flagsDraft = null;
    }
  }
</script>

{#snippet sourceLine(parts: SourcePart[])}
  {#each parts as part}<span class="build-{part.color}">{part.text}</span>{/each}
{/snippet}

{#snippet targetLabel(value: string, pkg: string)}
  {@const target = targets.get(value)}
  {#if target || (canLoadExternal && isExternalTarget(value))}
    <button class="chip" title={value} onclick={() => onselect(value)}>
      <span>{displayLabel(value, pkg)}</span>
      {#if target}<small>{target.ruleClass}</small>{/if}
      <ArrowRight size={14} />
    </button>
  {:else}<span class="chip" title={value}>{displayLabel(value, pkg)}</span
    >{/if}
{/snippet}

{#snippet attributes(rows: TargetAttribute[])}
  {@const defaults = tab === "definition" && detail?.attributes.some((attr) => !attr.explicitlySpecified)}
  {@const visible = Array.from(rows.entries()).filter(([, attr]) =>
    !defaults || showDefaults || definitions.get(attr.name)?.explicitlySpecified
  )}
  <div class="row target-section-head">
    <h2 class="caption grow">Attributes</h2>
    {#if defaults}
      <label class="row"><input type="checkbox" bind:checked={showDefaults} />Show defaults</label>
    {/if}
  </div>
  {#if visible.length}
    <dl class="properties mono card relations">
      {#each visible as [i, attr]}
        {@const name = attr.name}
        {@const metadata = definitions.get(name)}
        {@const type = attr.type ?? metadata?.type}
        {@const text = attr.doc ?? metadata?.doc}
        {@const typeId = type && `attribute-type-${tab}-${i}`}
        {@const docId = text && `attribute-doc-${tab}-${i}`}
        {@const controls = [typeId, docId].filter(Boolean).join(" ")}
        <dt>{name}{#if controls}
            {@render help(name, controls)}
          {/if}{#if typeId}
            <small id={typeId} hidden={!expanded.has(controls)}>{type}</small>
          {/if}</dt>
        <dd>
          {#if "inputs" in attr}
            {@render inputs(attr.inputs, `${tab}-inputs-${i}`)}
          {:else if attr.value === null}
            <span class="dim">None</span>
          {:else}
            <code class="attribute-value">{JSON.stringify(attr.value)}</code>
          {/if}
          {#if docId && text}
            <div id={docId} class="target-doc dim" hidden={!expanded.has(controls)}>
              {#if expanded.has(controls)}<AttributeDoc {text} />{/if}
            </div>
          {/if}
        </dd>
      {/each}
    </dl>
  {:else}
    <p class="dim">None</p>
  {/if}
{/snippet}

{#snippet more(group: string, count: number, limit: number)}
  {#if count > limit}
    <button class="chip more" aria-expanded={expanded.has(group)} onclick={() => toggle(group)}>
      {expanded.has(group) ? "Show less" : `+${count - limit} more`}
    </button>
  {/if}
{/snippet}

{#snippet inputs(values: TargetInput[], group: string)}
  <div class="chips">
    {#each expanded.has(group) ? values : values.slice(0, 16) as item}
      {#if "label" in item}
        {@render targetLabel(item.label, target.pkg)}
      {:else}
        {@const path = item.file}
        {@const caption = displayPath(path, target.pkg)}
        {#if !isExternalTarget(path)}
          {@const file = absolutePath(path)}
          <CopyButton class="chip" text={file} label={`Copy absolute path ${file}`} {caption} />
        {:else}
          <span class="chip" title={path}>{caption}</span>
        {/if}
      {/if}
    {:else}
      <span class="dim">[]</span>
    {/each}
    {@render more(group, values.length, 16)}
  </div>
{/snippet}

{#snippet help(name: string, controls: string)}
  <button
    type="button"
    class="button button-ghost doc-help"
    aria-label={`Documentation for ${name}`}
    aria-expanded={expanded.has(controls)}
    aria-controls={controls}
    onclick={() => toggle(controls)}
  >
    <Question size={14} />
  </button>
{/snippet}

{#snippet flagsBar()}
  {#if flagsDraft === null}
    <div class="row flag-bar">
      <span class="truncate mono">
        <span class="dim">Config:</span>
        {#if customFlags}
          <span class="flag-flags" title={flags}>{flags}</span>
        {:else}
          <span class="dim">Default</span>
        {/if}
      </span>
      <span class="row dense no-shrink">
        <button
          type="button"
          class="button button-ghost flag-button"
          onclick={() => (flagsDraft = flags)}
          > {customFlags ? "Edit" : "+ Flags"}</button
        >
        {#if customFlags}
          <button
            type="button"
            class="button button-ghost flag-button"
            aria-label="Reset flags"
            title="Reset to Default"
            onclick={() => onapply("")}>✕</button
          >
        {/if}
      </span>
    </div>
  {:else}
    <form class="row wrap flag-bar flag-bar-edit" onsubmit={applyFlags}>
      <input
        class="input mono"
        value={flagsDraft}
        oninput={(event) => (flagsDraft = event.currentTarget.value)}
        onkeydown={flagKeydown}
        placeholder="--config=opt"
        aria-label="Build flags"
        spellcheck="false"
      />
      <button
        type="submit"
        class="button button-primary flag-apply"
        disabled={!flagsDraft.trim()}>Apply</button
      >
      <button
        type="button"
        class="button button-ghost"
        onclick={() => (flagsDraft = null)}>Cancel</button
      >
    </form>
    <p class="flag-warning">
      Changing build flags discards Bazel’s analysis cache for this workspace.
    </p>
  {/if}
{/snippet}

{#snippet buildCode(text: string, lineNumber?: number)}
  {@const lines = highlightBuild(text)}
  <div class="build-source card">
    <pre class="dim" aria-hidden="true">{lines.map((_, i) => i + 1).join("\n")}</pre>
    <pre>{#each lines as line, i}{#if i + 1 === lineNumber}<mark>{@render sourceLine(line)}</mark>{:else}{@render sourceLine(line)}{/if}{/each}</pre>
  </div>
{/snippet}

  <header class="row wrap target-head">
    <div class="grow">
      <h1>{target.label}</h1>
      <div class="row wrap target-head-meta">
        <span class="rule-class">{target.ruleClass}{#if detail?.ruleDoc}
            {@render help(target.ruleClass, "rule-doc")}
          {/if}</span>
        {#if target.location}
          {@const file = absolutePath(target.location.file)}
          {@const location = target.location}
          {@const caption = `${displayPath(file, root)}:${location.line}`}
          <div class="source-location">
            {#if location.source !== undefined}
              <button type="button" class="plain" aria-haspopup="dialog" onclick={() => (sourceOpen = true)}>{caption}</button>
              {#if sourceOpen}
                <dialog class="modal source-dialog" use:openSource aria-label={caption} onclose={() => (sourceOpen = false)}>
                  <form method="dialog" class="modal-head row">
                    <span class="grow">{caption}</span>
                    <button type="submit" class="plain" aria-label="Close">✕</button>
                  </form>
                  {@render buildCode(location.source, location.line)}
                </dialog>
              {/if}
            {:else}
              <span>{caption}</span>
            {/if}
            <CopyButton class="plain" text={file} label={`Copy absolute path ${file}`} />
          </div>
        {/if}
      </div>
    </div>
    {#if onrun && onopenflags}
      <ActionPair
        primaryCmd={primary.cmd}
        primaryLabel={primary.label}
        target={target.label}
        disabled={!canRun}
        {onrun}
        {onopenflags}
      />
    {/if}
    {#if detail?.ruleDoc}
      <div id="rule-doc" class="target-doc dim" hidden={!expanded.has("rule-doc")}>{detail.ruleDoc}</div>
    {/if}
  </header>
{#if detail}
  <div class="tabs" role="tablist" aria-label="Target views">
    {#each tabs as t}
      <button
        type="button"
        role="tab"
        id="target-tab-{t.id}"
        aria-selected={tab === t.id}
        aria-controls={tab === t.id ? `target-panel-${t.id}` : undefined}
        tabindex={tab === t.id ? 0 : -1}
        onclick={() => ontab(t.id)}
        onkeydown={tabKeydown}>{t.label}{#if t.id === "actions" && actions}<span
            class="dim"
            > ({actions.total})</span
          >{/if}{#if customFlags && t.id !== "definition"}<span
            class="tab-flag"
            aria-hidden="true">•</span
          >{/if}</button
      >
    {/each}
  </div>
  <div id="target-panel-{tab}" role="tabpanel" aria-labelledby="target-tab-{tab}">
    {#if tab === "definition"}
      <div class="sub-switch definition-switch" role="group" aria-label="Definition view">
        <button type="button" aria-pressed={!showBuild} onclick={() => onshowbuild(false)}>Attributes</button>
        <button type="button" aria-pressed={showBuild} title="bazel query --output=build" onclick={() => onshowbuild(true)}>BUILD</button>
      </div>
      {#if showBuild}
        {#if buildError}
          <p role="alert">{buildError}</p>
        {:else if buildText !== null}
          {@render buildCode(buildText)}
        {:else}
          <p class="dim" role="status">Loading BUILD…</p>
        {/if}
      {:else}
        {@render attributes(detail.attributes)}
        <h2 class="caption target-section-head">Rules Output</h2>
        <div class="chips card target-outputs">
          {#each detail.ruleOutput as label}
            <CopyButton class="chip" text={label} caption={label} label={`Copy output label ${label}`} />
          {:else}
            <span class="dim">None</span>
          {/each}
        </div>
      {/if}
    {:else}
      {@render flagsBar()}
      {#if tab === "configured"}
        {#if phaseError}
          <p class="dim">Could not load configuration: {phaseError}</p>
        {:else if configured === null}
          <p class="dim">Loading configuration…</p>
        {:else}
          <h2 class="caption target-section-head">Config</h2>
          {#if configured.configuration}
            {@const config = configured.configuration}
            <dl class="properties mono card relations">
              <dt>mnemonic</dt>
              <dd><span class="chip">{config.mnemonic}</span></dd>
              <dt>platformName</dt>
              <dd>{config.platformName || "None"}</dd>
              <dt>isTool</dt>
              <dd>{String(config.isTool)}</dd>
              <dt>checksum</dt>
              <dd>
                <div class="chips">
                  <CopyButton
                    class="chip"
                    text={config.checksum}
                    caption={config.checksum.slice(0, 12)}
                    label={`Copy configuration hash ${config.checksum}`}
                  />
                </div>
              </dd>
            </dl>
            {#if config.fragments.length || config.fragmentOptions.length}
              <details class="config-options">
                <summary>Configuration fragments and options</summary>
                {#each config.fragments as fragment}
                  <details>
                    <summary>{fragment.name}</summary>
                    {#each fragment.fragmentOptionNames as name}
                      <code>{name}</code>
                    {:else}
                      <span class="dim">None</span>
                    {/each}
                  </details>
                {/each}
                {#each config.fragmentOptions as group}
                  <details>
                    <summary>{group.name} ({group.options.length})</summary>
                    <dl class="properties mono card relations">
                      {#each group.options as option}
                        <dt>{option.name}</dt>
                        <dd>{option.value ?? "None"}</dd>
                      {/each}
                    </dl>
                  </details>
                {/each}
              </details>
            {/if}
          {:else}
            <p class="dim">No configuration</p>
          {/if}
          {@render attributes(configured.attributes)}
          <h2 class="caption target-section-head">Resolved Outputs ({configured.outputs.length})</h2>
          <div class="chips card target-outputs">
            {#each expanded.has("outputs") ? configured.outputs : configured.outputs.slice(0, 10) as path}
              <CopyButton class="chip" text={path} caption={path} label={`Copy output path ${path}`} />
            {:else}
              <span class="dim">None</span>
            {/each}
            {@render more("outputs", configured.outputs.length, 10)}
          </div>
          <h2 class="caption target-section-head">Direct deps &amp; transitions ({configured.deps.length})</h2>
          {#if configured.deps.length}
            <dl class="properties mono card relations configured-deps">
              {#each expanded.has("transitions") ? configured.deps : configured.deps.slice(0, 20) as dep}
                <dt class="chips">{dep.attribute} {@render targetLabel(dep.label, target.pkg)}</dt>
                <dd>{dep.destination ? `${dep.transition} → ${dep.destination}` : dep.transition}</dd>
              {/each}
            </dl>
            {@render more("transitions", configured.deps.length, 20)}
          {:else}
            <p class="dim">None</p>
          {/if}
        {/if}
      {:else}
        <ActionsSection actions={actions} error={phaseError} showHeading={false} />
      {/if}
    {/if}
  </div>
{/if}
