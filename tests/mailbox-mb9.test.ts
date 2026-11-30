import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { Client, makeTestApp } from "./helpers";
import { inboundMail, verifiedDomain } from "./priv1a-world";
import { auditLogs, authEmailHooks, domains, hdSettings, mailboxAccess, mailboxDelegations, mailboxes, organizations, users } from "@/server/db/schema";
import { deliverInbound } from "@/server/services/mail/delivery";
import { newId } from "@/server/lib/crypto";

type Ctx = Awaited<ReturnType<typeof makeTestApp>>;
let ctx: Ctx;
let owner: Client;
let orgId: string;
let domainId: string;
let ipSeq = 0;

class IpClient extends Client {
  ip = `10.9.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;
  override call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    return super.call(method, path, body, { "cf-connecting-ip": this.ip, ...headers });
  }
}

const idOf = async (email: string) => (await ctx.db.select({ id: users.id }).from(users).where(eq(users.email, email)).get())!.id;

async function join(email: string, name: string, role: "admin" | "member") {
  const inv = await owner.post("/api/team/invites", { email, role, mailboxIds: [] });
  if (inv.status !== 201) throw new Error(`invite ${inv.status} ${JSON.stringify(inv.body)}`);
  const c = new IpClient(ctx.app);
  await c.signup(email, name, "");
  const acc = await c.post(`/api/invites/${inv.body.link.split("/invite/")[1]}/accept`);
  if (acc.status !== 200) throw new Error(`accept ${acc.status}`);
  return { c, id: await idOf(email) };
}

const v1 = async (key: string, method: string, path: string, body?: unknown) => {
  const res = await ctx.app.request(`/api/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${key}`,
      host: "localhost",
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() as Record<string, unknown> };
};

beforeEach(async () => {
  ctx = await makeTestApp();
  owner = new IpClient(ctx.app);
  await owner.signup("olive@acme.io", "Olive Owner");
  orgId = (await owner.get("/api/account/me")).body.organization.id;
  await ctx.db.update(organizations).set({ plan: "business" }).where(eq(organizations.id, orgId));
  domainId = await verifiedDomain(ctx, owner, "acme.io");
});

describe("MB-9: assign existing shared mailbox to a person", () => {
  it("converts a shared mailbox to personal, clears prior shared grants, hides mail from admins/owner, and logs audit", async () => {
    const ada = await join("ada@acme.io", "Ada Admin", "admin");
    const pat = await join("pat@acme.io", "Pat Person", "member");
    const sam = await join("sam@acme.io", "Sam Member", "member");

    const created = await owner.post("/api/mailboxes", {
      domainId,
      localPart: "pat.desk",
      displayName: "Pat Desk",
      type: "shared",
    });
    expect(created.status).toBe(201);
    const id = created.body.mailbox.id as string;

    await owner.patch(`/api/team/members/${pat.id}`, { mailboxIds: [id] });
    await owner.patch(`/api/team/members/${sam.id}`, { mailboxIds: [id] });
    await deliverInbound(ctx.deps, inboundMail("pat.desk@acme.io", "client@example.com", "CONVERTED-PRIVATE", "hello"));

    // Assign mailbox exclusively to Pat.
    const assigned = await ada.c.post(`/api/mailboxes/${id}/assign-owner`, { ownerUserId: pat.id });
    expect(assigned.status).toBe(200);
    expect(assigned.body.mailbox).toMatchObject({ id, personal: true, ownerUserId: pat.id });

    // Prior team mailbox_access grants are removed.
    const remainingAccess = await ctx.db.select().from(mailboxAccess).where(eq(mailboxAccess.mailboxId, id));
    expect(remainingAccess).toEqual([]);

    // Pat can read; Sam (previously granted), Ada (admin), and Olive (owner) cannot read it anymore.
    const patMail = await pat.c.get(`/api/mail/messages?folder=inbox&mailbox=${id}&limit=20`);
    expect(JSON.stringify(patMail.body)).toContain("CONVERTED-PRIVATE");

    for (const c of [sam.c, ada.c, owner]) {
      const boxMail = await c.get(`/api/mail/messages?folder=inbox&mailbox=${id}&limit=20`);
      expect(JSON.stringify(boxMail.body)).not.toContain("CONVERTED-PRIVATE");
    }

    const row = await ctx.db.select().from(auditLogs).where(and(eq(auditLogs.action, "mailbox.assigned_personal"), eq(auditLogs.targetId, id))).get();
    expect(row).toBeDefined();
    expect(JSON.parse(String(row?.metadata))).toMatchObject({ address: "pat.desk@acme.io", ownerUserId: pat.id });
  }, 60_000);

  it("refuses assigning already-personal, agent, catch-all, auth-hook, helpdesk, or foreign-login mailboxes", async () => {
    const pat = await join("pat@acme.io", "Pat Person", "member");
    const max = await join("max@acme.io", "Max Member", "member");

    const personalBox = await owner.post("/api/mailboxes", {
      domainId, localPart: "pat.own", displayName: "Pat", type: "personal", ownerUserId: pat.id,
    });
    expect((await owner.post(`/api/mailboxes/${personalBox.body.mailbox.id}/assign-owner`, { ownerUserId: max.id })).status).toBe(409);

    const agentMember = await owner.post("/api/team/agents", { name: "Bot" });
    const agentUserId = agentMember.body.member.userId as string;

    const sharedBox = await owner.post("/api/mailboxes", { domainId, localPart: "teambox", displayName: "Team" });
    const sharedId = sharedBox.body.mailbox.id as string;

    expect((await owner.post(`/api/mailboxes/${sharedId}/assign-owner`, { ownerUserId: agentUserId })).status).toBe(422);
    expect((await max.c.post(`/api/mailboxes/${sharedId}/assign-owner`, { ownerUserId: max.id })).status).toBe(403);

    // Domain catch-all guard.
    await ctx.db.update(domains).set({ catchAllMailboxId: sharedId }).where(eq(domains.id, domainId));
    expect((await owner.post(`/api/mailboxes/${sharedId}/assign-owner`, { ownerUserId: pat.id })).status).toBe(409);
    await ctx.db.update(domains).set({ catchAllMailboxId: null }).where(eq(domains.id, domainId));

    // Auth email hook guard.
    await ctx.db.insert(authEmailHooks).values({
      id: newId("aeh"), orgId, mailboxId: sharedId, kind: "supabase", secretEnc: "enc",
      supabaseUrl: "https://ref.supabase.co", appName: "Acme", createdAt: new Date(),
    });
    expect((await owner.post(`/api/mailboxes/${sharedId}/assign-owner`, { ownerUserId: pat.id })).status).toBe(409);
    await ctx.db.delete(authEmailHooks).where(eq(authEmailHooks.mailboxId, sharedId));

    // Helpdesk mailbox guard.
    await ctx.db.insert(hdSettings).values({
      orgId, widgetKey: newId("wgt"), settings: JSON.stringify({ mailboxIds: [sharedId] }),
    });
    expect((await owner.post(`/api/mailboxes/${sharedId}/assign-owner`, { ownerUserId: pat.id })).status).toBe(409);
    await ctx.db.delete(hdSettings).where(eq(hdSettings.orgId, orgId));

    // Sign-in address of another member guard: create shared mailbox before teammate joins (so X3 leaves it shared),
    // then confirm assign-owner refuses assigning a login-address mailbox to someone else (422).
    const loginBox = await owner.post("/api/mailboxes", { domainId, localPart: "pat.later", displayName: "Pat Login" });
    const loginBoxId = loginBox.body.mailbox.id as string;
    await join("pat.later@acme.io", "Pat Later", "member");
    const wrongOwner = await owner.post(`/api/mailboxes/${loginBoxId}/assign-owner`, { ownerUserId: max.id });
    expect(wrongOwner.status).toBe(422);

    // Public v1 API converts valid shared mailbox cleanly.
    const key = (await owner.post("/api/developer/keys", { name: "Admin", scope: "full" })).body.secret as string;
    const v1Res = await v1(key, "POST", `/mailboxes/${sharedId}/assign-owner`, { ownerUserId: pat.id });
    expect(v1Res.status).toBe(200);
    expect(v1Res.body).toMatchObject({ id: sharedId, type: "personal", ownerUserId: pat.id });
  });
});

describe("MB-9 (criterion 8): only the owner can convert a personal mailbox to shared", () => {
  it("allows the personal owner (member) to make it shared, clears delegations, and refuses non-owner admins/owner/delegates", async () => {
    const ada = await join("ada@acme.io", "Ada Admin", "admin");
    const pat = await join("pat@acme.io", "Pat Person", "member");
    const sam = await join("sam@acme.io", "Sam Member", "member");

    const created = await owner.post("/api/mailboxes", {
      domainId,
      localPart: "pat.personal",
      displayName: "Pat Personal",
      type: "personal",
      ownerUserId: pat.id,
    });
    expect(created.status).toBe(201);
    const id = created.body.mailbox.id as string;

    await deliverInbound(ctx.deps, inboundMail("pat.personal@acme.io", "client@example.com", "PERSONAL-TO-SHARED", "body"));
    await pat.c.put(`/api/mailboxes/${id}/sharing/${sam.id}`, { level: "read" });

    // Non-owner admin and workspace owner get 404 (cannot open personal mailbox to convert it); read delegate gets 403.
    expect((await ada.c.post(`/api/mailboxes/${id}/make-shared`, {})).status).toBe(404);
    expect((await owner.post(`/api/mailboxes/${id}/make-shared`, {})).status).toBe(404);
    expect((await sam.c.post(`/api/mailboxes/${id}/make-shared`, {})).status).toBe(403);

    // Owner (workspace admin key acting via v1 for someone else's personal box) also refused.
    const key = (await owner.post("/api/developer/keys", { name: "Admin", scope: "full" })).body.secret as string;
    expect((await v1(key, "POST", `/mailboxes/${id}/make-shared`, {})).status).toBe(404);

    // Pat (personal owner) converts it to shared.
    const converted = await pat.c.post(`/api/mailboxes/${id}/make-shared`, {});
    expect(converted.status).toBe(200);
    expect(converted.body.mailbox).toMatchObject({ id, personal: false, ownerUserId: null });

    // Delegations cleared; workspace admins/owner can now read its mail.
    expect(await ctx.db.select().from(mailboxDelegations).where(eq(mailboxDelegations.mailboxId, id))).toEqual([]);
    const adminMail = await ada.c.get(`/api/mail/messages?folder=inbox&mailbox=${id}&limit=20`);
    expect(JSON.stringify(adminMail.body)).toContain("PERSONAL-TO-SHARED");

    const auditRow = await ctx.db.select().from(auditLogs).where(and(eq(auditLogs.action, "mailbox.made_shared"), eq(auditLogs.targetId, id))).get();
    expect(auditRow).toBeDefined();
    expect(JSON.parse(String(auditRow?.metadata))).toMatchObject({ address: "pat.personal@acme.io", previousOwnerUserId: pat.id });

    // Converting an already shared mailbox answers 409.
    expect((await pat.c.post(`/api/mailboxes/${id}/make-shared`, {})).status).toBe(409);
  }, 60_000);
});

describe("MB-9: create personal mailbox automatically when invited teammate accepts", () => {
  it("reserves the address at invite time, shows it in team/invite metadata, and creates a personal mailbox on accept", async () => {
    const inviteRes = await owner.post("/api/team/invites", {
      email: "nina@example.com",
      role: "member",
      mailboxIds: [],
      newMailbox: { domainId, localPart: "nina.roy", displayName: "Nina Roy" },
    });
    expect(inviteRes.status).toBe(201);
    const token = (inviteRes.body.link as string).split("/invite/")[1]!;

    // Duplicate reservation for another invite is rejected.
    const dupRes = await owner.post("/api/team/invites", {
      email: "other@example.com",
      role: "member",
      mailboxIds: [],
      newMailbox: { domainId, localPart: "nina.roy", displayName: "Other" },
    });
    expect(dupRes.status).toBe(409);

    // Visible in pending invites and public describe endpoint.
    const teamList = await owner.get("/api/team");
    expect(teamList.body.invites[0].newMailbox).toMatchObject({ domainId, localPart: "nina.roy", address: "nina.roy@acme.io" });
    const described = await owner.get(`/api/invites/${token}`);
    expect(described.body.invite.newMailbox).toMatchObject({ address: "nina.roy@acme.io" });

    // Resend keeps the mailbox reservation intact.
    const resent = await owner.post(`/api/team/invites/${inviteRes.body.id}/resend`);
    expect(resent.status).toBe(201);
    const resentToken = (resent.body.link as string).split("/invite/")[1]!;

    // Nina signs up and accepts the invitation -> personal mailbox created automatically.
    const nina = new IpClient(ctx.app);
    await nina.signup("nina@example.com", "Nina Roy", "");
    const acc = await nina.post(`/api/invites/${resentToken}/accept`);
    expect(acc.status).toBe(200);
    expect(acc.body.createdMailbox).toMatchObject({ address: "nina.roy@acme.io" });

    const ninaId = await idOf("nina@example.com");
    const boxRow = await ctx.db.select().from(mailboxes).where(eq(mailboxes.address, "nina.roy@acme.io")).get();
    expect(boxRow).toBeDefined();
    expect(boxRow?.personal).toBe(true);
    expect(boxRow?.ownerUserId).toBe(ninaId);

    // Only Nina can open mail in that mailbox, not the owner who invited her.
    await deliverInbound(ctx.deps, inboundMail("nina.roy@acme.io", "boss@example.com", "WELCOME-NINA", "private mailbox"));
    const ninaMsgs = await nina.get(`/api/mail/messages?folder=inbox&mailbox=${boxRow!.id}&limit=20`);
    expect(JSON.stringify(ninaMsgs.body)).toContain("WELCOME-NINA");
    const ownerMsgs = await owner.get(`/api/mail/messages?folder=inbox&mailbox=${boxRow!.id}&limit=20`);
    expect(JSON.stringify(ownerMsgs.body)).not.toContain("WELCOME-NINA");
  }, 60_000);
});
