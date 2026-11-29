import { describe, it, expect, beforeEach } from "vitest";
import { and, eq } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import { verifiedDomain, inboundMail } from "./priv1a-world";
import { auditLogs, mailboxes, organizations, users } from "@/server/db/schema";
import { deliverInbound } from "@/server/services/mail/delivery";
import { mailboxKind } from "@/web/lib/premium5-r39";

/**
 * MB-8: an admin picks the type of a new address on a linked domain. Personal: it belongs to 1 member, and only that
 * member (and the people they share it with) opens it, like a normal private address. Shared: a team inbox, as before.
 * Without a type the API makes a shared mailbox, so old clients do not change.
 */
type Ctx = Awaited<ReturnType<typeof makeTestApp>>;
let ctx: Ctx;
let owner: Client;
let orgId: string;
let domainId: string;
let ipSeq = 0;
class IpClient extends Client {
  ip = `10.8.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;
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
  const res = await ctx.app.request(`/api/v1${path}`, { method, headers: { authorization: `Bearer ${key}`, host: "localhost", ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
};

beforeEach(async () => {
  ctx = await makeTestApp();
  owner = new IpClient(ctx.app);
  await owner.signup("olive@acme.io", "Olive Owner");
  orgId = (await owner.get("/api/account/me")).body.organization.id;
  await ctx.db.update(organizations).set({ plan: "business" }).where(eq(organizations.id, orgId));
  domainId = await verifiedDomain(ctx, owner, "acme.io");
});

describe("MB-8: create a personal or a shared address on a linked domain", () => {
  it("makes a personal address for a member: only that member opens it, admins and the workspace owner do not", async () => {
    const ada = await join("ada@acme.io", "Ada Admin", "admin");
    const pat = await join("pat@acme.io", "Pat Person", "member");
    const r = await ada.c.post("/api/mailboxes", { domainId, localPart: "pat.lee", displayName: "Pat Lee", type: "personal", ownerUserId: pat.id });
    expect(r.status).toBe(201);
    expect(r.body.mailbox).toMatchObject({ address: "pat.lee@acme.io", personal: true, ownerUserId: pat.id });
    const id = r.body.mailbox.id as string;

    const del = await deliverInbound(ctx.deps, inboundMail("pat.lee@acme.io", "friend@example.com", "PRIVATE-MB8", "only for pat"));
    expect(del.accepted).toBe(true);

    // Pat opens it and reads the mail.
    const patList = (await pat.c.get("/api/mailboxes")).body.mailboxes as { id: string; openable: boolean }[];
    expect(patList.find((m) => m.id === id)?.openable).toBe(true);
    const patMail = await pat.c.get(`/api/mail/messages?folder=inbox&mailbox=${id}&limit=20`);
    expect(JSON.stringify(patMail.body)).toContain("PRIVATE-MB8");

    // The admin who made it and the workspace owner see a reduced row and no mail.
    for (const c of [ada.c, owner]) {
      const row = ((await c.get("/api/mailboxes")).body.mailboxes as { id: string; openable: boolean; personal: boolean; ownerUserId: string }[]).find((m) => m.id === id);
      expect(row).toMatchObject({ openable: false, personal: true, ownerUserId: pat.id });
      const list = await c.get("/api/mail/messages?folder=inbox&limit=50");
      expect(JSON.stringify(list.body)).not.toContain("PRIVATE-MB8");
    }
  }, 60_000);

  it("makes a personal address for the admin who creates it", async () => {
    const meId = await idOf("olive@acme.io");
    const r = await owner.post("/api/mailboxes", { domainId, localPart: "olive", displayName: "Olive", type: "personal", ownerUserId: meId });
    expect(r.status).toBe(201);
    expect(r.body.mailbox).toMatchObject({ personal: true, ownerUserId: meId });
  });

  it("makes a shared address (team inbox) when asked, and when no type is sent", async () => {
    const shared = await owner.post("/api/mailboxes", { domainId, localPart: "sales", displayName: "Sales", type: "shared" });
    expect(shared.status).toBe(201);
    expect(shared.body.mailbox).toMatchObject({ personal: false, ownerUserId: null });
    const old = await owner.post("/api/mailboxes", { domainId, localPart: "hello", displayName: "Hello" });
    expect(old.status).toBe(201);
    expect(old.body.mailbox).toMatchObject({ personal: false, ownerUserId: null });
  });

  it("refuses a personal address with no owner, an owner from another workspace, an unknown owner or an agent member", async () => {
    const outsider = new IpClient(ctx.app);
    await outsider.signup("otto@other.io", "Otto Outsider", "Other");
    const outsiderId = await idOf("otto@other.io");
    const agentMember = await owner.post("/api/team/agents", { name: "Helper bot" });
    expect(agentMember.status).toBe(201);
    const agentUserId = agentMember.body.member.userId as string;
    const cases: [string, Record<string, unknown>][] = [
      ["no owner", { type: "personal" }],
      ["owner in another workspace", { type: "personal", ownerUserId: outsiderId }],
      ["unknown owner", { type: "personal", ownerUserId: "usr_doesnotexist000" }],
      ["owner with a shared address", { type: "shared", ownerUserId: outsiderId }],
      ["agent member", { type: "personal", ownerUserId: agentUserId }],
    ];
    for (const [why, extra] of cases) {
      const r = await owner.post("/api/mailboxes", { domainId, localPart: `x${Math.random().toString(36).slice(2, 7)}`, displayName: "X", ...extra });
      expect(`${why}: ${r.status}`).toBe(`${why}: 422`);
    }
    expect((await ctx.db.select({ id: mailboxes.id }).from(mailboxes).where(eq(mailboxes.orgId, orgId))).length).toBe(0);
  });

  it("refuses a personal address at a member's sign in address for anyone but that member (review R1)", async () => {
    const pat = await join("pat@acme.io", "Pat Person", "member");
    const max = await join("max@acme.io", "Max Member", "member");
    const key = (await owner.post("/api/developer/keys", { name: "Setup", scope: "full" })).body.secret as string;
    const wrong = await owner.post("/api/mailboxes", { domainId, localPart: "pat", displayName: "Pat", type: "personal", ownerUserId: max.id });
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.details.fields.ownerUserId).toContain("sign in address of another member");
    expect((await v1(key, "POST", "/mailboxes", { domainId, localPart: "pat", displayName: "Pat", type: "personal", ownerUserId: max.id })).status).toBe(422);
    expect(await ctx.db.select({ id: mailboxes.id }).from(mailboxes).where(eq(mailboxes.address, "pat@acme.io")).get()).toBeUndefined();
    // The member who signs in with the address may own it. The P37 notice and audit entry still come.
    const right = await owner.post("/api/mailboxes", { domainId, localPart: "pat", displayName: "Pat", type: "personal", ownerUserId: pat.id });
    expect(right.status).toBe(201);
    expect(right.body.mailbox).toMatchObject({ personal: true, ownerUserId: pat.id });
    const p37 = await ctx.db.select().from(auditLogs).where(and(eq(auditLogs.action, "mailbox.created_at_member_login"), eq(auditLogs.targetId, right.body.mailbox.id))).get();
    expect(p37).toBeDefined();
  });

  it("keeps a personal address closed to admins on every path: open by id, list, send and app passwords (review R5)", async () => {
    const ada = await join("ada@acme.io", "Ada Admin", "admin");
    const pat = await join("pat@acme.io", "Pat Person", "member");
    const id = (await ada.c.post("/api/mailboxes", { domainId, localPart: "pat.lee", displayName: "Pat Lee", type: "personal", ownerUserId: pat.id })).body.mailbox.id as string;
    await deliverInbound(ctx.deps, inboundMail("pat.lee@acme.io", "friend@example.com", "PRIVATE-R5", "only for pat"));
    const msgId = ((await pat.c.get(`/api/mail/messages?folder=inbox&mailbox=${id}&limit=20`)).body.messages as { id: string }[])[0]!.id;
    expect((await pat.c.get(`/api/mail/messages/${msgId}`)).status).toBe(200);
    for (const c of [ada.c, owner]) {
      expect([403, 404]).toContain((await c.get(`/api/mail/messages/${msgId}`)).status);
      const byBox = await c.get(`/api/mail/messages?folder=inbox&mailbox=${id}&limit=20`);
      expect(JSON.stringify(byBox.body)).not.toContain("PRIVATE-R5");
      expect([403, 404]).toContain((await c.post("/api/mail/send", { mailboxId: id, to: ["x@example.com"], subject: "s", text: "t" })).status);
      expect([403, 404]).toContain((await c.post(`/api/mail-access/mailboxes/${id}/app-passwords`, { name: "Phone" })).status);
    }
    // The owner sends, and gets past the access check for an app password (this test server has no mail server: 409).
    expect((await pat.c.post("/api/mail/send", { mailboxId: id, to: ["x@example.com"], subject: "s", text: "t" })).status).toBeLessThan(300);
    const apw = await pat.c.post(`/api/mail-access/mailboxes/${id}/app-passwords`, { name: "Phone" });
    expect(apw.status).toBe(409);
    expect(apw.body.error.code).toBe("mail_server_not_connected");
  }, 60_000);

  it("does not let a member create an address of any type", async () => {
    const max = await join("max@acme.io", "Max Member", "member");
    const r = await max.c.post("/api/mailboxes", { domainId, localPart: "max", displayName: "Max", type: "personal", ownerUserId: max.id });
    expect(r.status).toBe(403);
  });

  it("records the type and the owner in the audit log", async () => {
    const pat = await join("pat@acme.io", "Pat Person", "member");
    const r = await owner.post("/api/mailboxes", { domainId, localPart: "pat", displayName: "Pat", type: "personal", ownerUserId: pat.id });
    const row = await ctx.db.select().from(auditLogs).where(and(eq(auditLogs.action, "mailbox.created"), eq(auditLogs.targetId, r.body.mailbox.id))).get();
    expect(JSON.parse(String(row?.metadata))).toMatchObject({ address: "pat@acme.io", type: "personal", ownerUserId: pat.id });
  });

  it("takes the same type and owner on the public API", async () => {
    const pat = await join("pat@acme.io", "Pat Person", "member");
    const key = (await owner.post("/api/developer/keys", { name: "Setup", scope: "full" })).body.secret as string;
    const p = await v1(key, "POST", "/mailboxes", { domainId, localPart: "pat", displayName: "Pat", type: "personal", ownerUserId: pat.id });
    expect(p.status).toBe(201);
    expect(p.body).toMatchObject({ address: "pat@acme.io", type: "personal", ownerUserId: pat.id });
    const s = await v1(key, "POST", "/mailboxes", { domainId, localPart: "support", displayName: "Support" });
    expect(s.status).toBe(201);
    expect(s.body).toMatchObject({ type: "shared", ownerUserId: null });
    expect((await v1(key, "POST", "/mailboxes", { domainId, localPart: "nobody", displayName: "Nobody", type: "personal" })).status).toBe(422);
    expect((await ctx.db.select({ personal: mailboxes.personal }).from(mailboxes).where(eq(mailboxes.address, "pat@acme.io")).get())?.personal).toBe(true);
  });
});

describe("MB-8: the type pill reads the stored type", () => {
  it("shows Personal for a personal mailbox and Shared for a team mailbox, whatever the address or the grants", () => {
    expect(mailboxKind({ id: "a", personal: true }, [])).toBe("personal");
    expect(mailboxKind({ id: "a", personal: true }, [{ kind: "human", mailboxIds: ["a"] }, { kind: "human", mailboxIds: ["a"] }])).toBe("personal");
    expect(mailboxKind({ id: "b", personal: false }, [])).toBe("shared");
    expect(mailboxKind({ id: "b", personal: false }, [{ kind: "human", mailboxIds: ["b"] }])).toBe("shared");
    expect(mailboxKind({ id: "c", personal: false }, [{ kind: "agent", mailboxIds: ["c"] }])).toBe("agent");
  });
});
