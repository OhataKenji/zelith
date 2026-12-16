<script lang="ts">
  import type { Snippet } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { CaretDown, CaretUp, Question, TreeStructure, SlidersHorizontal, ArrowRight } from "phosphor-svelte";
  import type {
    BazelCommand,
    InvocationRecord,
    TargetActions,
    TargetDetail,
    Target,
    BuildPlan,
  } from "./types";
  import { displayLabel, displayPath, isTestRule } from "./model";
  import type { ActionLookup } from "./query";
  import { tabKeydown } from "./tabs";
  import BuildFlow from "./BuildFlow.svelte";
  import RunHistory from "./RunHistory.svelte";
  import ActionPair from "./ActionPair.svelte";
  import Notice from "./Notice.svelte";
  import CopyButton from "./CopyButton.svelte";

  let {
    targets,
    detail,
    plan,
    planError,
    loading,
    flags,
    wsRoot,
    canRun = true,
    onselect,
    onsource,
    initialFile,
    ontrace,
    onfind,
    runs,
    onhistory,
    onrun,
    onopenflags,
    onapply,
  }: {
    targets: Map<string, Target>;
    detail: TargetDetail;
    plan: BuildPlan | null;
    planError: string | null;
    loading: boolean;
    flags: string;
    wsRoot: string;
    canRun?: boolean;
    onselect: (label: string) => void;
    onsource: (path: string) => void;
    initialFile?: string;
    ontrace: (path: string) => void;
    onfind: (lookup: ActionLookup) => Promise<TargetActions>;
    runs: Map<string, InvocationRecord[]>;
    onhistory: (id: string) => void;
    onrun?: (cmd: BazelCommand, pattern: string) => void;
    onopenflags?: (cmd: BazelCommand, pattern: string) => void;
    onapply: (flags: string) => void;
  } = $props();
  const empty = { labels: [], files: [], doc: null };
  const attributes: TargetDetail["attributes"] = $derived({
    srcs: empty,
    data: empty,
    deps: empty,
    ...detail.attributes,
  });
  const tabs = [
    { id: "plan", label: "Build plan" },
    { id: "definition", label: "Definition" },
  ];
  let tab = $state("plan");
  const target = $derived(detail.target);
  const primary = $derived.by((): { cmd: BazelCommand; label: string } => {
    if (isTestRule(target.ruleClass)) return { cmd: "test", label: "Test" };
    if (target.ruleClass.endsWith("_binary")) return { cmd: "run", label: "Run" };
    return { cmd: "build", label: "Build" };
  });
  const expanded = new SvelteSet<string>();
  function toggle(id: string) {
    if (expanded.has(id)) expanded.delete(id);
    else expanded.add(id);
  }
  // The flags editor holds a nullable draft: null is the collapsed bar,
  // a string is the in-progress edit. Apply only fires from Enter or the
  // button; nothing runs on draft changes or blur.
  let flagsDraft = $state<string | null>(null);
  function location(file: string, line: number) {
    return `${file.startsWith(wsRoot + "/") ? file.slice(wsRoot.length + 1) : file}:${line}`;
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

{#snippet labels(values: string[], id: string, pkg: string)}
  <div class="chips">
    {#each expanded.has(id) ? values : values.slice(0, 12) as value (value)}
      {@const target = targets.get(value)}
      {#if target}
        <button class="chip" title={value} onclick={() => onselect(value)}>
          <span>{displayLabel(value, pkg)}</span><small
            >{target.ruleClass}</small
          >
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

{#snippet files(values: string[], group: string, pkg: string)}
  <div class="chips">
    {#each expanded.has(group) ? values : values.slice(0, 16) as path (path)}
      {#if group === "outs"}
        <span class="chip" title={path}>{displayPath(path, pkg)}</span>
      {:else}
        <button class="chip" title={"Trace " + path + " in action graph"} onclick={() => {tab = "plan"; ontrace(path);}}>
          {displayPath(path, pkg)} <TreeStructure size={13} />
        </button>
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

{#snippet flagsBar(deps?: Snippet)}
  {#if flagsDraft === null}
    <div class="row wrap plan-row">
      <h2 class="caption">Configuration</h2>
      <button class="plain row edit-flags" title="Edit build flags" onclick={() => flagsDraft = flags}>
        {#if flags}
          <span class="mono truncate">{flags}</span>
          <ArrowRight size={13}/>
        {/if}
        {#if plan}
          <span class="mono truncate resolved">{plan.configuration?.mnemonic ?? "No configuration"}</span>
        {:else if !planError}
          <span role="status">Resolving configuration…</span>
        {:else}
          <span>Build flags</span>
        {/if}
        <SlidersHorizontal size={14}/>
      </button>
      {@render deps?.()}
    </div>
  {:else}
    <div class="row wrap plan-row">
      <h2 class="caption">Configuration</h2>
      {#if plan?.configuration}
        <span class="mono resolved">{plan.configuration.mnemonic}</span>
        <span class="row mono dense" title={plan.configuration.checksum}>
          {plan.configuration.checksum.slice(0, 10)}
          <CopyButton text={plan.configuration.checksum} label="Copy configuration hash" />
        </span>
      {/if}
      {#if flags}
        <button class="plain table-link push" onclick={() => { flagsDraft = null; onapply(""); }}>Reset flags</button>
      {/if}
    </div>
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
  <div>
    <h1>{target.label}</h1>
    <div class="row wrap target-head-meta">
      <span class="rule-class">{target.ruleClass}</span>
      {#if target.location}
        <button class="plain source-location" title={target.location.file}
          onclick={() => tab = "definition"}>
          {location(target.location.file, target.location.line)}
        </button>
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
</header>
<div class="tabs" role="tablist" aria-label="Target views">
  {#each tabs as { id, label }}
    <button role="tab" id="target-tab-{id}" aria-selected={tab === id}
      aria-controls="target-panel-{id}" tabindex={tab === id ? 0 : -1}
      onclick={() => tab = id} onkeydown={tabKeydown}>{label}</button>
  {/each}
</div>
<div id="target-panel-definition" role="tabpanel" aria-labelledby="target-tab-definition"
  hidden={tab !== "definition"}>
  {#each ["build", "test", "run"] as cmd}
    {@const history = runs?.get(cmd + " " + target.label)}
    {#if history}
      <div class="row wrap attributes-head">
        <h2 class="caption">Recent local {cmd} commands</h2>
        <RunHistory runs={history} onopen={onhistory} />
      </div>
    {/if}
  {/each}
  <h2 class="caption attributes-head">Attributes</h2>
  <dl class="properties mono card relations">
    {#each Object.entries(attributes) as [name, attr] (name)}
      {@const doc = attr.doc}
      {@const docId = `attribute-doc-${name}`}
      <dt>{name}{#if doc}
          <button
            type="button"
            class="button button-ghost attribute-help"
            aria-label={`Documentation for ${name}`}
            aria-expanded={expanded.has(docId)}
            aria-controls={docId}
            onclick={() => toggle(docId)}
          >
            <Question size={14} />
          </button>
        {/if}</dt>
      <dd>
        {#if attr.labels.length}
          {@render labels(attr.labels, `${name}-labels`, target.pkg)}
        {/if}
        {#if attr.files.length}
          {@render files(attr.files, `${name}-files`, target.pkg)}
        {:else if !attr.labels.length}
          <span class="dim">None</span>
        {/if}
        {#if doc}
          <div id={docId} class="attribute-doc dim" hidden={!expanded.has(docId)}>{doc}</div>
        {/if}
      </dd>
    {/each}
    <dt>outs</dt>
    <dd>
      {@render files(detail.outputs, "outs", target.pkg)}
    </dd>
  </dl>
</div>
<div id="target-panel-plan" role="tabpanel" aria-labelledby="target-tab-plan" hidden={tab !== "plan"}>
  {#if !plan || planError}{@render flagsBar()}{/if}
  {#if planError}
    <Notice tone="error" onaction={() => onapply(flags)}>{planError}</Notice>
  {:else if plan}
    {#each plan.warnings as warning}
      <Notice tone="warning" onaction={() => onapply(flags)}>{warning}</Notice>
    {/each}
    {#key initialFile}
      <BuildFlow {flagsBar} {plan} {loading} {detail} {initialFile} {onfind} {onsource}
        {onselect} {targets} />
    {/key}
  {/if}
</div>
