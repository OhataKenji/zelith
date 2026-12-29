import { mockIPC } from "@tauri-apps/api/mocks";
import { flushSync, mount, unmount } from "svelte";
import ComparisonPanel from "../../src/lib/invocation/ComparisonPanel.svelte";

export { flushSync, mockIPC };

/** @param {import("svelte").ComponentProps<typeof ComparisonPanel>} props */
export function mountComparison(props) {
  const component = mount(ComparisonPanel, { target: document.body, props });
  flushSync();
  return () => unmount(component);
}
