<script lang="ts">
  import { highlightBuild, type SourcePart } from "./build-source";
  import { SvelteSet } from "svelte/reactivity";
  import { ArrowRight, Question } from "phosphor-svelte";
  import type { SessionView } from "./session";
  import type {
    BazelCommand,
    ConfiguredTarget,
    TargetContext,
    TargetDetail,
    TargetAttribute,
    TargetIndex,
    TargetInput,
    TargetTabData,
    TargetTab,
  } from "./types";
  import {
    displayLabel,
    displayPath,
    isTestRule,
  } from "./model";
  import { isExternalTarget } from "./target";
  import RuleClass from "./RuleClass.svelte";
  import TargetDoc from "./TargetDoc.svelte";
  import { tabKeydown } from "./tabs";
  import ActionPair from "./ActionPair.svelte";
  import ActionsSection from "./TargetActions.svelte";
  import CopyButton from "./CopyButton.svelte";

  let {
    index,
    target,
    detail,
    context,
    canLoadExternal = true,
    tabData,
    tabError,
    tab,
    targetBuild,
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
    context?: TargetContext;
    canLoadExternal?: boolean;
    tabData: TargetTabData | null;
    tabError: string | null;
    tab: TargetTab;
    targetBuild: SessionView["targetBuild"];
    flags: string;
    wsRoot: string;
    canRun?: boolean;
    onselect: (label: string, context?: TargetContext) => void;
    onrun?: (cmd: BazelCommand, pattern: string) => void;
    onopenflags?: (cmd: BazelCommand, pattern: string) => void;
    ontab: (tab: TargetTab) => void;
    onshowbuild: (show: boolean) => void;
    onapply: (flags: string) => void;
  } = $props();
  const configured = $derived(
    tabData && "configured" in tabData ? tabData.configured : null,
  );
  const actions = $derived(
    tabData && "actions" in tabData ? tabData.actions : null,
  );
  const customFlags = $derived(flags.trim() !== "");
  const tabs = [
    { id: "ruleClass" as const, label: "Rule class" },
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
  const ruleDoc = $derived(tab !== "ruleClass" && detail?.ruleClassInfo?.docString);
  const definitions = $derived(
    new Map(detail?.ruleClassInfo?.attribute?.map((attr) => [attr.name, attr])),
  );
  const defaults = $derived(
    new Set(detail?.attributes.filter((attr) => !attr.explicitlySpecified).map((attr) => attr.name)),
  );
  const expanded = new SvelteSet<string>();
  function toggle(id: string) {
    if (expanded.has(id)) expanded.delete(id);
    else expanded.add(id);
  }
  // The build options editor holds a nullable draft: null is the collapsed bar,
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
    // A blank draft never applies: clearing options is the explicit ✕ reset.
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

{#snippet targetLabel(value: string, dependency?: TargetContext)}
  {const rule = $derived(targets.get(value))}
  {#if (tab === "definition" || dependency) && (rule || (canLoadExternal && isExternalTarget(value)))}
    <button class="chip" title={value} onclick={() => onselect(value, dependency)}>
      <span>{displayLabel(value, target.pkg)}</span>
      {#if rule}<small>{rule.ruleClass}</small>{/if}
      <ArrowRight size={14} />
    </button>
  {:else}
    <span class="chip" title={value}>{displayLabel(value, target.pkg)}</span>
  {/if}
{/snippet}

{#snippet documentation(id: string, text: string, open: boolean)}
  <div {id} class="target-doc dim" hidden={!open}>
    {#if open}<TargetDoc {text} />{/if}
  </div>
{/snippet}

{#snippet attributes(rows: TargetAttribute[])}
  {const visible = $derived(Array.from(rows.entries()).filter(([, attr]) =>
    showDefaults || !defaults.has(attr.name)
  ))}
  <div class="row target-section-head">
    <h2 class="dim grow">Attributes</h2>
    {#if rows.some((attr) => defaults.has(attr.name))}
      <label class="row"><input type="checkbox" bind:checked={showDefaults} />Show defaults</label>
    {/if}
  </div>
  {#if visible.length}
    <dl class="properties mono card relations">
      {#each visible as [i, attr]}
        {const name = $derived(attr.name)}
        {const metadata = $derived(definitions.get(name))}
        {const type = $derived(attr.type ?? metadata?.type)}
        {const text = $derived(metadata?.docString)}
        {const typeId = $derived(type && `attribute-type-${tab}-${i}`)}
        {const docId = $derived(text?.trim() && `attribute-doc-${tab}-${i}`)}
        {const controls = $derived([typeId, docId].filter(Boolean).join(" "))}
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
            {@render documentation(docId, text, expanded.has(controls))}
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
        {@render targetLabel(item.label)}
      {:else}
        {const path = $derived(item.file)}
        {const caption = $derived(displayPath(path, target.pkg))}
        {#if !isExternalTarget(path)}
          {const file = $derived(absolutePath(path))}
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

{#snippet configuredTarget(data: ConfiguredTarget)}
  {const config = $derived(data.configuration)}
  {#if config}
    <div class="row wrap configuration">
      <span class="caption">Configuration</span>
      <code>{config.mnemonic}</code>
      <CopyButton class="chip mono" text={config.checksum} caption={config.checksum.slice(0, 12)}
        label={`Copy configuration checksum ${config.checksum}`} />
    </div>
  {:else}
    <p class="dim">No configuration</p>
  {/if}

  {@render attributes(data.attributes)}

  <h2 class="dim target-section-head">Direct dependencies ({data.inputs.length})</h2>
  {#if data.inputs.length}
    <dl class="properties mono card relations configured-deps">
      {#each expanded.has("dependencies") ? data.inputs : data.inputs.slice(0, 20) as input}
        <dt class="chips">
          {@render targetLabel(input.label, { root: context?.root ?? target.label, checksum: input.checksum })}
        </dt>
        <dd>{input.mnemonic} <small>{input.checksum.slice(0, 7)}{input.isTool ? " exec" : ""}</small></dd>
      {/each}
    </dl>
    {@render more("dependencies", data.inputs.length, 20)}
  {:else}
    <p class="dim">None</p>
  {/if}

  {#if config}
    <details class="config-options">
      <summary>Configuration details</summary>
      <dl class="properties mono card relations">
        <dt>Platform</dt>
        <dd>{config.platformName || "None"}</dd>
        <dt>Exec configuration</dt>
        <dd>{String(config.isTool)}</dd>
      </dl>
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
{/snippet}

{#snippet help(name: string, controls: string)}
  <button
    type="button"
    class="button button-ghost button-sm icon-button doc-help"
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
        <span class="dim">Options:</span>
        {#if customFlags}
          <span class="flag-flags" title={flags}>{flags}</span>
        {:else}
          <span class="dim">Default</span>
        {/if}
      </span>
      <span class="row dense no-shrink">
        <button
          type="button"
          class="button button-ghost button-sm"
          onclick={() => (flagsDraft = flags)}
          > {customFlags ? "Edit" : "+ Options"}</button
        >
        {#if customFlags}
          <button
            type="button"
            class="button button-ghost button-sm"
            aria-label="Reset options"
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
        aria-label="Build options"
        spellcheck="false"
      />
      <button
        type="submit"
        class="button button-primary"
        disabled={!flagsDraft.trim()}>Apply</button
      >
      <button
        type="button"
        class="button button-ghost"
        onclick={() => (flagsDraft = null)}>Cancel</button
      >
    </form>
    <p class="flag-warning">
      Changing build options discards Bazel’s analysis cache for this workspace.
      {#if context}This opens the target in its top-level configuration.{/if}
    </p>
  {/if}
{/snippet}

  <header class="row wrap target-head">
    <div class="grow">
      <h1 class="view-title mono">{target.label}</h1>
      <div class="row wrap target-head-meta">
        <span class="badge rule-class">{target.ruleClass}{#if ruleDoc && ruleDoc.trim()}
            {@render help(target.ruleClass, "rule-doc")}
          {/if}</span>
        {#if target.location}
          {const file = $derived(absolutePath(target.location.file))}
          <CopyButton
            class="plain source-location"
            text={file}
            label={`Copy absolute path ${file}`}
            caption={`${displayPath(file, root)}:${target.location.line}`}
          />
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
    {#if ruleDoc && ruleDoc.trim()}
      {@render documentation("rule-doc", ruleDoc, expanded.has("rule-doc"))}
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
          >{/if}{#if customFlags && (t.id === "configured" || t.id === "actions")}<span
            class="tab-flag"
            aria-hidden="true">•</span
          >{/if}</button
      >
    {/each}
  </div>
  <div id="target-panel-{tab}" role="tabpanel" aria-labelledby="target-tab-{tab}">
    {#if tab === "ruleClass"}
      <RuleClass info={detail.ruleClassInfo} />
    {:else if tab === "definition"}
      <div class="sub-switch definition-switch" role="group" aria-label="Definition view">
        <button type="button" aria-pressed={targetBuild === null} onclick={() => onshowbuild(false)}>Attributes</button>
        <button type="button" aria-pressed={targetBuild !== null} title="bazel query --output=build" onclick={() => onshowbuild(true)}>BUILD</button>
      </div>
      {#if !targetBuild}
        {@render attributes(detail.attributes)}
        <h2 class="dim target-section-head">Rule outputs</h2>
        <div class="chips card target-outputs">
          {#each detail.ruleOutput as label}
            <CopyButton class="chip" text={label} caption={label} label={`Copy output label ${label}`} />
          {:else}
            <span class="dim">None</span>
          {/each}
        </div>
      {:else if targetBuild.phase === "failed"}
        <p role="alert">{targetBuild.error}</p>
      {:else if targetBuild.phase === "ready"}
        {const lines = $derived(highlightBuild(targetBuild.value))}
        <div class="build-source card">
          <pre class="dim" aria-hidden="true">{lines.map((_, i) => i + 1).join("\n")}</pre>
          <pre>{#each lines as line}{@render sourceLine(line)}{/each}</pre>
        </div>
      {:else}
        <p class="dim" role="status">Loading BUILD…</p>
      {/if}
    {:else}
      {@render flagsBar()}
      {#if tab === "configured"}
        {#if tabError}
          <p class="dim">Could not load configuration: {tabError}</p>
        {:else if configured === null}
          <p class="dim">Loading configuration…</p>
        {:else}
          {@render configuredTarget(configured)}
        {/if}
      {:else}
        <ActionsSection actions={actions} error={tabError} showHeading={false} />
      {/if}
    {/if}
  </div>
{/if}
