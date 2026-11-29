import { useEffect, useState } from "react";

/** True once the browser has painted the initial view (rAF -> timeout 0). */
export function useAfterFirstPaint(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const raf = typeof requestAnimationFrame === "function"
      ? requestAnimationFrame(() => { t = setTimeout(() => setReady(true), 0); })
      : (t = setTimeout(() => setReady(true), 0), undefined);
    return () => {
      if (raf !== undefined && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
      if (t !== undefined) clearTimeout(t);
    };
  }, []);
  return ready;
}
