/**
 * Call lifecycle guards and cross-tab ring election.
 * Pure, framework-free helpers so reconnects after laptop sleep/wake never start
 * phantom calls and multiple open tabs never ring simultaneously.
 */

export type CallLifecyclePhase =
  | "idle"
  | "joining"
  | "active"
  | "retry_wait"
  | "checking"
  | "leaving"
  | "failed";

export type RejoinRefusalReason =
  | "device_suspended"
  | "terminal_disconnect"
  | "call_ended"
  | "call_replaced"
  | "call_unknown"
  | "lookup_failed";

export interface RejoinTimingCheck {
  ok: boolean;
  reason?: "device_suspended";
  driftMs: number;
}

/**
 * Maximum wall-clock drift allowed between scheduling a rejoin attempt and executing it.
 * Uses Date.now() (wall clock) rather than performance.now() because performance.now()
 * pauses while a laptop sleeps.
 */
export const MAX_REJOIN_DRIFT_MS = 10_000;

/**
 * Verifies that a scheduled auto-rejoin did not wake up long after laptop sleep or clock rollback.
 */
export function checkAutoRejoinTiming(
  scheduledAtMs: number,
  expectedDelayMs: number,
  nowMs = Date.now(),
): RejoinTimingCheck {
  const dueAt = scheduledAtMs + Math.max(0, expectedDelayMs);
  const driftMs = nowMs - dueAt;
  if (nowMs < scheduledAtMs || driftMs > MAX_REJOIN_DRIFT_MS) {
    return { ok: false, reason: "device_suspended", driftMs };
  }
  return { ok: true, driftMs };
}

/** Disconnect reasons that must never trigger an automatic rejoin. */
const TERMINAL_REASONS = new Set([
  "client_initiated",
  "duplicate_identity",
  "participant_removed",
  "room_deleted",
  "room_closed",
]);

export function shouldAttemptRejoin(reason: string | undefined | null): boolean {
  if (!reason) return true;
  return !TERMINAL_REASONS.has(reason.trim().toLowerCase().replace(/[\s-]+/g, "_"));
}

/**
 * Verifies via a non-creating server lookup that the exact dropped call is still active.
 */
export async function verifyPinnedCallActive(
  droppedMeetingId: string | null | undefined,
  lookup: (meetingId: string) => Promise<{ active: boolean; currentId?: string | null }>,
): Promise<{ ok: boolean; reason?: RejoinRefusalReason }> {
  const id = (droppedMeetingId ?? "").trim().toLowerCase();
  if (!id) return { ok: false, reason: "call_unknown" };
  try {
    const res = await lookup(id);
    if (!res.active) return { ok: false, reason: "call_ended" };
    if (res.currentId && res.currentId.trim().toLowerCase() !== id) {
      return { ok: false, reason: "call_replaced" };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: "lookup_failed" };
  }
}

/**
 * Bounded memory of calls the user explicitly left so stale reconnect events never re-adopt them.
 */
export class EndedCallRegistry {
  private readonly ids: string[] = [];
  constructor(private readonly max = 20) {}

  markEnded(meetingId: string) {
    const norm = meetingId.trim().toLowerCase();
    if (!norm) return;
    const idx = this.ids.indexOf(norm);
    if (idx >= 0) this.ids.splice(idx, 1);
    this.ids.push(norm);
    if (this.ids.length > this.max) this.ids.shift();
  }

  hasEnded(meetingId: string): boolean {
    return this.ids.includes(meetingId.trim().toLowerCase());
  }

  clear(meetingId?: string) {
    if (!meetingId) {
      this.ids.length = 0;
      return;
    }
    const norm = meetingId.trim().toLowerCase();
    const idx = this.ids.indexOf(norm);
    if (idx >= 0) this.ids.splice(idx, 1);
  }
}

export interface RingClaim {
  callId: string;
  tabId: string;
  claimedAt: number;
  audible: boolean;
}

/**
 * Deterministic total order for ring election across tabs:
 * audible tabs beat silent tabs, then earliest claim timestamp, then lexical tabId.
 */
export function pickRingWinner(claims: RingClaim[]): RingClaim | null {
  if (!claims.length) return null;
  const sorted = [...claims].sort((a, b) => {
    if (a.audible !== b.audible) return a.audible ? -1 : 1;
    if (a.claimedAt !== b.claimedAt) return a.claimedAt - b.claimedAt;
    return a.tabId.localeCompare(b.tabId);
  });
  return sorted[0] ?? null;
}

const RING_CHANNEL = "multies-call-ring";

/**
 * Coordinates incoming call ringing across open browser tabs so only one tab plays audio.
 */
export function createRingCoordinator(
  callId: string,
  opts: { audible?: boolean; tabId?: string; onDecision?: (winner: boolean) => void } = {},
) {
  const tabId = opts.tabId ?? (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `tab_${Math.random().toString(36).slice(2)}`);
  const claim: RingClaim = {
    callId: callId.toLowerCase(),
    tabId,
    claimedAt: Date.now(),
    audible: opts.audible !== false,
  };
  const peers = new Map<string, RingClaim>([[tabId, claim]]);
  let closed = false;
  let ch: BroadcastChannel | null = null;

  const evaluate = () => {
    if (closed) return false;
    const active = [...peers.values()].filter((c) => c.callId === claim.callId);
    const winner = pickRingWinner(active)?.tabId === tabId;
    opts.onDecision?.(winner);
    return winner;
  };

  if (typeof BroadcastChannel !== "undefined") {
    try {
      ch = new BroadcastChannel(RING_CHANNEL);
      ch.onmessage = (ev) => {
        const msg = ev.data as { type?: string; claim?: RingClaim; callId?: string; tabId?: string } | null;
        if (!msg || closed) return;
        if (msg.type === "claim" && msg.claim?.callId === claim.callId) {
          peers.set(msg.claim.tabId, msg.claim);
          if (msg.claim.tabId !== tabId) {
            ch?.postMessage({ type: "ack", claim });
          }
          evaluate();
        } else if (msg.type === "ack" && msg.claim?.callId === claim.callId) {
          peers.set(msg.claim.tabId, msg.claim);
          evaluate();
        } else if (msg.type === "release" && msg.tabId && msg.callId === claim.callId) {
          peers.delete(msg.tabId);
          evaluate();
        }
      };
      ch.postMessage({ type: "claim", claim });
    } catch {
      ch = null;
    }
  }

  evaluate();

  return {
    tabId,
    isWinner: evaluate,
    release() {
      if (closed) return;
      closed = true;
      try {
        ch?.postMessage({ type: "release", callId: claim.callId, tabId });
        ch?.close();
      } catch {
        // ignore channel close failure
      }
      peers.clear();
    },
  };
}
