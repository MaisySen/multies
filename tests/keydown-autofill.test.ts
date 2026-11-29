import { describe, expect, it } from "vitest";
import { triageActionFor } from "@/web/lib/triage";
import { idleKeys, readKeys } from "@/web/lib/commands/registry";
import { isSingleKey } from "@/web/lib/shortcut-pref-td10";
import { goToTarget } from "@/web/lib/shortcuts";

describe("WEB-15 keyboard autofill events without key", () => {
  it("guards undefined e.key across keydown helpers without throwing", () => {
    expect(triageActionFor({ key: undefined })).toBeNull();
    expect(triageActionFor({})).toBeNull();
    expect(triageActionFor({ key: "J" })).toBe("next");
    expect(isSingleKey({ key: undefined })).toBe(false);
    expect(isSingleKey({})).toBe(false);
    expect(isSingleKey({ key: "j" })).toBe(true);
    expect(readKeys(idleKeys(), { key: undefined }, Date.now(), ["global"]).result).toEqual({ kind: "none" });
    expect(goToTarget(undefined)).toBeNull();
  });
});
