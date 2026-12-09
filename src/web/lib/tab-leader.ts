export type TabLeaderMessage =
  | { type: "changes"; cursor: number }
  | { type: "resync" };

export interface BroadcastChannelLike {
  postMessage(msg: unknown): void;
  close(): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
}

export interface LockManagerLike {
  request(
    name: string,
    cb: () => Promise<void>,
  ): Promise<void>;
}

export interface TabLeaderOptions {
  channelName?: string;
  lockName?: string;
  onBecomeLeader?: () => void;
  onLoseLeader?: () => void;
  onMessage?: (msg: TabLeaderMessage) => void;
  channelFactory?: (name: string) => BroadcastChannelLike;
  locks?: LockManagerLike | null;
}

/**
 * Coordinates WebSocket connections across multiple browser tabs on the same origin.
 * Only the lock-holding leader tab opens the upstream socket and fans out cursor
 * notifications over BroadcastChannel; followers apply received cursors without
 * opening duplicate connections. Falls back to standalone leader mode when Web Locks
 * or BroadcastChannel are unavailable (SSR, Node tests, restricted contexts).
 */
export class TabLeader {
  private readonly channelName: string;
  private readonly lockName: string;
  private channel: BroadcastChannelLike | null = null;
  private started = false;
  private leader = false;
  private releaseLock: (() => void) | null = null;

  constructor(private readonly opts: TabLeaderOptions = {}) {
    this.channelName = opts.channelName ?? "multies-live-sync";
    this.lockName = opts.lockName ?? "multies-live-leader";
  }

  start() {
    if (this.started) return;
    this.started = true;

    const makeChannel =
      this.opts.channelFactory ??
      (typeof BroadcastChannel !== "undefined"
        ? (name: string) => new BroadcastChannel(name) as unknown as BroadcastChannelLike
        : null);
    if (makeChannel) {
      try {
        const ch = makeChannel(this.channelName);
        ch.onmessage = (ev) => {
          const msg = parseLeaderMessage(ev?.data);
          if (!msg || this.leader) return;
          this.opts.onMessage?.(msg);
        };
        this.channel = ch;
      } catch {
        this.channel = null;
      }
    }

    const locks =
      this.opts.locks !== undefined
        ? this.opts.locks
        : typeof navigator !== "undefined" && "locks" in navigator
          ? ((navigator as Navigator & { locks?: LockManagerLike }).locks ?? null)
          : null;

    if (!locks || typeof locks.request !== "function") {
      this.becomeLeader();
      return;
    }

    void locks.request(this.lockName, async () => {
      if (!this.started) return;
      this.becomeLeader();
      await new Promise<void>((resolve) => {
        this.releaseLock = resolve;
      });
    }).catch(() => {
      // Fall back cleanly if locks API rejects in a restricted frame.
      if (this.started && !this.leader) this.becomeLeader();
    });
  }

  stop() {
    if (!this.started) return;
    this.started = false;
    const wasLeader = this.leader;
    this.leader = false;
    this.releaseLock?.();
    this.releaseLock = null;
    try {
      this.channel?.close();
    } catch {
      /* ignore close errors */
    }
    this.channel = null;
    if (wasLeader) this.opts.onLoseLeader?.();
  }

  isLeader() {
    return this.leader;
  }

  broadcast(msg: TabLeaderMessage) {
    if (!this.leader || !this.channel) return;
    try {
      this.channel.postMessage(msg);
    } catch {
      /* ignore closed channel */
    }
  }

  private becomeLeader() {
    if (!this.started || this.leader) return;
    this.leader = true;
    this.opts.onBecomeLeader?.();
  }
}

function parseLeaderMessage(raw: unknown): TabLeaderMessage | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.type === "resync") return { type: "resync" };
  if (r.type === "changes" && typeof r.cursor === "number" && Number.isFinite(r.cursor)) {
    return { type: "changes", cursor: r.cursor };
  }
  return null;
}
