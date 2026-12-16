import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { inQuietHours, isPaused, type Delivery } from "@/shared/notification-centre";
import { api } from "@/web/lib/api";
import { useCallSession } from "@/web/lib/call-session-meet";
import { openAiSidecar } from "@/web/lib/shortcut-events";
import { mountMaisy, type AssistantState, type MaisyControl } from "./maisy.js";
import type { MaisyPrefs } from "./preferences";
import { listenForSuccess, newNotice, type Counts } from "./signals";

export type CompanionProps = Counts & { prefs: MaisyPrefs };

type NotificationSettingsAnswer = {
  settings: Record<string, { inApp: boolean; push: boolean; mail?: boolean }>;
  delivery?: Delivery;
};

function useQuietMode(manual: boolean) {
  const call = useCallSession();
  const settings = useQuery({
    queryKey: ["notifications", "settings-r97"] as const,
    queryFn: () => api.get<NotificationSettingsAnswer>("/notifications/settings"),
    staleTime: 30_000,
  });
  const delivery = settings.data?.delivery;
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!delivery) return;
    const refresh = () => setNow(new Date());
    refresh();
    const timer = window.setInterval(refresh, 30_000);
    document.addEventListener("visibilitychange", refresh);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [delivery]);

  const inCall = !!call && call.state !== "failed";
  const quiet = manual || inCall || !!(delivery && (isPaused(now, delivery) || inQuietHours(now, delivery)));
  return { settings, inCall, quiet };
}

// Decorative only. The drawer already owns focus, actions and live announcements.
export function MaisyAvatar({ state, manual }: { state: AssistantState; manual: boolean }) {
  const { quiet } = useQuietMode(manual);
  const ref = useRef<HTMLDivElement>(null);
  const avatar = useRef<MaisyControl | null>(null);
  useEffect(() => {
    const instance = mountMaisy(ref.current!, { decorative: true });
    avatar.current = instance;
    return () => { instance.destroy(); avatar.current = null; };
  }, []);
  useEffect(() => {
    avatar.current?.setQuiet(quiet);
    avatar.current?.setState(quiet ? "idle" : state);
  }, [quiet, state]);
  return <div aria-hidden="true" ref={ref} data-testid="maisy-avatar" data-state={quiet ? "quiet" : state} className="relative h-10 w-10 shrink-0" />;
}

export function MaisyLauncher({ prefs, approvals, unread, panelOpen }: CompanionProps & { panelOpen: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const controller = useRef<MaisyControl | null>(null);
  const returnFocus = useRef(false);
  const { settings, inCall, quiet } = useQuietMode(prefs.quiet || panelOpen);
  const allowed = !quiet && settings.isSuccess;
  const categories = settings.data?.settings;
  const approvalsOn = categories?.approval?.inApp !== false;
  const tasksOn = categories?.status?.inApp !== false;
  const previous = useRef<Counts>({});

  useLayoutEffect(() => {
    const instance = mountMaisy(ref.current!, {
      onOpen: () => { returnFocus.current = true; openAiSidecar(); },
      label: "Open Workspace AI with Maisy",
    });
    controller.current = instance;
    return () => { instance.destroy(); controller.current = null; };
  }, []);
  // Hiding the launcher when the drawer opens can move focus to the document
  // before the lazy drawer has mounted and recorded its opener.
  useLayoutEffect(() => {
    if (panelOpen || !returnFocus.current) return;
    returnFocus.current = false;
    if (!inCall && document.activeElement === document.body) {
      ref.current?.querySelector("button")?.focus({ preventScroll: true });
    }
  }, [panelOpen, inCall]);
  useLayoutEffect(() => {
    controller.current?.setQuiet(quiet);
    controller.current?.setSound(allowed && prefs.sound);
  }, [quiet, allowed, prefs.sound]);
  useLayoutEffect(() => {
    if (!allowed) return;
    return listenForSuccess((kind) => {
      if (kind === "task" ? tasksOn : approvalsOn) controller.current?.notify(kind);
    });
  }, [allowed, approvalsOn, tasksOn]);

  useEffect(() => {
    const next = { approvals, unread };
    const kind = newNotice(previous.current, next);
    previous.current = next;
    if (!allowed || !kind) return;
    if (kind === "approval") {
      if (approvalsOn) controller.current?.notify(kind, "Approval waiting");
    } else {
      // The existing inbox count already reflects in-app category preferences.
      controller.current?.notify(kind);
    }
  }, [allowed, approvals, approvalsOn, unread]);

  return (
    <div ref={ref} hidden={panelOpen || inCall} data-testid="maisy-launcher"
      className="pointer-events-none fixed right-3 z-10 h-14 w-14 sm:h-[68px] sm:w-[68px]"
      style={{ bottom: "calc(0.75rem + var(--tabbar-h, 0px) + env(safe-area-inset-bottom, 0px))" }} />
  );
}
