import { describe, it, expect, beforeEach } from "vitest";
import { makeTestApp, Client } from "./helpers";
import { verifiedDomain } from "./priv1a-world";
import { PLANS } from "@/shared/plans";
import { planHasFeature } from "@/shared/plan-features";
import { WORKSPACE_ROLES, type WorkspaceRole } from "@/shared/roles";
import { organizations } from "@/server/db/schema";
import { forgetOrgCache } from "@/server/services/plans";
import { eq } from "drizzle-orm";

const tokenOf = (link: string) => link.split("/invite/")[1];
let ipSeq = 10;

async function setupWorkspace(env: Record<string, string> = {}) {
  const ctx = await makeTestApp({ MAIL_ARCHIVE_R111: "on", PEOPLE_R126: "on", ...env });
  const owner = new Client(ctx.app);
  await owner.signup("owner@acme.io", "Olive Owner");
  await owner.post("/api/org/plan", { plan: "enterprise" });
  const orgId = (await owner.get("/api/account/me")).body.organization.id as string;
  const domainId = await verifiedDomain(ctx, owner, "acme.io");
  const sales = await owner.post("/api/mailboxes", { domainId, localPart: "sales", displayName: "Sales" });
  const eng = await owner.post("/api/mailboxes", { domainId, localPart: "eng", displayName: "Engineering" });
  return {
    ctx,
    owner,
    orgId,
    salesId: sales.body.mailbox.id as string,
    engId: eng.body.mailbox.id as string,
  };
}

async function joinWithRole(
  ctx: Awaited<ReturnType<typeof makeTestApp>>,
  inviter: Client,
  email: string,
  name: string,
  role: Exclude<WorkspaceRole, "owner">,
  mailboxIds: string[] = [],
) {
  const inv = await inviter.post("/api/team/invites", { email, role, mailboxIds });
  expect(inv.status).toBe(201);
  const c = new Client(ctx.app);
  const ip = `198.51.100.${++ipSeq}`;
  const signed = await c.call("POST", "/api/auth/sign-up/email", { name, email, password: "a-strong-password" }, { "cf-connecting-ip": ip });
  expect(signed.status).toBe(200);
  const acc = await c.post(`/api/invites/${tokenOf(inv.body.link)}/accept`);
  expect(acc.status).toBe(200);
  const me = await c.get("/api/account/me");
  return { client: c, userId: me.body.user.id as string, me };
}

describe("Wave J: org structure, 7 roles, plans, licences, and workspace guests", () => {
  let ctx: Awaited<ReturnType<typeof makeTestApp>>;
  let owner: Client;
  let orgId: string;
  let salesId: string;
  let engId: string;

  beforeEach(async () => {
    ({ ctx, owner, orgId, salesId, engId } = await setupWorkspace());
  });

  it("supports all 7 workspace roles, enforces privilege boundaries, and scopes mailboxes via PRIV1a", async () => {
    expect(WORKSPACE_ROLES).toEqual([
      "owner",
      "admin",
      "billing_admin",
      "security_admin",
      "team_lead",
      "member",
      "guest",
    ]);

    const admin = await joinWithRole(ctx, owner, "admin@acme.io", "Ada Admin", "admin");
    const billing = await joinWithRole(ctx, owner, "billing@acme.io", "Bob Billing", "billing_admin", [salesId]);
    const security = await joinWithRole(ctx, owner, "sec@acme.io", "Sam Security", "security_admin", [engId]);
    const lead = await joinWithRole(ctx, owner, "lead@acme.io", "Lena Lead", "team_lead", [salesId]);
    const member = await joinWithRole(ctx, owner, "member@acme.io", "Max Member", "member", [salesId]);
    const guestRole = await joinWithRole(ctx, owner, "ext@acme.io", "Gina Guest", "guest", [salesId]);

    // Admin can invite non-privileged roles (team_lead, member, guest) but NOT privileged ones.
    for (const priv of ["admin", "billing_admin", "security_admin"] as const) {
      const r = await admin.client.post("/api/team/invites", { email: `p-${priv}@acme.io`, role: priv });
      expect(r.status).toBe(403);
    }
    const leadInv = await admin.client.post("/api/team/invites", { email: "lead2@acme.io", role: "team_lead" });
    expect(leadInv.status).toBe(201);
    const guestInv = await admin.client.post("/api/team/invites", { email: "guest2@acme.io", role: "guest" });
    expect(guestInv.status).toBe(201);

    // Billing admin: allowed on billing addons & licences, refused on domains, audit, SSO, invites; scoped mailboxes.
    expect((await billing.client.post("/api/billing/addons", { addons: { domain: 1 } })).status).toBe(200);
    expect((await billing.client.get("/api/team/licences")).status).toBe(200);
    expect((await billing.client.post("/api/domains", { name: "blocked.io" })).status).toBe(403);
    expect((await billing.client.get("/api/org/audit")).status).toBe(403);
    expect((await billing.client.put("/api/org/sso", { required: true })).status).toBe(403);
    expect((await billing.client.post("/api/team/invites", { email: "no@acme.io", role: "member" })).status).toBe(403);
    const billingBoxes = (await billing.client.get("/api/mail/overview")).body.mailboxes.map((m: { id: string }) => m.id);
    expect(billingBoxes).toEqual([salesId]);

    // Security admin: allowed on audit, audit export, mail archive, workspace guests; refused on billing & domains; scoped mailboxes.
    expect((await security.client.get("/api/org/audit")).status).toBe(200);
    const csvRes = await ctx.app.request("/api/org/audit/export?format=csv", {
      headers: { cookie: security.client.cookie, host: "localhost" },
    });
    expect(csvRes.status).toBe(200);
    expect((await security.client.get("/api/guests")).status).toBe(200);
    expect((await security.client.post("/api/mail-archive/policy/preview", { keepYears: 3 })).status).toBe(200);
    expect((await security.client.post("/api/billing/addons", { addons: { domain: 1 } })).status).toBe(403);
    expect((await security.client.post("/api/domains", { name: "blocked2.io" })).status).toBe(403);
    const secBoxes = (await security.client.get("/api/mail/overview")).body.mailboxes.map((m: { id: string }) => m.id);
    expect(secBoxes).toEqual([engId]);

    // Member and guest workspace roles: denied across all admin/billing/security endpoints and scoped to salesId only.
    for (const low of [lead, member, guestRole]) {
      expect((await low.client.post("/api/domains", { name: `d-${low.userId}.io` })).status).toBe(403);
      expect((await low.client.get("/api/org/audit")).status).toBe(403);
      expect((await low.client.post("/api/billing/addons", { addons: { domain: 1 } })).status).toBe(403);
      expect((await low.client.get("/api/guests")).status).toBe(403);
      const boxes = (await low.client.get("/api/mail/overview")).body.mailboxes.map((m: { id: string }) => m.id);
      expect(boxes).toEqual([salesId]);
    }
  });

  it("manages company structure hierarchy, prevents cycles, reparents on delete, and scopes team_lead mutations", async () => {
    const leadA = await joinWithRole(ctx, owner, "leada@acme.io", "Lead Alpha", "team_lead");
    const member1 = await joinWithRole(ctx, owner, "m1@acme.io", "Maya Member", "member");

    const dept = await owner.post("/api/org/units", { kind: "department", name: "Engineering", leadUserId: leadA.userId });
    expect(dept.status).toBe(201);
    const team = await owner.post("/api/org/units", { kind: "team", name: "Core API", parentId: dept.body.unit.id, leadUserId: leadA.userId });
    expect(team.status).toBe(201);
    const group = await owner.post("/api/org/units", { kind: "group", name: "Incident Guild", parentId: team.body.unit.id });
    expect(group.status).toBe(201);

    // Prevent parent cycles (department cannot become child of its descendant group).
    const cycle = await owner.patch(`/api/org/units/${dept.body.unit.id}`, { parentId: group.body.unit.id });
    expect(cycle.status).toBe(400);

    // team_lead can add/remove members in their led unit, but gets 403 on another unit they do not lead.
    const addOk = await leadA.client.post(`/api/org/units/${team.body.unit.id}/members`, { userId: member1.userId, role: "member" });
    expect(addOk.status).toBe(201);
    const addDenied = await leadA.client.post(`/api/org/units/${group.body.unit.id}/members`, { userId: member1.userId, role: "member" });
    expect(addDenied.status).toBe(403);

    // Staff list & /api/org/chart reflect unit memberships.
    const chart = await member1.client.get("/api/org/chart");
    expect(chart.status).toBe(200);
    expect(chart.body.units).toHaveLength(3);
    const meOnChart = chart.body.people.find((p: { userId: string }) => p.userId === member1.userId);
    expect(meOnChart.unitIds).toContain(team.body.unit.id);

    const staff = await member1.client.get("/api/people/staff");
    expect(staff.status).toBe(200);
    const staffMember = staff.body.people.find((p: { userId: string }) => p.userId === member1.userId);
    expect(staffMember.unitNames).toContain("Core API");

    // Deleting team reparents its child group up to dept.
    expect((await owner.del(`/api/org/units/${team.body.unit.id}`)).status).toBe(200);
    const afterDelete = await owner.get("/api/org/units");
    const updatedGroup = afterDelete.body.units.find((u: { id: string }) => u.id === group.body.unit.id);
    expect(updatedGroup.parentId).toBe(dept.body.unit.id);
  });

  it("enforces Enterprise/Owner plan features, per-seat licence gating, and seat caps", async () => {
    expect(planHasFeature("starter", "per_seat_licences")).toBe(false);
    expect(planHasFeature("business", "per_seat_licences")).toBe(true);
    expect(planHasFeature("business", "sso")).toBe(false);
    expect(planHasFeature("enterprise", "sso")).toBe(true);
    expect(planHasFeature("owner", "scim")).toBe(true);
    expect(PLANS.enterprise.limits.seats).toBe(1000);
    expect(PLANS.owner.limits.seats).toBe(5000);

    // Enterprise features & permissions exposed on /api/account/me and /api/org/features.
    const me = await owner.get("/api/account/me");
    expect(me.body.organization.plan).toBe("enterprise");
    expect(me.body.organization.effectivePlan).toBe("enterprise");
    expect(me.body.organization.features.per_seat_licences).toBe(true);
    expect(me.body.organization.features.sso).toBe(true);
    expect(me.body.organization.permissions).toContain("billing.manage");

    const features = await owner.get("/api/org/features");
    expect(features.status).toBe(200);
    expect(features.body.features.compliance_search).toBe(true);

    // Owner plan can also be resolved cleanly via DB & billing overview.
    await ctx.db.update(organizations).set({ plan: "owner" }).where(eq(organizations.id, orgId));
    forgetOrgCache(orgId);
    expect((await owner.get("/api/org/features")).body.effectivePlan).toBe("owner");

    // Drop to starter (free) -> PUT /api/team/licences must fail with 403 plan_upgrade_required.
    await ctx.db.update(organizations).set({ plan: "starter" }).where(eq(organizations.id, orgId));
    forgetOrgCache(orgId);
    const gated = await owner.put("/api/team/licences", { limits: { enterprise: 2 } });
    expect(gated.status).toBe(403);
    expect(gated.body.error.code).toBe("plan_upgrade_required");

    // Upgrade to business -> licence seat caps can be configured and enforced per member.
    await ctx.db.update(organizations).set({ plan: "business" }).where(eq(organizations.id, orgId));
    forgetOrgCache(orgId);
    const billing = await joinWithRole(ctx, owner, "bill@acme.io", "Bea Billing", "billing_admin");
    const m2 = await joinWithRole(ctx, owner, "m2@acme.io", "Mina Member", "member");

    const setCap = await billing.client.put("/api/team/licences", { limits: { enterprise: 1 } });
    expect(setCap.status).toBe(200);

    const assign1 = await billing.client.patch(`/api/team/members/${m2.userId}`, { licenceTier: "enterprise" });
    expect(assign1.status).toBe(200);

    // Second assignment to capped enterprise tier (limit = 1) must be refused with plan_limit.
    const assign2 = await billing.client.patch(`/api/team/members/${billing.userId}`, { licenceTier: "enterprise" });
    expect(assign2.status).toBe(403);
    expect(assign2.body.error.code).toBe("plan_limit");
  });

  it("manages workspace-wide guests, enforces guest expiry on session use, and supports bulk revoke", async () => {
    const p1 = (await owner.post("/api/projects", { name: "Alpha", key: "ALP" })).body.project;
    const p2 = (await owner.post("/api/projects", { name: "Beta", key: "BET" })).body.project;
    const security = await joinWithRole(ctx, owner, "sec2@acme.io", "Sec Lead", "security_admin");

    const future = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const g1 = await owner.post("/api/guests", { projectId: p1.id, email: "g1@client.test", name: "Guest One", expiresAt: future });
    const g2 = await owner.post("/api/guests", { projectId: p2.id, email: "g2@client.test", name: "Guest Two" });
    expect(g1.status).toBe(201);
    expect(g2.status).toBe(201);

    // Workspace-wide GET /api/guests returns both projects' guests to security_admin with projectName.
    const allGuests = await security.client.get("/api/guests");
    expect(allGuests.status).toBe(200);
    expect(allGuests.body.guests).toHaveLength(2);
    expect(allGuests.body.guests.map((g: { projectName: string }) => g.projectName).sort()).toEqual(["Alpha", "Beta"]);

    // Accept g1's guest invite link and verify active session works, then expire it immediately.
    const guestLinkToken = g1.body.inviteUrl.split("/g/")[1];
    const guestClient = new Client(ctx.app);
    expect((await guestClient.post("/api/guest/accept", { token: guestLinkToken })).status).toBe(200);
    expect((await guestClient.get("/api/guest/me")).status).toBe(200);

    const past = new Date(Date.now() - 60_000).toISOString();
    const expiredPatch = await security.client.patch(`/api/guests/${g1.body.guest.id}`, { expiresAt: past });
    expect(expiredPatch.status).toBe(200);
    expect(expiredPatch.body.guest.expired).toBe(true);
    expect((await guestClient.get("/api/guest/me")).status).toBe(401);

    // Bulk revoke removes remaining non-revoked guests.
    const bulk = await security.client.post("/api/guests/bulk-revoke", {
      ids: [g1.body.guest.id, g2.body.guest.id],
    });
    expect(bulk.status).toBe(200);
    expect(bulk.body.revoked).toBe(2);
    expect((await security.client.get("/api/guests")).body.guests).toHaveLength(0);
  });
});
