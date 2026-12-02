import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import { signUpAs } from "./console-kit";
import { platformAuditLogs } from "@/server/db/schema";

describe("/api/feedback and /api/console/feedback", () => {
  it("requires auth on POST /api/feedback, validates input, enforces per-user rate limit, and triages via console", async () => {
    const ctx = await makeTestApp();
    const anon = new Client(ctx.app);
    expect((await anon.post("/api/feedback", { kind: "feedback", message: "Hello world" })).status).toBe(401);

    const { c: alice } = await signUpAs(ctx, "alice@feedback.test", null, "Alice");
    const { c: readonly } = await signUpAs(ctx, "ro@ops.test", "ops_readonly");
    const { c: support } = await signUpAs(ctx, "sup@ops.test", "ops_support");

    // Validation failures
    expect((await alice.post("/api/feedback", { kind: "feedback", message: "hi" })).status).toBe(422);
    expect((await alice.post("/api/feedback", { kind: "feedback", message: "Valid message", rating: 9 })).status).toBe(422);
    expect((await alice.post("/api/feedback", { kind: "feedback", message: "x".repeat(2001) })).status).toBe(422);

    // Valid wish + long UTF-8 bug note for LK1 search check
    const r1 = await alice.post("/api/feedback", {
      kind: "wish",
      rating: 5,
      message: "Please add offline recurring task reminders on Android.",
      pagePath: "/app/tasks",
      platform: "android",
      appVersion: "1.10.0",
    });
    expect(r1.status).toBe(201);
    expect(r1.body.ok).toBe(true);
    const wishId = r1.body.id as string;

    const longSearchNeedle = "supercalifragilisticexpialidocious-unicode-search-query-test";
    const r2 = await alice.post("/api/feedback", {
      kind: "bug",
      message: `Found a layout issue matching ${longSearchNeedle} in dark mode`,
      pagePath: "/app/chat",
      platform: "web",
    });
    expect(r2.status).toBe(201);

    // Rate limit: 10 allowed per user per hour -> 11th returns 429
    for (let i = 0; i < 8; i++) {
      const ok = await alice.post("/api/feedback", { kind: "feedback", message: `Note #${i + 3}` });
      expect(ok.status).toBe(201);
    }
    const limited = await alice.post("/api/feedback", { kind: "feedback", message: "One too many notes" });
    expect(limited.status).toBe(429);

    // Console reads: anon 401, customer 403, ops_readonly 200
    expect((await anon.get("/api/console/feedback")).status).toBe(401);
    expect((await alice.get("/api/console/feedback")).status).toBe(403);
    const listAll = await readonly.get("/api/console/feedback");
    expect(listAll.status).toBe(200);
    expect(listAll.body.total).toBe(10);
    expect(listAll.body.counts.new).toBe(10);

    // Filter by kind and >50-byte search query (LK1 instr-based search)
    const listWish = await readonly.get("/api/console/feedback?kind=wish");
    expect(listWish.status).toBe(200);
    expect(listWish.body.items).toHaveLength(1);
    expect(listWish.body.items[0].id).toBe(wishId);

    const listSearch = await readonly.get(`/api/console/feedback?q=${encodeURIComponent(longSearchNeedle)}`);
    expect(listSearch.status).toBe(200);
    expect(listSearch.body.items).toHaveLength(1);

    // Triage permissions & validation
    expect((await readonly.call("PATCH", `/api/console/feedback/${wishId}`, { status: "planned", reason: "Roadmapped" })).status).toBe(403);
    expect((await support.call("PATCH", `/api/console/feedback/${wishId}`, { status: "planned" })).status).toBe(422);
    expect((await support.call("PATCH", "/api/console/feedback/fb_missing", { status: "planned", reason: "Missing check" })).status).toBe(404);

    const updated = await support.call("PATCH", `/api/console/feedback/${wishId}`, {
      status: "planned",
      operatorNote: "Queued for Wave M9",
      reason: "Prioritized from Android QA",
    });
    expect(updated.status).toBe(200);
    expect(updated.body.item.status).toBe("planned");
    expect(updated.body.item.operatorNote).toBe("Queued for Wave M9");

    const audits = await ctx.db.select().from(platformAuditLogs).where(eq(platformAuditLogs.action, "feedback.updated")).all();
    expect(audits).toHaveLength(1);
    expect(audits[0].targetId).toBe(wishId);
  }, 60_000);
});
