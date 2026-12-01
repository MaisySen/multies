/**
 * Round 23 (R23.3): the docked call window and the room extras (a hint when the browser blocks
 * screen share, camera or microphone, and the leave signal). Loaded with LiveKit, only when needed.
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import {
  isTrackReference, ParticipantTile, RoomAudioRenderer, useLocalParticipant, useParticipants, useRoomContext, useTracks,
} from "@livekit/components-react";
import "@livekit/components-styles";
import { RoomEvent, Track } from "livekit-client";
import { toast } from "sonner";
import {
  IconChevronDown, IconChevronUp, IconClose, IconExternalLink, IconMaximize, IconMic, IconMicOff,
  IconNotes, IconPhoneOff, IconScreenShare, IconVideo, IconVideoOff,
} from "@/web/components/ui/icon";
import { api } from "@/web/lib/api";
import { cn } from "@/web/lib/cn";
import { initials } from "@/web/lib/format";
import { closeCallDock, useCallDock } from "./call-r23";
import { PreJoin, type JoinPrefs } from "./prejoin-r31";
import { DockSoFar, LobbyRequests } from "./lobby-r32";
import { DOCK_SIZE, dockSize, setCallView, sessionFor, useCallSession, type CallSession } from "@/web/lib/call-session-meet";
import { beginCall, CallStage, leaveCall, reportLeft } from "./call-session-room";
import { useMe } from "@/web/lib/queries";
import { tr } from "@/web/i18n"; // R104B
import "@/web/i18n/w2/en-meetings"; // R104B

/**
 * Inside a call: a short hint when the browser blocks screen share, camera or microphone, and the leave signal.
 * MEET fixes: a view of the tab's call session (reportOnUnmount false) does not report leaving when it closes,
 * because the call carries on in the other view; the session reports when it really hangs up.
 */
export function CallRoomExtras({ meetingId, reportOnUnmount = true }: { meetingId?: string; reportOnUnmount?: boolean }) {
  const room = useRoomContext();
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    const onError = () => setBlocked(true);
    room.on(RoomEvent.MediaDevicesError, onError);
    return () => { room.off(RoomEvent.MediaDevicesError, onError); if (meetingId && reportOnUnmount) reportLeft(meetingId); };
  }, [room, meetingId, reportOnUnmount]);
  if (!blocked) return null;
  return (
    <div role="status" className="absolute left-1/2 top-3 z-20 flex max-w-md -translate-x-1/2 items-start gap-2 rounded-xl border border-line bg-elevated p-3 text-[12.5px] text-fg shadow-pop" data-testid="share-blocked">
      <IconScreenShare className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
      <p>{tr("meetings.your_browser_blocked_the_screen_camera_or_microp")}</p>
      <button type="button" aria-label={tr("meetings.close_hint")} onClick={() => setBlocked(false)} className="text-subtle hover:text-fg"><IconClose className="h-3.5 w-3.5" /></button>
    </div>
  );
}

interface Join { url: string; token: string; room: string }

type DocPipWindow = Window & {
  documentPictureInPicture?: {
    requestWindow(opts?: { width?: number; height?: number }): Promise<Window>;
  };
};

function isPlayablePipVideo(v: HTMLVideoElement | null | undefined): v is HTMLVideoElement {
  return !!v && !v.disablePictureInPicture && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0;
}

function findBestPipVideo(root: HTMLElement | null): HTMLVideoElement | null {
  const scope: ParentNode | null = root ?? (typeof document !== "undefined" ? document.querySelector("[data-testid=call-screen], [data-testid=call-dock]") : null);
  if (!scope) return null;
  const candidates = [
    ...Array.from(scope.querySelectorAll<HTMLVideoElement>("[data-lk-source='screen_share'] video")),
    ...Array.from(scope.querySelectorAll<HTMLVideoElement>("[data-lk-local-participant='false'] video")),
    ...Array.from(scope.querySelectorAll<HTMLVideoElement>("[data-lk-source='camera'] video")),
    ...Array.from(scope.querySelectorAll<HTMLVideoElement>("video")),
  ];
  for (const v of candidates) {
    if (isPlayablePipVideo(v)) return v;
  }
  return null;
}

/**
 * Reusable browser Picture-in-Picture toggle (Video PiP first, Document PiP fallback, clear toast if blocked).
 */
export function CallPipButton({
  root,
  title = "Call in progress",
  className,
  showLabel = false,
  testId = "call-dock-popout",
}: {
  root: HTMLElement | null;
  title?: string;
  className?: string;
  showLabel?: boolean;
  testId?: string;
}) {
  const [inPip, setInPip] = useState(false);
  const docPipRef = useRef<Window | null>(null);
  const videoPipSupported = typeof document !== "undefined" && "pictureInPictureEnabled" in document && document.pictureInPictureEnabled;
  const docPipSupported = typeof window !== "undefined" && !!(window as DocPipWindow).documentPictureInPicture?.requestWindow;

  useEffect(() => {
    if (typeof document === "undefined") return;
    const sync = () => {
      const activeVideoPip = !!document.pictureInPictureElement;
      const activeDocPip = !!docPipRef.current && !docPipRef.current.closed;
      setInPip(activeVideoPip || activeDocPip);
    };
    const onEnter = () => sync();
    const onLeave = () => sync();
    document.addEventListener("enterpictureinpicture", onEnter, true);
    document.addEventListener("leavepictureinpicture", onLeave, true);
    sync();
    return () => {
      document.removeEventListener("enterpictureinpicture", onEnter, true);
      document.removeEventListener("leavepictureinpicture", onLeave, true);
    };
  }, []);

  if (!videoPipSupported && !docPipSupported) return null;

  const togglePip = async () => {
    try {
      if (typeof document !== "undefined" && document.pictureInPictureElement) {
        await document.exitPictureInPicture();
        setInPip(false);
        return;
      }
      if (docPipRef.current && !docPipRef.current.closed) {
        docPipRef.current.close();
        docPipRef.current = null;
        setInPip(false);
        return;
      }

      const pick = findBestPipVideo(root);
      if (pick && videoPipSupported && typeof pick.requestPictureInPicture === "function") {
        await pick.requestPictureInPicture();
        setInPip(true);
        return;
      }

      const dpip = (window as DocPipWindow).documentPictureInPicture;
      if (dpip?.requestWindow) {
        const win = await dpip.requestWindow({ width: 320, height: 150 });
        docPipRef.current = win;
        win.document.title = title;
        win.document.body.style.cssText = "margin:0;background:#0f1117;color:#f5f7fb;font-family:system-ui,-apple-system,sans-serif;display:flex;flex-direction:column;justify-content:center;gap:8px;padding:14px;box-sizing:border-box;height:100vh;";
        const row = win.document.createElement("div");
        row.style.cssText = "display:flex;align-items:center;gap:8px;font-weight:600;font-size:14px;";
        const dot = win.document.createElement("span");
        dot.style.cssText = "width:8px;height:8px;border-radius:9999px;background:#30d158;display:inline-block;flex-shrink:0;";
        const txt = win.document.createElement("span");
        txt.textContent = title;
        txt.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
        row.append(dot, txt);
        const sub = win.document.createElement("p");
        sub.textContent = pick ? "Live call active" : "Audio call active (turn on camera to stream video)";
        sub.style.cssText = "margin:0;font-size:12px;color:#aeaeb2;";
        const backBtn = win.document.createElement("button");
        backBtn.textContent = "Return to tab";
        backBtn.style.cssText = "align-self:flex-start;border:0;border-radius:8px;background:#0071e3;color:#fff;padding:6px 12px;font-size:12px;font-weight:600;cursor:pointer;";
        backBtn.onclick = () => { try { window.focus(); } catch { /* ignore */ } win.close(); };
        win.document.body.replaceChildren(row, sub, backBtn);
        win.addEventListener("pagehide", () => {
          docPipRef.current = null;
          setInPip(!!document.pictureInPictureElement);
        });
        setInPip(true);
        return;
      }

      toast.info("Turn on a camera or screen share to pop out video");
    } catch {
      toast.info("Your browser blocked picture-in-picture or no video stream is active yet");
    }
  };

  return (
    <button
      type="button"
      onClick={() => void togglePip()}
      aria-pressed={inPip}
      className={cn(
        "inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[12.5px] transition-colors max-sm:h-11 max-sm:min-w-11 max-sm:justify-center",
        inPip ? "bg-brand text-white hover:bg-brand-press" : "text-white/85 hover:bg-white/10 hover:text-white",
        className,
      )}
      aria-label={inPip ? "Close picture-in-picture" : tr("meetings.pop_out")}
      title={inPip ? "Close picture-in-picture" : tr("meetings.pop_out")}
      data-testid={testId}
    >
      <IconExternalLink className="h-3.5 w-3.5" aria-hidden />
      {showLabel && <span className="max-sm:sr-only">{inPip ? "In PiP" : tr("meetings.pop_out")}</span>}
    </button>
  );
}

function CompactDockStage({ session, root }: { session: CallSession; root: HTMLElement | null }) {
  const room = useRoomContext();
  const { isMicrophoneEnabled, isCameraEnabled } = useLocalParticipant();
  const participants = useParticipants();
  const tracks = useTracks([Track.Source.ScreenShare, Track.Source.Camera], { onlySubscribed: true });

  const activeVideoTracks = tracks.filter((t) => {
    if (!isTrackReference(t) || !t.publication) return false;
    return !t.publication.isMuted && !!t.publication.track;
  });

  const screenTrack = activeVideoTracks.find((t) => t.source === Track.Source.ScreenShare);
  const remoteCam = activeVideoTracks.find((t) => t.source === Track.Source.Camera && !t.participant.isLocal);
  const localCam = activeVideoTracks.find((t) => t.source === Track.Source.Camera && t.participant.isLocal);
  const primary = screenTrack ?? remoteCam ?? localCam;
  const secondaries = activeVideoTracks.filter((t) => t !== primary).slice(0, 2);

  const toggleMic = () => {
    void room.localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled).catch(() => {
      toast.info(tr("meetings.your_browser_blocked_the_screen_camera_or_microp"));
    });
  };
  const toggleCam = () => {
    void room.localParticipant.setCameraEnabled(!isCameraEnabled).catch(() => {
      toast.info(tr("meetings.your_browser_blocked_the_screen_camera_or_microp"));
    });
  };

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-[#0f1117]">
      <RoomAudioRenderer />
      {session.state === "reconnecting" && (
        <div role="status" className="absolute left-2 right-2 top-2 z-30 rounded-lg bg-amber-500/90 px-2.5 py-1 text-center text-[11.5px] font-semibold text-black shadow" data-testid="call-reconnecting">
          Reconnecting...
        </div>
      )}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {primary ? (
          <div className="h-full w-full [&_video]:h-full [&_video]:w-full [&_video]:object-cover [&_.lk-participant-tile]:h-full [&_.lk-participant-tile]:w-full [&_.lk-participant-tile]:border-0">
            <ParticipantTile trackRef={primary} />
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
            <span className="grid h-14 w-14 place-items-center rounded-full bg-brand/20 text-[17px] font-semibold text-white ring-1 ring-white/20">
              {initials(session.title || "?")}
            </span>
            <p className="text-[12.5px] font-medium text-white/90">
              {participants.length > 1 ? `${participants.length} in call` : session.state === "connecting" ? tr("meetings.connecting") : "Audio active (cameras off)"}
            </p>
          </div>
        )}
        {secondaries.length > 0 && (
          <div className="pointer-events-none absolute bottom-2 right-2 z-10 flex gap-1.5">
            {secondaries.map((t) => (
              <div
                key={`${t.participant.identity}-${t.source}`}
                className="h-14 w-20 overflow-hidden rounded-lg border border-white/25 bg-black/70 shadow-lg [&_video]:h-full [&_video]:w-full [&_video]:object-cover [&_.lk-participant-metadata]:hidden"
              >
                <ParticipantTile trackRef={t} />
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-white/10 bg-[#14171f]/95 px-2.5 py-1.5">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={toggleMic}
            aria-pressed={!isMicrophoneEnabled}
            aria-label={isMicrophoneEnabled ? "Mute microphone" : "Unmute microphone"}
            data-testid="call-dock-mic"
            className={cn(
              "inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[12px] font-medium transition-colors max-sm:h-10 max-sm:px-3",
              isMicrophoneEnabled ? "bg-white/10 text-white hover:bg-white/15" : "bg-[#dc2626]/90 text-white hover:bg-[#dc2626]",
            )}
          >
            {isMicrophoneEnabled ? <IconMic className="h-3.5 w-3.5" aria-hidden /> : <IconMicOff className="h-3.5 w-3.5" aria-hidden />}
            <span className="max-sm:sr-only">{isMicrophoneEnabled ? "Mic" : "Muted"}</span>
          </button>
          <button
            type="button"
            onClick={toggleCam}
            aria-pressed={!isCameraEnabled}
            aria-label={isCameraEnabled ? "Turn camera off" : "Turn camera on"}
            data-testid="call-dock-cam"
            className={cn(
              "inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[12px] font-medium transition-colors max-sm:h-10 max-sm:px-3",
              isCameraEnabled ? "bg-white/10 text-white hover:bg-white/15" : "bg-white/5 text-white/70 hover:bg-white/15 hover:text-white",
            )}
          >
            {isCameraEnabled ? <IconVideo className="h-3.5 w-3.5" aria-hidden /> : <IconVideoOff className="h-3.5 w-3.5" aria-hidden />}
            <span className="max-sm:sr-only">{isCameraEnabled ? "Cam" : "Off"}</span>
          </button>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-[11.5px] text-white/70" data-testid="call-dock-count">
            {participants.length} {participants.length === 1 ? "person" : "people"}
          </span>
          <CallPipButton root={root} title={session.title} />
        </div>
      </div>
    </div>
  );
}

/**
 * The docked call: a floating window over the app, anchored bottom right, draggable and resizable on desktop,
 * collapsible on phone, so the person keeps reading and writing in the app. Expand opens the full call page.
 */
export function CallDock() {
  const ask = useCallDock();
  const session = useCallSession();
  const navigate = useNavigate();
  const [size, setSize] = useState(DOCK_SIZE);
  const [screen, setScreen] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [phoneCollapsed, setPhoneCollapsed] = useState(false);

  useEffect(() => {
    const on = () => setScreen({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);

  const [prefs, setPrefs] = useState<JoinPrefs | null>(null);
  const [prefsFor, setPrefsFor] = useState<string | undefined>(ask?.meetingId);
  if (prefsFor !== ask?.meetingId) { setPrefsFor(ask?.meetingId); setPrefs(null); }
  const me = useMe();
  const docked = session?.view === "dock" ? session : null;
  const joining = ask && !sessionFor(ask.meetingId) ? ask : null;
  const call = docked ?? joining;
  const isRoom = docked?.kind === "room";

  const [openingNotes, setOpeningNotes] = useState(false);
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const resizeDrag = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  const moveDrag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  const join = useQuery({
    queryKey: ["call-dock", joining?.meetingId, prefs?.name ?? ""], enabled: !!joining && !!prefs, retry: false, staleTime: Infinity, gcTime: 0,
    queryFn: () => api.post<Join>(`/meetings/${joining!.meetingId}/join`, prefs?.name ? { name: prefs.name } : {}),
  });
  useEffect(() => {
    if (!joining || !prefs || !join.data) return;
    beginCall({ meetingId: joining.meetingId, title: joining.title, path: joining.path, join: join.data, prefs, view: "dock" });
    closeCallDock();
  }, [joining, prefs, join.data]);
  useEffect(() => { if (ask && sessionFor(ask.meetingId)) { setCallView(ask.meetingId, "dock"); closeCallDock(); } }, [ask]);

  if (!call) return null;

  const leave = () => { closeCallDock(); if (docked) leaveCall(docked.meetingId); };
  const expand = () => {
    setPhoneCollapsed(false);
    if (docked) {
      setCallView(docked.meetingId, "full");
      navigate(docked.returnPath || docked.path);
      return;
    }
    closeCallDock(); navigate(`${call.path}?join=1`);
  };

  const onResizeDown = (e: ReactPointerEvent) => {
    resizeDrag.current = { x: e.clientX, y: e.clientY, ...size };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onResizeMove = (e: ReactPointerEvent) => {
    const d = resizeDrag.current;
    if (!d) return;
    setSize({ w: Math.min(Math.max(320, d.w + d.x - e.clientX), window.innerWidth - 32), h: Math.min(Math.max(220, d.h + d.y - e.clientY), window.innerHeight - 32) });
  };

  const shown = dockSize(size, screen);
  const onHeaderDown = (e: ReactPointerEvent) => {
    if (screen.w < 640 || (e.target as HTMLElement).closest("button, a")) return;
    moveDrag.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onHeaderMove = (e: ReactPointerEvent) => {
    const d = moveDrag.current;
    if (!d) return;
    const minX = -(screen.w - shown.w - 24);
    const minY = -(screen.h - shown.h - 24);
    const nextX = Math.max(minX, Math.min(0, d.ox + (e.clientX - d.x)));
    const nextY = Math.max(minY, Math.min(0, d.oy + (e.clientY - d.y)));
    setOffset({ x: nextX, y: nextY });
  };

  const openNotes = async () => {
    if (!docked || isRoom || openingNotes) return;
    setOpeningNotes(true);
    try {
      const r = await api.post<{ docId: string }>(`/meeting-live/${docked.meetingId}/call-notes`, {});
      navigate(`/app/docs/${r.docId}`);
    } finally {
      setOpeningNotes(false);
    }
  };

  const isPhone = screen.w < 640;
  const dockStyle = isPhone && phoneCollapsed
    ? { width: shown.w, height: "auto" }
    : { width: shown.w, height: shown.h, transform: isPhone ? undefined : `translate3d(${offset.x}px, ${offset.y}px, 0)` };

  return (
    <section
      ref={setRoot}
      aria-label={tr("meetings.call_title", { title: call.title })}
      className="fixed bottom-[calc(1rem+var(--tabbar-h,0px))] right-2 z-40 flex flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#0f1117] text-white shadow-2xl sm:right-4"
      style={dockStyle}
      data-testid="call-dock"
      data-meeting-id={call.meetingId}
    >
      <div onPointerDown={onResizeDown} onPointerMove={onResizeMove} onPointerUp={() => { resizeDrag.current = null; }} className="absolute left-0 top-0 z-10 h-4 w-4 cursor-nwse-resize max-sm:hidden" aria-hidden title={tr("meetings.resize")} />
      <header
        onPointerDown={onHeaderDown}
        onPointerMove={onHeaderMove}
        onPointerUp={() => { moveDrag.current = null; }}
        onDoubleClick={() => { if (!isPhone) setOffset({ x: 0, y: 0 }); }}
        className="flex cursor-grab items-center gap-1.5 border-b border-white/10 bg-[#14171f] px-3 py-2 active:cursor-grabbing max-sm:cursor-default"
      >
        <span className={cn("h-2 w-2 shrink-0 rounded-full", docked?.state === "reconnecting" ? "bg-amber-400 animate-pulse" : "bg-ok")} aria-hidden />
        <h2 className="min-w-[4rem] flex-1 truncate text-[13px] font-semibold text-white">{call.title}</h2>
        {docked && !isRoom && <DockSoFar meetingId={docked.meetingId} />}
        {docked && !isRoom && (
          <button type="button" disabled={openingNotes} onClick={() => void openNotes()} aria-label={tr("meetings.notes")} className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[12.5px] text-white/80 hover:bg-white/10 hover:text-white disabled:opacity-50 max-sm:h-11 max-sm:min-w-11 max-sm:justify-center" data-testid="call-dock-notes">
            <IconNotes className="h-3.5 w-3.5" aria-hidden /><span className="max-sm:hidden">{tr("meetings.notes")}</span>
          </button>
        )}
        {isPhone && docked && (
          <button
            type="button"
            onClick={() => setPhoneCollapsed((v) => !v)}
            aria-label={phoneCollapsed ? "Show call preview" : "Collapse call preview"}
            className="inline-flex h-11 min-w-11 shrink-0 items-center justify-center rounded-md text-white/80 hover:bg-white/10 hover:text-white"
            data-testid="call-dock-collapse"
          >
            {phoneCollapsed ? <IconChevronUp className="h-4 w-4" aria-hidden /> : <IconChevronDown className="h-4 w-4" aria-hidden />}
          </button>
        )}
        <button type="button" onClick={expand} className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[12.5px] text-white/80 hover:bg-white/10 hover:text-white max-sm:h-11 max-sm:min-w-11 max-sm:justify-center" aria-label={tr("meetings.expand")} data-testid="call-dock-expand">
          <IconMaximize className="h-3.5 w-3.5" aria-hidden /><span className="max-sm:hidden">{tr("meetings.expand")}</span>
        </button>
        <button type="button" onClick={leave} className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[#dc2626] px-2.5 text-[12.5px] font-semibold text-white hover:bg-[#b91c1c] max-sm:h-11 max-sm:px-3" data-testid="call-dock-leave">
          <IconPhoneOff className="h-3.5 w-3.5" aria-hidden />{tr("meetings.leave")}
        </button>
      </header>
      <div className={cn("relative min-h-0 flex-1", !docked && "bg-surface text-fg", isPhone && phoneCollapsed && "hidden")} data-lk-theme="default">
        {docked ? (
          docked.state === "failed" ? (
            <p className="p-4 text-[13px] text-muted" data-testid="call-dock-failed">{tr("meetings.couldn_t_connect_to_the_call_check_your_connecti")}</p>
          ) : (
            <CallStage session={docked}>
              <CompactDockStage session={docked} root={root} />
              <CallRoomExtras meetingId={docked.meetingId} reportOnUnmount={false} />
              {!isRoom && <LobbyRequests meetingId={docked.meetingId} className="absolute right-2 top-2 z-30 w-64 max-w-[calc(100%-1rem)]" />}
            </CallStage>
          )
        ) : !prefs ? (
          <div className="h-full overflow-y-auto"><PreJoin compact title={call.title} who={{ mode: "member", name: me.data?.user?.name || me.data?.user?.email || "you", workspace: me.data?.organization?.name }} onJoin={setPrefs} onCancel={leave} /></div>
        ) : (
          <p className="p-4 text-[13px] text-muted">{join.error ? (join.error as Error).message : tr("meetings.connecting")}</p>
        )}
      </div>
    </section>
  );
}
