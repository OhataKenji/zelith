import { flushSync, mount, unmount } from "svelte";
import InvocationView from "../../src/lib/InvocationView.svelte";
import { emptyView } from "../../src/lib/session.ts";

export function mountInvocation(view, onrerun) {
  const component = mount(InvocationView, {
    target: document.body,
    props: {
      view: { ...emptyView("history"), ...view },
      reload: () => {},
      ontab: () => {},
      onstop: () => {},
      onrerun,
    },
  });
  flushSync();
  return () => unmount(component);
}
