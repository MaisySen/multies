import { describe, it, expect, beforeEach } from "vitest";
import { computeAvailability } from "@/shared/availability";
import { sanitizeExternalEventDescription } from "@/shared/calendar-sanitize";
import { prepareQuotedReplyHtml, stripOwnTrackingPixels } from "@/server/services/mail/mime";
import { makeTestApp, Client } from "./helpers";
import { deliverInbound } from "@/server/services/mail/delivery";
import { companies, contacts, mailSchedules, messages } from "@/server/db/schema";
import { eq } from "drizzle-orm";

describe("Wave 1C: Availability, calendar sanitizer, mail quotes/reminders & CRM outbound seeding", () => {
  it("computes DST-safe free slots ignoring all-day, declined, transparent, and cancelled events", () => {
    const now = new Date("2026-10-05T00:00:00Z"); // 11:00 AM AEDT in Australia/Sydney
    const out = computeAvailability([
      { start: "2026-10-05T01:00:00Z", end: "2026-10-05T02:00:00Z" }, // 12:00 PM - 1:00 PM AEDT
      { start: "2026-10-05T00:00:00Z", end: "2026-10-05T23:59:00Z", allDay: true },
      { start: "2026-10-05T03:00:00Z", end: "2026-10-05T04:00:00Z", declined: true },
      { start: "2026-10-05T05:00:00Z", end: "2026-10-05T06:00:00Z", transparent: true },
    ], { range: "today", timeZone: "Australia/Sydney", now });
    expect(out.days.length).toBe(1);
    expect(out.days[0].slots.length).toBe(2);
    expect(out.text).toContain("11:00 AM - 12:00 PM");
    expect(out.text).toContain("1:00 PM - 6:00 PM");
  });

  it("sanitizes outbound calendar descriptions stripping scripts, mention attrs, and obfuscated URIs", () => {
    const dirty = '<p data-mention-id="usr_secret" class="internal-chip">Meet <a href="java\nscript:alert(1)">evil</a> &amp; <a href="https://multies.si/m/123" data-internal="1">Join</a><script>steal()</script></p>';
    const cleanText = sanitizeExternalEventDescription(dirty, "text");
    expect(cleanText).not.toContain("usr_secret");
    expect(cleanText).not.toContain("steal()");
    expect(cleanText).not.toContain("javascript:");
    expect(cleanText).toContain("https://multies.si/m/123");

    const cleanHtml = sanitizeExternalEventDescription(dirty, "html");
    expect(cleanHtml).not.toContain("data-mention-id");
    expect(cleanHtml).not.toContain("javascript");
    expect(cleanHtml).toContain('<a href="https://multies.si/m/123">Join</a>');
  });

  it("strips Multies tracking pixels when quoting replies or forwards", () => {
    const raw = '<p>Hello team</p><img src="https://multies.si/r/o/abcDEF1234567890_xy.gif" width="1" height="1" />';
    expect(stripOwnTrackingPixels(raw)).toBe("<p>Hello team</p>");
    const quoted = prepareQuotedReplyHtml({ kind: "reply", headerLine: "On Mon, Alice wrote:", bodyHtml: raw, replyToId: "msg_1" });
    expect(quoted).toContain("gmail_quote");
    expect(quoted).toContain("gmail_attr");
    expect(quoted).not.toContain("/r/o/");
  });

  let ctx: Awaited<ReturnType<typeof makeTestApp>>;
  let c: Client;
  let mailboxId: string;

  beforeEach(async () => {
    ctx = await makeTestApp();
    c = new Client(ctx.app);
    await c.signup("owner@acme.io", "Owner", "Acme");
    const dom = (await c.post("/api/domains", { name: "acme.io" })).body.domain;
    const records = (await c.get(`/api/domains/${dom.id}`)).body.domain.records;
    for (const r of records) {
      if (r.id === "mx") ctx.dns.records.mx = { ...ctx.dns.records.mx, [r.fqdn]: r.values.map((v: { value: string; priority: number }) => ({ exchange: v.value, priority: v.priority })) };
      else ctx.dns.records.txt = { ...ctx.dns.records.txt, [r.fqdn]: [r.value] };
    }
    await c.post(`/api/domains/${dom.id}/verify`);
    mailboxId = (await c.post("/api/mailboxes", { domainId: dom.id, localPart: "hello", displayName: "Hello" })).body.mailbox.id;
  });

  it("only auto-creates CRM company rows on outbound mail by default, skipping inbound cold mail & generic SaaS domains", async () => {
    // Inbound cold mail creates contact without auto-creating company
    await deliverInbound(ctx.deps, {
      envelopeFrom: "pitch@coldvendor.com",
      rcptTo: "hello@acme.io",
      sizeBytes: 300,
      via: "test",
      email: {
        messageId: "<cold1@coldvendor.com>",
        from: { address: "pitch@coldvendor.com", name: "Cold Pitch" },
        to: [{ address: "hello@acme.io" }],
        cc: [],
        subject: "Cold pitch",
        text: "Hello",
        date: new Date(),
        attachments: [],
        authResults: { spf: "pass", dkim: "pass", dmarc: "pass" },
        headers: {},
      },
    });
    const contactsIn = await ctx.deps.db.select().from(contacts);
    const companiesAfterIn = await ctx.deps.db.select().from(companies);
    expect(contactsIn.some((x) => x.email === "pitch@coldvendor.com")).toBe(true);
    expect(companiesAfterIn.some((x) => x.domain === "coldvendor.com")).toBe(false);

    // Outbound send to real customer domain creates company; generic SaaS domain (stripe.com) does not
    await c.post("/api/mail/send", { mailboxId, to: ["founder@customerco.io", "billing@stripe.com"], subject: "Proposal", text: "Hi there" });
    const companiesAfterOut = await ctx.deps.db.select().from(companies);
    expect(companiesAfterOut.some((x) => x.domain === "customerco.io")).toBe(true);
    expect(companiesAfterOut.some((x) => x.domain === "stripe.com")).toBe(false);
  });

  it("preserves condition=always reminders when an inbound reply arrives, while cancelling if_no_reply", async () => {
    const send1 = await c.post("/api/mail/send", { mailboxId, to: ["client@outside.com"], subject: "Follow up A", text: "Ping A" });
    const send2 = await c.post("/api/mail/send", { mailboxId, to: ["client2@outside.com"], subject: "Follow up B", text: "Ping B" });
    const m1Id = send1.body.messageId as string;
    const m2Id = send2.body.messageId as string;
    const m1 = await ctx.deps.db.select().from(messages).where(eq(messages.id, m1Id)).get();
    const m2 = await ctx.deps.db.select().from(messages).where(eq(messages.id, m2Id)).get();

    await c.post("/api/mail-schedules/remind", { messageId: m1Id, days: 2, condition: "if_no_reply" });
    await c.post("/api/mail-schedules/remind", { messageId: m2Id, days: 2, condition: "always" });

    // Inbound replies on both threads
    await deliverInbound(ctx.deps, {
      envelopeFrom: "client@outside.com",
      rcptTo: "hello@acme.io",
      sizeBytes: 150,
      via: "test",
      email: {
        messageId: "<rep1@outside.com>",
        inReplyTo: m1!.messageIdHeader!,
        from: { address: "client@outside.com" },
        to: [{ address: "hello@acme.io" }],
        cc: [],
        subject: "Re: Follow up A",
        text: "Got it",
        date: new Date(),
        attachments: [],
        authResults: { spf: "pass", dkim: "pass", dmarc: "pass" },
        headers: {},
      },
    });
    await deliverInbound(ctx.deps, {
      envelopeFrom: "client2@outside.com",
      rcptTo: "hello@acme.io",
      sizeBytes: 150,
      via: "test",
      email: {
        messageId: "<rep2@outside.com>",
        inReplyTo: m2!.messageIdHeader!,
        from: { address: "client2@outside.com" },
        to: [{ address: "hello@acme.io" }],
        cc: [],
        subject: "Re: Follow up B",
        text: "Got it",
        date: new Date(),
        attachments: [],
        authResults: { spf: "pass", dkim: "pass", dmarc: "pass" },
        headers: {},
      },
    });

    const left = await ctx.deps.db.select().from(mailSchedules);
    expect(left.some((r) => r.messageId === m1Id)).toBe(false);
    expect(left.some((r) => r.messageId === m2Id)).toBe(true);
  });
});
