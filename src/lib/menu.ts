import { Menu, Submenu, type MenuItemOptions } from "@tauri-apps/api/menu";
import { pages, type Page } from "./pages.ts";

export type MenuAction = Page | "quick-open" | "commands";

export function navigationItems(activate: (destination: MenuAction) => void): MenuItemOptions[] {
  return [
    ...pages.map(({ id, label }, index) => ({
      text: label,
      accelerator: `CmdOrCtrl+${index + 1}`,
      action: () => activate(id),
    })),
    {
      text: "Find target or invocation…",
      accelerator: "CmdOrCtrl+P",
      action: () => activate("quick-open"),
    },
    {
      text: "Command Palette…",
      accelerator: "CmdOrCtrl+Shift+P",
      action: () => activate("commands"),
    },
  ];
}

export async function installMenu(activate: (destination: MenuAction) => void): Promise<void> {
  const menu = await Menu.default();
  const items = navigationItems(activate);
  // macOS already has View → Enter Full Screen. Keep the native editing commands too.
  const entries = await menu.items();
  let view: Submenu | undefined;
  for (const entry of entries) {
    if (entry instanceof Submenu && (await entry.text()) === "View") view = entry;
  }
  if (view) await view.append(items);
  else await menu.append(await Submenu.new({ text: "View", items }));
  await menu.setAsAppMenu();
}
