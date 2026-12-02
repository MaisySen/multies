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

const leftTimers = new Map<string, number>();

/** Tells the server this app left the call, a moment after hanging up, so an empty room ends the call once. */
export function reportLeft(meetingId: string) {
  const prev = leftTimers.get(meetingId);
  if (prev !== undefined) window.clearTimeout(prev);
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
  const existing = sessionFor(o.meetingId);
  if (existing) return startCallSession({ ...o, connection: existing.connection }).session;
  const media = roomMedia(o.prefs ?? loadPrefs());
  const room = new Room(media.options);
  const { session, replaced } = startCallSession({ ...o, connection: room });
  if (replaced && replaced.kind !== "room") reportLeft(replaced.meetingId);

  let connected = false;
  const onConnected = () => {
    connected = true;
    setCallState(room, "connected");
  };
  const onReconnecting = () => {
    setCallState(room, "reconnecting");
  };
  const onReconnected = () => {
    connected = true;
    setCallState(room, "connected");
  };
  const onDisconnected = () => {
    room.off(RoomEvent.Connected, onConnected);
    room.off(RoomEvent.Reconnecting, onReconnecting);
    room.off(RoomEvent.Reconnected, onReconnected);
    room.off(RoomEvent.Disconnected, onDisconnected);
    stopLocalRoomTracks(room);
    const s = getCallSession();
    if (!s || s.connection !== room) return; // hung up here: already handled
    if (connected) {
      endCallSession(s.meetingId);
      if (s.kind !== "room") reportLeft(s.meetingId);
    } else {
      setCallState(room, "failed", "disconnected");
    }
  };

  room.on(RoomEvent.Connected, onConnected);
  room.on(RoomEvent.Reconnecting, onReconnecting);
  room.on(RoomEvent.Reconnected, onReconnected);
  room.on(RoomEvent.Disconnected, onDisconnected);

  room.connect(o.join.url, o.join.token)
    .then(async () => {
      if (getCallSession()?.connection !== room) {
        stopLocalRoomTracks(room);
        void room.disconnect();
        return;
      }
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

/** Leave: hang up, forget the call, and tell the server (unless permanent room). */
export function leaveCall(meetingId: string) {
  const active = getCallSession();
  if (active?.meetingId === meetingId) stopLocalRoomTracks(active.connection as Room);
  const ended = endCallSession(meetingId);
  if (ended && ended.kind !== "room") reportLeft(meetingId);
}

/** The call's room for everything inside (the video grid, controls, recording, the lobby list). */
export function CallStage({ session, className, style, children }: { session: CallSession; className?: string; style?: CSSProperties; children: ReactNode }) {
  return (
    <RoomContext.Provider value={session.connection as Room}>
      <div className={cn("lk-room-container", className)} data-lk-theme="default" style={{ height: "100%", ...style }} data-call-state={session.state}>{children}</div>
    </RoomContext.Provider>
  );
}
