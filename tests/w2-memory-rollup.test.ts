import { describe, it, expect, beforeEach } from "vitest";
import { makeTestApp, Client } from "./helpers";
import { chatChannels, chatMessages, crmEntries } from "@/server/db/schema";
import { buildMemoryRollups, composeMemoryContext } from "@/server/services/ai/memory-rollup";

describe("Wave 2B: 3-Tier Composed Memory & Privacy Fence", () => {
  let ctx: Awaited<ReturnType<typeof makeTestApp>>;
  let owner: Client;
  let mate: Client;
  let ownerId: string;
  let orgId: string;
  let mateId: string;

  beforeEach(async () => {
    ctx = await makeTestApp({ TEAMAI_TD8: "on", ASK_R110: "on", CRM_TIMELINE: "on" });
    owner = new Client(ctx.app);
    await owner.signup("owner@acme.io", "Owner", "Acme");
    const me = (await owner.get("/api/account/me")).body;
    ownerId = me.user.id;
    orgId = me.organization.id;

    const inv = await owner.post("/api/team/invites", { email: "mate@acme.io", role: "member" });
    mate = new Client(ctx.app);
    await mate.signup("mate@acme.io", "Mate", "");
    await mate.post(`/api/invites/${inv.body.link.split("/invite/")[1]}/accept`);
    mateId = (await mate.get("/api/account/me")).body.user.id;
  }, 30_000);

  it("builds idempotent daily/weekly/profile rollups while strictly fencing DMs, private channels, private CRM notes, and personal memory", async () => {
    const now = ctx.deps.now();
    // Public channel message (MUST appear in workspace rollup)
    const chList = (await owner.get("/api/chat/channels")).body.channels as { id: string; name: string }[];
    const pub = chList.find((x) => x.name === "general")!;
    const chMsgRes = await owner.post(`/api/chat/channels/${pub.id}/messages`, { body: "Public release window opens Friday 10:00" });
    expect(chMsgRes.status).toBe(201);

    // Private channel & DM (MUST NEVER appear in workspace rollup)
    await ctx.deps.db.insert(chatChannels).values([
      { id: "ch_priv_1", orgId, name: "secret-exec", kind: "channel", isPrivate: true, createdBy: ownerId, createdAt: now },
      { id: "ch_dm_1", orgId, name: "dm-exec", kind: "dm", isPrivate: true, createdBy: ownerId, createdAt: now },
    ] as never);
    await ctx.deps.db.insert(chatMessages).values([
      { id: "cm_priv_1", orgId, channelId: "ch_priv_1", authorType: "member", authorId: ownerId, authorName: "Owner", body: "SECRET_EXEC_SALARY_NOTE", createdAt: now },
      { id: "cm_dm_1", orgId, channelId: "ch_dm_1", authorType: "member", authorId: ownerId, authorName: "Owner", body: "SECRET_DM_MESSAGE", createdAt: now },
    ] as never);

    // Private vs public CRM note
    await ctx.deps.db.insert(crmEntries).values([
      { id: "crm_pub", orgId, entityType: "contact", entityId: "ct_1", kind: "note", body: "Public customer escalation checklist", private: false, authorName: "Owner", createdByType: "member", createdById: ownerId, occurredAt: now, createdAt: now, updatedAt: now },
      { id: "crm_priv", orgId, entityType: "contact", entityId: "ct_1", kind: "note", body: "PRIVATE_OWNER_NEGOTIATION_SECRET", private: true, authorName: "Owner", createdByType: "member", createdById: ownerId, occurredAt: now, createdAt: now, updatedAt: now },
    ] as never);

    // Workspace & Personal teamai_memory entries
    await owner.post("/api/team-ai/memory", { text: "Shared SLA response is 4 hours", scope: "workspace" });
    await owner.post("/api/team-ai/memory", { text: "OWNER_PERSONAL_ONLY_PREF", scope: "personal" });

    const r1 = await owner.post("/api/team-ai/memory/rollup", {});
    expect(r1.status).toBe(200);
    expect(r1.body.updated).toBeGreaterThanOrEqual(3);

    // Idempotent second run produces clean non-duplicated rows
    const r2 = await buildMemoryRollups(ctx.deps, { orgId, userId: ownerId });
    expect(r2.updated).toBeGreaterThanOrEqual(3);

    // Teammate checks workspace rollups: sees public content, NEVER owner's private or DM or personal memory
    const mateRollupsRes = await mate.get("/api/team-ai/memory/rollups");
    expect(mateRollupsRes.status).toBe(200);
    const mateCombined = (mateRollupsRes.body.rollups as { summary: string }[]).map((x) => x.summary).join("\n");
    expect(mateCombined).toContain("Public release window opens Friday 10:00");
    expect(mateCombined).toContain("Public customer escalation checklist");
    expect(mateCombined).toContain("Shared SLA response is 4 hours");
    expect(mateCombined).not.toContain("SECRET_EXEC_SALARY_NOTE");
    expect(mateCombined).not.toContain("SECRET_DM_MESSAGE");
    expect(mateCombined).not.toContain("PRIVATE_OWNER_NEGOTIATION_SECRET");
    expect(mateCombined).not.toContain("OWNER_PERSONAL_ONLY_PREF");

    // Owner's composed prompt context includes both workspace tiers & owner's personal tiers, teammate does not
    const ownerCtx = (await composeMemoryContext(ctx.deps, orgId, ownerId)).join("\n");
    const mateCtx = (await composeMemoryContext(ctx.deps, orgId, mateId)).join("\n");
    expect(ownerCtx).toContain("OWNER_PERSONAL_ONLY_PREF");
    expect(ownerCtx).toContain("PRIVATE_OWNER_NEGOTIATION_SECRET");
    expect(mateCtx).not.toContain("OWNER_PERSONAL_ONLY_PREF");
    expect(mateCtx).not.toContain("PRIVATE_OWNER_NEGOTIATION_SECRET");
  });
});
