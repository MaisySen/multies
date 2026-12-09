import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import * as OTPAuth from "otpauth";
import { operatorAccessAudit, platformAuditLogs, sessions, users } from "@/server/db/schema";
import { changeOperatorRole, ownerRecoveryReadiness, removeOperator } from "@/server/services/console/operators";
import { Client, makeTestApp } from "./helpers";
import { signUpAs, type Ctx } from "./console-kit";

const read = "/api/console/operators/recovery-readiness";
const operators = "/api/console/operators";
const reason = "Planned owner recovery rehearsal on disposable data";
const password = "a-strong-password";
const roleOf = async (ctx: Ctx, id: string) => (await ctx.db.select({ role: users.role }).from(users).where(eq(users.id, id)).get())?.role;

async function enrolled(ctx: Ctx, email: string) {
  const { c, id } = await signUpAs(ctx, email, null);
  const start = await c.post("/api/auth/two-factor/enable", { password });
  expect(start.status).toBe(200);
  const totp = OTPAuth.URI.parse(start.body.totpURI) as OTPAuth.TOTP;
  expect((await c.post("/api/auth/two-factor/verify-totp", { code: totp.generate() })).status).toBe(200);
  return { id, email, totp, c };
}
async function signedIn(ctx: Ctx, who: Awaited<ReturnType<typeof enrolled>>) {
  const c = new Client(ctx.app);
  const login = await c.login(who.email, password);
  expect(login.status).toBe(200);
  expect(login.body.twoFactorRedirect).toBe(true);
  expect((await c.post("/api/auth/two-factor/verify-totp", { code: who.totp.generate() })).status).toBe(200);
  return c;
}
async function fixture() {
  const ctx = await makeTestApp({ OPERATOR_REQUIRE_2FA: "on" });
  const primary = await enrolled(ctx, "primary-recovery@example.test");
  const backup = await enrolled(ctx, "backup-recovery@example.test");
  // Model the original, already-authorized owner only. Backup grant goes through the supported audited route.
  await ctx.db.update(users).set({ role: "admin" }).where(eq(users.id, primary.id));
  const p = await signedIn(ctx, primary);
  expect((await p.get("/api/console/me")).status).toBe(200);
  return { ctx, primary, backup, p };
}

describe("owner recovery: independent verified sign-ins", () => {
  it("uses the normal audited grant and recovery path; a role alone does not count", async () => {
    const { ctx, primary, backup, p } = await fixture();
    expect((await p.get(read)).body).toMatchObject({ ready: false, verifiedOwners: 1, mfaRequired: true });
    expect((await backup.c.get(read)).status).toBe(403);
    expect((await p.post(operators, { email: backup.email, role: "admin", reason })).status).toBe(201);
    expect((await p.get(read)).body).toMatchObject({ ready: false, verifiedOwners: 1 });
    expect((await p.patch(`${operators}/${primary.id}`, { role: "ops_readonly", reason })).body.error.code).toBe("last_owner");
    expect((await p.call("DELETE", `${operators}/${primary.id}`, { reason })).body.error.code).toBe("last_owner");
    expect(await roleOf(ctx, primary.id)).toBe("admin");
    const b = await signedIn(ctx, backup);
    expect((await b.get("/api/console/me")).status).toBe(200);
    expect((await b.get(read)).body).toMatchObject({ ready: true, verifiedOwners: 2 });
    // Only then rehearse lost Console access. The independent owner uses the normal grant, never a reset endpoint.
    expect((await b.call("DELETE", `${operators}/${primary.id}`, { reason })).status).toBe(200);
    expect((await p.get("/api/account/me")).status).toBe(200);
    expect((await p.get("/api/console/me")).status).toBe(403);
    expect((await b.get(read)).body).toMatchObject({ ready: false, verifiedOwners: 1 });
    expect((await b.post(operators, { email: primary.email, role: "admin", reason })).status).toBe(201);
    const recovered = await signedIn(ctx, primary);
    expect((await recovered.get("/api/console/me")).status).toBe(200);
    expect((await recovered.get(read)).body).toMatchObject({ ready: true, verifiedOwners: 2 });
    const audit = await ctx.db.select({ action: platformAuditLogs.action }).from(platformAuditLogs);
    expect(audit.map(({ action }) => action)).toEqual(expect.arrayContaining(["operator.granted", "operator.removed"]));
  });

  it("does not count banned, expired, impersonated or previously cut-off owners", async () => {
    const { ctx, primary, backup, p } = await fixture();
    expect((await p.post(operators, { email: backup.email, role: "admin", reason })).status).toBe(201);
    const backupBrowser = await signedIn(ctx, backup);
    const id = (await backupBrowser.get("/api/auth/get-session")).body.session.id;
    expect(await ownerRecoveryReadiness(ctx.deps)).toMatchObject({ ready: true });
    const refuses = async () => {
      expect(await ownerRecoveryReadiness(ctx.deps)).toMatchObject({ ready: false, verifiedOwners: 1 });
      await expect(removeOperator(ctx.deps, primary.id)).rejects.toMatchObject({ code: "last_owner" });
    };
    await ctx.db.update(users).set({ banned: true }).where(eq(users.id, backup.id));
    await refuses();
    await ctx.db.update(users).set({ banned: false }).where(eq(users.id, backup.id));
    await ctx.db.update(sessions).set({ impersonatedBy: "synthetic-derived-session" }).where(eq(sessions.id, id));
    await refuses();
    await ctx.db.update(sessions).set({ impersonatedBy: null, expiresAt: new Date(0) }).where(eq(sessions.id, id));
    await refuses();
    await ctx.db.update(sessions).set({ expiresAt: new Date(Date.now() + 60_000) }).where(eq(sessions.id, id));
    await ctx.db.insert(operatorAccessAudit).values({ id: "first_operator_v1_end_sessions", action: "sessions_revoked", actorId: "synthetic-release", targetId: backup.id,
      observedOperator: true, requestedAt: new Date(), outcome: "applied" });
    await refuses();
  });

  it("keeps one effective owner when two departures are handled concurrently", async () => {
    const { ctx, primary, backup, p } = await fixture();
    expect((await p.post(operators, { email: backup.email, role: "admin", reason })).status).toBe(201);
    await signedIn(ctx, backup);
    const attempts = await Promise.allSettled([removeOperator(ctx.deps, primary.id), changeOperatorRole(ctx.deps, backup.id, "ops_admin")]);
    expect(attempts.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(attempts.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "last_owner" } });
    expect(await ownerRecoveryReadiness(ctx.deps)).toMatchObject({ ready: false, verifiedOwners: 1 });
  });
});
