/**
 * Wave 3 review Y8 (a): when the workspace owner makes a team mailbox at a member's sign in address that member's
 * personal mailbox (or assigns a shared mailbox to a person via MB-9), app passwords other people made while it was a
 * team mailbox are destroyed in D1, while app passwords owned by the new owner remain.
 */
import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { privacyWorld } from "./priv1a-world";
import { appPasswords, mailboxAccess, mailboxes, users } from "@/server/db/schema";
import { Client } from "./helpers";

describe("Y8 (a): converting a team mailbox to personal destroys foreign app passwords", () => {
  it("destroys foreign app passwords and keeps the owner's on POST /api/mailboxes/:id/make-personal", async () => {
    const w = await privacyWorld();
    const id = "mbx_y8aloginbox0001";
    const local = `kim${w.n}`;
    await w.ctx.db.insert(mailboxes).values({ id, orgId: w.orgId, domainId: w.domainId, localPart: local, address: `${local}@acme.io`, displayName: local, quotaMb: 100 });
    await w.ctx.db.insert(mailboxAccess).values({ orgId: w.orgId, userId: w.member.id, mailboxId: id });
    const inv = await w.owner.post("/api/team/invites", { email: `${local}@acme.io`, role: "member" });
    const c = new Client(w.ctx.app);
    await c.call("POST", "/api/auth/sign-up/email", { name: "Kim", email: `${local}@acme.io`, password: "a-strong-password" }, { "cf-connecting-ip": `10.79.${w.n % 250}.1` });
    c.email = `${local}@acme.io`;
    await c.call("POST", `/api/invites/${inv.body.link.split("/invite/")[1]}/accept`, {}, { "cf-connecting-ip": `10.79.${w.n % 250}.2` });
    const kim = (await w.ctx.db.select({ id: users.id }).from(users).where(eq(users.email, `${local}@acme.io`)).get())!;

    await w.ctx.db.insert(appPasswords).values([
      { id: "apw_y8aforeign001", orgId: w.orgId, mailboxId: id, createdByUserId: w.member.id, name: "Foreign", serverCredentialId: "cred_f1", hint: "f1" },
      { id: "apw_y8aowner00001", orgId: w.orgId, mailboxId: id, createdByUserId: kim.id, name: "Owner", serverCredentialId: "cred_o1", hint: "o1" },
    ]);

    const made = await w.owner.post(`/api/mailboxes/${id}/make-personal`, {});
    expect(made.status).toBe(200);
    const remaining = await w.ctx.db.select({ id: appPasswords.id }).from(appPasswords).where(eq(appPasswords.mailboxId, id)).all();
    expect(remaining.map((r) => r.id)).toEqual(["apw_y8aowner00001"]);
  }, 120_000);

  it("destroys foreign app passwords and keeps the new owner's on POST /api/mailboxes/:id/assign-owner (MB-9 + Y8a)", async () => {
    const w = await privacyWorld();
    await w.ctx.db.insert(appPasswords).values([
      { id: "apw_mb9foreign001", orgId: w.orgId, mailboxId: w.boxes.team, createdByUserId: w.member.id, name: "Foreign", serverCredentialId: "cred_f2", hint: "f2" },
      { id: "apw_mb9owner00001", orgId: w.orgId, mailboxId: w.boxes.team, createdByUserId: w.pat.id, name: "Pat", serverCredentialId: "cred_o2", hint: "o2" },
    ]);

    const res = await w.owner.post(`/api/mailboxes/${w.boxes.team}/assign-owner`, { ownerUserId: w.pat.id });
    expect(res.status).toBe(200);
    const remaining = await w.ctx.db.select({ id: appPasswords.id }).from(appPasswords).where(eq(appPasswords.mailboxId, w.boxes.team)).all();
    expect(remaining.map((r) => r.id)).toEqual(["apw_mb9owner00001"]);
  }, 120_000);
});
