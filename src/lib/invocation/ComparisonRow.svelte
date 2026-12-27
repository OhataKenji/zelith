<script lang="ts">
  import type { ComparisonRow } from "../invocation-diff";

  let { row }: { row: ComparisonRow } = $props();
</script>

<tr class={{ "compare-changed": row.status === "changed" }}>
  <th scope="row">{row.label}</th>
  <td
    ><code
      >{#each row.leftParts as part}{#if part.changed}<del class="negative">{part.text}</del
        >{:else}{part.text}{/if}{/each}</code
    ></td>
  <td
    ><code
      >{#each row.rightParts as part}{#if part.changed}<ins class="positive">{part.text}</ins
        >{:else}{part.text}{/if}{/each}</code
    ></td>
</tr>
