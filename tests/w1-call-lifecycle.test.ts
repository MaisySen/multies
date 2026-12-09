import { describe, it, expect } from "vitest";
import {
  checkAutoRejoinTiming,
  EndedCallRegistry,
  pickRingWinner,
  shouldAttemptRejoin,
  verifyPinnedCallActive,
} from "@/web/lib/call-lifecycle";

describe("Wave 1A: Call lifecycle guards & ring election", () => {
  it("refuses auto-rejoin when wall-clock drift exceeds 10s (laptop sleep) or clock moved back", () => {
    const scheduled = 1_700_000_000_000;
    expect(checkAutoRejoinTiming(scheduled, 750, scheduled + 1_200)).toEqual({ ok: true, driftMs: 450 });
    expect(checkAutoRejoinTiming(scheduled, 750, scheduled + 25_000)).toMatchObject({ ok: false, reason: "device_suspended" });
    expect(checkAutoRejoinTiming(scheduled, 750, scheduled - 500)).toMatchObject({ ok: false, reason: "device_suspended" });
  });

  it("refuses auto-rejoin on terminal disconnect reasons", () => {
    expect(shouldAttemptRejoin("client_initiated")).toBe(false);
    expect(shouldAttemptRejoin("DUPLICATE_IDENTITY")).toBe(false);
    expect(shouldAttemptRejoin("participant-removed")).toBe(false);
    expect(shouldAttemptRejoin("room_deleted")).toBe(false);
    expect(shouldAttemptRejoin("network_error")).toBe(true);
    expect(shouldAttemptRejoin(undefined)).toBe(true);
  });

  it("verifies pinned meetingId is still the active call before auto-rejoin", async () => {
    expect(await verifyPinnedCallActive("mtg-1", async () => ({ active: true, currentId: "mtg-1" }))).toEqual({ ok: true });
    expect(await verifyPinnedCallActive("mtg-1", async () => ({ active: false }))).toEqual({ ok: false, reason: "call_ended" });
    expect(await verifyPinnedCallActive("mtg-1", async () => ({ active: true, currentId: "mtg-2" }))).toEqual({ ok: false, reason: "call_replaced" });
    expect(await verifyPinnedCallActive("", async () => ({ active: true }))).toEqual({ ok: false, reason: "call_unknown" });
    expect(await verifyPinnedCallActive("mtg-1", async () => { throw new Error("timeout"); })).toEqual({ ok: false, reason: "lookup_failed" });
  });

  it("tracks ended calls in a bounded ring buffer and forgets after clear", () => {
    const reg = new EndedCallRegistry(3);
    reg.markEnded("Call-1");
    reg.markEnded("Call-2");
    reg.markEnded("Call-3");
    reg.markEnded("Call-4");
    expect(reg.hasEnded("call-1")).toBe(false);
    expect(reg.hasEnded("CALL-4")).toBe(true);
    reg.clear("call-4");
    expect(reg.hasEnded("call-4")).toBe(false);
  });

  it("elects deterministic single-tab ring winner (audible first, earliest claim, lexical tabId)", () => {
    const winner = pickRingWinner([
      { callId: "c1", tabId: "tab-b", claimedAt: 100, audible: false },
      { callId: "c1", tabId: "tab-z", claimedAt: 200, audible: true },
      { callId: "c1", tabId: "tab-a", claimedAt: 200, audible: true },
      { callId: "c1", tabId: "tab-c", claimedAt: 300, audible: true },
    ]);
    expect(winner?.tabId).toBe("tab-a");
  });
});
