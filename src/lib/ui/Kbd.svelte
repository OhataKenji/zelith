<script lang="ts">
  import { cn, type WithElementRef } from "./utils";
  import type { HTMLAttributes } from "svelte/elements";

  let {
    ref = $bindable(null),
    class: className,
    children,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLElement>> = $props();
</script>

<kbd
  bind:this={ref}
  data-slot="kbd"
  class={cn(
    "rounded-[4px] bg-white/5 px-1.5 py-0.5 pointer-events-none inline-flex items-center justify-center select-none",
    className
  )}
  {...restProps}
>
  {@render children?.()}
</kbd>
