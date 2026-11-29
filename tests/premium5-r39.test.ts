import { describe, expect, it } from "vitest";
import { connectionStatus, factorStatus, isRoleLocalPart, mailboxKind, ROLE_LOCAL_PARTS, PLAIN_STATUS_LABELS, teamHeadline } from "@/web/lib/premium5-r39";

describe("R39 premium pass 5 rules", () => {
  // MB-8: the kind comes from the stored type (personal), not from the address or the number of grants.
  it("reads a mailbox kind from the stored type", () => {
    expect(mailboxKind({ id: "b1", personal: true }, [])).toBe("personal");
    expect(mailboxKind({ id: "b1", personal: true }, [{ kind: "human", mailboxIds: ["b1"] }, { kind: "human", mailboxIds: ["b1", "b2"] }])).toBe("personal");
    expect(mailboxKind({ id: "b1" }, [])).toBe("shared");
    expect(mailboxKind({ id: "b1", personal: false }, [{ kind: "human", mailboxIds: ["b1"] }])).toBe("shared");
    expect(mailboxKind({ id: "b1", personal: false }, [{ kind: "human", mailboxIds: ["b1"] }, { kind: "agent", mailboxIds: ["b1"] }])).toBe("agent");
    // owners and admins (a null list) change nothing
    expect(mailboxKind({ id: "b1", personal: false }, [{ kind: "human", mailboxIds: null }])).toBe("shared");
  });
  it("does not guess from role addresses any more (MB-8)", () => {
    expect(mailboxKind({ id: "x", personal: true }, [])).toBe("personal");
    expect(mailboxKind({ id: "x", personal: false }, [])).toBe("shared");
  });
  it("R40: keeps one list of common shared role names", () => {
    for (const name of ["founders", "team", "info", "contact", "sales", "office", "accounts", "finance", "careers", "jobs", "press", "media", "partners", "marketing", "orders"]) {
      expect(ROLE_LOCAL_PARTS.has(name)).toBe(true);
      expect(isRoleLocalPart(name)).toBe(true);
    }
    expect(isRoleLocalPart("Founders")).toBe(true);
    expect(isRoleLocalPart("sales+eu")).toBe(true);
    expect(isRoleLocalPart("info.nz")).toBe(true);
    expect(isRoleLocalPart("ana")).toBe(false);
    expect(isRoleLocalPart("alex.rivera")).toBe(false);
    // the list stays lower case with no duplicates
    const all = [...ROLE_LOCAL_PARTS];
    expect(all.every((n) => n === n.toLowerCase())).toBe(true);
  });
  it("puts factors in plain words", () => {
    expect(factorStatus("good")).toBe("good");
    expect(factorStatus("warn")).toBe("check");
    expect(factorStatus("bad")).toBe("check");
    expect(factorStatus("unknown")).toBe("unset");
    expect(Object.values(PLAIN_STATUS_LABELS)).toEqual(["Good", "Check this", "Not set up"]);
  });
  it("names one next step for a connection that needs it", () => {
    expect(connectionStatus("active")).toEqual({ status: "good", next: null });
    expect(connectionStatus("syncing").next).toBeNull();
    for (const s of ["auth_failed", "error", "paused"] as const) {
      const r = connectionStatus(s);
      expect(r.status).toBe("check");
      expect(r.next).toMatch(/\.$/);
      expect(r.next).not.toMatch(/[\u2013\u2014]/);
    }
  });
  it("counts seats left and never goes below zero", () => {
    expect(teamHeadline({ members: 3, pendingInvites: 1, limit: 10 })).toEqual({ people: 3, pending: 1, seatsLeft: 6 });
    expect(teamHeadline({ members: 5, pendingInvites: 2, limit: 5 }).seatsLeft).toBe(0);
  });
});
