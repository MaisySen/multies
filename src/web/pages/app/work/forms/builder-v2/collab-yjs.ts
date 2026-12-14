/**
 * Multiplayer form studio collaboration backed by Yjs and Multies' DocRoom Durable Object.
 * Connects a Y.Doc (Y.Text "definition") over WebSocket to /api/collab/doc/form_${formId}
 * with bounded reconnect, local-first offline fallback, and live peer presence count.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import type { FormDefinitionV2 } from "@/shared/form-engine-v2";

export type FormCollabStatus = "connecting" | "connected" | "offline";

export interface FormCollabHandle {
  status: FormCollabStatus;
  /** Total active peers in the studio room (minimum 1 for local session). */
  peerCount: number;
  /** Remote peers currently connected besides this tab. */
  remotePeers: number;
  /** Broadcast a local FormDefinitionV2 change to connected peers and local Y.Text. */
  broadcastDefinition: (next: FormDefinitionV2) => void;
}

const LOCAL_ORIGIN = "form-studio-local";
const SEED_ORIGIN = "form-studio-seed";
const TEXT_KEY = "definition";
const MAX_BACKOFF_MS = 5_000;
const INITIAL_CONNECT_FALLBACK_MS = 4_000;

function parseDefinitionText(raw: string): FormDefinitionV2 | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      (parsed as { schemaVersion?: unknown }).schemaVersion === 2 &&
      Array.isArray((parsed as { blocks?: unknown }).blocks)
    ) {
      return parsed as FormDefinitionV2;
    }
  } catch {
    // Ignore partially merged or malformed intermediate text.
  }
  return null;
}

function writeYText(ydoc: Y.Doc, ytext: Y.Text, json: string, origin: string) {
  if (ytext.toString() === json) return;
  ydoc.transact(() => {
    if (ytext.length > 0) ytext.delete(0, ytext.length);
    ytext.insert(0, json);
  }, origin);
}

export function useFormCollab(
  formId: string,
  initialDef: FormDefinitionV2,
  onRemoteChange: (def: FormDefinitionV2) => void,
): FormCollabHandle {
  const [status, setStatus] = useState<FormCollabStatus>("connecting");
  const [peerCount, setPeerCount] = useState(1);

  const onRemoteRef = useRef(onRemoteChange);
  onRemoteRef.current = onRemoteChange;

  const initialDefRef = useRef(initialDef);
  initialDefRef.current = initialDef;

  const ydocRef = useRef<Y.Doc | null>(null);
  const ytextRef = useRef<Y.Text | null>(null);
  const lastJsonRef = useRef<string>("");

  const broadcastDefinition = useCallback((next: FormDefinitionV2) => {
    const json = JSON.stringify(next);
    if (json === lastJsonRef.current) return;
    lastJsonRef.current = json;
    const ydoc = ydocRef.current;
    const ytext = ytextRef.current;
    if (ydoc && ytext) {
      writeYText(ydoc, ytext, json, LOCAL_ORIGIN);
    }
  }, []);

  useEffect(() => {
    if (!formId) {
      setStatus("offline");
      setPeerCount(1);
      return;
    }

    const ydoc = new Y.Doc();
    const ytext = ydoc.getText(TEXT_KEY);
    ydocRef.current = ydoc;
    ytextRef.current = ytext;

    const initialJson = JSON.stringify(initialDefRef.current);
    lastJsonRef.current = initialJson;

    const handleTextChange = (_event: Y.YTextEvent, tx: Y.Transaction) => {
      if (tx.origin === LOCAL_ORIGIN || tx.origin === SEED_ORIGIN) return;
      const raw = ytext.toString();
      if (!raw || raw === lastJsonRef.current) return;
      const parsed = parseDefinitionText(raw);
      if (!parsed) return;
      lastJsonRef.current = raw;
      onRemoteRef.current(parsed);
    };

    ytext.observe(handleTextChange);

    // Local-first fallback when WebSocket or window is unavailable (SSR / tests / offline).
    if (typeof window === "undefined" || typeof WebSocket === "undefined") {
      writeYText(ydoc, ytext, initialJson, SEED_ORIGIN);
      setStatus("offline");
      setPeerCount(1);
      return () => {
        ytext.unobserve(handleTextChange);
        ydoc.destroy();
        ydocRef.current = null;
        ytextRef.current = null;
      };
    }

    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    const baseUrl = `${proto}://${window.location.host}/api/collab/doc`;
    const roomName = `form_${encodeURIComponent(formId)}`;

    let provider: WebsocketProvider | null = null;
    try {
      provider = new WebsocketProvider(baseUrl, roomName, ydoc, {
        connect: navigator.onLine !== false,
        disableBc: false,
        maxBackoffTime: MAX_BACKOFF_MS,
      });
    } catch {
      writeYText(ydoc, ytext, initialJson, SEED_ORIGIN);
      setStatus("offline");
      setPeerCount(1);
      return () => {
        ytext.unobserve(handleTextChange);
        ydoc.destroy();
        ydocRef.current = null;
        ytextRef.current = null;
      };
    }

    provider.awareness.setLocalStateField("studio", {
      formId,
      joinedAt: Date.now(),
    });

    const updatePeers = () => {
      if (!provider) return;
      const count = provider.awareness.getStates().size;
      setPeerCount(Math.max(1, count));
    };

    const seedIfRoomEmpty = () => {
      if (ytext.length === 0) {
        writeYText(ydoc, ytext, lastJsonRef.current || initialJson, SEED_ORIGIN);
      } else {
        const remote = parseDefinitionText(ytext.toString());
        if (remote) {
          const remoteJson = JSON.stringify(remote);
          if (remoteJson !== lastJsonRef.current) {
            lastJsonRef.current = remoteJson;
            onRemoteRef.current(remote);
          }
        }
      }
    };

    let everConnected = false;
    let initialFailures = 0;
    let gaveUpRealtime = false;

    const dropToLocalOffline = () => {
      if (gaveUpRealtime) return;
      gaveUpRealtime = true;
      if (ytext.length === 0) {
        writeYText(ydoc, ytext, lastJsonRef.current || initialJson, SEED_ORIGIN);
      }
      setStatus("offline");
      setPeerCount(1);
      provider?.disconnect();
    };

    const onSync = (synced: boolean) => {
      if (!synced) return;
      everConnected = true;
      setStatus("connected");
      seedIfRoomEmpty();
      updatePeers();
    };

    const onStatus = (ev: { status: string }) => {
      if (ev.status === "connected") {
        everConnected = true;
        setStatus("connected");
        updatePeers();
      } else if (ev.status === "connecting") {
        if (gaveUpRealtime) return;
        setStatus("connecting");
      } else {
        setStatus("offline");
        setPeerCount(1);
      }
    };

    const onConnectionError = () => {
      if (everConnected) return;
      initialFailures += 1;
      if (initialFailures >= 2) {
        dropToLocalOffline();
      }
    };

    const onConnectionClose = () => {
      if (everConnected) return;
      initialFailures += 1;
      if (initialFailures >= 2) {
        dropToLocalOffline();
      }
    };

    const onOffline = () => {
      setStatus("offline");
      setPeerCount(1);
      if (ytext.length === 0) {
        writeYText(ydoc, ytext, lastJsonRef.current || initialJson, SEED_ORIGIN);
      }
      provider?.disconnect();
    };

    const onOnline = () => {
      if (gaveUpRealtime) return;
      setStatus("connecting");
      provider?.connect();
    };

    provider.on("sync", onSync);
    provider.on("status", onStatus);
    provider.on("connection-error", onConnectionError);
    provider.on("connection-close", onConnectionClose);
    provider.awareness.on("change", updatePeers);
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);

    // If initial WebSocket handshake is slow or unavailable, seed locally and stop retrying so editing stays quiet.
    const fallbackTimer = window.setTimeout(() => {
      if (ytext.length === 0) {
        writeYText(ydoc, ytext, lastJsonRef.current || initialJson, SEED_ORIGIN);
      }
      if (!everConnected && !provider?.wsconnected) {
        dropToLocalOffline();
      }
    }, INITIAL_CONNECT_FALLBACK_MS);

    return () => {
      window.clearTimeout(fallbackTimer);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      provider?.awareness.off("change", updatePeers);
      provider?.off("sync", onSync);
      provider?.off("status", onStatus);
      provider?.off("connection-error", onConnectionError);
      provider?.off("connection-close", onConnectionClose);
      ytext.unobserve(handleTextChange);
      provider?.destroy();
      ydoc.destroy();
      ydocRef.current = null;
      ytextRef.current = null;
    };
  }, [formId]);

  return {
    status,
    peerCount,
    remotePeers: Math.max(0, peerCount - 1),
    broadcastDefinition,
  };
}
