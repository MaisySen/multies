/**
 * Round 23 + Wave M7: docked call window, session keep-alive (MediaSession + persistent RecordingLayer),
 * upgraded Document/Video PiP toggle, and responsive mobile compact bar + room extras.
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import {
  isTrackReference, ParticipantTile, RoomAudioRenderer, RoomContext, StartMediaButton,
  useLocalParticipant, useMaybeRoomContext, useParticipants, useRoomContext, useTracks,
} from "@livekit/components-react";
import "@livekit/components-styles";
import { Room, RoomEvent, Track } from "livekit-client";
import { toast } from "sonner";
import {
  IconChevronDown, IconChevronUp, IconClose, IconExternalLink, IconEye, IconEyeOff,
  IconMaximize, IconMic, IconMicOff, IconNotes, IconPhoneOff, IconRefresh,
  IconScreenShare, IconVideo, IconVideoOff,
} from "@/web/components/ui/icon";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { cn } from "@/web/lib/cn";
import { initials } from "@/web/lib/format";
import { closeCallDock, openCallDock, useCallDock } from "./call-r23";
import { PreJoin, type JoinPrefs } from "./prejoin-r31";
import { DockSoFar, LobbyRequests } from "./lobby-r32";
import { RecordingLayer } from "./meeting-recording";
import {
  DOCK_SIZE, dockSize, endCallSession, setCallView, sessionFor, useCallElapsed, useCallSession, type CallSession,
} from "@/web/lib/call-session-meet";
import { beginCall, CallStage, leaveCall, reportLeft } from "./call-session-room";
import {
  bindCallMediaSession, isAnyPipActive, subscribePipChange, toggleCallPip,
} from "@/web/lib/call-pip";
import { useMe } from "@/web/lib/queries";
import { tr } from "@/web/i18n"; // R104B
import "@/web/i18n/w2/en-meetings"; // R104B

/**
 * Inside a call: a short hint when the browser blocks screen share, camera or microphone, and the leave signal.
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

/**
 * Reusable browser Picture-in-Picture toggle (Document PiP with live video + controls, Video PiP + Safari fallback).
 */
export function CallPipButton({
  room: roomProp,
  root,
  title = "Call in progress",
  onLeave,
  className,
  showLabel = false,
  testId = "call-dock-popout",
}: {
  room?: Room | null;
  root?: HTMLElement | null;
  title?: string;
  onLeave?: () => void;
  className?: string;
  showLabel?: boolean;
  testId?: string;
}) {
  const ctxRoom = useMaybeRoomContext();
  const room = roomProp ?? ctxRoom ?? null;
  const session = useCallSession();
  const [inPip, setInPip] = useState(() => isAnyPipActive());

  const docPipSupported = typeof window !== "undefined" && !!(window as Window & { documentPictureInPicture?: unknown }).documentPictureInPicture;
  const videoPipSupported = typeof document !== "undefined" && "pictureInPictureEnabled" in document && document.pictureInPictureEnabled;
  const safariPipSupported = typeof document !== "undefined" && typeof HTMLVideoElement !== "undefined" && "webkitSupportsPresentationMode" in HTMLVideoElement.prototype;

  useEffect(() => {
    if (typeof document === "undefined") return;
    const sync = () => setInPip(isAnyPipActive());
    const unsub = subscribePipChange(sync);
    document.addEventListener("enterpictureinpicture", sync, true);
    document.addEventListener("leavepictureinpicture", sync, true);
    document.addEventListener("webkitpresentationmodechanged", sync, true);
    sync();
    return () => {
      unsub();
      document.removeEventListener("enterpictureinpicture", sync, true);
      document.removeEventListener("leavepictureinpicture", sync, true);
      document.removeEventListener("webkitpresentationmodechanged", sync, true);
    };
  }, []);

  if (!videoPipSupported && !docPipSupported && !safariPipSupported) return null;

  const leaveFn = onLeave ?? (session ? () => leaveCall(session.meetingId) : undefined);

  const onToggle = async () => {
    try {
      const opened = await toggleCallPip({ room, root, title, onLeave: leaveFn });
      setInPip(isAnyPipActive());
      if (!opened && !isAnyPipActive() && !docPipSupported) {
        toast.info("Turn on a camera or screen share to pop out video");
      }
    } catch {
      toast.info("Your browser blocked picture-in-picture or no video stream is active yet");
    }
  };

  return (
    <button
      type="button"
      onClick={() => void onToggle()}
      aria-pressed={inPip}
      className={cn(
        "inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[12.5px] transition-colors max-sm:h-10 max-sm:min-w-10 max-sm:justify-center",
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

/** Keeps MediaSession handlers and member RecordingLayer alive continuously across full <-> dock view switches. */
function CallSessionKeepAlive({ session }: { session: CallSession }) {
  const room = session.connection as Room;
  useEffect(() => {
    return bindCallMediaSession(room, session.title, () => leaveCall(session.meetingId));
  }, [room, session.title, session.meetingId]);

  if (session.kind === "room") return null;
  return (
    <RoomContext.Provider value={room}>
      <RecordingLayer join={session.join} title={session.title} member={true} />
    </RoomContext.Provider>
  );
}

function MiniTile({ trackRef }: { trackRef: Parameters<typeof ParticipantTile>[0]["trackRef"] }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const mark = () => {
      el.querySelectorAll("video").forEach((v) => { v.disablePictureInPicture = true; });
    };
    mark();
    const obs = typeof MutationObserver !== "undefined" ? new MutationObserver(mark) : null;
    obs?.observe(el, { childList: true, subtree: true });
    return () => obs?.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      data-dock-mini=""
      className="h-12 w-18 overflow-hidden rounded-lg border border-white/25 bg-black/70 shadow-lg [&_video]:h-full [&_video]:w-full [&_video]:object-cover"
    >
      <ParticipantTile trackRef={trackRef} />
    </div>
  );
}

function useMediaToggles() {
  const room = useRoomContext();
  const { isMicrophoneEnabled, isCameraEnabled } = useLocalParticipant();
  const canPublish = room.localParticipant.permissions?.canPublish !== false;
  const toggleMic = () => {
    if (!canPublish) return;
    void room.localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled).catch(() => {
      toast.info(tr("meetings.your_browser_blocked_the_screen_camera_or_microp"));
    });
  };
  const toggleCam = () => {
    if (!canPublish) return;
    void room.localParticipant.setCameraEnabled(!isCameraEnabled).catch(() => {
      toast.info(tr("meetings.your_browser_blocked_the_screen_camera_or_microp"));
    });
  };
  return { room, isMicrophoneEnabled, isCameraEnabled, canPublish, toggleMic, toggleCam };
}

function CompactDockStage({
  session,
  root,
  collapsed,
  showControls = true,
}: {
  session: CallSession;
  root: HTMLElement | null;
  collapsed: boolean;
  showControls?: boolean;
}) {
  const { room, isMicrophoneEnabled, isCameraEnabled, canPublish, toggleMic, toggleCam } = useMediaToggles();
  const participants = useParticipants();
  const tracks = useTracks([Track.Source.ScreenShare, Track.Source.Camera], { onlySubscribed: true });
  const [hideSelf, setHideSelf] = useState(false);

  const activeVideoTracks = tracks.filter((t) => {
    if (!isTrackReference(t) || !t.publication) return false;
    return !t.publication.isMuted && !!t.publication.track;
  });

  const screenTrack = activeVideoTracks.find((t) => t.source === Track.Source.ScreenShare);
  const speakingCam = activeVideoTracks.find(
    (t) => t.source === Track.Source.Camera && !t.participant.isLocal && t.participant.isSpeaking,
  );
  const remoteCam = activeVideoTracks.find((t) => t.source === Track.Source.Camera && !t.participant.isLocal);
  const localCam = hideSelf ? undefined : activeVideoTracks.find((t) => t.source === Track.Source.Camera && t.participant.isLocal);
  const primary = screenTrack ?? speakingCam ?? remoteCam ?? localCam;
  const secondaries = activeVideoTracks
    .filter((t) => t !== primary && !(hideSelf && t.participant.isLocal))
    .slice(0, 2);

  const hasLocalCam = activeVideoTracks.some((t) => t.participant.isLocal && t.source === Track.Source.Camera);

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-[#0f1117]">
      <RoomAudioRenderer />
      {!collapsed && (
        <>
          <div className="pointer-events-none absolute left-2 top-2 z-30 flex items-center gap-2 [&>*]:pointer-events-auto">
            <StartMediaButton label="Allow audio" />
          </div>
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
                  {session.state === "connecting" ? tr("meetings.connecting") : session.state === "reconnecting" ? tr("meetings.reconnecting") : participants.length > 1 ? `${participants.length} in call` : "Audio active (cameras off)"}
                </p>
              </div>
            )}
            {secondaries.length > 0 && (
              <div className="pointer-events-none absolute right-2 top-2 z-10 flex gap-1.5">
                {secondaries.map((t) => (
                  <MiniTile key={`${t.participant.identity}-${t.source}`} trackRef={t} />
                ))}
              </div>
            )}
            {hasLocalCam && (
              <button
                type="button"
                onClick={() => setHideSelf((v) => !v)}
                aria-label={hideSelf ? "Show self view" : "Hide self view"}
                title={hideSelf ? "Show self view" : "Hide self view"}
                className="absolute bottom-2 right-2 z-20 inline-flex h-7 w-7 items-center justify-center rounded-full bg-black/65 text-white/85 backdrop-blur hover:bg-black/85 hover:text-white"
                data-testid="call-dock-self-toggle"
              >
                {hideSelf ? <IconEye className="h-3.5 w-3.5" aria-hidden /> : <IconEyeOff className="h-3.5 w-3.5" aria-hidden />}
              </button>
            )}
          </div>
          {showControls && session.state === "connected" && (
            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-white/10 bg-[#14171f]/95 px-2.5 py-1.5">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!canPublish}
                  onClick={toggleMic}
                  aria-pressed={!isMicrophoneEnabled}
                  aria-label={isMicrophoneEnabled ? "Mute microphone" : "Unmute microphone"}
                  data-testid="call-dock-mic"
                  className={cn(
                    "inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[12px] font-medium transition-colors disabled:opacity-45 max-sm:h-10 max-sm:px-3",
                    isMicrophoneEnabled ? "bg-white/10 text-white hover:bg-white/15" : "bg-[#dc2626]/90 text-white hover:bg-[#dc2626]",
                  )}
                >
                  {isMicrophoneEnabled ? <IconMic className="h-3.5 w-3.5" aria-hidden /> : <IconMicOff className="h-3.5 w-3.5" aria-hidden />}
                  <span className="max-sm:sr-only">{isMicrophoneEnabled ? "Mic" : "Muted"}</span>
                </button>
                <button
                  type="button"
                  disabled={!canPublish}
                  onClick={toggleCam}
                  aria-pressed={!isCameraEnabled}
                  aria-label={isCameraEnabled ? "Turn camera off" : "Turn camera on"}
                  data-testid="call-dock-cam"
                  className={cn(
                    "inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[12px] font-medium transition-colors disabled:opacity-45 max-sm:h-10 max-sm:px-3",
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
                <CallPipButton room={room} root={root} title={session.title} onLeave={() => leaveCall(session.meetingId)} />
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function PhoneCollapsedControls() {
  const { isMicrophoneEnabled, isCameraEnabled, canPublish, toggleMic, toggleCam } = useMediaToggles();
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        disabled={!canPublish}
        onClick={toggleMic}
        aria-pressed={!isMicrophoneEnabled}
        aria-label={isMicrophoneEnabled ? "Mute microphone" : "Unmute microphone"}
        data-testid="call-dock-mic"
        className={cn(
          "inline-flex h-10 w-10 items-center justify-center rounded-full text-white transition-colors disabled:opacity-45",
          isMicrophoneEnabled ? "bg-white/10 hover:bg-white/15" : "bg-[#dc2626]",
        )}
      >
        {isMicrophoneEnabled ? <IconMic className="h-4 w-4" aria-hidden /> : <IconMicOff className="h-4 w-4" aria-hidden />}
      </button>
      <button
        type="button"
        disabled={!canPublish}
        onClick={toggleCam}
        aria-pressed={!isCameraEnabled}
        aria-label={isCameraEnabled ? "Turn camera off" : "Turn camera on"}
        data-testid="call-dock-cam"
        className={cn(
          "inline-flex h-10 w-10 items-center justify-center rounded-full transition-colors disabled:opacity-45",
          isCameraEnabled ? "bg-white/10 text-white hover:bg-white/15" : "bg-white/5 text-white/70 hover:bg-white/15",
        )}
      >
        {isCameraEnabled ? <IconVideo className="h-4 w-4" aria-hidden /> : <IconVideoOff className="h-4 w-4" aria-hidden />}
      </button>
    </div>
  );
}

function readTabbarHeight(): number {
  if (typeof window === "undefined") return 0;
  const tabbar = document.querySelector<HTMLElement>("[data-testid=phone-tabbar]");
  if (!tabbar) return 0;
  return tabbar.getBoundingClientRect().height || 0;
}

/**
 * The docked call root: mounts CallSessionKeepAlive whenever a session exists (both full and dock views),
 * and renders DockWindow when the user is joining from a card or has minimized the call.
 */
export function CallDock() {
  const ask = useCallDock();
  const session = useCallSession();
  return (
    <>
      {session && session.state !== "failed" && <CallSessionKeepAlive key={`keep-${session.meetingId}`} session={session} />}
      <DockWindow ask={ask} session={session} />
    </>
  );
}

function DockWindow({ ask, session }: { ask: ReturnType<typeof useCallDock>; session: CallSession | null }) {
  const navigate = useNavigate();
  const [size, setSize] = useState(DOCK_SIZE);
  const [screen, setScreen] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [phoneCollapsed, setPhoneCollapsed] = useState(() => typeof window !== "undefined" && window.innerWidth < 640);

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
  const elapsed = useCallElapsed(docked?.connectedAt);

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

  const shownRaw = dockSize(size, screen);
  const isPhone = screen.w < 640;
  const shown = isPhone ? { w: shownRaw.w, h: Math.min(shownRaw.h, 280) } : shownRaw;

  // Re-clamp drag offset whenever viewport or dock dimensions shrink.
  useEffect(() => {
    const tabbar = readTabbarHeight();
    const minX = Math.min(0, -(screen.w - shown.w - 24));
    const minY = Math.min(0, -(screen.h - shown.h - 24 - tabbar));
    setOffset((o) => {
      const x = Math.max(minX, Math.min(0, o.x));
      const y = Math.max(minY, Math.min(0, o.y));
      return x === o.x && y === o.y ? o : { x, y };
    });
  }, [screen.w, screen.h, shown.w, shown.h]);

  if (!call) return null;

  const leave = () => { closeCallDock(); if (docked) leaveCall(docked.meetingId); };
  const expand = () => {
    setPhoneCollapsed(false);
    if (docked) {
      setCallView(docked.meetingId, "full");
      navigate(docked.path);
      return;
    }
    const targetPath = call.path;
    closeCallDock();
    navigate(`${targetPath}?fromDock=1`);
  };
  const retry = () => {
    if (docked?.state === "failed") {
      const { meetingId, title, path } = docked;
      // Restart the client connection without telling the server the last caller left.
      // That can end a Chat call before this retry asks for its new token.
      endCallSession(meetingId);
      setPhoneCollapsed(false);
      openCallDock({ meetingId, title, path });
      return;
    }
    if (joining) void join.refetch();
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
  const endResize = () => { resizeDrag.current = null; };

  const onHeaderDown = (e: ReactPointerEvent) => {
    if (screen.w < 640 || (e.target as HTMLElement).closest("button, a")) return;
    moveDrag.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onHeaderMove = (e: ReactPointerEvent) => {
    const d = moveDrag.current;
    if (!d) return;
    const tabbar = readTabbarHeight();
    const minX = Math.min(0, -(screen.w - shown.w - 24));
    const minY = Math.min(0, -(screen.h - shown.h - 24 - tabbar));
    const nextX = Math.max(minX, Math.min(0, d.ox + (e.clientX - d.x)));
    const nextY = Math.max(minY, Math.min(0, d.oy + (e.clientY - d.y)));
    setOffset({ x: nextX, y: nextY });
  };
  const endMove = () => { moveDrag.current = null; };

  const openNotes = async () => {
    if (!docked || isRoom || openingNotes) return;
    setOpeningNotes(true);
    try {
      const r = await api.post<{ docId: string }>(`/meeting-live/${docked.meetingId}/call-notes`, {});
      navigate(`/app/docs/${r.docId}`);
    } catch (e) {
      showError(e as Error);
    } finally {
      setOpeningNotes(false);
    }
  };

  const dockStyle = isPhone && phoneCollapsed
    ? { width: shown.w, height: "auto" }
    : { width: shown.w, height: shown.h, transform: isPhone ? undefined : `translate3d(${offset.x}px, ${offset.y}px, 0)` };

  return (
    <section
      ref={setRoot}
      aria-label={tr("meetings.call_title", { title: call.title })}
      className="fixed bottom-[calc(0.75rem+var(--tabbar-h,0px))] right-2 z-40 flex flex-col overflow-visible rounded-2xl border border-white/15 bg-[#0f1117] text-white shadow-2xl sm:right-4"
      style={dockStyle}
      data-testid="call-dock"
      data-meeting-id={call.meetingId}
    >
      {docked && docked.state !== "failed" && (
        <div className="pointer-events-auto absolute bottom-full right-0 z-40 mb-2 w-72 max-w-[calc(100vw-1rem)]">
          <LobbyRequests meetingId={!isRoom ? docked.meetingId : undefined} roomId={isRoom ? docked.meetingId : undefined} />
        </div>
      )}
      <div
        onPointerDown={onResizeDown}
        onPointerMove={onResizeMove}
        onPointerUp={endResize}
        onPointerCancel={endResize}
        onLostPointerCapture={endResize}
        className="absolute left-0 top-0 z-10 h-4 w-4 cursor-nwse-resize max-sm:hidden"
        aria-hidden
        title={tr("meetings.resize")}
      />
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl">
        <header
          onPointerDown={onHeaderDown}
          onPointerMove={onHeaderMove}
          onPointerUp={endMove}
          onPointerCancel={endMove}
          onLostPointerCapture={endMove}
          onDoubleClick={() => { if (!isPhone) setOffset({ x: 0, y: 0 }); }}
          className="flex cursor-grab items-center gap-1 border-b border-white/10 bg-[#14171f] px-2.5 py-2 active:cursor-grabbing max-sm:cursor-default sm:gap-1.5 sm:px-3"
        >
          <span className={cn("h-2 w-2 shrink-0 rounded-full", docked?.state === "connected" ? "bg-ok" : docked?.state === "failed" ? "bg-bad" : "bg-amber-400 animate-pulse")} aria-hidden />
          <div className="min-w-[3.5rem] flex-1">
            <h2 className="truncate text-[13px] font-semibold leading-tight text-white">{call.title}</h2>
            {docked?.state === "connected" && <span className="text-[11px] tabular-nums text-white/65 max-sm:block sm:hidden" data-testid="call-dock-elapsed">{elapsed}</span>}
            {(docked?.state === "connecting" || docked?.state === "reconnecting") && <span role="status" className="text-[11px] text-white/75 max-sm:block sm:sr-only">{tr(docked.state === "connecting" ? "meetings.connecting" : "meetings.reconnecting")}</span>}
          </div>
          {docked && !isRoom && <DockSoFar meetingId={docked.meetingId} upward={isPhone && phoneCollapsed} />}
          {docked && !isRoom && (
            <button type="button" disabled={openingNotes} onClick={() => void openNotes()} aria-label={tr("meetings.notes")} className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[12.5px] text-white/80 hover:bg-white/10 hover:text-white disabled:opacity-50 max-sm:hidden" data-testid="call-dock-notes">
              <IconNotes className="h-3.5 w-3.5" aria-hidden /><span>{tr("meetings.notes")}</span>
            </button>
          )}
          {isPhone && docked?.state === "connected" && phoneCollapsed && (
            <CallStage session={docked} className="contents">
              <PhoneCollapsedControls />
            </CallStage>
          )}
          {isPhone && docked && (
            <button
              type="button"
              onClick={() => setPhoneCollapsed((v) => !v)}
              aria-label={phoneCollapsed ? "Show call preview" : "Collapse call preview"}
              className="inline-flex h-10 min-w-10 shrink-0 items-center justify-center rounded-md text-white/80 hover:bg-white/10 hover:text-white"
              data-testid="call-dock-collapse"
            >
              {phoneCollapsed ? <IconChevronUp className="h-4 w-4" aria-hidden /> : <IconChevronDown className="h-4 w-4" aria-hidden />}
            </button>
          )}
          <button type="button" onClick={expand} className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[12.5px] text-white/80 hover:bg-white/10 hover:text-white max-sm:h-10 max-sm:min-w-10 max-sm:justify-center" aria-label={tr("meetings.expand")} data-testid="call-dock-expand">
            <IconMaximize className="h-3.5 w-3.5" aria-hidden /><span className="max-sm:hidden">{tr("meetings.expand")}</span>
          </button>
          <button type="button" onClick={leave} aria-label={tr("meetings.leave")} className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[#dc2626] px-2.5 text-[12.5px] font-semibold text-white hover:bg-[#b91c1c] max-sm:h-10 max-sm:min-w-10 max-sm:px-2.5" data-testid="call-dock-leave">
            <IconPhoneOff className="h-3.5 w-3.5" aria-hidden /><span className="max-sm:sr-only">{tr("meetings.leave")}</span>
          </button>
        </header>
        {docked && !isRoom && <div data-rec-dock-slot="" className="contents" />}
        <div
          className={cn(
            "relative min-h-0 flex-1",
            !docked && "bg-surface text-fg",
            isPhone && phoneCollapsed && docked?.state !== "failed" && "h-0 overflow-hidden",
          )}
          data-lk-theme="default"
        >
          {docked ? (
            docked.state === "failed" ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center text-[13px] text-white/85" data-testid="call-dock-failed">
                <p>{tr("meetings.couldn_t_connect_to_the_call_check_your_connecti")}</p>
                <div className="flex gap-2">
                  <button type="button" onClick={retry} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-brand px-3 text-[12.5px] font-medium text-white hover:bg-brand-press" data-testid="call-dock-retry">
                    <IconRefresh className="h-3.5 w-3.5" aria-hidden />Retry
                  </button>
                  <button type="button" onClick={leave} className="inline-flex h-8 items-center rounded-lg bg-white/10 px-3 text-[12.5px] font-medium text-white hover:bg-white/15">
                    Close
                  </button>
                </div>
              </div>
            ) : (
              <CallStage session={docked}>
                <CompactDockStage session={docked} root={root} collapsed={isPhone && phoneCollapsed} />
                <CallRoomExtras meetingId={docked.meetingId} reportOnUnmount={false} />
              </CallStage>
            )
          ) : !prefs ? (
            <div className="h-full overflow-y-auto"><PreJoin compact title={call.title} who={{ mode: "member", name: me.data?.user?.name || me.data?.user?.email || "you", workspace: me.data?.organization?.name }} onJoin={setPrefs} onCancel={leave} /></div>
          ) : join.error ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 bg-[#10131a] p-4 text-center text-[13px] text-white/85" data-testid="call-dock-join-error">
              <p>{(join.error as Error).message}</p>
              <div className="flex gap-2">
                <button type="button" onClick={retry} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-brand px-3 text-[12.5px] font-medium text-white hover:bg-brand-press">
                  <IconRefresh className="h-3.5 w-3.5" aria-hidden />Retry
                </button>
                <button type="button" onClick={leave} className="inline-flex h-8 items-center rounded-lg bg-white/10 px-3 text-[12.5px] font-medium text-white hover:bg-white/15">
                  Close
                </button>
              </div>
            </div>
          ) : (
            <p className="bg-[#10131a] p-4 text-[13px] text-white/80">{tr("meetings.connecting")}</p>
          )}
        </div>
      </div>
    </section>
  );
}
