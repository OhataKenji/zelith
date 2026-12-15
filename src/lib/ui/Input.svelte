<script lang="ts">
  import { cn, type WithElementRef } from "./utils";
  import type { HTMLInputAttributes } from "svelte/elements";

  let {
    ref = $bindable(null),
    value = $bindable(),
    class: className,
    ...restProps
  }: WithElementRef<HTMLInputAttributes, HTMLInputElement> = $props();
</script>

<input
  bind:this={ref}
  data-slot="input"
  class={cn("input", className)}
  bind:value
  {...restProps}
/>
