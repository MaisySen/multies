import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { Client, makeTestApp } from "./helpers";
import { mailboxes, users } from "@/server/db/schema";
import { storeMessage } from "@/server/services/mail/store";

let ctx: Awaited<ReturnType<typeof makeTestApp>>;
let owner: Client;
let orgId: string;
let domainId: string;
let team: string;
let personal: string;
const subject = "Fixture results";
const me = { address: "owner@example.com" };
const sender = { address: "sender@example.test" };

beforeEach(async () => {
  ctx = await makeTestApp({ FREE_MAIL_DOMAIN: "free.multies.test", FREE_MAIL_DAILY_SENDS: "100" });
  owner = new Client(ctx.app);
  await owner.signup(me.address);
  await ctx.db.update(users).set({ emailVerified: true }).where(eq(users.email, me.address));
  orgId = (await owner.get("/api/account/me")).body.organization.id;
});


async function addresses() {
  const free = await owner.post("/api/free-address", { localPart: "personal-qa" });
  expect(free.status).toBe(201);
  personal = free.body.mailbox.id;
  const domain = await owner.post("/api/domains", { name: "mailqa.example.com" });
  expect(domain.status).toBe(201);
  domainId = domain.body.domain.id;
  const box = await owner.post("/api/mailboxes", { domainId, localPart: "team", displayName: "Team" });
  expect(box.status).toBe(201);
  team = box.body.mailbox.id;
}

function fixture(mailboxId: string, folder: "inbox" | "sent" | "archive", extras: { threadId?: string; messageIdHeader?: string } = {}) {
  return storeMessage(ctx.db, { orgId, mailboxId, folder, from: folder === "sent" ? me : sender,
    to: [folder === "sent" ? sender : me], subject, text: "Local fixture only", date: new Date(), ...extras });
}

describe("Mail QA #140", () => {
  it("requires a workspace domain for aliases and enforces the plan's displayed quota", async () => {
    await addresses();
    const freeDomain = await ctx.db.select({ id: mailboxes.domainId }).from(mailboxes).where(eq(mailboxes.id, personal)).get();
    const alias = (id: string, localPart: string) => owner.post("/api/aliases", { domainId: id, localPart, destinations: [sender.address] });
    expect((await alias(freeDomain!.id, "cannot-alias-free-address")).status).toBe(404);
    const { plan, usage } = (await owner.get("/api/org")).body;
    expect(usage.aliases).toBe(0);
    const limit = plan.limits.aliases as number;
    for (let i = 0; i < limit; i++) expect((await alias(domainId, `fixture-${i}`)).status).toBe(201);
    expect((await alias(domainId, "one-too-many")).body.error.code).toBe("plan_limit");
    expect((await owner.get("/api/org")).body.usage.aliases).toBe(limit);
  });

  it("counts live threads, updates after trash/delete, and restores labels on Undo", async () => {
    await addresses();
    const inbox = await fixture(team, "inbox");
    const hit = (await owner.get(`/api/mail/messages/${inbox}`)).body.message;
    const archive = await fixture(team, "archive", { threadId: hit.threadId });
    expect((await owner.post("/api/mail/labels", { threadId: hit.threadId, label: "Fixtures" })).status).toBe(200);
    const counts = (box: string) => owner.get(`/api/mail/labels?mailboxId=${box}`).then((r) => r.body.labels);
    expect(await counts(personal)).toEqual([]);
    expect(await counts(team)).toEqual([{ label: "Fixtures", threads: 1 }]);
    const list = () => owner.get(`/api/mail/messages?mailboxId=${team}&label=Fixtures`).then((r) => r.body.messages.map((m: { id: string }) => m.id));
    expect(new Set(await list())).toEqual(new Set([inbox, archive]));
    expect((await owner.del(`/api/mail/messages/${archive}`)).status).toBe(200);
    expect(await counts(team)).toEqual([{ label: "Fixtures", threads: 1 }]);
    expect(await list()).toEqual([inbox]);
    expect((await owner.del(`/api/mail/messages/${inbox}`)).status).toBe(200);
    expect(await counts(team)).toEqual([]);
    expect(await list()).toEqual([]);
    expect((await owner.patch(`/api/mail/messages/${inbox}`, { folder: "inbox" })).status).toBe(200);
    expect(await counts(team)).toEqual([{ label: "Fixtures", threads: 1 }]);
    expect((await owner.del(`/api/mail/messages/${inbox}`)).status).toBe(200);
    expect((await owner.del(`/api/mail/messages/${inbox}`)).body.permanent).toBe(true);
    expect(await counts(team)).toEqual([]);
  });

  it("keeps each search hit's actual folder and omits the private copy from Shared", async () => {
    await addresses();
    const threadId = "same-thread-in-two-mailboxes";
    const inbox = await fixture(team, "inbox", { threadId, messageIdHeader: "<fixture@example.test>" });
    const sent = await fixture(team, "sent", { threadId });
    await fixture(personal, "inbox", { threadId, messageIdHeader: "<fixture@example.test>" });
    const inboxSearch = await owner.get(`/api/mail/messages?mailboxId=${team}&folder=inbox&q=Fixture`);
    expect(inboxSearch.body.messages.map((message: { id: string }) => message.id)).toEqual([inbox]);
    const sentSearch = await owner.get(`/api/mail/messages?mailboxId=${team}&folder=sent&q=Fixture`);
    expect(sentSearch.body.messages.map((message: { id: string }) => message.id)).toEqual([sent]);
    const search = await owner.get(`/api/mail/messages?mailboxId=${team}&q=Fixture`);
    expect(new Set(search.body.messages.map((m: { id: string; folder: string }) => `${m.id}:${m.folder}`))).toEqual(new Set([`${inbox}:inbox`, `${sent}:sent`]));
    const shared = await owner.get("/api/agents/threads?shared=1");
    expect(shared.status).toBe(200);
    expect(shared.body.data).toEqual([expect.objectContaining({ mailboxId: team, messageCount: 2 })]);
    const reader = await owner.get(`/api/agents/threads/${threadId}?shared=1`);
    expect(reader.body.messageCount).toBe(2);
    expect((await owner.get(`/api/agents/threads/${threadId}`)).body.messageCount).toBe(3);
    expect((await owner.get(`/api/agents/threads?shared=1&mailboxId=${personal}`)).status).toBe(404);
  });
});
