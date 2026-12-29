<script lang="ts">
  import CopyButton from "../CopyButton.svelte";

  let { paths }: { paths: string[] } = $props();
  const pageSize = 100;
  let limit = $state(pageSize);
</script>

<ul>
  {#each paths.slice(0, limit) as path}
    <li class="row dense">
      {#if path}
        <code>{path}</code>
        <CopyButton text={path} label={`Copy path ${path}`} />
      {:else}
        <span class="dim">No file name recorded</span>
      {/if}
    </li>
  {/each}
</ul>
{#if limit < paths.length}
  <button type="button" class="button button-sm" onclick={() => (limit += pageSize)}>
    Show more files
  </button>
{/if}

<style>
  code {
    white-space: pre-wrap;
  }
</style>
