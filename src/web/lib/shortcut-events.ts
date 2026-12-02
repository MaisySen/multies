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

/** Wave K1: the persistent Cmd+J AI sidecar opens from anywhere over the current page. */
export const OPEN_AI_SIDECAR_EVENT = "multies:ai-sidecar";
export interface AiSidecarOpenDetail {
  about?: string;
  title?: string;
  prompt?: string;
  autoSubmit?: boolean;
  toggle?: boolean;
}
export function openAiSidecar(detail?: AiSidecarOpenDetail) {
  window.dispatchEvent(new CustomEvent(OPEN_AI_SIDECAR_EVENT, { detail }));
}

/** Wave M8: the in-app founder feedback & wish box opens from the account menu or Cmd+K palette. */
export const OPEN_FEEDBACK_EVENT = "multies:feedback";
export function openFeedbackDialog() {
  window.dispatchEvent(new CustomEvent(OPEN_FEEDBACK_EVENT));
}
