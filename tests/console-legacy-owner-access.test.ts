import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { DB } from "@/server/db";
import { legacyOwnerAccessPermits } from "@/server/auth/legacy-owner-access";
import { operatorAccessAudit, users } from "@/server/db/schema";
import { signUpAs } from "./console-kit";
import { makeTestApp } from "./helpers";

const actor = "release-owner:first-operator:synthetic-test";
const applied = (targetId: string) => ({
  id: "first_operator_v1_initial_grant", actorId: actor, targetId, action: "role_change" as const,
  observedOperator: false, requestedOperator: true, requestedAt: new Date(), outcome: "applied" as const,
});

describe("existing owner recovery decisions", () => {
  it("preserves applied audit history and restricts only the legacy decision's own subject", async () => {
    const { db } = await makeTestApp();
    expect(await legacyOwnerAccessPermits(db, "legacy-owner-fixture")).toBe(true);
    const grant = applied("legacy-owner-fixture");
    await db.insert(operatorAccessAudit).values(grant);
    expect(await legacyOwnerAccessPermits(db, grant.targetId)).toBe(true);
    await db.update(operatorAccessAudit).set({ outcome: "pending" }).where(eq(operatorAccessAudit.id, grant.id));
    expect(await legacyOwnerAccessPermits(db, grant.targetId)).toBe(false);
    expect(await legacyOwnerAccessPermits(db, "independent-owner-fixture")).toBe(true);
    expect((await db.select().from(operatorAccessAudit)).length).toBe(1);
  });

  it("fails closed when the recovery ledger cannot be read", async () => {
    const unavailable = { select() { throw new Error("test-only unavailable database"); } } as unknown as DB;
    expect(await legacyOwnerAccessPermits(unavailable, "fixture")).toBe(false);
  });

  it("keeps ordinary sign-in working and honors a prior cutoff without rewriting role or audit history", async () => {
    const ctx = await makeTestApp({ OPERATOR_REQUIRE_2FA: "off" });
    // This fixture isolates the legacy gate. The normal two-step policy is covered by its own suites.
    const { c, id } = await signUpAs(ctx, "legacy-access-fixture@example.test", "admin");
    const grant = applied(id);
    await ctx.db.insert(operatorAccessAudit).values(grant);
    expect((await c.get("/api/console/me")).status).toBe(200);
    const cutoff = { ...grant, id: "first_operator_v1_disable", observedOperator: true, requestedOperator: false };
    await ctx.db.insert(operatorAccessAudit).values(cutoff);
    expect((await c.get("/api/console/me")).status).toBe(403);
    const account = await c.get("/api/account/me");
    expect(account.status).toBe(200);
    expect(account.body.user.platformAdmin).toBe(false);
    expect((await ctx.db.select({ role: users.role }).from(users).where(eq(users.id, id)).get())?.role).toBe("admin");
    expect((await ctx.db.select().from(operatorAccessAudit)).length).toBe(2);
  });
});
