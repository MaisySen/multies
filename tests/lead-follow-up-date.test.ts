import { describe, expect, it } from "vitest";
import { followUpPresets } from "../src/web/pages/app/work/leads/lead-format";

describe("lead follow-up dates in local time", () => {
  it("keeps the month shortcut in February across leap years", () => {
    for (const [year, last] of [[2026, 28], [2028, 29]]) {
      const month = followUpPresets(new Date(year, 0, 31, 10), 14).find(p => p.id === "one_month");
      expect(month?.iso).toBe(new Date(year, 1, last, 14).toISOString());
    }
  });

  it("names the actual delay when 5 pm has passed", () => {
    const presets = followUpPresets(new Date(2026, 11, 31, 23, 15));
    expect(presets.find(p => p.id === "today_5pm")).toMatchObject({
      label: "In 2 hours", iso: new Date(2027, 0, 1, 1, 15).toISOString(),
    });
    expect(presets.find(p => p.id === "someday")?.label).toBe("In 2 weeks");
  });
});
