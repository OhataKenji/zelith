<script lang="ts">
  import { targetDoc, type DocNode } from "./target-doc";

  let { text }: { text: string } = $props();
</script>

{#snippet documentation(nodes: DocNode[])}
  {#each nodes as node}
    {#if typeof node === "string"}
      {node}
    {:else if node.tag === "br"}
      <br />
    {:else if node.tag === "aside"}
      <aside data-kind={node.title}>
        <strong>{node.title}</strong>{@render documentation(node.children)}
      </aside>
    {:else}
      <svelte:element this={node.tag}>{@render documentation(node.children)}</svelte:element>
    {/if}
  {/each}
{/snippet}

{@render documentation(targetDoc(text))}
