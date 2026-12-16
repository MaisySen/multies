/**
 * Wave K1: Lazy host for the ambient Cmd+J AI sidecar.
 * Zero cold-load bundle cost: the sidecar chunk is only fetched when triggered.
 */
import { Suspense, useEffect, useRef, useState } from "react";
import { OPEN_AI_SIDECAR_EVENT, type AiSidecarOpenDetail } from "@/web/lib/shortcut-events";
import { lazyPage } from "@/web/components/lazy-page";
import type { CompanionProps } from "@/web/maisy/companion";

const MaisyLauncher = lazyPage(() => import("@/web/maisy/companion"), "MaisyLauncher", { quiet: true });
const AiSidecar = lazyPage(() => import("./ai-sidecar"), "AiSidecar", { quiet: true });

export function AiSidecarHost({ enabled, companion }: { enabled: boolean; companion?: CompanionProps }) {
  const [open, setOpen] = useState(false);
  const [wanted, setWanted] = useState(false);
  const [launch, setLaunch] = useState<{ seq: number; detail?: AiSidecarOpenDetail } | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "." && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        setWanted(true);
        setOpen((v) => !v);
      }
    };
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<AiSidecarOpenDetail | undefined>).detail;
      setWanted(true);
      seq.current += 1;
      setLaunch({ seq: seq.current, detail });
      if (detail?.toggle) setOpen((v) => !v);
      else setOpen(true);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener(OPEN_AI_SIDECAR_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener(OPEN_AI_SIDECAR_EVENT, onOpen);
    };
  }, [enabled]);

  if (!enabled) return null;
  return (
    <>
      {companion && <Suspense fallback={null}><MaisyLauncher {...companion} panelOpen={open} /></Suspense>}
      {wanted && <Suspense fallback={null}>
        <AiSidecar open={open} onOpenChange={setOpen} launch={launch} maisy={companion?.prefs} />
      </Suspense>}
    </>
  );
}
