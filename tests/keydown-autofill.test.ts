import { describe, expect, it } from "vitest";
import { triageActionFor } from "@/web/lib/triage";

describe("WEB-15 keyboard autofill events without key", () => {
  it("triageActionFor returns null without throwing when e.key is undefined", () => {
    expect(triageActionFor({ key: undefined })).toBeNull();
    expect(triageActionFor({})).toBeNull();
    expect(triageActionFor({ key: "J" })).toBe("next");
  });
});
