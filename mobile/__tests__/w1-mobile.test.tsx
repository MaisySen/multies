import { pushRecent, readRecent, saveRecent, scoreRecent } from "@/lib/recent-search";
import { MobilePositionHoldStore } from "@/lib/position-holds";
import { formatMobileAvailability } from "@/lib/availability";

function makeMemKv() {
  const m = new Map<string, string>();
  return {
    get: async (k: string) => m.get(k) ?? null,
    set: async (k: string, v: string) => { m.set(k, v); },
    del: async (k: string) => { m.delete(k); },
    remove: async (k: string) => { m.delete(k); },
    keys: async () => [...m.keys()],
    clear: async () => { m.clear(); },
  };
}

describe("Wave 1 Mobile Parity", () => {
  it("tracks decayed frecency in mobile recent searches", async () => {
    const store = makeMemKv();
    let list = pushRecent([], "invoice");
    await saveRecent(store, list, "invoice");
    list = pushRecent(list, "standup");
    await saveRecent(store, list, "standup");
    await saveRecent(store, list, "invoice");
    await saveRecent(store, list, "invoice");
    const loaded = await readRecent(store);
    expect(loaded[0]).toBe("invoice");
    expect(scoreRecent({ q: "a", at: 1000, count: 4, events: [{ at: 1000, weight: 2 }] }, 1000)).toBeGreaterThan(0);
  });

  it("holds mobile One Inbox row positions in place after an action", () => {
    const holds = new MobilePositionHoldStore();
    holds.capture("important:inbox", "row2", ["row1", "row2", "row3"]);
    const spliced = holds.apply("important:inbox", [{ id: "row1" }, { id: "row3" }, { id: "row2" }], (r) => r.id);
    expect(spliced.map((r) => r.id)).toEqual(["row1", "row2", "row3"]);
  });

  it("formats mobile calendar availability skipping weekends and busy times", () => {
    const mon = new Date(2026, 9, 5, 8, 0, 0, 0); // Mon Oct 5 2026 8:00 AM local
    const busyStart = new Date(2026, 9, 5, 10, 0, 0, 0).toISOString();
    const busyEnd = new Date(2026, 9, 5, 11, 0, 0, 0).toISOString();
    const text = formatMobileAvailability([{ start: busyStart, end: busyEnd }], { days: 1, now: mon });
    expect(text).toContain("9:00 AM - 10:00 AM");
    expect(text).toContain("11:00 AM - 6:00 PM");
  });
});
