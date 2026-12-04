import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import { auditLogs, members, organizations, users } from "@/server/db/schema";
import { newId } from "@/server/lib/crypto";

describe("personal workspace creation race guard", () => {
  it("creates only one personal workspace under concurrent first-sign-in requests", async () => {
    const ctx = await makeTestApp({ TOURS_R130: "1" });
    const c = new Client(ctx.app);

    const signup = await c.post("/api/auth/sign-up/email", {
      name: "Infra Tracer",
      email: "infra@example.com",
      password: "a-strong-password",
    });
    expect(signup.status).toBe(200);

    const user = await ctx.db.select().from(users).where(eq(users.email, "infra@example.com")).get();
    expect(user).toBeDefined();

    // Simulate concurrent initial shell boot requests hitting resolveAuth at once
    const responses = await Promise.all([
      c.get("/api/account/me"),
      c.get("/api/tours/me"),
      c.get("/api/account/me"),
      c.get("/api/counts"),
      c.get("/api/tours/me"),
      c.get("/api/account/workspaces"),
    ]);

    for (const r of responses) {
      expect(r.status).toBe(200);
    }

    const meOrgIds = [responses[0].body.organization.id, responses[2].body.organization.id];
    expect(meOrgIds[0]).toBeTruthy();
    expect(meOrgIds[1]).toBe(meOrgIds[0]);

    const userMemberships = await ctx.db.select().from(members).where(eq(members.userId, user!.id)).all();
    expect(userMemberships).toHaveLength(1);
    expect(userMemberships[0].organizationId).toBe(meOrgIds[0]);

    const wsList = await c.get("/api/account/workspaces");
    expect(wsList.status).toBe(200);
    expect(wsList.body.workspaces).toHaveLength(1);

    const audits = await ctx.db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.actorUserId, user!.id), eq(auditLogs.action, "account.created")))
      .all();
    expect(audits).toHaveLength(1);
  });

  it("renaming during onboarding leaves a single company workspace with no leftover orphan", async () => {
    const ctx = await makeTestApp({ TOURS_R130: "1" });
    const c = new Client(ctx.app);

    const signup = await c.post("/api/auth/sign-up/email", {
      name: "Kamal B",
      email: "kamal@example.com",
      password: "a-strong-password",
    });
    expect(signup.status).toBe(200);

    await Promise.all([c.get("/api/account/me"), c.get("/api/tours/me")]);

    const onboard = await c.post("/api/account/onboarding", {
      name: "Kamal B",
      company: "Acme Corp",
      country: "AU",
      timezone: "Australia/Sydney",
      locale: "en",
    });
    expect(onboard.status).toBe(200);

    const wsList = await c.get("/api/account/workspaces");
    expect(wsList.status).toBe(200);
    expect(wsList.body.workspaces).toHaveLength(1);
    expect(wsList.body.workspaces[0].name).toBe("Acme Corp");
  });

  it("never re-attaches a user to their old personal workspace if they transferred and left it", async () => {
    const ctx = await makeTestApp();
    const userA = new Client(ctx.app);
    const userB = new Client(ctx.app);

    expect(
      (await userA.post("/api/auth/sign-up/email", { name: "User A", email: "usera@example.com", password: "a-strong-password" })).status,
    ).toBe(200);
    expect(
      (await userB.post("/api/auth/sign-up/email", { name: "User B", email: "userb@example.com", password: "a-strong-password" })).status,
    ).toBe(200);

    const meA1 = await userA.get("/api/account/me");
    const meB1 = await userB.get("/api/account/me");
    const origOrgAId = meA1.body.organization.id as string;
    const rowA = await ctx.db.select().from(users).where(eq(users.email, "usera@example.com")).get();
    const rowB = await ctx.db.select().from(users).where(eq(users.email, "userb@example.com")).get();

    // Verify deterministic slug was used for User A's initial workspace
    const origOrgA = await ctx.db.select().from(organizations).where(eq(organizations.id, origOrgAId)).get();
    expect(origOrgA?.slug).toBe(`personal-${rowA!.id}`);

    // Transfer original workspace to User B and remove User A from it
    await ctx.db.insert(members).values({
      id: newId("mem"),
      organizationId: origOrgAId,
      userId: rowB!.id,
      role: "owner",
      createdAt: ctx.deps.now(),
    });
    await ctx.db.delete(members).where(and(eq(members.organizationId, origOrgAId), eq(members.userId, rowA!.id)));

    // User A makes a new request with no memberships left: must get a brand-new org, not User B's
    const meA2 = await userA.get("/api/account/me");
    expect(meA2.status).toBe(200);
    expect(meA2.body.organization.id).not.toBe(origOrgAId);

    const membershipsInOrig = await ctx.db.select().from(members).where(eq(members.organizationId, origOrgAId)).all();
    expect(membershipsInOrig.map((m) => m.userId)).toEqual([rowB!.id]);
    expect(meB1.status).toBe(200);
  });
});
