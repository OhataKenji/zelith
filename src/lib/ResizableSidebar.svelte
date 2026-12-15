<script lang="ts">
  import type { Snippet } from "svelte";
  import { innerWidth } from "svelte/reactivity/window";

  let {
    hidden,
    preferred = $bindable(),
    children,
  }: { hidden: boolean; preferred: number; children: Snippet } = $props();

  const min = 180;
  const max = $derived(Math.min(480, Math.floor((innerWidth.current ?? 1200) * 0.4)));
  const width = $derived(Math.min(preferred, max));
  let offset = 0;

  function resize(value: number) {
    preferred = Math.max(min, Math.min(max, Math.round(value)));
  }

  function onKeydown(event: KeyboardEvent) {
    switch (event.key) {
      case "ArrowLeft":
        resize(width - 10);
        break;
      case "ArrowRight":
        resize(width + 10);
        break;
      case "Home":
        resize(min);
        break;
      case "End":
        resize(max);
        break;
      default:
        return;
    }
    event.preventDefault();
  }
</script>

<aside id="workspace-sidebar" class="stack sidebar" {hidden} style:--sidebar-width="{width}px">
  {@render children()}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (A focusable separator is a keyboard-operated window splitter.) -->
  <div
    role="separator"
    aria-label="Sidebar width"
    aria-orientation="vertical"
    aria-controls="workspace-sidebar"
    aria-valuemin={min}
    aria-valuemax={max}
    aria-valuenow={width}
    tabindex="0"
    class="sidebar-resizer"
    onkeydown={onKeydown}
    onpointerdown={(event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      offset = event.clientX - width;
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onpointermove={(event) => {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) resize(event.clientX - offset);
    }}
  ></div>
</aside>

<style>
  .sidebar-resizer {
    position: absolute;
    inset: 0 -4px 0 auto;
    width: 8px;
    cursor: col-resize;
    touch-action: none;
    user-select: none;
    z-index: 1;
  }

  .sidebar-resizer:is(:hover, :active, :focus-visible) {
    background: linear-gradient(to right, transparent 3px, var(--primary) 3px 5px, transparent 5px);
  }

  @media (max-width: 760px) {
    .sidebar-resizer {
      display: none;
    }
  }
</style>
