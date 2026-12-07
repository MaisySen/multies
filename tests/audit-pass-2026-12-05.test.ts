/**
 * Full-product audit pass (Waves 0-3) regression lock:
 * Verifies P0/P1 server contracts, D1 IN chunking, feature-flag config parity,
 * doc-inbox edit-permission enforcement, and fixed web UI contracts.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import { Client, makeTestApp } from "./helpers";
import { verifiedDomain } from "./priv1a-world";
import { sign } from "../email-worker/src/index";
import { bookings, bookingResources, driveItems, messages, orgUnitMembers, orgUnits, projects, resourceBookings, sprints } from "@/server/db/schema";
import { resourceInbox } from "@/server/services/booking/resources";
import { listSprints } from "@/server/services/suite/sprints";
import { FEATURE_FLAGS, CONFIG_NON_FLAG_KEYS } from "@/shared/feature-flags";
import { localeForPick } from "@/web/components/language-r104";

describe("Audit Pass Waves 0-3 Server & Shared Regressions", () => {
  it("config endpoint exposes clientPortal matching CLIENT_PORTAL and stays aligned with FEATURE_FLAGS", async () => {
    const onCtx = await makeTestApp({ CLIENT_PORTAL: "on", PORTAL_TD9: "on" });
    const cOn = new Client(onCtx.app);
    await cOn.signup("cfg-on@example.com", "Cfg On");
    const resOn = await cOn.get("/api/config");
    expect(resOn.status).toBe(200);
    expect(resOn.body.clientPortal).toBe(true);

    const offCtx = await makeTestApp({ CLIENT_PORTAL: "off", PORTAL_TD9: "off" });
    const cOff = new Client(offCtx.app);
    await cOff.signup("cfg-off@example.com", "Cfg Off");
    const resOff = await cOff.get("/api/config");
    expect(resOff.status).toBe(200);
    expect(resOff.body.clientPortal).toBe(false);

    const flagClientKeys = new Set<string>(FEATURE_FLAGS.flatMap((f) => ("clientKey" in f && f.clientKey ? [String(f.clientKey)] : [])));
    expect(flagClientKeys.has("clientPortal") || "clientPortal" in CONFIG_NON_FLAG_KEYS).toBe(true);
  });

  it("doc-inbox refuses edits on org-unit files when the caller is outside the org unit", async () => {
    const ctx = await makeTestApp({ FILES_PLUS_R101: "on", DOC_INBOX_R102: "on" });
    const owner = new Client(ctx.app);
    await owner.signup("owner@example.com", "Owner");
    const me = (await owner.get("/api/account/me")).body;
    const orgId = me.organization.id as string;
    const ownerId = me.user.id as string;

    // Create an invitee workspace member outside the restricted org unit.
    const inv = await owner.post("/api/team/invites", { email: "member@example.com", role: "member" });
    expect(inv.status).toBe(201);
    const member = new Client(ctx.app);
    await member.signup("member@example.com", "Member", "");
    await member.post(`/api/invites/${inv.body.token}/accept`, {});

    // Create an org unit led by owner only, plus a file & doc_inbox entry attached to it.
    const now = new Date();
    const unitId = "unit_restricted_1";
    await ctx.db.insert(orgUnits).values({ id: unitId, orgId, name: "Finance", slug: "finance", leadUserId: ownerId, createdAt: now });
    await ctx.db.insert(orgUnitMembers).values({ orgId, unitId, userId: ownerId, role: "lead", joinedAt: now });
    await ctx.db.insert(driveItems).values({
      id: "drv_secret_1",
      orgId,
      ownerId,
      space: "team",
      kind: "file",
      name: "secret-invoice.pdf",
      contentType: "application/pdf",
      sizeBytes: 1200,
      unitId,
      createdBy: ownerId,
      createdAt: now.getTime(),
      updatedAt: now.getTime(),
    });
    await ctx.db.run(
      sql`insert into doc_inbox (item_id, org_id, source, mail_attachment_id, added_by, status, tries, rules, edited, checked, paid, created_at, updated_at) values ('drv_secret_1', ${orgId}, 'upload', null, ${ownerId}, 'done', 0, '', '', 0, 0, ${now.getTime()}, ${now.getTime()})`,
    );

    const readRes = await member.get("/api/doc-inbox/items/drv_secret_1");
    expect(readRes.status).toBe(404);
    const patchRes = await member.patch("/api/doc-inbox/items/drv_secret_1", { paid: true });
    expect([403, 404]).toContain(patchRes.status);
  });

  it("resourceInbox and listSprints chunk IN clauses within D1 100-variable limit", async () => {
    const ctx = await makeTestApp({ BOOKING_PLUS: "true", SCHEDULING_ENABLED: "true" });
    const owner = new Client(ctx.app);
    await owner.signup("chunk-owner@example.com", "Chunk Owner");
    const me = (await owner.get("/api/account/me")).body;
    const orgId = me.organization.id as string;
    const userId = me.user.id as string;
    const now = new Date();
    const future = new Date(now.getTime() + 86_400_000);

    // Insert 110 sprints and 110 resource bookings (>100 bound variables if unchunked).
    const projId = "prj_chunk_1";
    await ctx.db.insert(projects).values({ id: projId, orgId, name: "Chunk Project", key: "CHK", createdAt: now, updatedAt: now });
    const sprintRows = Array.from({ length: 110 }, (_, i) => ({
      id: `spr_chunk_${i}`,
      orgId,
      projectId: projId,
      name: `Sprint ${i}`,
      status: "planned" as const,
      startAt: now,
      endAt: future,
      createdAt: now,
    }));
    for (let i = 0; i < sprintRows.length; i += 5) {
      await ctx.db.insert(sprints).values(sprintRows.slice(i, i + 5));
    }

    const resRows = Array.from({ length: 110 }, (_, i) => ({
      id: `bres_${i}`,
      orgId,
      name: `Room ${i}`,
      kind: "room" as const,
      timezone: "UTC",
      days: '["mon","tue","wed","thu","fri"]',
      checkinKey: `key_${i}`,
      createdBy: userId,
      createdAt: now,
      updatedAt: now,
    }));
    for (let i = 0; i < resRows.length; i += 5) {
      await ctx.db.insert(bookingResources).values(resRows.slice(i, i + 5));
    }
    const rbRows = Array.from({ length: 110 }, (_, i) => ({
      id: `rb_${i}`,
      orgId,
      resourceId: `bres_${i}`,
      userId,
      title: `Booking ${i}`,
      startsAt: now,
      endsAt: future,
      status: "confirmed" as const,
      createdAt: now,
      updatedAt: now,
    }));
    for (let i = 0; i < rbRows.length; i += 5) {
      await ctx.db.insert(resourceBookings).values(rbRows.slice(i, i + 5));
    }

    const sprintList = await listSprints(ctx.deps, { orgId, userId, role: "owner", email: me.user.email, name: "Chunk Owner" } as never, projId);
    expect(sprintList.sprints.length).toBe(110);

    const rbList = await resourceInbox(ctx.deps, { orgId, userId, role: "owner", email: me.user.email, name: "Chunk Owner" } as never);
    expect(rbList.mine.length).toBeGreaterThan(0);
    // Unused import check safeguard for schema bindings
    expect(bookings).toBeDefined();
    expect(eq).toBeDefined();
  });

  it("POST /api/inbound/cloudflare accepts both x-multies-* and legacy x-mymail-* HMAC headers", async () => {
    const ctx = await makeTestApp();
    const owner = new Client(ctx.app);
    await owner.signup("inbound-owner@example.com", "Inbound Owner");
    const domainId = await verifiedDomain(ctx, owner, "inbound-dual.test");
    await owner.post("/api/mailboxes", { domainId, localPart: "inbox", displayName: "Inbox" });
    const key = (await owner.post("/api/inbound-keys", {})).body.key as { id: string; secret: string };
    const ts = String(Math.floor(ctx.deps.now().getTime() / 1000));

    const raw1 = new TextEncoder().encode("From: a@external.test\r\nTo: inbox@inbound-dual.test\r\nSubject: MULTIES-HDR\r\nMessage-ID: <m-hdr-1@external.test>\r\n\r\nHi\r\n");
    const sig1 = await sign(key.secret, ts, "a@external.test", "inbox@inbound-dual.test", raw1.buffer as ArrayBuffer);
    const r1 = await ctx.app.request("/api/inbound/cloudflare", {
      method: "POST",
      headers: { host: "localhost", "content-type": "message/rfc822", "x-multies-key": key.id, "x-multies-timestamp": ts, "x-multies-envelope-from": "a@external.test", "x-multies-envelope-to": "inbox@inbound-dual.test", "x-multies-signature": sig1 },
      body: raw1,
    });
    expect(r1.status).toBe(200);
    expect(((await r1.json()) as { action: string }).action).toBe("accept");

    const raw2 = new TextEncoder().encode("From: b@external.test\r\nTo: inbox@inbound-dual.test\r\nSubject: MYMAIL-HDR\r\nMessage-ID: <m-hdr-2@external.test>\r\n\r\nHi\r\n");
    const sig2 = await sign(key.secret, ts, "b@external.test", "inbox@inbound-dual.test", raw2.buffer as ArrayBuffer);
    const r2 = await ctx.app.request("/api/inbound/cloudflare", {
      method: "POST",
      headers: { host: "localhost", "content-type": "message/rfc822", "x-mymail-key": key.id, "x-mymail-timestamp": ts, "x-mymail-envelope-from": "b@external.test", "x-mymail-envelope-to": "inbox@inbound-dual.test", "x-mymail-signature": sig2 },
      body: raw2,
    });
    expect(r2.status).toBe(200);
    expect(((await r2.json()) as { action: string }).action).toBe("accept");

    expect(await ctx.db.select({ id: messages.id }).from(messages).where(eq(messages.subject, "MULTIES-HDR")).all()).toHaveLength(1);
    expect(await ctx.db.select({ id: messages.id }).from(messages).where(eq(messages.subject, "MYMAIL-HDR")).all()).toHaveLength(1);
  });
});

describe("Audit Pass Wave 2-3 Web UI Fixes", () => {
  it("localeForPick preserves existing English regional locale and maps Nepali/Hindi cleanly", () => {
    expect(localeForPick("en", "en-AU")).toBe("en-AU");
    expect(localeForPick("en", "ne")).toBe("en");
    expect(localeForPick("ne", "en-AU")).toBe("ne");
    expect(localeForPick("hi", "en")).toBe("hi");
  });

  it("language-r104 always clears busy state in finally", () => {
    const src = readFileSync("src/web/components/language-r104.tsx", "utf8");
    expect(src).toMatch(/finally\s*\{\s*setBusy\(null\);?\s*\}/);
  });

  it("helpdesk-settings tracks raw holidays text draft with touch-aware validation", () => {
    const src = readFileSync("src/web/pages/app/helpdesk-settings.tsx", "utf8");
    expect(src).toContain("const [holidaysText, setHolidaysText]");
    expect(src).toContain("setHolidaysTouched(true)");
  });

  it("portals, forms, dashboards, and rules-section keep P0/P1 guards intact", () => {
    const portals = readFileSync("src/web/pages/app/work/portals.tsx", "utf8");
    expect(portals).toContain("const enabled = !!config.data?.clientPortal;");

    const forms = readFileSync("src/web/pages/app/work/forms.tsx", "utf8");
    expect(forms).toContain("const isAdmin = role === \"owner\" || role === \"admin\"");
    expect(forms).toContain("if (!isAdmin || !f.id || deleting) return;");

    const dashboards = readFileSync("src/web/pages/app/work/dashboards.tsx", "utf8");
    expect(dashboards).toContain("enabled: !!doc.data && !doc.isError");

    const rules = readFileSync("src/web/pages/app/tools-automation/rules-section.tsx", "utf8");
    expect(rules).toContain("const enabled = !!config.data?.tools && !!config.data?.toolFeatures?.includes(\"rules\");");
  });
});
