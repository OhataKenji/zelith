<script lang="ts">
  import Notice from "./Notice.svelte";
  import { onMount } from "svelte";
  import { Terminal } from "@xterm/xterm";
  import { FitAddon } from "@xterm/addon-fit";
  import { invoke } from "./tracing";
  import "@xterm/xterm/css/xterm.css";
  import type { InvocationRecord, ZelithOwnedInvocation } from "./types";
  import { createConsole, type ConsoleConnection } from "./console";
  import { TERMINAL_FONT, TERMINAL_THEME } from "./terminal_style";
  import InvocationHeader from "./InvocationHeader.svelte";
  import { invocationStatus } from "./invocation";

  let {
    record,
    zelithOwnedInvocation,
    onstop,
  }: {
    record: InvocationRecord;
    zelithOwnedInvocation: ZelithOwnedInvocation;
    onstop: (id: string) => void;
  } = $props();
  let host: HTMLDivElement;
  let terminal = $state.raw<Terminal>();
  let connection = $state.raw<ConsoleConnection>();
  let error = $state<string | null>(null);
  const writable = $derived(zelithOwnedInvocation.stoppable && !zelithOwnedInvocation.stopping);
  const status = $derived(invocationStatus(record, zelithOwnedInvocation));

  $effect(() => {
    if (terminal) terminal.options.disableStdin = !writable;
    connection?.setWritable(writable);
  });

  onMount(() => {
    const term = new Terminal({
      ...TERMINAL_FONT,
      theme: TERMINAL_THEME,
      convertEol: false,
      cursorBlink: true,
      drawBoldTextInBrightColors: false,
      scrollback: 5000,
      disableStdin: !writable,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    terminal = term;
    const stream = createConsole(
      zelithOwnedInvocation.workspace,
      zelithOwnedInvocation.id,
      { invoke },
      (bytes) => new Promise<void>((resolve) => term.write(bytes, resolve)),
      (message) => {
        error = message;
      },
    );
    stream.setWritable(writable);
    connection = stream;
    const keys = term.onData((data) => {
      if (writable) stream.input(new TextEncoder().encode(data));
    });
    const binary = term.onBinary((data) => {
      if (writable) stream.input(Uint8Array.from(data, (ch) => ch.charCodeAt(0)));
    });
    const sizes = term.onResize(({ cols, rows }) => {
      void stream.resize(cols, rows);
    });
    function fitTerminal() {
      if (host.clientWidth && host.clientHeight) fit.fit();
    }
    function updateVisibility() {
      if (document.hidden) return;
      fitTerminal();
      term.refresh(0, term.rows - 1);
      void stream.poll();
    }
    document.addEventListener("visibilitychange", updateVisibility);
    const observer = new ResizeObserver(fitTerminal);
    observer.observe(host);
    fitTerminal();
    void stream.resize(term.cols, term.rows);
    void stream.poll();
    const timer = setInterval(() => {
      void stream.poll();
    }, 50);
    if (document.activeElement === document.body) term.focus();
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", updateVisibility);
      observer.disconnect();
      stream.dispose();
      keys.dispose();
      binary.dispose();
      sizes.dispose();
      term.dispose();
    };
  });
</script>

<section class="pane invocation-page console-page">
  <InvocationHeader {record} {status} {zelithOwnedInvocation} {onstop} />
  {#if error}<Notice tone="error">{error}</Notice>{/if}
  <div class="pane scroll invocation-panel">
    <div class="console-terminal" bind:this={host}></div>
  </div>
</section>

<style>
  .console-page {
    height: 100%;
  }

  .console-terminal {
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }
</style>
