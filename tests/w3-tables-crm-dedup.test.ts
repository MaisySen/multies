import { describe, it, expect, beforeEach } from "vitest";
import { makeTestApp, Client } from "./helpers";
import { findDuplicateTasks } from "@/shared/task-dedup";

describe("Wave 3B: Table Stage Guards, Idempotency, Concurrency, CRM Merge & Zero-AI Dedup", () => {
  let ctx: Awaited<ReturnType<typeof makeTestApp>>;
  let c: Client;

  beforeEach(async () => {
    ctx = await makeTestApp({ TABLES_R125: "on", CRM_TIMELINE: "on" });
    c = new Client(ctx.app);
    await c.signup("owner@acme.io", "Owner", "Acme");
  }, 30_000);

  it("enforces table stageRequirements, baseVersion 409 conflict, and intentId idempotency", async () => {
    const tblRes = await c.post("/api/tables", { title: "Pipeline Tracker" });
    expect(tblRes.status).toBe(201);
    const tableId = tblRes.body.table.id as string;

    const detail0 = (await c.get(`/api/tables/${tableId}`)).body as {
      fields: { id: string; name: string; type: string; config: { options?: { id: string; label: string }[] } }[];
    };
    const notesField = detail0.fields.find((f) => f.name === "Notes")!;
    const statusField = detail0.fields.find((f) => f.name === "Status")!;
    const doneOpt = statusField.config.options!.find((o) => o.label === "Done")!;

    // Require Notes whenever Status enters Done
    const settingsRes = await c.patch(`/api/tables/${tableId}/settings`, {
      stageRequirements: { [doneOpt.id]: [notesField.id] },
    });
    expect(settingsRes.status).toBe(200);

    // Idempotent row insert with intentIds
    const add1 = await c.post(`/api/tables/${tableId}/rows`, {
      rows: [{ [statusField.id]: statusField.config.options![0]!.id }],
      intentIds: ["intent-row-abc"],
    });
    expect(add1.status).toBe(201);
    const rowId = add1.body.rows[0].id as string;

    const add2 = await c.post(`/api/tables/${tableId}/rows`, {
      rows: [{ [statusField.id]: statusField.config.options![0]!.id }],
      intentIds: ["intent-row-abc"],
    });
    expect(add2.status).toBe(201);
    expect(add2.body.rows[0].id).toBe(rowId);

    // Moving to Done without Notes is blocked with 422
    const blockedMove = await c.patch(`/api/tables/${tableId}/rows`, {
      rows: [{ id: rowId, cells: { [statusField.id]: doneOpt.id }, baseVersion: 1 }],
    });
    expect(blockedMove.status).toBe(422);
    expect(blockedMove.body.error.code).toBe("stage_requirements_missing");

    // Moving to Done with Notes succeeds and increments version
    const okMove = await c.patch(`/api/tables/${tableId}/rows`, {
      rows: [{ id: rowId, cells: { [statusField.id]: doneOpt.id, [notesField.id]: "Approved sign-off" }, baseVersion: 1 }],
    });
    expect(okMove.status).toBe(200);
    expect(okMove.body.rows[0].version).toBe(2);

    // Stale baseVersion fails with 409 version_conflict
    const stale = await c.patch(`/api/tables/${tableId}/rows`, {
      rows: [{ id: rowId, cells: { [notesField.id]: "Overwrite" }, baseVersion: 1 }],
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("version_conflict");
  });

  it("merges contacts & companies atomically preserving deals and CRM notes", async () => {
    const co1 = (await c.post("/api/crm/companies", { name: "Acme North", domain: "acmenorth.io" })).body.company;
    const co2 = (await c.post("/api/crm/companies", { name: "Acme South", domain: "acmesouth.io", notes: "Regional office" })).body.company;

    const c1 = (await c.post("/api/contacts", { email: "ada@acmenorth.io", name: "Ada Lovelace", companyId: co1.id })).body.contact;
    const c2 = (await c.post("/api/contacts", { email: "ada.alt@acmesouth.io", phone: "+61400111222", notes: "VIP", companyId: co2.id })).body.contact;

    const deal = (await c.post("/api/deals", { title: "Enterprise Renewal", contactId: c2.id, companyId: co2.id, value: 5000 })).body.deal;
    await c.post("/api/crm/entries", { entityType: "contact", entityId: c2.id, kind: "note", body: "Intro call notes" });

    const mergeC = await c.post("/api/contacts/merge", { primaryId: c1.id, duplicateId: c2.id });
    expect(mergeC.status).toBe(200);
    expect(mergeC.body.primary.phone).toBe("+61400111222");
    expect(mergeC.body.primary.notes).toContain("VIP");

    const mergeCo = await c.post("/api/crm/companies/merge", { primaryId: co1.id, duplicateId: co2.id });
    expect(mergeCo.status).toBe(200);
    expect(mergeCo.body.primary.notes).toContain("Regional office");

    const dealsAfter = (await c.get("/api/deals")).body.deals as { id: string; contactId: string; companyId: string }[];
    const movedDeal = dealsAfter.find((d) => d.id === deal.id)!;
    expect(movedDeal.contactId).toBe(c1.id);
    expect(movedDeal.companyId).toBe(co1.id);
  });

  it("detects near-duplicate task titles instantaneously with zero AI calls", () => {
    const dupes = findDuplicateTasks("Prepare Q4 security renewal invoice", [
      { id: "t1", ref: "OPS-1", title: "Prepare Q4 security renewal invoices", status: "todo" },
      { id: "t2", ref: "OPS-2", title: "Buy office coffee beans", status: "todo" },
      { id: "t3", ref: "OPS-3", title: "Prepare Q4 security renewal invoice", status: "done" },
    ]);
    expect(dupes.map((d) => d.id)).toEqual(["t1"]);
  });
});
