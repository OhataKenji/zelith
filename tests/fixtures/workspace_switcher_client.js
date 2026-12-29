import { flushSync, mount, unmount } from "svelte";
import { mockIPC } from "@tauri-apps/api/mocks";
import WorkspaceSwitcher from "../../src/lib/WorkspaceSwitcher.svelte";

export { flushSync, mockIPC };

export function mountSwitcher(props) {
  const component = mount(WorkspaceSwitcher, { target: document.body, props });
  flushSync();
  return () => unmount(component);
}
