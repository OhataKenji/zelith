import { flushSync, mount, unmount } from "svelte";
import { mockIPC } from "@tauri-apps/api/mocks";
import QueryView from "../../src/lib/QueryView.svelte";

export { flushSync, mockIPC };

export function mountQueryView() {
  const props = $state({
    kind: "query",
    onkindchange(kind) {
      props.kind = kind;
    },
    targetIndex: null,
    workspace: "/workspace",
    bazelAvailable: true,
  });
  const component = mount(QueryView, { target: document.body, props });
  flushSync();
  return () => unmount(component);
}
