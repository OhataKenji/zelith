import { flushSync, mount, unmount } from "svelte";
import { mockIPC } from "@tauri-apps/api/mocks";
import ModulesView from "../../src/lib/ModulesView.svelte";
import { createModules, emptyModulesState } from "../../src/lib/modules.ts";
import { invoke } from "../../src/lib/tracing.ts";

export { flushSync, mockIPC };

export function mountModulesView(workspace) {
  let view = $state.raw(emptyModulesState());
  const controller = createModules(
    workspace,
    { invoke },
    () => true,
    () => {
      view = controller.state;
    },
  );
  const component = mount(ModulesView, {
    target: document.body,
    props: {
      get view() {
        return view;
      },
      missingKey: null,
      bazelAvailable: true,
      onload: () => controller.load(() => view.selected?.key ?? null),
      onselect: controller.select,
      onread: controller.readDetail,
      onextension: controller.showExtension,
    },
  });
  flushSync();
  return async () => {
    await unmount(component);
    controller.dispose();
  };
}
