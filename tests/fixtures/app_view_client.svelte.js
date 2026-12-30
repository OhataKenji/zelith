import { flushSync, mount, unmount } from "svelte";
import AppView from "../../src/AppView.svelte";
import { createSession, emptyView } from "../../src/lib/session.ts";

export function mountAppView(invoke, now, destination) {
  Date.now = () => now;
  let view = $state.raw(emptyView("history"));
  const session = createSession(
    { invoke, listen: async () => () => {} },
    (next) => {
      view = next;
    },
    "history",
  );
  const app = mount(AppView, {
    target: document.body,
    props: {
      get view() {
        return view;
      },
      session,
    },
  });
  if (destination) session.openCliDestination(destination);
  void session.init();
  flushSync();
  return async () => {
    await unmount(app);
    session.dispose();
  };
}
