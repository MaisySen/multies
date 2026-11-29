/** Zero-dependency event dispatchers so the app shell does not import the full command registry on cold load. */
export const OPEN_SHORTCUTS_EVENT = "multies:shortcuts";
export function openShortcutsSheet() {
  window.dispatchEvent(new CustomEvent(OPEN_SHORTCUTS_EVENT));
}

/** R31: the command menu opens from anywhere (a single key, a button) through this event; `page` opens a nested picker. */
export const OPEN_PALETTE_EVENT = "multies:palette";
export function openPalette(page?: string) {
  window.dispatchEvent(new CustomEvent(OPEN_PALETTE_EVENT, { detail: { page } }));
}
