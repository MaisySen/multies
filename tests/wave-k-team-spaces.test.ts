import { describe, it, expect, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import { verifiedDomain } from "./priv1a-world";
import { mailboxes, organizations } from "@/server/db/schema";
import { canOpen } from "@/server/services/mail-access-priv1a";
import type { WorkspaceRole } from "@/shared/roles";

const tokenOf = (link: string) => link.split("/invite/")[1];
let ipSeq = 40;

async function setupWorkspace() {
  const ctx = await makeTestApp({
    PEOPLE_R126: "on",
    FILES_PLUS_R101: "on",
  } as never);
  const owner = new Client(ctx.app);
  await owner.signup("owner@acme.io", "Olive Owner", "Acme Corp");
  await owner.post("/api/org/plan", { plan: "enterprise" });
  const me = await owner.get("/api/account/me");
  const orgId = me.body.organization.id as string;
  const orgRow = await ctx.deps.db.select({ slug: organizations.slug }).from(organizations).where(eq(organizations.id, orgId)).get();
  const orgSlug = orgRow?.slug ?? orgId;
  const ownerId = me.body.user.id as string;
  const domainId = await verifiedDomain(ctx, owner, "acme.io");
  const support = await owner.post("/api/mailboxes", {
    domainId,
    localPart: "support",
    displayName: "Support Team",
  });
  return {
    ctx,
    owner,
    ownerId,
    orgId,
    orgSlug,
    domainId,
    supportMailboxId: support.body.mailbox.id as string,
  };
}

async function joinWithRole(
  ctx: Awaited<ReturnType<typeof makeTestApp>>,
  inviter: Client,
  email: string,
  name: string,
  role: Exclude<WorkspaceRole, "owner">,
) {
  const inv = await inviter.post("/api/team/invites", { email, role, mailboxIds: [] });
  expect(inv.status).toBe(201);
  const c = new Client(ctx.app);
  const ip = `198.51.101.${++ipSeq}`;
  const signed = await c.call(
    "POST",
    "/api/auth/sign-up/email",
    { name, email, password: "a-strong-password" },
    { "cf-connecting-ip": ip },
  );
  expect(signed.status).toBe(200);
  const acc = await c.post(`/api/invites/${tokenOf(inv.body.link)}/accept`);
  expect(acc.status).toBe(200);
  const me = await c.get("/api/account/me");
  return { client: c, userId: me.body.user.id as string };
}

describe("Wave K: Team Spaces, Shared Inboxes, Team Drive, Fixed Rooms, Projects/Goals Spaces, and Leave Approvals", () => {
  let ctx: Awaited<ReturnType<typeof makeTestApp>>;
  let owner: Client;
  let ownerId: string;
  let orgId: string;
  let orgSlug: string;
  let supportMailboxId: string;

  beforeEach(async () => {
    ({ ctx, owner, ownerId, orgId, orgSlug, supportMailboxId } = await setupWorkspace());
  });

  it("lists team spaces with live counts, provisions unit channels, and syncs channel membership", async () => {
    const alice = await joinWithRole(ctx, owner, "alice@acme.io", "Alice", "member");
    const bob = await joinWithRole(ctx, owner, "bob@acme.io", "Bob", "member");

    const unitRes = await owner.post("/api/org/units", {
      name: "Engineering",
      kind: "department",
      description: "Core product engineering",
      leadUserId: ownerId,
    });
    expect(unitRes.status).toBe(201);
    const unitId = unitRes.body.unit.id as string;

    expect((await owner.post(`/api/org/units/${unitId}/members`, { userId: alice.userId, role: "member" })).status).toBe(201);

    const chRes = await owner.post(`/api/spaces/${unitId}/channel`, { private: true });
    expect(chRes.status).toBe(201);
    const channelId = chRes.body.channel.id as string;
    expect(chRes.body.channel.unitId).toBe(unitId);

    // Alice was already in the unit so she sees the private channel; Bob is not yet in the unit.
    expect((await alice.client.get(`/api/chat/channels/${channelId}`)).status).toBe(200);
    expect((await bob.client.get(`/api/chat/channels/${channelId}`)).status).toBe(404);

    // Adding Bob to the unit automatically grants access to the unit's private channel.
    await owner.post(`/api/org/units/${unitId}/members`, { userId: bob.userId, role: "member" });
    expect((await bob.client.get(`/api/chat/channels/${channelId}`)).status).toBe(200);

    // Removing Alice from the unit revokes membership on the unit's channel.
    await owner.del(`/api/org/units/${unitId}/members/${alice.userId}`);
    expect((await alice.client.get(`/api/chat/channels/${channelId}`)).status).toBe(404);

    const list = await owner.get("/api/spaces");
    expect(list.status).toBe(200);
    expect(list.body.spaces[0].counts).toMatchObject({ channels: 1 });

    // Cross-workspace isolation
    const outsider = new Client(ctx.app);
    await outsider.signup("zoe@other.io", "Zoe");
    expect((await outsider.get(`/api/spaces/${unitId}`)).status).toBe(404);
  });

  it("inherits shared team mailboxes for unit members while keeping personal mailboxes strictly private", async () => {
    const dev = await joinWithRole(ctx, owner, "dev@acme.io", "Dev", "member");
    const mkt = await joinWithRole(ctx, owner, "mkt@acme.io", "Mkt", "member");

    const unitRes = await owner.post("/api/org/units", { name: "Support Desk", kind: "team" });
    const unitId = unitRes.body.unit.id as string;

    // Personal mailbox cannot be linked to a team space
    const devPersonal = await owner.post("/api/free-address/claim", { localPart: "devpersonal" }).catch(() => null);
    if (devPersonal && devPersonal.status === 201) {
      const pRes = await owner.post(`/api/spaces/${unitId}/mailboxes`, { mailboxId: devPersonal.body.mailbox.id });
      expect(pRes.status).toBe(422);
    } else {
      // Also test direct personal mailbox guard via DB flag
      await ctx.deps.db.update(mailboxes).set({ personal: true, ownerUserId: dev.userId }).where(eq(mailboxes.id, supportMailboxId));
      const pRes = await owner.post(`/api/spaces/${unitId}/mailboxes`, { mailboxId: supportMailboxId });
      expect(pRes.status).toBe(422);
      await ctx.deps.db.update(mailboxes).set({ personal: false, ownerUserId: null }).where(eq(mailboxes.id, supportMailboxId));
    }

    // Initially neither Dev nor Mkt can open support@acme.io
    expect(await canOpen(ctx.deps.db, { orgId, userId: dev.userId, role: "member" }, supportMailboxId, "read")).toBe(false);

    // Link shared team mailbox & add Dev to unit -> Dev gains access, Mkt stays excluded
    expect((await owner.post(`/api/spaces/${unitId}/mailboxes`, { mailboxId: supportMailboxId })).status).toBe(201);
    await owner.post(`/api/org/units/${unitId}/members`, { userId: dev.userId, role: "member" });
    expect(await canOpen(ctx.deps.db, { orgId, userId: dev.userId, role: "member" }, supportMailboxId, "read")).toBe(true);
    expect(await canOpen(ctx.deps.db, { orgId, userId: mkt.userId, role: "member" }, supportMailboxId, "read")).toBe(false);

    // Space detail exposes linked mailbox to unit member
    const detail = await dev.client.get(`/api/spaces/${unitId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.mailboxes.map((m: { id: string }) => m.id)).toEqual([supportMailboxId]);

    // Unlink revokes inherited access
    expect((await owner.del(`/api/spaces/${unitId}/mailboxes/${supportMailboxId}`)).status).toBe(200);
    expect(await canOpen(ctx.deps.db, { orgId, userId: dev.userId, role: "member" }, supportMailboxId, "read")).toBe(false);
  });

  it("scopes team drive folders and files to unit members while leaving workspace root open", async () => {
    const inside = await joinWithRole(ctx, owner, "inside@acme.io", "Inside", "member");
    const outside = await joinWithRole(ctx, owner, "outside@acme.io", "Outside", "member");

    const unitId = (await owner.post("/api/org/units", { name: "Finance", kind: "team" })).body.unit.id as string;
    await owner.post(`/api/org/units/${unitId}/members`, { userId: inside.userId, role: "member" });

    const folder = await inside.client.post("/api/drive/folders", {
      space: "team",
      unitId,
      name: "Audits",
    });
    expect(folder.status).toBe(200);
    const folderId = folder.body.item.id as string;
    expect(folder.body.item.unitId).toBe(unitId);

    const listIn = await inside.client.get(`/api/drive/list?view=team&unitId=${unitId}`);
    expect(listIn.status).toBe(200);
    expect(listIn.body.items.map((x: { id: string }) => x.id)).toContain(folderId);

    // Non-member cannot list, create, or read inside another unit's drive
    expect((await outside.client.get(`/api/drive/list?view=team&unitId=${unitId}`)).status).toBe(403);
    expect((await outside.client.get(`/api/drive/items/${folderId}`)).status).toBe(404);
    expect((await outside.client.post("/api/drive/folders", { space: "team", unitId, name: "Leak" })).status).toBe(403);

    // Workspace-wide team drive stays separate from scoped unit drive
    const rootList = await outside.client.get("/api/drive/list?view=team");
    expect(rootList.status).toBe(200);
    expect(rootList.body.items.map((x: { id: string }) => x.id)).not.toContain(folderId);
  });

  it("supports fixed-link meeting rooms, team calendars (.json + .ics), company lobby, and unitId on projects & goals", async () => {
    const lead = await joinWithRole(ctx, owner, "lead@acme.io", "Lee Lead", "team_lead");
    const member = await joinWithRole(ctx, owner, "mem@acme.io", "Mia Member", "member");

    const unitRes = await owner.post("/api/org/units", {
      name: "Product Design",
      kind: "team",
      leadUserId: lead.userId,
    });
    const unitId = unitRes.body.unit.id as string;
    await owner.post(`/api/org/units/${unitId}/members`, { userId: member.userId, role: "member" });

    // Projects & Goals accept and filter by unitId
    const badPrj = await owner.post("/api/projects", { name: "Bad", unitId: "unit_missing" });
    expect(badPrj.status).toBe(422);

    const prj = await owner.post("/api/projects", { name: "Design System", unitId });
    expect(prj.status).toBe(201);
    expect(prj.body.project.unitId).toBe(unitId);

    const tsk = await owner.post("/api/tasks", {
      title: "Ship tokens",
      projectId: prj.body.project.id,
      due: "2026-12-05",
    });
    expect(tsk.status).toBe(201);

    const gol = await owner.post("/api/goals", { name: "Design Polish", unitId });
    expect(gol.status).toBe(201);
    expect(gol.body.goal.unitId).toBe(unitId);
    expect((await owner.get(`/api/goals?unitId=${unitId}`)).body.goals).toHaveLength(1);
    expect((await owner.get(`/api/projects?unitId=${unitId}`)).body.projects.map((p: { id: string }) => p.id)).toEqual([prj.body.project.id]);

    // Fixed meeting room + duplicate slug 409 + paused room 409 + public info
    const room = await lead.client.post("/api/meeting-rooms", {
      title: "Design Critique",
      slug: "design-crit",
      unitId,
    });
    expect(room.status).toBe(201);
    expect(room.body.room.publicUrl).toContain(`/r/${orgSlug}/design-crit`);

    expect((await owner.post("/api/meeting-rooms", { title: "Dup", slug: "design-crit" })).status).toBe(409);

    const anon = new Client(ctx.app);
    const pub = await anon.get(`/api/public/rooms/${orgSlug}/design-crit`);
    expect(pub.status).toBe(200);
    expect(pub.body.room.title).toBe("Design Critique");
    expect(pub.body.room.orgId).toBeUndefined();

    await lead.client.patch(`/api/meeting-rooms/${room.body.room.id}`, { active: false });
    expect((await owner.post(`/api/meeting-rooms/${room.body.room.id}/join`, {})).status).toBe(409);
    expect((await anon.post(`/api/public/rooms/${orgSlug}/design-crit/join`, { name: "Guest" })).status).toBe(409);

    // Company lobby announcements (member 403, team_lead 201)
    expect((await member.client.post("/api/lobby/announcements", { body: "Nope" })).status).toBe(403);
    const ann = await lead.client.post("/api/lobby/announcements", { body: "Design tokens v2 are live!" });
    expect(ann.status).toBe(201);

    const lobby = await member.client.get("/api/lobby");
    expect(lobby.status).toBe(200);
    expect(lobby.body.announcements[0].body).toBe("Design tokens v2 are live!");

    // Team calendar (.json + .ics) aggregates tasks & approved leave
    await owner.post(`/api/people/staff/${member.userId}/away`, {
      startDate: "2026-12-03",
      endDate: "2026-12-04",
      kind: "annual",
      note: "Break",
    });
    const cal = await member.client.get(`/api/spaces/${unitId}/calendar?from=2026-12-01&to=2026-12-10`);
    expect(cal.status).toBe(200);
    expect(cal.body.tasks.map((t: { title: string }) => t.title)).toContain("Ship tokens");
    expect(cal.body.away).toHaveLength(1);

    const ics = await member.client.get(`/api/spaces/${unitId}/calendar.ics?from=2026-12-01&to=2026-12-10`);
    expect(ics.status).toBe(200);
    expect(String(ics.body)).toContain("BEGIN:VCALENDAR");
    expect(String(ics.body)).toContain("Mia Member away (annual)");
  });

  it("routes member leave requests through pending -> manager/lead/admin approve or reject", async () => {
    const lead = await joinWithRole(ctx, owner, "tl@acme.io", "Terry Lead", "team_lead");
    const worker = await joinWithRole(ctx, owner, "wrk@acme.io", "Wendy Worker", "member");
    const peer = await joinWithRole(ctx, owner, "peer@acme.io", "Pat Peer", "member");

    const unitId = (await owner.post("/api/org/units", { name: "Ops", kind: "team", leadUserId: lead.userId })).body.unit.id as string;
    await owner.post(`/api/org/units/${unitId}/members`, { userId: worker.userId, role: "member" });

    // Member leave request starts as pending
    const req1 = await worker.client.post(`/api/people/staff/${worker.userId}/away`, {
      startDate: "2027-01-10",
      endDate: "2027-01-12",
      kind: "annual",
      note: "Family trip",
    });
    expect(req1.status).toBe(201);
    expect(req1.body.away.status).toBe("pending");
    expect(req1.body.away.kind).toBe("annual");

    // Unrelated peer cannot approve
    expect((await peer.client.post(`/api/people/away/${req1.body.away.id}/approve`, {})).status).toBe(403);
    // Worker cannot self-approve
    expect((await worker.client.post(`/api/people/away/${req1.body.away.id}/approve`, {})).status).toBe(403);

    // Lead sees canDecide = true in pending list and approves it
    const pendingList = await lead.client.get("/api/people/away?status=pending");
    expect(pendingList.status).toBe(200);
    expect(pendingList.body.away[0]).toMatchObject({ id: req1.body.away.id, canDecide: true, status: "pending" });

    const approved = await lead.client.post(`/api/people/away/${req1.body.away.id}/approve`, {});
    expect(approved.status).toBe(200);
    expect(approved.body.away.status).toBe("approved");
    expect(approved.body.away.decidedBy).toBe(lead.userId);

    // Second request can be rejected with a reason by admin
    const req2 = await worker.client.post(`/api/people/staff/${worker.userId}/away`, {
      startDate: "2027-02-01",
      endDate: "2027-02-02",
      kind: "sick",
    });
    const rej = await owner.post(`/api/people/away/${req2.body.away.id}/reject`, { reason: "Please resubmit dates" });
    expect(rej.status).toBe(200);
    expect(rej.body.away.status).toBe("rejected");
    expect(rej.body.away.rejectReason).toBe("Please resubmit dates");

    // Default /api/people/away omits rejected entries while approved stays visible
    const active = await worker.client.get("/api/people/away");
    expect(active.body.away.map((a: { id: string }) => a.id)).toEqual([req1.body.away.id]);
    const all = await worker.client.get("/api/people/away?status=all");
    expect(all.body.away).toHaveLength(2);
  });
});
