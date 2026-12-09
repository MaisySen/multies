import { findMobileDuplicateTasks } from "../src/lib/task-dedup";

describe("Wave 3 Mobile Zero-AI Task Dedup", () => {
  it("flags near-duplicate open tasks and ignores completed ones", () => {
    const matches = findMobileDuplicateTasks("Ship Android APK build", [
      { id: "1", ref: "MOB-4", title: "Ship Android APK builds to testers", status: "doing" },
      { id: "2", ref: "MOB-5", title: "Ship Android APK build", status: "done" },
      { id: "3", ref: "MOB-6", title: "Renew SSL certificate", status: "todo" },
    ]);
    expect(matches.map((m) => m.id)).toEqual(["1"]);
    expect(matches[0]!.score).toBeGreaterThanOrEqual(0.52);
  });
});
