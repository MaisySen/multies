import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { Client, makeTestApp } from "./helpers";
import { contacts, deals, deliveries, domains, mailboxes, organizations } from "@/server/db/schema";
import { newId } from "@/server/lib/crypto";
import { d1BusyKind, withReadRetry } from "@/server/lib/d1-busy";
import { cleanSnippet, makeSnippet } from "@/server/services/mail/mime";
import { isAutomatedAddress } from "@/server/services/suite/contacts";
import { createDoc } from "@/server/services/suite/docs";
import { useTemplate } from "@/server/services/suite/templates";
import { onMailStored } from "@/server/services/suite/hooks";
import { askUsage, ASK_GLOBAL_ROW, askRow, reserveAsk } from "@/server/services/ask-r110";
import { adjustRow } from "@/server/services/tools/ai-meter";
import { dayKeyInZone, dayStart, freeWindowStart } from "@/shared/teamai-td8";
import { THEME_SCRIPT } from "@/server/lib/security-headers";

describe("QUAL1 Wave C1 fixes", () => {
  it("MPLAT-47: Sent folder list and thread return held deliveryStatus for queued/failed outbound mail", async () => {
    const ctx = await makeTestApp();
    const c = new Client(ctx.app);
    await c.signup("owner@acme.io");
    const me = (await c.get("/api/account/me")).body;
    const orgId = me.organization.id as string;

    const [dom] = await ctx.db.insert(domains).values({
      id: newId("dom"),
      orgId,
      name: "acme.io",
      status: "verified",
      dkimSelector: "m1",
      dkimPublicKey: "k",
      dkimPrivateKeyEnc: "e",
      verificationToken: "t",
    }).returning();
    const [mb] = await ctx.db.insert(mailboxes).values({
      id: newId("mb"),
      orgId,
      domainId: dom.id,
      localPart: "hello",
      address: "hello@acme.io",
      displayName: "Hello",
      quotaMb: 3072,
    }).returning();

    const sendRes = await c.post("/api/mail/send", {
      mailboxId: mb.id,
      to: ["outside@example.net"],
      subject: "Hello outside",
      text: "Testing held delivery",
    });
    expect(sendRes.status).toBe(201);
    const msgId = sendRes.body.messageId as string;

    await ctx.db.insert(deliveries).values({
      id: newId("del"),
      orgId,
      messageId: msgId,
      direction: "outbound",
      fromAddress: mb.address,
      toAddress: "outside@example.net",
      subject: "Hello outside",
      status: "queued",
      provider: "resend",
      detail: "Provider domain verification pending",
    });

    const sentList = await c.get("/api/mail/messages?folder=sent");
    expect(sentList.status).toBe(200);
    const row = sentList.body.messages.find((m: { id: string }) => m.id === msgId);
    expect(row.deliveryStatus).toEqual({ status: "queued", error: "Provider domain verification pending" });

    const thread = await c.get(`/api/mail/messages/${msgId}`);
    expect(thread.status).toBe(200);
    const msg = thread.body.thread.find((m: { id: string }) => m.id === msgId);
    expect(msg.deliveryStatus).toEqual({ status: "queued", error: "Provider domain verification pending" });
  });

  it("MPLAT-27: blocks automated & bulk senders from Contacts and cleans up existing ones safely", async () => {
    expect(isAutomatedAddress("noreply@service.com")).toBe(true);
    expect(isAutomatedAddress("notifications+123@github.com")).toBe(true);
    expect(isAutomatedAddress("reply+0123456789abcdef@app.example")).toBe(true);
    expect(isAutomatedAddress("mailer@bounce.vendor.com")).toBe(true);
    expect(isAutomatedAddress("grace@client.com")).toBe(false);

    const ctx = await makeTestApp();
    const c = new Client(ctx.app);
    await c.signup("owner@acme.io");
    const me = (await c.get("/api/account/me")).body;
    const orgId = me.organization.id as string;

    await onMailStored(ctx.deps, {
      orgId,
      mailboxId: "mb_1",
      messageId: "msg_bulk",
      threadId: "thr_bulk",
      direction: "inbound",
      from: { address: "newsletter@partner.com", name: "Partner Updates" },
      to: [{ address: "owner@acme.io" }],
      subject: "Digest",
      date: new Date(),
      isBulk: true,
    });
    const afterBulk = await c.get("/api/contacts");
    expect(afterBulk.body.contacts).toHaveLength(0);

    const now = new Date();
    const autoMailId = newId("con");
    const notedAutoId = newId("con");
    const manualAutoId = newId("con");
    const dealAutoId = newId("con");
    const realPersonId = newId("con");
    await ctx.db.insert(contacts).values([
      { id: autoMailId, orgId, email: "alerts@vendor.com", name: "Vendor Alerts", source: "mail", notes: "", createdAt: now, updatedAt: now },
      { id: notedAutoId, orgId, email: "receipts@stripe.com", name: "Stripe Receipts", source: "mail", notes: "Keep for accounting", createdAt: now, updatedAt: now },
      { id: manualAutoId, orgId, email: "noreply@custom.com", name: "Manual Entry", source: "manual", notes: "", createdAt: now, updatedAt: now },
      { id: dealAutoId, orgId, email: "billing-noreply@dealco.com", name: "Deal Contact", source: "mail", notes: "", createdAt: now, updatedAt: now },
      { id: realPersonId, orgId, email: "alice@customer.com", name: "Alice", source: "mail", notes: "", createdAt: now, updatedAt: now },
    ]);
    await ctx.db.insert(deals).values({
      id: newId("deal"),
      orgId,
      title: "Annual Renewal",
      stage: "lead",
      contactId: dealAutoId,
      createdAt: now,
      updatedAt: now,
    });

    const preview = await c.get("/api/contacts/cleanup");
    expect(preview.status).toBe(200);
    expect(preview.body.count).toBe(1);
    expect(preview.body.contacts[0].email).toBe("alerts@vendor.com");

    const run = await c.post("/api/contacts/cleanup", {});
    expect(run.status).toBe(200);
    expect(run.body.removed).toBe(1);

    const remaining = await c.get("/api/contacts");
    const emails = remaining.body.contacts.map((x: { email: string }) => x.email);
    expect(emails).not.toContain("alerts@vendor.com");
    expect(emails).toContain("receipts@stripe.com");
    expect(emails).toContain("noreply@custom.com");
    expect(emails).toContain("billing-noreply@dealco.com");
    expect(emails).toContain("alice@customer.com");
  });

  it("MPLAT-98: classifies extended D1 busy patterns, retries read-only batches, and answers 400 on malformed MCP JSON", async () => {
    expect(d1BusyKind(new Error("D1_ERROR: rate limit exceeded, throttled"))?.kind).toBe("overloaded");
    expect(d1BusyKind(new Error("D1_RESET_DO: starting up D1 DB"))?.kind).toBe("reset");
    expect(d1BusyKind(new Error("internal error; reference = abc123"))?.kind).toBe("unavailable");

    const waits: number[] = [];
    const onRetry = vi.fn();
    let failRead = 2;
    const mkStmt = (sqlText: string) => ({
      sqlText,
      bind: () => mkStmt(sqlText),
    });
    const fakeDb = {
      prepare: (sqlText: string) => mkStmt(sqlText),
      batch: async (stmts: { sqlText: string }[]) => {
        if (stmts[0]!.sqlText.startsWith("select") && failRead > 0) {
          failRead--;
          throw new Error("D1_ERROR: Network connection lost.");
        }
        return stmts.map(() => ({ success: true }));
      },
    };
    withReadRetry(fakeDb, { wait: async (ms) => { waits.push(ms); }, onRetry });
    const resBatch = await fakeDb.batch([fakeDb.prepare("select 1")]);
    expect(resBatch).toEqual([{ success: true }]);
    expect(waits).toEqual([150, 300]);
    expect(onRetry).toHaveBeenCalledTimes(2);

    const ctx = await makeTestApp();
    const c = new Client(ctx.app);
    await c.signup("owner@acme.io");
    const key = (await c.post("/api/developer/keys", { name: "MCP", scope: "full" })).body.secret as string;
    const badJson = await ctx.app.request("/api/v1/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        host: "localhost",
      },
      body: "{not-json",
    });
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toMatchObject({ error: { code: -32700 } });
  });

  it("MPLAT-79: strips dangling HTML tags, style blocks, and HTML entities in snippets", () => {
    const raw = "<style>.a{color:red}</style><p>Hello &amp; welcome &#8217;friend&rsquo;&nbsp;&mdash; see <div class=\"foo";
    expect(cleanSnippet(raw)).toBe("Hello & welcome \u2019friend\u2019 \u2014 see");
    expect(makeSnippet("", raw)).toBe("Hello & welcome \u2019friend\u2019 \u2014 see");
    expect(makeSnippet("> quoted line\nActual &lt;reply&gt; &amp; update")).toBe("Actual <reply> & update");
  });

  it("MPLAT-45d & MPLAT-45f: starter-meeting-notes uses H2s, createDoc removes duplicate H1, and Ask quota resets on workspace clock", async () => {
    const ctx = await makeTestApp();
    const c = new Client(ctx.app);
    await c.signup("owner@acme.io");
    const me = (await c.get("/api/account/me")).body;
    const actor = {
      orgId: me.organization.id as string,
      userId: me.user.id as string,
      email: "owner@acme.io",
      name: "Ada",
      role: "owner" as const,
    };

    const used = await useTemplate(ctx.deps, actor, "starter-meeting-notes", {});
    expect(used.kind).toBe("doc");
    if (used.kind === "doc") {
      expect(used.doc.text).not.toMatch(/^Meeting notes\n/);
      const firstNode = (used.doc.content as { content?: { type?: string; attrs?: { level?: number } }[] }).content?.[0];
      expect(firstNode?.type).toBe("paragraph");
    }

    const dedup = await createDoc(ctx.deps, actor, { title: "Roadmap", text: "# Roadmap\n## Q1\nShip fast" });
    expect(dedup.text).toBe("Q1\nShip fast");

    // Timezone helpers & Ask reset vs UTC global row:
    const sydneyUtc = Date.UTC(2026, 10, 29, 13, 30); // Nov 29 13:30 UTC == Nov 30 00:30 AEDT (+11)
    expect(dayKeyInZone(sydneyUtc, "Australia/Sydney")).toBe("2026-11-30");
    expect(dayStart(sydneyUtc, "Australia/Sydney")).toBe(Date.UTC(2026, 10, 29, 13, 0));
    expect(freeWindowStart(sydneyUtc, "day", "Australia/Sydney")).toBe(Date.UTC(2026, 10, 29, 13, 0));

    await ctx.db.update(organizations).set({ timezone: "Australia/Sydney" }).where(eq(organizations.id, actor.orgId));
    const fixedNow = new Date(sydneyUtc);
    ctx.deps.now = () => fixedNow;
    await adjustRow(ctx.deps, "2026-11-29", askRow(actor.orgId), 10);
    await adjustRow(ctx.deps, "2026-11-29", ASK_GLOBAL_ROW, 100);
    const usage = await askUsage(ctx.deps, actor.orgId);
    expect(usage.used).toBe(0); // Reset at Sydney midnight even while UTC is still 2026-11-29
    expect(await reserveAsk(ctx.deps, actor.orgId, "starter", 10, "2026-11-29", "2026-11-30")).toBe(true);
  });

  it("MPLAT-86, MPLAT-25, MPLAT-46, MPLAT-45c/e, MPLAT-64a, MPLAT-75, MPLAT-84, MPLAT-62, MPLAT-41 source invariants hold", () => {
    const themeMeta = { content: "#f5f5f7" };
    const doc = {
      documentElement: { dataset: {} as Record<string, string> },
      querySelectorAll: () => [themeMeta],
    };
    new Function("localStorage", "document", "location", THEME_SCRIPT)(
      { getItem: (k: string) => (k === "multies-theme" ? "dark" : null) },
      doc,
      { pathname: "/app/mail" },
    );
    expect(doc.documentElement.dataset.theme).toBe("dark");
    expect(themeMeta.content).toBe("#0c0c0d");

    const appTsx = readFileSync("src/web/layouts/app.tsx", "utf8");
    const chatTsx = readFileSync("src/web/pages/app/work/chat.tsx", "utf8");
    expect(appTsx).toContain("fullViewport");
    expect(chatTsx).toContain("shrink-0");

    const miscTsx = readFileSync("src/web/components/ui/misc.tsx", "utf8");
    expect(miscTsx).toContain("icon ? <div className=\"ds-empty-icon");
    expect(miscTsx).toContain("showLabel?: boolean");

    const teamAiTsx = readFileSync("src/web/pages/app/teamai-td8.tsx", "utf8");
    expect(teamAiTsx).toContain("showLabel");
    expect(teamAiTsx).toContain("IconSparkle");

    const searchTsx = readFileSync("src/web/components/search-r98.tsx", "utf8");
    expect(searchTsx).toContain("flex flex-wrap items-center gap-1.5");

    const agentsTsx = readFileSync("src/web/pages/app/agents.tsx", "utf8");
    const teamTsx = readFileSync("src/web/pages/app/team.tsx", "utf8");
    expect(agentsTsx).toContain("aria-label={m.address}");
    expect(teamTsx).toContain("aria-label={b.address}");

    const formsTsx = readFileSync("src/web/pages/app/work/forms.tsx", "utf8");
    expect(formsTsx).toContain('data-testid="form-privacy-notice"');

    const legalArticleTsx = readFileSync("src/web/components/legal-article.tsx", "utf8");
    const legalTsx = readFileSync("src/web/pages/legal.tsx", "utf8");
    expect(legalArticleTsx).not.toContain('doc.slug === "privacy"');
    expect(legalTsx).not.toContain('slug === "privacy"');

    const paletteTsx = readFileSync("src/web/components/command-palette.tsx", "utf8");
    expect(paletteTsx).toContain('setAttribute("aria-modal", "true")');

    const boardCardEditTsx = readFileSync("src/web/pages/app/work/board-card-edit.tsx", "utf8");
    expect(boardCardEditTsx).not.toContain("if (e.detail === 0) return");
    expect(boardCardEditTsx).toContain('if (e.key === "Enter")');

    const tasksTsx = readFileSync("src/web/pages/app/work/tasks.tsx", "utf8");
    expect(tasksTsx).toContain('data-testid="swimlanes-select"');
    expect(tasksTsx).toContain('view !== "board"');
  });
});
