import { flushSync, mount, unmount } from "svelte";
import WorkspaceView from "../../src/lib/WorkspaceView.svelte";

export function mountWorkspace(props) {
  const app = mount(WorkspaceView, { target: document.body, props });
  flushSync();
  return () => unmount(app);
}
