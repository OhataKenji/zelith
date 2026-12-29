import { flushSync, mount, unmount } from "svelte";
import { mockIPC } from "@tauri-apps/api/mocks";
import WorkspacePrompt from "../../src/lib/WorkspacePrompt.svelte";

export { flushSync, mockIPC };

export function mountPrompt(props) {
  const component = mount(WorkspacePrompt, { target: document.body, props });
  flushSync();
  return () => unmount(component);
}
