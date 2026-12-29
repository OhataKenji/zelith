import { flushSync, mount, unmount } from "svelte";
import CommandPalette from "../../src/lib/CommandPalette.svelte";

export { flushSync };

export function mountPalette(onselect, onclose) {
  const props = $state({
    open: true,
    query: ">",
    targetIndex: null,
    invocations: [],
    workspace: "/workspace",
    paletteInvocations: async () => [],
    canRun: true,
    canRefresh: true,
    isMac: false,
    onselect,
    onclose() {
      if (props.open) {
        props.open = false;
        onclose();
      }
    },
  });
  const component = mount(CommandPalette, { target: document.body, props });
  flushSync();
  return () => unmount(component);
}
