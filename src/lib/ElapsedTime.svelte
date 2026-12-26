<script module lang="ts">
  import { readable } from "svelte/store";

  const now = readable(Date.now(), (set) => {
    set(Date.now());
    const timer = setInterval(() => set(Date.now()), 1000);
    return () => clearInterval(timer);
  });
</script>

<script lang="ts">
  import { Timer } from "phosphor-svelte";
  import { fmtMs } from "./analytics";

  let { startedAt }: { startedAt: number } = $props();
</script>

<span class="row dense"><Timer size={14} />{fmtMs(Math.max(0, $now - startedAt))} elapsed</span>
