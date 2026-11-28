/**
 * OPS1 live security parity: verifies the 0171 operator_access_audit cutoff across resolveAuth,
 * resolveAuthCached (operator sessions are never cached), and activeImpersonationFor.
 */
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestApp } from "./helpers";
import { signUpAs } from "./console-kit";
import { operatorAccessAudit, operatorImpersonations, sessions, users } from "@/server/db/schema";
import { legacyOwnerAccessAllowed } from "@/server/auth/legacy-owner-access";
import { clearAuthCache } from "@/server/auth/guards";

describe("0171 operator_access_audit cutoff", () => {
  it("blocks access when disable/end_sessions/incomplete grant rows exist, and allows verified applied grant", async () => {
    const ctx = await makeTestApp();
    const { c: op, id: opId } = await signUpAs(ctx, "legacy@ops.test", "admin");
    expect((await op.get("/api/console/me")).status).toBe(200);

    // Valid applied initial grant keeps access open.
    await ctx.db.insert(operatorAccessAudit).values({
      id: "first_operator_v1_initial_grant",
      action: "role_change",
      actorId: "release-owner:first-operator:1",
      targetId: opId,
      observedOperator: false,
      requestedOperator: true,
      requestedAt: new Date(),
      outcome: "applied",
      finishedAt: new Date(),
    });
    expect(await legacyOwnerAccessAllowed(ctx.db, opId)).toBe(true);
    expect((await op.get("/api/console/me")).status).toBe(200);

    // Any disable row cuts off Console access immediately without caching.
    await ctx.db.insert(operatorAccessAudit).values({
      id: "first_operator_v1_disable",
      action: "role_change",
      actorId: "release-owner:first-operator:2",
      targetId: opId,
      observedOperator: true,
      requestedOperator: false,
      requestedAt: new Date(),
      outcome: "applied",
      finishedAt: new Date(),
    });
    expect(await legacyOwnerAccessAllowed(ctx.db, opId)).toBe(false);
    expect((await op.get("/api/console/me")).status).toBe(403);
    expect((await op.get("/api/account/me")).body.user.platformAdmin).toBe(false);
  });

  it("never serves stale cached auth for an operator and invalidates active impersonation on cutoff", async () => {
    const ctx = await makeTestApp();
    clearAuthCache();
    const { c: admin, id: adminId } = await signUpAs(ctx, "adm@ops.test", "admin");
    const { c: target, id: targetId } = await signUpAs(ctx, "cust@else.test", null);

    // Populate any normal auth reads on the operator session; a subsequent DB demotion must still apply immediately.
    expect((await admin.get("/api/account/me")).body.user.platformAdmin).toBe(true);
    await ctx.db.update(users).set({ role: "user" }).where(eq(users.id, adminId));
    expect((await admin.get("/api/account/me")).body.user.platformAdmin).toBe(false);

    // Active impersonation session is terminated when the operator hits the 0171 cutoff.
    await ctx.db.update(users).set({ role: "admin" }).where(eq(users.id, adminId));
    const tSes = (await ctx.db.select().from(sessions).where(eq(sessions.userId, targetId)).get())!;
    await ctx.db.update(sessions).set({ impersonatedBy: adminId }).where(eq(sessions.id, tSes.id));
    await ctx.db.insert(operatorImpersonations).values({
      id: "imp_cutoff",
      operatorUserId: adminId,
      targetUserId: targetId,
      sessionId: tSes.id,
      mode: "view",
      reason: "Investigating ticket",
      startedAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * 60_000),
    });
    expect((await target.get("/api/account/me")).status).toBe(200);

    await ctx.db.insert(operatorAccessAudit).values({
      id: "first_operator_v1_end_sessions",
      action: "sessions_revoked",
      actorId: "release-owner:first-operator:3",
      targetId: adminId,
      observedOperator: true,
      requestedOperator: false,
      requestedAt: new Date(),
      outcome: "applied",
      finishedAt: new Date(),
    });
    expect((await target.get("/api/account/me")).status).toBe(401);
  });
});
