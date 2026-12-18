/**
 * Login fix (part 5): notices the person coming back from a web page opened inside the app, or to the app from anywhere.
 *
 * - iOS: expo-web-browser's openBrowserAsync resolves when the sheet closes (Expo SDK 58 docs), so the awaited open is
 *   the return.
 * - Android: it resolves as soon as the custom tab opens, so the return is the app becoming active again.
 * - Both: the app coming back from the background. Never "inactive" to "active", which a Face ID prompt, a system sheet
 *   or the app switcher causes.
 *
 * The callback says why ("browser" after a page this hook opened, else "foreground"). It never opens anything itself.
 */
import { useCallback, useEffect, useRef } from "react";
import { AppState, Platform, type AppStateStatus } from "react-native";

export type ReturnReason = "browser" | "foreground";

export function useWebReturn(onReturn: (why: ReturnReason) => void, enabled = true) {
  const cb = useRef(onReturn);
  useEffect(() => { cb.current = onReturn; });
  const awaiting = useRef(false);
  // iOS: the sheet is still open (its promise hasn't resolved). Coming back from another app meanwhile (to fetch a code
  // or a password) is not a return from the page; the sheet closing is, and it reports itself.
  const sheetOpen = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    let last: AppStateStatus | null = null;
    const sub = AppState.addEventListener("change", (next) => {
      const prev = last;
      last = next;
      if (next !== "active" || prev !== "background") return;
      if (Platform.OS === "ios" && sheetOpen.current) return;
      const why: ReturnReason = awaiting.current ? "browser" : "foreground";
      awaiting.current = false;
      cb.current(why);
    });
    return () => sub?.remove();
  }, [enabled]);

  /** Opens a page with `open` (openWeb or openWebPage) and reports the return. Resolves with what `open` resolved. */
  return useCallback(async (open: () => Promise<boolean>): Promise<boolean> => {
    awaiting.current = true;
    sheetOpen.current = true;
    let ok = false;
    try {
      ok = await open();
    } finally {
      sheetOpen.current = false;
      if (!ok) awaiting.current = false;
    }
    if (ok && Platform.OS === "ios") {
      awaiting.current = false;
      cb.current("browser");
    }
    return ok;
  }, []);
}
