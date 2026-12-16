<script lang="ts">
  import { Cube, FileCode, Flask } from "phosphor-svelte";
  import { layoutImpact, route, type Hit } from "./impact";
  import { splitLabel } from "./model";

  let { hits, focus, onfocus }: {
    hits: Map<string, Hit>;
    focus: string;
    onfocus: (label: string) => void;
  } = $props();

  const layout = $derived(layoutImpact(hits, focus));
  const path = $derived(new Set(route(hits, focus)));
  const pitch = 70;
  const gap = 36;
  let width = $state(0);
  const step = $derived(Math.max(165, Math.min(260, (width - 4) / layout.columns)));
  const height = $derived(layout.rows * pitch + 16);
  const x = (column: number) => column * step + gap / 2;
  const y = (row: number) => row * pitch + pitch / 2 + 8;
</script>

<div class="map scroll" bind:clientWidth={width}>
  <div class="canvas" style:width="{layout.columns * step}px" style:height="{height}px">
    <svg aria-hidden="true" width="100%" height="100%">
      {#each layout.nodes as [label, node] (label)}
        {@const hit = hits.get(label)}
        {@const parent = hit && layout.nodes.get(hit.parent)}
        {#if parent}
          {@const left = x(node.column) - gap}
          <path
            class:lit={path.has(label)}
            d="M {left} {y(parent.row)} C {left + 20} {y(parent.row)}, {left + 16} {y(node.row)}, {left + gap} {y(node.row)}"
          />
          <circle cx={left + gap - 1} cy={y(node.row)} r="2.5" class:lit={path.has(label)} />
        {/if}
      {/each}
    </svg>
    {#each layout.nodes as [label, node] (label)}
      {@const hit = hits.get(label)}
      {@const parts = hit ? splitLabel(label) : null}
      {@const Icon = !hit ? FileCode : hit.test ? Flask : Cube}
      <button
        type="button"
        class="node plain row tight"
        class:source={!hit}
        class:test={hit?.test}
        class:lit={path.has(label)}
        class:focused={label === focus}
        style:left="{x(node.column)}px"
        style:top="{y(node.row) - 24}px"
        style:min-width="{step - gap}px"
        style:max-width="{node.leaf && node.column < layout.columns - 1 ? 256 : step - gap}px"
        aria-label={hit ? 'Trace ' + label : 'Isolate ' + label}
        aria-pressed={hit ? label === focus : undefined}
        title={hit ? label : 'Show only ' + label}
        onclick={() => onfocus(label)}
      >
        <Icon size={15} />
        <span class="stack grow mono">
          <small class="truncate">{parts ? "//" + parts.pkg : label.slice(0, label.lastIndexOf("/") + 1) || "./"}</small>
          <strong class="truncate">{parts ? parts.name : label.split("/").at(-1)}</strong>
        </span>
      </button>
    {/each}
  </div>
</div>
{#if layout.shown < hits.size}
  <div class="caption dim map-note">Showing {layout.shown} of {hits.size} targets. Select a target below to trace its path.</div>
{/if}

<style>
  .map {
    max-height: 420px;
    background: radial-gradient(var(--hairline) 0.8px, transparent 1px) center / 16px 16px var(--surface-code);
  }
  .canvas {
    position: relative;
    margin: auto;
  }
  .node {
    position: absolute;
    width: max-content;
    padding: 6px 9px;
    height: 48px;
    border: var(--control-border);
    background: var(--sidebar);
    border-radius: var(--radius-md);
    color: var(--muted-foreground);
    font-size: 11.5px;
  }
  .node small {
    font-size: 10px;
  }
  .node strong {
    color: var(--foreground);
    font-weight: 500;
  }
  .node.lit {
    border-color: color-mix(in srgb, var(--primary) 56%, var(--background));
    background: var(--accent);
    color: var(--primary);
  }
  .node.source {
    color: var(--info);
    background: color-mix(in srgb, var(--info) 10%, var(--surface-code));
    border-color: color-mix(in srgb, var(--info) 45%, var(--background));
  }
  .node.test {
    color: var(--primary);
  }
  .node.focused, .node:hover {
    border-color: var(--primary);
    box-shadow: 0 0 0 3px var(--info-muted);
  }
  path {
    fill: none;
    stroke: var(--input);
    stroke-width: 1.5;
  }
  path.lit {
    stroke: var(--primary);
    stroke-width: 2;
  }
  circle {
    fill: var(--input);
  }
  circle.lit {
    fill: var(--primary);
  }
  .map-note {
    padding: 4px 14px;
  }
</style>
