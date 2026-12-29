import { flushSync, mount, unmount } from "svelte";
import { mockIPC } from "@tauri-apps/api/mocks";
import TargetsPanel from "../../src/lib/invocation/TargetsPanel.svelte";

export { flushSync, mockIPC };

export function mountTargetsPanel(options) {
  const props = $state({
    ...options,
    testLog: null,
    ontestlog(test) {
      props.testLog = test;
    },
  });
  const component = mount(TargetsPanel, { target: document.body, props });
  flushSync();
  return () => unmount(component);
}
