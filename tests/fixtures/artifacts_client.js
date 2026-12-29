import { flushSync, mount, unmount } from "svelte";
import ArtifactsPanel from "../../src/lib/invocation/ArtifactsPanel.svelte";

export { flushSync };

/** @param {import("svelte").ComponentProps<typeof ArtifactsPanel>} props */
export function mountArtifacts(props) {
  const component = mount(ArtifactsPanel, { target: document.body, props });
  flushSync();
  return () => unmount(component);
}
