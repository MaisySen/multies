import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "@/server/config";
import { TabLeader, type BroadcastChannelLike, type LockManagerLike } from "@/web/lib/tab-leader";
import {
  copyKey,
  ensureOfflineWitness,
  type OfflineStore,
  type StoredCopy,
  wipeOfflineLists,
} from "@/web/lib/offline-lists";
import { detectInAppBrowser } from "@/web/lib/in-app-browser";
import { captureFirstTouchAttribution, getFirstTouchAttribution, type StorageLike } from "@/web/lib/marketing-funnel";
import { estimateTeamSavings, GENERIC_TOOL_CATEGORIES } from "@/web/components/marketing/cost-calculator";
// @ts-expect-error ESM bridge helper tested directly
import { listSafeDirectory, resolveSafePath } from "../packages/multies-bridge/src/roots.mjs";

function makeMemStore(): OfflineStore {
  const m = new Map<string, StoredCopy>();
  return {
    async get(k) { return m.get(k); },
    async put(v) { m.set(v.key, v); },
    async delete(k) { m.delete(k); },
    async all() { return [...m.values()]; },
    async clear() { m.clear(); },
  };
}

function makeMemStorage(): StorageLike {
  const m = new Map<string, string>();
  return {
    getItem(k) { return m.get(k) ?? null; },
    setItem(k, v) { m.set(k, v); },
    removeItem(k) { m.delete(k); },
  };
}

describe("Wave 4: Tab Leader, Cache Witness, Mnet Staging/CLI & Funnel", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("elects one leader tab via locks and forwards cursor updates over BroadcastChannel", async () => {
    const channels: BroadcastChannelLike[] = [];
    const makeChannel = (): BroadcastChannelLike => {
      const ch: BroadcastChannelLike = {
        onmessage: null,
        postMessage(msg) {
          for (const peer of channels) {
            if (peer !== ch) peer.onmessage?.({ data: msg });
          }
        },
        close() {},
      };
      channels.push(ch);
      return ch;
    };

    let held = false;
    const queue: Array<() => Promise<void>> = [];
    const locks: LockManagerLike = {
      async request(_name, cb) {
        if (!held) {
          held = true;
          await cb();
          held = false;
          const next = queue.shift();
          if (next) void next();
        } else {
          await new Promise<void>((res) => queue.push(async () => { await cb(); res(); }));
        }
      },
    };

    let leaderCount = 0;
    const followerCursors: number[] = [];
    const t1 = new TabLeader({
      channelFactory: makeChannel,
      locks,
      onBecomeLeader: () => { leaderCount++; },
    });
    const t2 = new TabLeader({
      channelFactory: makeChannel,
      locks,
      onBecomeLeader: () => { leaderCount++; },
      onMessage: (m) => { if (m.type === "changes") followerCursors.push(m.cursor); },
    });

    t1.start();
    t2.start();
    await new Promise((r) => setTimeout(r, 10));

    expect(t1.isLeader()).toBe(true);
    expect(t2.isLeader()).toBe(false);
    expect(leaderCount).toBe(1);

    t1.broadcast({ type: "changes", cursor: 42 });
    expect(followerCursors).toEqual([42]);

    t1.stop();
    t2.stop();
  });

  it("falls back to standalone leader mode when BroadcastChannel & locks are absent", () => {
    let elected = 0;
    const t = new TabLeader({
      locks: null,
      onBecomeLeader: () => { elected++; },
    });
    t.start();
    expect(t.isLeader()).toBe(true);
    expect(elected).toBe(1);
    t.stop();
  });

  it("wipes cached offline lists on user or workspace change via witness without polluting OfflineStore entries", async () => {
    const st = makeMemStore();
    await wipeOfflineLists(st);
    const s1 = { userId: "usr_a", orgId: "org_1" };
    await ensureOfflineWitness(s1, st);
    await st.put({ key: copyKey(s1, "tasks"), at: 200, bytes: 1200, data: [{ id: "t1" }] });
    await st.put({ key: copyKey(s1, "mail"), at: 300, bytes: 1200, data: [{ id: "m1" }] });
    expect((await st.all()).length).toBe(2);

    // Same scope keeps cache intact
    const wipedSame = await ensureOfflineWitness(s1, st);
    expect(wipedSame).toBe(false);
    expect(await st.get(copyKey(s1, "mail"))).toBeDefined();

    // Workspace switch wipes prior account/workspace entries
    const s2 = { userId: "usr_a", orgId: "org_2" };
    const wipedSwitch = await ensureOfflineWitness(s2, st);
    expect(wipedSwitch).toBe(true);
    expect(await st.get(copyKey(s1, "mail"))).toBeUndefined();
    expect((await st.all()).length).toBe(0);
  });

  it("enables mnetDeviceBridge via FEATURES comma-separated list cleanly", () => {
    const cfg = loadConfig({ FEATURES: "VIDEO_REC_VID2,MNET_DEVICE_BRIDGE" } as Record<string, string>);
    expect(cfg.mnetDeviceBridge).toBe(true);
    const off = loadConfig({ FEATURES: "VIDEO_REC_VID2" } as Record<string, string>);
    expect(off.mnetDeviceBridge).toBe(false);
  });

  it("lists allowlisted directory safely and blocks traversal & symlink escapes in @multies/bridge", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "multies-bridge-root-"));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "multies-bridge-out-"));
    tempDirs.push(root, outside);

    fs.mkdirSync(path.join(root, "sub"));
    fs.writeFileSync(path.join(root, "notes.txt"), "hello", "utf8");
    fs.writeFileSync(path.join(outside, "secret.txt"), "hidden", "utf8");

    const listed = listSafeDirectory([root], ".");
    expect(listed.entries.map((e: { name: string }) => e.name)).toEqual(["sub", "notes.txt"]);

    expect(() => resolveSafePath([root], "../../etc/passwd")).toThrow();
    expect(() => resolveSafePath([root], "bad\0path")).toThrow();
    expect(() => resolveSafePath([root], path.join(outside, "secret.txt"))).toThrow();
  });

  it("detects in-app browsers accurately without false positives on standard desktop Chrome", () => {
    expect(detectInAppBrowser("Mozilla/5.0 Instagram 310.0.0.12").isInApp).toBe(true);
    expect(detectInAppBrowser("Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36").isInApp).toBe(true);
    expect(detectInAppBrowser("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0 Safari/537.36").isInApp).toBe(false);
  });

  it("captures immutable first-touch UTM & referrer attribution and calculates generic team savings", () => {
    const st = makeMemStorage();
    const first = captureFirstTouchAttribution(
      "https://multies.si/pricing?utm_source=partner-blog&utm_medium=referral&utm_campaign=q4-launch",
      "https://search.example.org/results",
      st,
      1_000,
    );
    expect(first?.utm_source).toBe("partner-blog");
    expect(first?.referrer_host).toBe("search.example.org");

    // Second visit does not overwrite first-touch
    const second = captureFirstTouchAttribution(
      "https://multies.si/signup?utm_source=direct-override&utm_campaign=other",
      "https://another.example.net/",
      st,
      2_000,
    );
    expect(second?.utm_source).toBe("partner-blog");
    expect(getFirstTouchAttribution(st, 2_000)?.utm_campaign).toBe("q4-launch");

    // Calculator uses strictly generic categories and computes real savings
    expect(GENERIC_TOOL_CATEGORIES.length).toBeGreaterThanOrEqual(5);
    const est = estimateTeamSavings(13, ["team_email", "team_chat", "task_tracker"]);
    expect(est.separateMonthlyAud).toBe(13 * (11 + 13 + 16));
    expect(est.multiesMonthlyAud).toBe(5); // ceil((13 - 3)/5) = 2 packs * A$2.50
    expect(est.monthlySavingsAud).toBe(515);
    expect(est.annualSavingsAud).toBe(6180);
  });
});
