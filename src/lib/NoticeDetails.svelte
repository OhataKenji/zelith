<script lang="ts">
  let {
    text,
    summary = "Show details",
    preClass,
  }: {
    text: string;
    summary?: string;
    preClass?: string;
  } = $props();
</script>

<details>
  <summary>{summary}</summary>
  <pre class={preClass}>{text}</pre>
</details>
