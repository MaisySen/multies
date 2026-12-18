import { useEffect, useRef } from "react";
import { AppState, Platform } from "react-native";

/** Android resolves openBrowserAsync on launch. iOS resolves it on dismissal. */
export function useWebEditor(refresh: () => unknown) {
  const pending = useRef(false);
  useEffect(() => {
    const sub = Platform.OS === "android" ? AppState.addEventListener("change", state => {
      if (state !== "active" || !pending.current) return;
      pending.current = false;
      void refresh();
    }) : undefined;
    return () => { sub?.remove(); };
  }, [refresh]);
  useEffect(() => () => { pending.current = false; }, []);

  return async (open: () => Promise<unknown>) => {
    pending.current = true;
    try {
      const opened = await open();
      if (opened === false) pending.current = false;
      if (pending.current && Platform.OS !== "android") {
        pending.current = false;
        void refresh();
      }
    } catch (error) {
      pending.current = false;
      throw error;
    }
  };
}
