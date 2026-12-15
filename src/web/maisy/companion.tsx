import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { inQuietHours, isPaused } from "@/shared/notification-centre";
import { useNotificationSettings } from "@/web/components/notification-centre-r97";
import { useCallSession } from "@/web/lib/call-session-meet";
import { openAiSidecar } from "@/web/lib/shortcut-events";
import { mountMaisy, type AssistantState, type MaisyControl } from "./maisy.js";
import type { MaisyPrefs } from "./preferences";
import { listenForSuccess, newNotice, type Counts } from "./signals";

export type CompanionProps = Counts & { prefs: MaisyPrefs };

// Decorative only. The drawer already owns focus, actions and live announcements.
export function MaisyAvatar({ state }: { state: AssistantState }) {
  const ref = useRef<HTMLDivElement>(null);
  const avatar = useRef<MaisyControl | null>(null);
  useEffect(() => {
    const instance = mountMaisy(ref.current!, { decorative: true });
    avatar.current = instance;
    return () => { instance.destroy(); avatar.current = null; };
  }, []);
  useEffect(() => avatar.current?.setState(state), [state]);
  return <div aria-hidden="true" ref={ref} data-testid="maisy-avatar" data-state={state} className="relative h-10 w-10 shrink-0" />;
}

export function MaisyLauncher({ prefs, approvals, unread, panelOpen }: CompanionProps & { panelOpen: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const controller = useRef<MaisyControl | null>(null);
  const call = useCallSession();
  const settings = useNotificationSettings();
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
  const quiet = prefs.quiet || inCall || panelOpen || !!(delivery && (isPaused(now, delivery) || inQuietHours(now, delivery)));
  const allowed = !quiet && settings.isSuccess;
  const categories = settings.data?.settings;
  const approvalsOn = categories?.approval?.inApp !== false;
  const tasksOn = categories?.status?.inApp !== false;
  const previous = useRef<Counts>({});

  useLayoutEffect(() => {
    const instance = mountMaisy(ref.current!, { onOpen: () => openAiSidecar(), label: "Open Workspace AI with Maisy" });
    controller.current = instance;
    return () => { instance.destroy(); controller.current = null; };
  }, []);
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
      className="pointer-events-none fixed right-3 z-20 h-[76px] w-[76px] sm:h-[92px] sm:w-[92px]"
      style={{ bottom: "calc(4.5rem + var(--tabbar-h, 0px) + env(safe-area-inset-bottom, 0px))" }} />
  );
}
