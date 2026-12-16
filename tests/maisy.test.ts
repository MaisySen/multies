import { afterEach, describe, expect, it, vi } from "vitest";
import { readPrefs } from "@/web/maisy/preferences";
import { afterSuccess, completedTask, listenForSuccess, newNotice, responseState } from "@/web/maisy/signals";

describe("Maisy workspace companion", () => {
  let unsubscribe: (() => void) | undefined;
  afterEach(() => { unsubscribe?.(); });

  it("enables Maisy by default while keeping sound off and honoring explicit opt-out", () => {
    for (const raw of [null, "invalid", "null", '{"enabled":"false","sound":1}']) {
      expect(readPrefs(raw)).toEqual({ enabled: true, quiet: false, sound: false });
    }
    expect(readPrefs('{"enabled":false}')).toEqual({ enabled: false, quiet: false, sound: false });
    expect(readPrefs('{"enabled":true,"quiet":true}')).toEqual({ enabled: true, quiet: true, sound: false });
  });

  it("distinguishes waiting for text, receiving text, clearing and errors", () => {
    expect(responseState(true, false, false)).toBe("thinking");
    expect(responseState(true, true, false)).toBe("responding");
    expect(responseState(false, true, false)).toBe("idle");
    expect(responseState(false, false, true)).toBe("error");
  });

  it("ignores the initial count, unchanged values, missing reads and decreases", () => {
    expect(newNotice({}, { unread: 4, approvals: 3 })).toBeUndefined();
    expect(newNotice({ unread: 4, approvals: 3 }, { unread: 4, approvals: 2 })).toBeUndefined();
    expect(newNotice({ approvals: 1 }, {})).toBeUndefined();
    expect(newNotice({ unread: 2 }, { unread: 3 })).toBe("notification");
    expect(newNotice({ unread: 1, approvals: 1 }, { unread: 2, approvals: 2 })).toBe("approval");
  });

  it("requires a status write and server confirmation, including custom status columns", () => {
    const fn = vi.fn();
    unsubscribe = listenForSuccess(fn);
    const answer = { task: { status: "done" } };
    completedTask({ title: "renamed" })?.(answer);
    completedTask({ status: "done" }, "done")?.(answer);
    completedTask({ statusId: "abc" })?.({ task: { status: "doing" } });
    completedTask({ status: "done" })?.(undefined);
    expect(fn).not.toHaveBeenCalled();
    completedTask({ status: "done" }, "todo")?.(answer);
    completedTask({ statusId: "abc" }, "doing")?.(answer);
    expect(fn.mock.calls).toEqual([["task"], ["task"]]);
  });

  it("discards late writes across workspace changes, quiet mode and unmount", () => {
    const stale = afterSuccess("task");
    const first = vi.fn();
    const off = listenForSuccess(first);
    const old = afterSuccess("approval");
    off();
    const next = vi.fn();
    unsubscribe = listenForSuccess(next);
    old();
    stale();
    expect(first).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    afterSuccess("approval")();
    expect(next.mock.calls).toEqual([["approval"]]);
  });

  it("isolates a failed reaction from the underlying action", () => {
    unsubscribe = listenForSuccess(() => { throw Error("unavailable"); });
    expect(afterSuccess("task")).not.toThrow();
  });
});
