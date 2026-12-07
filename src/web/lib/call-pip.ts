/**
 * Browser Picture-in-Picture (Document PiP + Video PiP + Safari presentationMode fallback) and MediaSession controls.
 * Singleton lifecycle ensures full <-> dock switches keep PiP intact and call end / sign-out closes PiP cleanly.
 */
import { RoomEvent, Track, type Room, type TrackPublication } from "livekit-client";
import { registerCallPipCleanup } from "./call-session-meet";
import { toastError } from "./toast-lazy";

function reportMediaToggleError(kind: "microphone" | "camera", err: unknown): void {
  const detail = err instanceof Error && err.message ? err.message : undefined;
  toastError(detail ? `Could not switch ${kind}: ${detail}` : `Could not switch ${kind}. Check your browser permissions.`);
}

type DocPipApi = {
  window?: Window | null;
  requestWindow(opts?: { width?: number; height?: number; disallowReturnToOpener?: boolean }): Promise<Window>;
};
type DocPipWindow = Window & { documentPictureInPicture?: DocPipApi };
type SafariVideo = HTMLVideoElement & {
  webkitSupportsPresentationMode?: (mode: string) => boolean;
  webkitSetPresentationMode?: (mode: "inline" | "picture-in-picture") => void;
  webkitPresentationMode?: string;
};

let activeDocWin: Window | null = null;
let docCleanup: (() => void) | null = null;
const pipListeners = new Set<() => void>();
const notifyPip = () => { for (const f of pipListeners) f(); };

export function subscribePipChange(fn: () => void): () => void {
  pipListeners.add(fn);
  return () => { pipListeners.delete(fn); };
}

export function getActivePipWindow(): Window | null {
  if (activeDocWin && !activeDocWin.closed) return activeDocWin;
  const hostWin = typeof window !== "undefined" ? (window as DocPipWindow).documentPictureInPicture?.window : null;
  if (hostWin && !hostWin.closed) {
    activeDocWin = hostWin;
    return hostWin;
  }
  activeDocWin = null;
  return null;
}

export function isAnyPipActive(): boolean {
  if (typeof document === "undefined") return false;
  if (document.pictureInPictureElement) return true;
  const vids = document.querySelectorAll<SafariVideo>("video");
  for (const v of vids) {
    if (v.webkitPresentationMode === "picture-in-picture") return true;
  }
  return !!getActivePipWindow();
}

export function closeActiveCallPip(): void {
  docCleanup?.();
  docCleanup = null;
  const w = getActivePipWindow();
  if (w) {
    try { w.close(); } catch { /* ignore */ }
  }
  activeDocWin = null;
  if (typeof document !== "undefined") {
    if (document.pictureInPictureElement && typeof document.exitPictureInPicture === "function") {
      void document.exitPictureInPicture().catch(() => undefined);
    }
    const vids = document.querySelectorAll<SafariVideo>("video");
    for (const v of vids) {
      if (v.webkitPresentationMode === "picture-in-picture" && typeof v.webkitSetPresentationMode === "function") {
        try { v.webkitSetPresentationMode("inline"); } catch { /* ignore */ }
      }
    }
  }
  notifyPip();
}

registerCallPipCleanup(closeActiveCallPip);

function isPlayablePipVideo(v: HTMLVideoElement | null | undefined): v is HTMLVideoElement {
  return !!v && !v.disablePictureInPicture && !v.closest("[data-dock-mini]") && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0;
}

export function findBestPipVideo(root?: HTMLElement | null): HTMLVideoElement | null {
  const scope: ParentNode | null = root ?? (typeof document !== "undefined" ? document.querySelector("[data-testid=call-screen], [data-testid=call-dock]") : null);
  if (!scope) return null;
  const candidates = [
    ...Array.from(scope.querySelectorAll<HTMLVideoElement>("[data-lk-source='screen_share'] video")),
    ...Array.from(scope.querySelectorAll<HTMLVideoElement>("[data-lk-speaking='true'] video")),
    ...Array.from(scope.querySelectorAll<HTMLVideoElement>("[data-lk-local-participant='false'] video")),
    ...Array.from(scope.querySelectorAll<HTMLVideoElement>("[data-lk-source='camera'] video")),
    ...Array.from(scope.querySelectorAll<HTMLVideoElement>("video")),
  ];
  for (const v of candidates) {
    if (isPlayablePipVideo(v)) return v;
  }
  return null;
}

function selectRoomVideoTrack(room: Room): { pub: TrackPublication; label: string } | null {
  const remotes = Array.from(room.remoteParticipants.values());
  for (const p of remotes) {
    for (const pub of p.videoTrackPublications.values()) {
      if (pub.source === Track.Source.ScreenShare && !pub.isMuted && pub.track) {
        return { pub, label: `${p.name || p.identity} (Screen)` };
      }
    }
  }
  const speaker = remotes.find((p) => p.isSpeaking);
  if (speaker) {
    for (const pub of speaker.videoTrackPublications.values()) {
      if (!pub.isMuted && pub.track) return { pub, label: speaker.name || speaker.identity };
    }
  }
  for (const p of remotes) {
    for (const pub of p.videoTrackPublications.values()) {
      if (!pub.isMuted && pub.track) return { pub, label: p.name || p.identity };
    }
  }
  for (const pub of room.localParticipant.videoTrackPublications.values()) {
    if (!pub.isMuted && pub.track) return { pub, label: `${room.localParticipant.name || "You"}` };
  }
  return null;
}

export async function toggleCallPip({
  room,
  root,
  title = "Call in progress",
  onLeave,
}: {
  room?: Room | null;
  root?: HTMLElement | null;
  title?: string;
  onLeave?: () => void;
}): Promise<boolean> {
  if (isAnyPipActive()) {
    closeActiveCallPip();
    return false;
  }

  const dpip = typeof window !== "undefined" ? (window as DocPipWindow).documentPictureInPicture : undefined;
  if (dpip?.requestWindow) {
    try {
      const win = await dpip.requestWindow({ width: 340, height: 230, disallowReturnToOpener: false });
      activeDocWin = win;
      win.document.title = title;
      win.document.body.style.cssText =
        "margin:0;background:#0f1117;color:#f5f7fb;font-family:system-ui,-apple-system,sans-serif;display:flex;flex-direction:column;height:100vh;overflow:hidden;user-select:none;";

      const stage = win.document.createElement("div");
      stage.style.cssText = "position:relative;flex:1;min-height:0;background:#10131a;display:flex;align-items:center;justify-content:center;overflow:hidden;";

      const vid = win.document.createElement("video");
      vid.autoplay = true;
      vid.playsInline = true;
      vid.muted = true;
      vid.style.cssText = "width:100%;height:100%;object-fit:cover;display:none;";

      const fallback = win.document.createElement("div");
      fallback.style.cssText = "display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:12px;text-align:center;";
      const badge = win.document.createElement("div");
      badge.style.cssText = "width:48px;height:48px;border-radius:9999px;background:rgba(59,130,246,0.22);border:1px solid rgba(255,255,255,0.18);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:16px;";
      badge.textContent = (title.trim()[0] || "M").toUpperCase();
      const sub = win.document.createElement("div");
      sub.style.cssText = "font-size:12px;color:#c9d1df;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
      sub.textContent = title;
      fallback.append(badge, sub);

      const chip = win.document.createElement("div");
      chip.style.cssText = "position:absolute;left:8px;top:8px;display:inline-flex;align-items:center;gap:6px;background:rgba(15,17,23,0.78);backdrop-filter:blur(8px);padding:3px 9px;border-radius:9999px;font-size:11px;font-weight:600;max-width:calc(100% - 16px);";
      const dot = win.document.createElement("span");
      dot.style.cssText = "width:7px;height:7px;border-radius:9999px;background:#30d158;flex-shrink:0;";
      const chipText = win.document.createElement("span");
      chipText.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
      chipText.textContent = title;
      chip.append(dot, chipText);
      stage.append(vid, fallback, chip);

      const bar = win.document.createElement("div");
      bar.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:6px;padding:8px 10px;background:#14171f;border-top:1px solid rgba(255,255,255,0.1);flex-shrink:0;";

      const btnBase = "border:0;border-radius:9999px;padding:6px 10px;font-size:12px;font-weight:600;cursor:pointer;color:#f5f7fb;background:rgba(255,255,255,0.12);";
      const micBtn = win.document.createElement("button");
      micBtn.type = "button";
      const camBtn = win.document.createElement("button");
      camBtn.type = "button";
      const backBtn = win.document.createElement("button");
      backBtn.type = "button";
      backBtn.textContent = "Return";
      backBtn.style.cssText = "border:0;border-radius:9999px;padding:6px 10px;font-size:12px;font-weight:600;cursor:pointer;color:#fff;background:#0071e3;";
      const leaveBtn = win.document.createElement("button");
      leaveBtn.type = "button";
      leaveBtn.textContent = "Leave";
      leaveBtn.style.cssText = "border:0;border-radius:9999px;padding:6px 10px;font-size:12px;font-weight:600;cursor:pointer;color:#fff;background:#dc2626;";

      const leftGroup = win.document.createElement("div");
      leftGroup.style.cssText = "display:flex;align-items:center;gap:6px;";
      const rightGroup = win.document.createElement("div");
      rightGroup.style.cssText = "display:flex;align-items:center;gap:6px;";
      leftGroup.append(micBtn, camBtn);
      if (onLeave) rightGroup.append(backBtn, leaveBtn);
      else rightGroup.append(backBtn);
      bar.append(leftGroup, rightGroup);

      win.document.body.replaceChildren(stage, bar);

      let attachedPub: TrackPublication | null = null;
      const syncRoom = () => {
        if (!room) {
          micBtn.style.display = "none";
          camBtn.style.display = "none";
          return;
        }
        const canPublish = room.localParticipant.permissions?.canPublish !== false;
        micBtn.disabled = !canPublish;
        camBtn.disabled = !canPublish;
        const disabledStyle = canPublish ? "" : "opacity:0.5;cursor:not-allowed;";
        const micOn = room.localParticipant.isMicrophoneEnabled;
        const camOn = room.localParticipant.isCameraEnabled;
        micBtn.textContent = micOn ? "Mic on" : "Muted";
        micBtn.style.cssText = btnBase + (micOn ? "" : "background:#dc2626;color:#fff;") + disabledStyle;
        camBtn.textContent = camOn ? "Cam on" : "Cam off";
        camBtn.style.cssText = btnBase + (camOn ? "" : "opacity:0.75;") + disabledStyle;

        const next = selectRoomVideoTrack(room);
        if (attachedPub?.track && attachedPub !== next?.pub) {
          try { attachedPub.track.detach(vid); } catch { /* ignore */ }
          attachedPub = null;
        }
        if (next?.pub.track) {
          if (attachedPub !== next.pub) {
            next.pub.track.attach(vid);
            attachedPub = next.pub;
          }
          vid.style.display = "block";
          fallback.style.display = "none";
          chipText.textContent = `${next.label} · ${title}`;
        } else {
          vid.style.display = "none";
          fallback.style.display = "flex";
          const total = room.remoteParticipants.size + 1;
          sub.textContent = `${total} ${total === 1 ? "person" : "people"} in call`;
          chipText.textContent = title;
        }
      };

      micBtn.onclick = () => {
        if (!room) return;
        void room.localParticipant.setMicrophoneEnabled(!room.localParticipant.isMicrophoneEnabled).catch((err) => reportMediaToggleError("microphone", err));
      };
      camBtn.onclick = () => {
        if (!room) return;
        void room.localParticipant.setCameraEnabled(!room.localParticipant.isCameraEnabled).catch((err) => reportMediaToggleError("camera", err));
      };
      backBtn.onclick = () => {
        try { window.focus(); } catch { /* ignore */ }
        closeActiveCallPip();
      };
      leaveBtn.onclick = () => {
        closeActiveCallPip();
        onLeave?.();
      };

      if (room) {
        const events: RoomEvent[] = [
          RoomEvent.ActiveSpeakersChanged,
          RoomEvent.TrackSubscribed,
          RoomEvent.TrackUnsubscribed,
          RoomEvent.TrackMuted,
          RoomEvent.TrackUnmuted,
          RoomEvent.LocalTrackPublished,
          RoomEvent.LocalTrackUnpublished,
          RoomEvent.ParticipantConnected,
          RoomEvent.ParticipantDisconnected,
        ];
        for (const ev of events) room.on(ev, syncRoom);
        docCleanup = () => {
          for (const ev of events) room.off(ev, syncRoom);
          if (attachedPub?.track) {
            try { attachedPub.track.detach(vid); } catch { /* ignore */ }
          }
          attachedPub = null;
        };
      } else {
        docCleanup = null;
      }

      win.addEventListener("pagehide", () => {
        docCleanup?.();
        docCleanup = null;
        activeDocWin = null;
        notifyPip();
      });

      syncRoom();
      notifyPip();
      return true;
    } catch {
      activeDocWin = null;
      docCleanup?.();
      docCleanup = null;
    }
  }

  const pick = findBestPipVideo(root) as SafariVideo | null;
  if (pick) {
    if ("pictureInPictureEnabled" in document && document.pictureInPictureEnabled && typeof pick.requestPictureInPicture === "function") {
      try {
        await pick.requestPictureInPicture();
        notifyPip();
        return true;
      } catch {
        return false;
      }
    }
    if (pick.webkitSupportsPresentationMode?.("picture-in-picture") && typeof pick.webkitSetPresentationMode === "function") {
      try {
        pick.webkitSetPresentationMode("picture-in-picture");
        notifyPip();
        return true;
      } catch {
        return false;
      }
    }
  }
  return false;
}

/** Registers OS-level MediaSession controls (mute mic, toggle cam, hang up) for active calls. */
export function bindCallMediaSession(room: Room, title: string, onLeave: () => void): () => void {
  if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return () => undefined;
  const ms = navigator.mediaSession as MediaSession & {
    setMicrophoneActive?: (active: boolean) => Promise<void> | void;
    setCameraActive?: (active: boolean) => Promise<void> | void;
  };
  try {
    if (typeof MediaMetadata !== "undefined") {
      ms.metadata = new MediaMetadata({ title, artist: "Multies Call" });
    }
  } catch { /* ignore */ }

  const setHandler = (action: string, handler: MediaSessionActionHandler | null) => {
    try { ms.setActionHandler(action as MediaSessionAction, handler); } catch { /* unsupported in browser */ }
  };

  setHandler("togglemicrophone", () => {
    void room.localParticipant.setMicrophoneEnabled(!room.localParticipant.isMicrophoneEnabled).catch((err) => reportMediaToggleError("microphone", err));
  });
  setHandler("togglecamera", () => {
    void room.localParticipant.setCameraEnabled(!room.localParticipant.isCameraEnabled).catch((err) => reportMediaToggleError("camera", err));
  });
  setHandler("hangup", () => {
    onLeave();
  });

  const sync = () => {
    try { ms.setMicrophoneActive?.(room.localParticipant.isMicrophoneEnabled); } catch { /* ignore */ }
    try { ms.setCameraActive?.(room.localParticipant.isCameraEnabled); } catch { /* ignore */ }
  };
  const evs: RoomEvent[] = [
    RoomEvent.TrackMuted,
    RoomEvent.TrackUnmuted,
    RoomEvent.LocalTrackPublished,
    RoomEvent.LocalTrackUnpublished,
  ];
  for (const ev of evs) room.on(ev, sync);
  sync();

  return () => {
    for (const ev of evs) room.off(ev, sync);
    setHandler("togglemicrophone", null);
    setHandler("togglecamera", null);
    setHandler("hangup", null);
    try { ms.metadata = null; } catch { /* ignore */ }
  };
}
