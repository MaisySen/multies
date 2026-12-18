/**
 * Mnet for Multies: the Devices page rules and the browser helpers for the Mnet routes, without React. Grouping and
 * order, who may remove what, search above 8 devices, "Status unavailable" for an unknown status, the add code
 * countdown, the Open in Mnet link, where an approval may send the browser, and remove-then-read-again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MnetWorkspaceDevice } from "@/web/lib/types";
import { canRemove, clockWords, codeClock, deviceStatus, filterDevices, groupDevices, levelLine, levelOff, peopleSearch, seenAt, sessionLine, showSearch, sortDevices, untilText } from "@/web/pages/app/devices-model";
import { ADD_CODE, declineLink, deviceNameProblem, isMnetReturn, mnetAddLink, mnetApi, MNET_PLAY_URL, removeAndRefresh, RETURN_FALLBACK_MS, returnToMnet } from "@/web/lib/mnet";
import { retryDelays } from "@/web/lib/api";
import { browserTimeZone, setDisplayTimeZone } from "@/web/lib/format";

const NOW = Date.parse("2026-12-15T10:00:00Z");
const dev = (over: Partial<MnetWorkspaceDevice>): MnetWorkspaceDevice => ({
  id: "e1", deviceName: "Device", platform: "android", userId: "u1", userName: "Person One", mine: false, online: false, lastSeen: null, shared: true, ...over,
});

describe("grouping and order", () => {
  it("puts your own devices first, then people with a device online, then the rest by name", () => {
    const groups = groupDevices([
      dev({ id: "a", userId: "u-zed", userName: "Zed Example", online: true }),
      dev({ id: "b", userId: "u-amy", userName: "Amy Example", online: false }),
      dev({ id: "c", userId: "me", userName: "Me Example", mine: true, online: false }),
      dev({ id: "d", userId: "u-bo", userName: "Bo Example", online: null }),
    ]);
    expect(groups.map((g) => g.name)).toEqual(["Me Example", "Zed Example", "Amy Example", "Bo Example"]);
    expect(groups[0].mine).toBe(true);
    expect(groups.slice(1).every((g) => !g.mine)).toBe(true);
  });

  it("orders each person's devices online first, then most recently seen, then by name", () => {
    const list = sortDevices([
      dev({ id: "old", deviceName: "Old laptop", online: false, lastSeen: new Date(NOW - 86_400_000).toISOString() }),
      dev({ id: "unknown", deviceName: "Unknown", online: null }),
      dev({ id: "on", deviceName: "Phone", online: true }),
      dev({ id: "recent", deviceName: "Tablet", online: false, lastSeen: new Date(NOW - 60_000).toISOString() }),
    ]);
    expect(list.map((d) => d.id)).toEqual(["on", "recent", "old", "unknown"]);
  });

  it("reads lastSeen as an ISO time or epoch milliseconds, and 0 or nonsense as never", () => {
    expect(seenAt("2026-12-15T10:00:00Z")).toBe(NOW);
    expect(seenAt(NOW)).toBe(NOW);
    expect(seenAt(null)).toBe(0);
    expect(seenAt(0)).toBe(0);
    expect(seenAt("not a time")).toBe(0);
  });
});

describe("remove permissions", () => {
  it("lets everyone remove their own devices, and only owners and admins remove anyone's", () => {
    expect(canRemove(dev({ mine: true }), false)).toBe(true);
    expect(canRemove(dev({ mine: false }), false)).toBe(false);
    expect(canRemove(dev({ mine: false }), true)).toBe(true);
  });
});

describe("status words", () => {
  afterEach(() => vi.useRealTimers());
  it("says Online, Last seen, Offline, and Status unavailable when Mnet could not say (never offline)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    expect(deviceStatus(dev({ online: true }))).toEqual({ kind: "online", text: "Online" });
    expect(deviceStatus(dev({ online: false, lastSeen: new Date(NOW - 2 * 3_600_000).toISOString() }))).toEqual({ kind: "offline", text: "Last seen 2h ago" });
    expect(deviceStatus(dev({ online: false, lastSeen: null }))).toEqual({ kind: "offline", text: "Offline" });
    expect(deviceStatus(dev({ online: null, lastSeen: new Date(NOW - 60_000).toISOString() }))).toEqual({ kind: "unknown", text: "Status unavailable" });
  });
});

describe("search", () => {
  it("shows the search box only above 8 devices", () => {
    expect(showSearch(8)).toBe(false);
    expect(showSearch(9)).toBe(true);
  });
  it("asks Multies for people only when it has more than it listed, never more than it takes", () => {
    expect(peopleSearch("  Sam ", false)).toBe("");
    expect(peopleSearch("  Sam ", true)).toBe("Sam");
    expect(peopleSearch("   ", true)).toBe("");
    expect(peopleSearch("x".repeat(150), true)).toHaveLength(100);
    // A character made of two code units is never cut in half (that could not be sent).
    const cut = peopleSearch(`${"x".repeat(99)}😀`, true);
    expect(cut).toBe("x".repeat(99));
    expect(() => encodeURIComponent(cut)).not.toThrow();
  });
  it("matches a device name, its owner or its kind, ignoring case and spaces around", () => {
    const all = [dev({ id: "1", deviceName: "Work laptop", platform: "windows", userName: "Amy Example" }), dev({ id: "2", deviceName: "Phone", platform: "android", userName: "Bo Example" })];
    expect(filterDevices(all, "  LAPTOP ").map((d) => d.id)).toEqual(["1"]);
    expect(filterDevices(all, "bo").map((d) => d.id)).toEqual(["2"]);
    expect(filterDevices(all, "android").map((d) => d.id)).toEqual(["2"]);
    expect(filterDevices(all, "").map((d) => d.id)).toEqual(["1", "2"]);
  });
});

describe("add code countdown", () => {
  it("counts down from five minutes and runs out at zero", () => {
    const expiresAt = NOW + 300_000;
    expect(codeClock(expiresAt, NOW)).toEqual({ left: 300, label: "5:00", expired: false });
    expect(codeClock(expiresAt, NOW + 1_000)).toEqual({ left: 299, label: "4:59", expired: false });
    expect(codeClock(expiresAt, NOW + 299_500)).toEqual({ left: 1, label: "0:01", expired: false });
    expect(codeClock(expiresAt, NOW + 300_000)).toEqual({ left: 0, label: "0:00", expired: true });
    expect(codeClock(expiresAt, NOW + 400_000).expired).toBe(true);
    expect(clockWords(299)).toBe("4 minutes 59 seconds");
    expect(clockWords(60)).toBe("1 minute");
    expect(clockWords(1)).toBe("1 second");
  });
});

describe("links", () => {
  it("builds the Open in Mnet link from the code and keeps the Play link exact", () => {
    expect(mnetAddLink("Abc_123-xyz")).toBe("mnet://multies/add?c=Abc_123-xyz");
    expect(MNET_PLAY_URL).toBe("https://play.google.com/store/apps/details?id=au.fintex.mnet");
    expect(ADD_CODE.test("Abc_123-xyz")).toBe(true);
    for (const bad of ["", "short", "has space here", "a/b/c/d/e/f", "x".repeat(129)]) expect(ADD_CODE.test(bad), bad).toBe(false);
  });

  it("only returns to the Android callback or the desktop loopback listener", () => {
    expect(isMnetReturn("mnet://multies/callback?state=s&workspaceId=w&code=c")).toBe(true);
    expect(isMnetReturn("http://127.0.0.1:32145/mnet/callback?state=s&code=c")).toBe(true);
    for (const bad of ["mnet://multies/add?c=x", "mnet://evil/callback?code=c", "https://example.test/mnet/callback?code=c", "http://127.0.0.1:80/mnet/callback?code=c", "http://localhost:32145/mnet/callback?code=c", "javascript:alert(1)//mnet://multies/callback?x", "mnet://multies/callback"]) {
      expect(isMnetReturn(bad), bad).toBe(false);
    }
  });

  it("declines back to the launch's own callback with its state", () => {
    expect(declineLink("mnet://multies/callback", "st")).toBe("mnet://multies/callback?state=st&error=access_denied");
    expect(declineLink("http://127.0.0.1:32145/mnet/callback", "st")).toBe("http://127.0.0.1:32145/mnet/callback?state=st&error=access_denied");
  });
});

describe("returning to Mnet after Allow", () => {
  it("sends the browser to the custom scheme and offers Return to Mnet if the page is still here", () => {
    const assign = vi.fn();
    const timers: [() => void, number][] = [];
    const onStay = vi.fn();
    const url = "mnet://multies/callback?state=s&workspaceId=w&code=c";
    expect(returnToMnet(url, { assign, later: (fn, ms) => timers.push([fn, ms]) }, onStay)).toBe(true);
    expect(assign).toHaveBeenCalledWith(url);
    expect(onStay).not.toHaveBeenCalled();
    expect(timers).toHaveLength(1);
    expect(timers[0][1]).toBe(RETURN_FALLBACK_MS);
    timers[0][0]();
    expect(onStay).toHaveBeenCalledTimes(1);
  });
  it("goes nowhere for an address that is not an Mnet callback", () => {
    const assign = vi.fn();
    expect(returnToMnet("https://example.test/steal?code=c", { assign, later: () => 0 }, () => {})).toBe(false);
    expect(assign).not.toHaveBeenCalled();
  });
});

describe("device names on the Allow page", () => {
  it("accepts 1 to 40 characters once trimmed and refuses control characters", () => {
    expect(deviceNameProblem("  Work phone ")).toBeNull();
    expect(deviceNameProblem("   ")).toMatch(/Enter a name/);
    expect(deviceNameProblem("x".repeat(41))).toMatch(/40 characters/);
    expect(deviceNameProblem("bad\u0007name")).toMatch(/letters/);
    expect(deviceNameProblem("evil\u202Eenohp")).toMatch(/letters/);
    expect(deviceNameProblem("\u{1F4F1}".repeat(40))).toBeNull(); // 40 characters, though 80 UTF-16 units
  });
});

describe("API helpers", () => {
  const realFetch = globalThis.fetch;
  const delays = retryDelays.ms;
  afterEach(() => { globalThis.fetch = realFetch; retryDelays.ms = delays; });
  const answer = (status: number, body: unknown) => new Response(body === undefined ? "" : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("call the contract's paths and methods", async () => {
    retryDelays.ms = [];
    const calls: { url: string; method: string; body?: string }[] = [];
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method ?? "GET", body: init?.body as string | undefined });
      return answer(200, { devices: [], canRemoveAll: false, truncated: false, code: "c", expiresIn: 300, url: "u", id: "p1", redirectTo: "mnet://multies/callback?state=s" });
    }) as typeof fetch;
    await mnetApi.workspaceDevices("ws 1");
    await mnetApi.removeEnrollment("en/1");
    await mnetApi.createAddCode("ws1");
    await mnetApi.decide("p1", "allow");
    expect(calls).toEqual([
      { url: "/api/mnet/workspace-devices?workspaceId=ws%201", method: "GET", body: undefined },
      { url: "/api/mnet/enrollments/en%2F1", method: "DELETE", body: undefined },
      { url: "/api/mnet/add-codes", method: "POST", body: JSON.stringify({ workspaceId: "ws1" }) },
      { url: "/api/mnet/authorizations/p1/decision", method: "POST", body: JSON.stringify({ decision: "allow" }) },
    ]);
  });

  it("remove reads the list again after a removal, and after a refused one too (never optimistic only)", async () => {
    retryDelays.ms = [];
    const order: string[] = [];
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      order.push(`${init?.method ?? "GET"} ${String(url)}`);
      if (init?.method === "DELETE") return String(url).endsWith("/bad") ? answer(403, { error: { code: "mnet_denied", message: "You can only remove your own devices." } }) : answer(200, { ok: true });
      return answer(200, { devices: [], canRemoveAll: false, truncated: false });
    }) as typeof fetch;
    const refresh = () => mnetApi.workspaceDevices("ws1");
    await removeAndRefresh("good", { remove: mnetApi.removeEnrollment, refresh });
    expect(order).toEqual(["DELETE /api/mnet/enrollments/good", "GET /api/mnet/workspace-devices?workspaceId=ws1"]);
    order.length = 0;
    await expect(removeAndRefresh("bad", { remove: mnetApi.removeEnrollment, refresh })).rejects.toThrow("You can only remove your own devices.");
    expect(order).toEqual(["DELETE /api/mnet/enrollments/bad", "GET /api/mnet/workspace-devices?workspaceId=ws1"]);
  });
});

describe("who can use a device, in words", () => {
  const at = (iso: string) => Date.parse(iso);
  const now = at("2026-12-15T10:00:00Z");
  beforeEach(() => setDisplayTimeZone("UTC"));
  afterEach(() => setDisplayTimeZone(browserTimeZone()));

  it("says when Always allow ends", () => {
    expect(untilText(null, now)).toBe("until you turn it off");
    expect(untilText(at("2026-12-16T00:00:00Z"), now)).toBe("until midnight");
    expect(untilText(at("2026-12-17T00:00:00Z"), now)).toBe("until the end of tomorrow");
    expect(untilText(at("2027-01-04T00:00:00Z"), now)).toBe("until the end of 3 January");
    expect(untilText(at("2026-12-15T11:15:00Z"), now)).toBe("until 11:15 am");
    expect(untilText(at("2026-12-16T00:30:00Z"), now)).toBe("until 12:30 am tomorrow");
  });

  it("says what each level lets someone do", () => {
    const sam = { kind: "person" as const, name: "Sam" };
    expect(levelLine(sam, "view", "android", "Fintex")).toBe("Sam can watch this phone's screen. Someone there taps Allow each time.");
    expect(levelLine(sam, "control", "android", "Fintex")).toBe("Sam can watch, tap and type on this phone. Someone there taps Allow each time.");
    expect(levelLine({ kind: "everyone", name: "" }, "see", "windows", "Fintex")).toBe("Everyone in Fintex can see that this PC is there. They can't open it.");
    expect(levelLine({ kind: "mine", name: "" }, "control", "windows", "Fintex")).toBe("Your devices can watch, click and type on this PC. Someone there taps Allow each time.");
  });

  it("does not let a level above the given one be picked while Always allow is on", () => {
    expect([levelOff({}, "view", "see"), levelOff({}, "view", "view"), levelOff({}, "view", "control"), levelOff(null, "view", "control")]).toEqual([false, false, true, false]);
  });

  it("calls a session with no end after a day over, not still going", () => {
    const s = { id: "1", viewer: "Sam", viewerDevice: "", own: false, level: "control" as const, unattended: true, endedAt: null, endedBy: null };
    expect(sessionLine({ ...s, startedAt: "2026-12-15T09:00:00Z" }, now)).toBe("Controlling now");
    expect(sessionLine({ ...s, startedAt: "2026-12-13T09:00:00Z" }, now)).toBe("Controlled");
    expect(sessionLine({ ...s, startedAt: "2026-12-15T07:00:00Z", endedAt: "2026-12-15T09:05:00Z", endedBy: "permission" }, now)).toBe("Controlled · 2 h 5 min, access ended");
  });
});
