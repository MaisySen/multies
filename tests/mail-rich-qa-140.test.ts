import { expect, it } from "vitest";
import { Client, makeTestApp } from "./helpers";
import { storeMessage } from "@/server/services/mail/store";

it("keeps rich and plain bodies and the reply target when reopening or resaving a draft", async () => {
  const ctx = await makeTestApp();
  const owner = new Client(ctx.app);
  await owner.signup("writer@example.com");
  const orgId = (await owner.get("/api/account/me")).body.organization.id;
  const domainId = (await owner.post("/api/domains", { name: "mailqa.example.com" })).body.domain.id;
  const mailboxId = (await owner.post("/api/mailboxes", { domainId, localPart: "team", displayName: "Team" })).body.mailbox.id;
  const parent = await storeMessage(ctx.db, {
    orgId, mailboxId, folder: "inbox", messageIdHeader: "<parent@example.com>",
    from: { address: "fixture@example.com" }, to: [{ address: "team@mailqa.example.com" }],
    date: ctx.deps.now(), subject: "Fixture", text: "Synthetic parent message",
  });
  const input = {
    mailboxId, inReplyToId: parent, to: ["fixture@example.com"], bcc: ["archive@example.com"],
    subject: "Re: Fixture", text: "Thanks (https://example.com/fixture)",
    html: '<p><a href="https://example.com/fixture"><strong>Thanks</strong></a></p>',
  };
  const saved = await owner.post("/api/mail/drafts", input);
  expect(saved.status).toBe(201);
  const read = async (id: string) => (await owner.get(`/api/mail/messages/${id}`)).body.message;
  const draft = await read(saved.body.id);
  expect(draft).toMatchObject({ html: input.html, text: input.text, bcc: [{ address: "archive@example.com" }], inReplyToId: parent });
  const revised = await owner.post("/api/mail/drafts", { id: saved.body.id, ...input, html: "<p><em>Updated</em></p>", text: "Updated" });
  expect(revised.status).toBe(201);
  expect(await read(revised.body.id)).toMatchObject({ html: "<p><em>Updated</em></p>", text: "Updated", inReplyToId: parent, threadId: draft.threadId });
});
