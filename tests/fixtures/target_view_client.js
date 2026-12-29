import { flushSync, mount, unmount } from "svelte";
import TargetView from "../../src/lib/TargetView.svelte";

export { flushSync };

/** @param {import("svelte").ComponentProps<typeof TargetView>} props */
export function mountTargetView(props) {
  const component = mount(TargetView, { target: document.body, props });
  flushSync();
  return () => unmount(component);
}
