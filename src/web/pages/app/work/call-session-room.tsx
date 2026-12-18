/**
 * MEET fixes (12 Nov 2026): connects the tab's one call session (web/lib/call-session-meet.ts) to the video
 * service, and the stage both views draw it on. The meeting page and the floating call window each wrap the
 * same Room in <CallStage>, so moving between them never hangs up: the people, the audio and the camera carry on.
 * Loaded with LiveKit, only when a call opens.
 */
import type { CSSProperties, ReactNode } from "react";
import { RoomContext } from "@livekit/components-react";
import { Room, RoomEvent } from "livekit-client";
import { api } from "@/web/lib/api";
import { cn } from "@/web/lib/cn";
import { loadPrefs, roomMedia, type JoinPrefs } from "@/web/lib/prejoin-prefs";
import { endCallSession, getCallSession, sessionFor, setCallState, startCallSession, type CallJoin, type CallSession, type CallView } from "@/web/lib/call-session-meet";
import { checkAutoRejoinTiming, EndedCallRegistry, shouldAttemptRejoin } from "@/web/lib/call-lifecycle";

const leftTimers = new Map<string, number>();
const endedCalls = new EndedCallRegistry(20);

/** Tells the server this app left the call, a moment after hanging up, so an empty room ends the call once. */
export function reportLeft(meetingId: string, immediate = false) {
  const prev = leftTimers.get(meetingId);
  if (prev !== undefined) window.clearTimeout(prev);
  if (immediate) {
    leftTimers.delete(meetingId);
    void api.post(`/chat/calls/${meetingId}/left`, {}).catch(() => undefined);
    return;
  }
  const t = window.setTimeout(() => {
    leftTimers.delete(meetingId);
    void api.post(`/chat/calls/${meetingId}/left`, {}).catch(() => undefined);
  }, 2500);
  leftTimers.set(meetingId, t);
}

function stopLocalRoomTracks(room: Room) {
  try {
    room.localParticipant?.trackPublications?.forEach((pub) => {
      try { pub.track?.stop(); } catch { /* already stopped */ }
    });
  } catch { /* no local tracks */ }
}

/** Joins the call (or returns the one this tab is already in for that meeting). */
export function beginCall(o: {
  meetingId: string;
  title: string;
  path: string;
  kind?: "meeting" | "room";
  returnPath?: string;
  join: CallJoin;
  prefs?: JoinPrefs;
  view: CallView;
}): CallSession {
  const pendingTimer = leftTimers.get(o.meetingId);
  if (pendingTimer !== undefined) {
    window.clearTimeout(pendingTimer);
    leftTimers.delete(o.meetingId);
  }
  endedCalls.clear(o.meetingId);
  const existing = sessionFor(o.meetingId);
  if (existing) return startCallSession({ ...o, connection: existing.connection }).session;
  const media = roomMedia(o.prefs ?? loadPrefs());
  const room = new Room(media.options);
  const { session, replaced } = startCallSession({ ...o, connection: room });
  if (replaced && replaced.kind !== "room") reportLeft(replaced.meetingId);

  let connected = false;
  let disconnectScheduledAt: number | null = null;
  const onConnected = () => {
    connected = true;
    disconnectScheduledAt = null;
    setCallState(room, "connected");
  };
  const onReconnecting = () => {
    disconnectScheduledAt = Date.now();
    setCallState(room, "reconnecting");
  };
  const onReconnected = () => {
    if (disconnectScheduledAt !== null && !checkAutoRejoinTiming(disconnectScheduledAt, 0).ok) {
      endCallSession(session.meetingId);
      if (session.kind !== "room") reportLeft(session.meetingId, true);
      return;
    }
    connected = true;
    disconnectScheduledAt = null;
    setCallState(room, "connected");
  };
  const onDisconnected = (reason?: unknown) => {
    room.off(RoomEvent.Connected, onConnected);
    room.off(RoomEvent.Reconnecting, onReconnecting);
    room.off(RoomEvent.Reconnected, onReconnected);
    room.off(RoomEvent.Disconnected, onDisconnected);
    stopLocalRoomTracks(room);
    const s = getCallSession();
    if (!s || s.connection !== room) return; // hung up here: already handled
    if (!connected && !endedCalls.hasEnded(s.meetingId)) {
      setCallState(room, "failed", "disconnected");
      return;
    }
    if (endedCalls.hasEnded(s.meetingId) || !shouldAttemptRejoin(reason == null ? null : String(reason))) {
      endCallSession(s.meetingId);
      if (s.kind !== "room") reportLeft(s.meetingId, true);
      return;
    }
    endCallSession(s.meetingId);
    if (s.kind !== "room") reportLeft(s.meetingId);
  };

  room.on(RoomEvent.Connected, onConnected);
  room.on(RoomEvent.Reconnecting, onReconnecting);
  room.on(RoomEvent.Reconnected, onReconnected);
  room.on(RoomEvent.Disconnected, onDisconnected);

  // Do not leave a chat call parked on Connecting when the media service never answers.
  room.connect(o.join.url, o.join.token, { websocketTimeout: 10_000, peerConnectionTimeout: 12_000, maxRetries: 0 })
    .then(async () => {
      if (getCallSession()?.connection !== room) {
        stopLocalRoomTracks(room);
        void room.disconnect();
        return;
      }
      if (!connected) onConnected();
      await Promise.all([
        room.localParticipant.setMicrophoneEnabled(!!media.audio, typeof media.audio === "object" ? media.audio : undefined),
        room.localParticipant.setCameraEnabled(!!media.video, typeof media.video === "object" ? media.video : undefined),
      ]).catch(() => undefined); // a blocked camera or microphone shows the hint (MediaDevicesError), the call stays
      if (getCallSession()?.connection !== room) {
        stopLocalRoomTracks(room);
        void room.disconnect();
      }
    })
    .catch((e: unknown) => {
      if (getCallSession()?.connection === room) {
        setCallState(room, "failed", e instanceof Error ? e.message : "failed");
      }
    });
  return session;
}

/** Leave: hang up, notify server before slow media cleanup, and remember ended call id. */
export function leaveCall(meetingId: string) {
  endedCalls.markEnded(meetingId);
  const active = getCallSession();
  if (active?.meetingId === meetingId && active.kind !== "room") {
    reportLeft(meetingId, true);
  }
  if (active?.meetingId === meetingId) stopLocalRoomTracks(active.connection as Room);
  const ended = endCallSession(meetingId);
  if (ended && ended.kind !== "room" && active?.meetingId !== meetingId) reportLeft(meetingId, true);
}

/** The call's room for everything inside (the video grid, controls, recording, the lobby list). */
export function CallStage({ session, className, style, children }: { session: CallSession; className?: string; style?: CSSProperties; children: ReactNode }) {
  return (
    <RoomContext.Provider value={session.connection as Room}>
      <div className={cn("lk-room-container", className)} data-lk-theme="default" style={{ height: "100%", ...style }} data-call-state={session.state}>{children}</div>
    </RoomContext.Provider>
  );
}
