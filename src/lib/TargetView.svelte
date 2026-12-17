<script lang="ts">
  import { SvelteSet } from "svelte/reactivity";
  import { ArrowRight, CaretDown, CaretUp, Question } from "phosphor-svelte";
  import type {
    BazelCommand,
    TargetDetail,
    TargetIndex,
    TargetPhaseData,
    TargetTab,
  } from "./types";
  import {
    displayLabel,
    displayPath,
    isTestRule,
    shortOutputPath,
  } from "./model";
  import { isExternalTarget } from "./target";
  import { attributeDoc, type DocNode } from "./attribute-doc";
  import { tabKeydown } from "./tabs";
  import ActionPair from "./ActionPair.svelte";
  import ActionsSection from "./TargetActions.svelte";
  import CopyButton from "./CopyButton.svelte";

  let {
    index,
    detail,
    phaseData,
    phaseError,
    tab,
    flags,
    wsRoot,
    canRun = true,
    onselect,
    onrun,
    onopenflags,
    ontab,
    onapply,
  }: {
    index: TargetIndex;
    detail: TargetDetail;
    phaseData: TargetPhaseData | null;
    phaseError: string | null;
    tab: TargetTab;
    flags: string;
    wsRoot: string;
    canRun?: boolean;
    onselect: (label: string) => void;
    onrun?: (cmd: BazelCommand, pattern: string) => void;
    onopenflags?: (cmd: BazelCommand, pattern: string) => void;
    ontab: (tab: TargetTab) => void;
    onapply: (flags: string) => void;
  } = $props();
  const empty = { labels: [], files: [], type: null, doc: null };
  const attributes: TargetDetail["attributes"] = $derived({
    srcs: empty,
    data: empty,
    deps: empty,
    ...detail.attributes,
  });
  const configured = $derived(
    phaseData && "configured" in phaseData ? phaseData.configured : null,
  );
  const actions = $derived(
    phaseData && "actions" in phaseData ? phaseData.actions : null,
  );
  const customFlags = $derived(flags.trim() !== "");
  const tabs = [
    { id: "definition" as const, label: "Definition" },
    { id: "configured" as const, label: "Configured" },
    { id: "actions" as const, label: "Actions" },
  ];
  const target = $derived(detail.target);
  const primary = $derived.by((): { cmd: BazelCommand; label: string } => {
    if (isTestRule(target.ruleClass)) return { cmd: "test", label: "Test" };
    if (target.ruleClass.endsWith("_binary")) return { cmd: "run", label: "Run" };
    return { cmd: "build", label: "Build" };
  });
  const targets = $derived(
    new Map(index.targets.map((target) => [target.label, target])),
  );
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

{#snippet documentation(nodes: DocNode[])}
  {#each nodes as node}
    {#if typeof node === "string"}
      {node}
    {:else if node.tag === "br"}
      <br />
    {:else}
      <svelte:element this={node.tag}>{@render documentation(node.children)}</svelte:element>
    {/if}
  {/each}
{/snippet}

{#snippet labels(values: string[], id: string, pkg: string)}
  <div class="chips">
    {#each expanded.has(id) ? values : values.slice(0, 12) as value (value)}
      {@const target = targets.get(value)}
      {#if target || isExternalTarget(value)}
        <button class="chip" title={value} onclick={() => onselect(value)}>
          <span>{displayLabel(value, pkg)}</span>
          {#if target}<small>{target.ruleClass}</small>{/if}
          <ArrowRight size={14} />
        </button>
      {:else}<span class="chip" title={value}>{displayLabel(value, pkg)}</span
        >{/if}
    {/each}
    {#if values.length > 12}
      <button
        class="chip more"
        aria-expanded={expanded.has(id)}
        onclick={() => toggle(id)}
      >
        {#if expanded.has(id)}Show less <CaretUp
            size={10}
          />{:else}+{values.length - 12} more <CaretDown size={10} />{/if}
      </button>
    {/if}
  </div>
{/snippet}

{#snippet files(values: string[], group: string, source: boolean)}
  <div class="chips">
    {#each expanded.has(group) ? values : values.slice(0, 16) as path (path)}
      {@const caption = displayPath(path, target.pkg)}
      {#if source && !isExternalTarget(path)}
        {@const file = absolutePath(path)}
        <CopyButton class="chip" text={file} label={`Copy absolute path ${file}`} {caption} />
      {:else}
        <span class="chip" title={path}>{caption}</span>
      {/if}
    {/each}
    {#if values.length > 16}
      <button
        class="chip more"
        aria-expanded={expanded.has(group)}
        onclick={() => toggle(group)}
      >
        {expanded.has(group) ? "Show less" : `+${values.length - 16} more`}
        <CaretDown size={10} />
      </button>
    {/if}
    {#if values.length === 0}<span class="dim">None</span>{/if}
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

  <header class="row wrap target-head">
    <div class="grow">
      <h1>{target.label}</h1>
      <div class="row wrap target-head-meta">
        <span class="rule-class">{target.ruleClass}{#if detail.ruleDoc}
            {@render help(target.ruleClass, "rule-doc")}
          {/if}</span>
        {#if target.location}
          {@const file = absolutePath(target.location.file)}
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
    {#if detail.ruleDoc}
      <div id="rule-doc" class="target-doc dim" hidden={!expanded.has("rule-doc")}>{detail.ruleDoc}</div>
    {/if}
  </header>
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
            > ({actions.actions.length}{actions.truncated ? "+" : ""})</span
          >{/if}{#if customFlags && t.id !== "definition"}<span
            class="tab-flag"
            aria-hidden="true">•</span
          >{/if}</button
      >
    {/each}
  </div>
  <div id="target-panel-{tab}" role="tabpanel" aria-labelledby="target-tab-{tab}">
    {#if tab === "definition"}
      <h2 class="caption attributes-head">Attributes</h2>
      <dl class="properties mono card relations">
        {#each Object.entries(attributes) as [name, attr] (name)}
          {@const typeId = attr.type && `attribute-type-${name}`}
          {@const doc = attr.doc ? attributeDoc(attr.doc) : []}
          {@const docId = doc.length > 0 && `attribute-doc-${name}`}
          {@const controls = [typeId, docId].filter(Boolean).join(" ")}
          <dt>{name}{#if controls}
              {@render help(name, controls)}
            {/if}{#if typeId}
              <small id={typeId} hidden={!expanded.has(controls)}>{attr.type}</small>
            {/if}</dt>
          <dd>
            {#if attr.labels.length}
              {@render labels(attr.labels, `${name}-labels`, target.pkg)}
            {/if}
            {#if attr.files.length}
              {@render files(attr.files, `${name}-files`, true)}
            {:else if !attr.labels.length}
              <span class="dim">None</span>
            {/if}
            {#if docId}
              <div id={docId} class="target-doc dim" hidden={!expanded.has(controls)}>{@render documentation(doc)}</div>
            {/if}
          </dd>
        {/each}
        <dt>outs</dt>
        <dd>
          {@render files(detail.outputs, "outs", false)}
        </dd>
      </dl>
    {:else}
      {@render flagsBar()}
      {#if tab === "configured"}
        {#if phaseError}
          <p class="dim">Could not load configuration: {phaseError}</p>
        {:else if configured === null}
          <p class="dim">Loading configuration…</p>
        {:else}
          <section class="configured-section">
            <h2 class="eyebrow">Config</h2>
            {#if configured.configuration}
              <div class="row wrap mono configured-config">
                <CopyButton
                  text={configured.configuration.checksum}
                  label={`Copy configuration hash ${configured.configuration.checksum}`}
                />
                <span>{configured.configuration.mnemonic}</span>
                <span class="dim">·</span>
                <span title={configured.configuration.checksum}
                  >{configured.configuration.checksum.slice(0, 12)}</span
                >
              </div>
            {:else}
              <p class="dim">No configuration</p>
            {/if}
          </section>
          <section class="configured-section">
            <h2 class="eyebrow">
              Resolved Outputs ({configured.outputs.paths.length}{configured.outputs.truncated
                ? "+"
                : ""})
            </h2>
            {#if configured.outputs.paths.length === 0}
              <p class="dim">None</p>
            {:else}
              <div class="stack dense">
                {#each configured.outputs.paths as path}
                  <div class="row text-xs">
                    <CopyButton text={path} label={`Copy output path ${path}`} />
                    <span class="truncate dim mono" title={path}
                      >{shortOutputPath(path)}</span
                    >
                  </div>
                {/each}
              </div>
            {/if}
          </section>
          <section class="configured-section">
            <h2 class="eyebrow">
              Direct deps &amp; transitions ({configured.deps.length}{configured.depsTruncated
                ? "+"
                : ""})
            </h2>
            {#if configured.deps.length === 0}
              <p class="dim">None</p>
            {:else}
              <div class="stack dense">
                {#each configured.deps as dep}
                  <div class="row text-xs">
                    {#if targets.has(dep.label) || isExternalTarget(dep.label)}
                      <button
                        type="button"
                        class="plain link truncate"
                        title={dep.label}
                        onclick={() => onselect(dep.label)}>{dep.label}</button
                      >
                    {:else}
                      <span class="truncate dim mono" title={dep.label}
                        >{dep.label}</span
                      >
                    {/if}
                    {#if dep.transition}
                      <span class="truncate badge dep-transition" title={dep.transition}
                        >{dep.transition}</span
                      >
                    {/if}
                  </div>
                {/each}
              </div>
            {/if}
          </section>
        {/if}
      {:else}
        <ActionsSection actions={actions} error={phaseError} showHeading={false} />
      {/if}
    {/if}
  </div>
