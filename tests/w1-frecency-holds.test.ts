import { describe, it, expect } from "vitest";
import { pushRecent, scoreFrecency, type Recent } from "@/web/lib/palette-recents";
import { PositionHoldStore } from "@/web/lib/position-holds";

describe("Wave 1B: Decayed frecency & position holds", () => {
  it("scores frequent + recent opens higher than stale one-off items and penalizes dismissals", () => {
    const now = 1_750_000_000_000;
    const hour = 3_600_000;
    let list: Recent[] = [];
    list = pushRecent(list, { kind: "item", id: "/app/tasks/1", label: "Old one-off" }, now - 48 * hour, "open");
    list = pushRecent(list, { kind: "item", id: "/app/tasks/2", label: "Daily doc" }, now - 2 * hour, "open");
    list = pushRecent(list, { kind: "item", id: "/app/tasks/2", label: "Daily doc" }, now - 1 * hour, "open");
    list = pushRecent(list, { kind: "item", id: "/app/tasks/2", label: "Daily doc" }, now, "open");
    expect(list[0].id).toBe("/app/tasks/2");
    expect(scoreFrecency(list[0], now)).toBeGreaterThan(scoreFrecency(list[1], now));

    const beforeDismiss = scoreFrecency(list[0], now);
    list = pushRecent(list, { kind: "item", id: "/app/tasks/2", label: "Daily doc" }, now, "dismiss");
    expect(scoreFrecency(list[0], now)).toBeLessThan(beforeDismiss);
  });

  it("keeps acted-on rows anchored at their previous visual slot until scope changes", () => {
    const store = new PositionHoldStore();
    const initial = [
      { id: "a", at: 3 },
      { id: "b", at: 2 },
      { id: "c", at: 1 },
    ];
    store.capture("important:inbox:all", "b", initial.map((x) => x.id));
    // Simulate re-sort moving "b" to the bottom.
    const reordered = [
      { id: "a", at: 3 },
      { id: "c", at: 1 },
      { id: "b", at: 0 },
    ];
    const held = store.apply("important:inbox:all", reordered, (x) => x.id);
    expect(held.map((x) => x.id)).toEqual(["a", "b", "c"]);

    // Changing list scope releases the hold cleanly.
    const otherScope = store.apply("noise:inbox:all", reordered, (x) => x.id);
    expect(otherScope.map((x) => x.id)).toEqual(["a", "c", "b"]);
  });
});
