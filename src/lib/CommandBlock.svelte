<script lang="ts">
  import CopyButton from "./CopyButton.svelte";

  let {
    text,
    label,
    disabled = false,
    emptyText = "",
  }: {
    text: string;
    label: string;
    disabled?: boolean;
    emptyText?: string;
  } = $props();
</script>

<div class="copy-block copy-block--command">
  <pre class="code-box code-box--copyable code-box--command"><code>{text || emptyText}</code></pre>
  <CopyButton {text} {label} {disabled} />
</div>
