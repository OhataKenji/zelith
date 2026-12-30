import { flushSync, mount, unmount } from "svelte";
import { mockIPC } from "@tauri-apps/api/mocks";
import AppView from "../../src/AppView.svelte";
import { createSession, emptyView } from "../../src/lib/session.ts";

export function mountAppView(invoke, now) {
  mockIPC(invoke);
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
  void session.init();
  flushSync();
  return async () => {
    await unmount(app);
    session.dispose();
  };
}
