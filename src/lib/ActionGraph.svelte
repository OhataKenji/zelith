<script lang="ts">
  import { Cube, FileCode, GearSix, Stack, TerminalWindow, Plus, Minus } from "phosphor-svelte";
  import {
    fileKind,
    fileName,
    fitName,
    graphViewport,
    highlightedBranch,
    type Focus,
    type Item,
    positionGraph,
    type Diagram,
    type Graph,
    type GraphAnchor,
  } from "./build-flow";

  let {
    graph, diagram, launcher, selected, inspecting, focus, busy,
    canExpand, oninspect, ontogglebranch, owner,
  }: {
    graph: Graph;
    diagram: Diagram;
    launcher: string | null;
    owner: string;
    selected: Item | null;
    inspecting: boolean;
    focus: Focus | null;
    busy: boolean;
    canExpand: (item: Item) => boolean;
    oninspect: (item: Item) => void;
    ontogglebranch: (item: Item) => void;
  } = $props();

  let drawing: HTMLDivElement;
  let width = $state(0);
  let height = $state(0);
  let click = $state.raw<(GraphAnchor & { focus: Focus | null; width: number }) | null>(null);
  const anchor = $derived(click?.focus === focus && click.width === width ? click : null);
  const layout = $derived(positionGraph(diagram.layers, width || 800, anchor));
  const size = $derived(layout.width);
  let hover = $state.raw<Item | null>(null);
  let focused = $state.raw<Item | null>(null);
  const activeItem = $derived(
    [hover, focused, selected].find((item) => item !== null && diagram.nodes.has(item)) ?? null,
  );
  const branch = $derived(highlightedBranch(diagram.layers, activeItem, graph.outputs));

  const viewport = $derived(graphViewport(layout, width, height, anchor));

  function toggleBranch(item: Item, x: number, y: number) {
    if (busy) return;
    click = {
      item, focus, width,
      x: x - drawing.scrollLeft,
      y: y + viewport.inset - drawing.scrollTop,
    };
    ontogglebranch(item);
  }

  // A branch may grow twice, first from loaded actions and again after aquery.
  $effect(() => {
    if (!width || !height) return;
    drawing.scrollTo(viewport.left, viewport.top);
  });

  $effect(() => {
    if (!selected || !inspecting || !width) return;
    drawing.querySelector(".node.selected")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });

  function icon(path: string) {
    if (path === launcher) return TerminalWindow;
    if (graph.isSource(path)) return FileCode;
    return fileKind(path)?.endsWith("library") ? Stack : Cube;
  }

  function caption(path: string) {
    if (graph.outputs.has(path)) return "Default output";
    if (graph.runfiles.has(path)) return "Runfile";
    return graph.isSource(path) ? "Source" : "Action output";
  }
</script>

<div class="scroll drawing" bind:this={drawing} bind:clientWidth={width} bind:clientHeight={height}>
  <div class="canvas" class:tracing={branch.size > 0}
    style:margin-top={viewport.inset + "px"} style:width={size + "px"} style:height={layout.height + "px"}>
    <svg width={size} height={layout.height} aria-hidden="true">
      {#each layout.wires as wire}
        <g class:active={branch.has(wire.from.item) && branch.has(wire.to.item)}>
          <path d={wire.path} />
        </g>
      {/each}
      {#each layout.points as {node,x,y}}
        {#if node.parents.length}
          <path class:active={branch.has(node.item) && node.parents.some(parent => branch.has(parent.item))} d={`M${x-3.5} ${y-20} l3.5 3.5 l3.5 -3.5`} />
        {/if}
      {/each}
    </svg>
    {#each layout.points as {node,x,y,maxWidth} (node.item)}
      {@const item = node.item}
      {@const file = typeof item === "string"}
      {@const Icon = file ? icon(item) : GearSix}
      {@const compact = maxWidth < 144}
      {@const open = diagram.expanded.has(item)}
      {@const expandable = open || canExpand(item)}
      {@const showing = inspecting && selected === item}
      {@const hint = showing ? "Hide details" : "Show details"}
      {@const label = file ? fileName(item) + " · " + caption(item) :
        item.mnemonic + " · " + item.owner + " · " + fileName(item.output) + (item.inputsTruncated ? " · Partial inputs" : "")}
      <div class="point" role="group" class:onpath={branch.has(item)} class:over={hover === item}
        style:left={x + "px"} style:top={y + "px"} style:max-width={maxWidth + "px"}
        onpointermove={() => hover = item} onpointerleave={() => hover = null}
        onfocusin={() => { hover = null; focused = item; }} onfocusout={() => focused = null}>
        <button class="plain row node" class:compact class:expandable class:action={!file} class:artifact={file}
          class:product={file && graph.outputs.has(item)} class:source={file && graph.isSource(item)}
          class:matched={node.match} class:selected={selected === item} aria-disabled={busy}
          aria-expanded={showing}
          aria-label={label + " · " + hint}
          title={file ? item : item.owner + " · " + item.output}
          onclick={() => oninspect(item)}>
          {#if !compact}<Icon size={16} weight="duotone"/>{/if}
          <span class="mono truncate">{file ? fitName(item, maxWidth - (compact ? 14 : 43) - (expandable ? 22 : 0)) : item.mnemonic}</span>
        </button>
        <span class="instruction" aria-hidden="true">{hint}</span>
        {#if expandable}
          {@const branchHint = (open ? "Hide " : "Show ") + (file ? "producer" : "connections")}
          <button class="plain toggle" aria-label={label + " · " + branchHint}
            aria-expanded={open} aria-disabled={busy}
            onclick={() => toggleBranch(item, x, y)}>
            <span>{#if open}<Minus size={12}/>{:else}<Plus size={12}/>{/if}</span>
          </button>
          <span class="instruction" aria-hidden="true">{branchHint}</span>
        {/if}
        {#if file}
          {#if node.rank === 0 && !graph.outputs.has(item)}
            <div class="hint">{caption(item)}</div>
          {/if}
        {:else if item.inputsTruncated && diagram.layers[node.rank].length === 1 && x + 190 < size}
          <span class="owner partial" title="Bazel reported more inputs than could be loaded">Partial inputs</span>
        {:else if item.owner && item.owner !== owner && diagram.layers[node.rank].length === 1 && x + 265 < size}
          <span class="owner truncate mono" title={item.owner}>{item.owner}</span>
        {/if}
      </div>
    {/each}
  </div>
</div>

<style>
  .product { color: var(--primary); }
  .owner { position: absolute; top: 50%; transform: translateY(-50%); left: calc(100% + 8px); max-width: 155px; font-size: 10.5px; color: var(--muted-foreground); }

  .owner.partial { white-space: nowrap; width: max-content; font-size: 11px; color: var(--warning); }
  @container (max-width: 510px) { .owner:not(.partial) { display:none; } }

  .drawing {
    background-color: var(--surface-panel);
    background-image: radial-gradient(color-mix(in srgb, var(--hairline) 55%, transparent) .7px, transparent .8px);
    background-size: 16px 16px;
    border-block: var(--divider);
    overflow: auto;
    container-type: inline-size;
    width: 100%;
    height: var(--graph-height);
    overflow-anchor: none;
  }
  .canvas { position: relative; }
  @media (prefers-reduced-motion: no-preference) {
    .point { animation: reveal .22s ease-out; }
    @keyframes reveal { from { opacity: 0; translate: 0 5px; } }
  }
  .canvas > svg { display: block; }
  path {
    stroke: #727882;
    fill: none;
    stroke-width: 1.25;
    stroke-linecap: round;
  }
  .tracing path { stroke: #484f59; stroke-width: 1; }
  .tracing .active path, .tracing path.active { stroke: var(--primary); stroke-width: 1.8; }
  .point { position: absolute; transform: translate(-50%, -50%); width: max-content; }
  .point .node {
    height: 32px;
    max-width: 100%;
    font-size: 12px;
    border-radius: 5px;
    gap: 7px;
    padding: 0 9px;
    background: var(--surface-panel);
    border: 1px solid transparent;
  }
  .node.compact { padding: 0 4px; gap: 3px; }
  .node.expandable { padding-right: 31px; }
  .node.compact.expandable { padding-right: 26px; }
  .point button :global(svg) { flex-shrink: 0; }
  .point button[aria-disabled=true] { cursor: progress; }
  .artifact :global(svg) { color: var(--warning); }
  .source :global(svg) { color: var(--info); }
  .artifact.product, .artifact.product :global(svg), .artifact.matched { color: var(--primary); font-weight: 600; }
  .point .action { border: 1px solid #444952; background: #24272d; font-weight: 500; }
  .action :global(svg) { color: var(--info); }
  .toggle {
    position: absolute;
    inset: 2px 1px 2px auto;
    width: 29px;
    display: grid;
    place-items: center;
    border-radius: 4px;
  }
  .compact ~ .toggle { width: 24px; }
  .toggle span {
    display: grid;
    place-items: center;
    width: 16px;
    height: 16px;
    flex-shrink: 0;
    border-radius: 4px;
    color: var(--primary);
    background: var(--accent);
  }
  .toggle :global(svg) { color: inherit; }
  .toggle[aria-expanded="true"] span, .toggle:hover span { color: var(--surface-panel); background: var(--primary); }
  .instruction {
    display: none;
    position: absolute;
    bottom: 100%;
    left: 50%;
    transform: translateX(-50%);
    color: var(--primary);
    white-space: nowrap;
    font-size: 11px;
    pointer-events: none;
    background: var(--surface-panel);
    padding: 0 5px;
  }
  .over button:hover + .instruction, .point:not(.over) button:focus-visible + .instruction { display: block; }
  .over, .point:has(button:focus-visible) { z-index: 1; }
  .onpath .action { border-color: color-mix(in srgb, var(--primary) 48%, #444952); }
  .onpath .artifact:not(.product) { color: var(--primary); }
  .point button { scroll-margin: 8px; }
  .point button:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
  .over .node:hover, .point .node.selected { background: var(--accent); border-color: var(--primary); }
  .point .action.selected { color: var(--primary); }
  .hint {
    text-align: center;
    color: var(--muted-foreground);
    font-size: 11px;
    position: absolute;
    left: 50%;
    width: max-content;
    transform: translateX(-50%);
  }
</style>
