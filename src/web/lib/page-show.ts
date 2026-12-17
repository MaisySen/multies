/**
 * A page restored from the back-forward cache (the person pressed Back after a button sent them to sign in) comes
 * back exactly as it was left, spinner included. This resets such state when that happens.
 */
import { useEffect, useRef } from "react";

export function useResetOnRestore(reset: () => void) {
  const ref = useRef(reset);
  ref.current = reset;
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) ref.current(); };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);
}
