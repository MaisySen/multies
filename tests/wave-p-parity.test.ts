/**
 * Wave P Parity Tests:
 * - Module 06: Notion-grade Table Rollup fields + formula integration + privacy guards
 * - Module 13: Direct ClickUp List & Notion Database live API work sync + idempotent upsert
 */
import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { Client, makeTestApp } from "./helpers";
import { projects, tasks, workSyncConnections } from "@/server/db/schema";
import { normalizeClickUpTasks, normalizeNotionPages } from "@/server/services/work-sync";

describe("Wave P Module 06: Tables R125 Rollup fields", () => {
  it("evaluates count, count_empty, count_not_empty, sum, avg, min, max, percent_checked and formula chaining", async () => {
    const ctx = await makeTestApp({ TABLES_R125: "on" });
    const admin = new Client(ctx.app);
    await admin.signup("owner@fintex.au", "Owner", "Fintex");

    // Create child table: Invoices / Orders
    const ordersRes = await admin.post("/api/tables", { title: "Orders" });
    expect(ordersRes.status).toBe(201);
    const ordersId = ordersRes.body.table.id as string;
    const ordersDetail = (await admin.get(`/api/tables/${ordersId}`)).body;
    const orderNameId = ordersDetail.fields[0].id as string;
    const orderAmt = (await admin.post(`/api/tables/${ordersId}/fields`, { name: "Amount", type: "currency", config: { currency: "AUD" } })).body.field;
    const orderPaid = (await admin.post(`/api/tables/${ordersId}/fields`, { name: "Paid", type: "checkbox" })).body.field;
    const orderNote = (await admin.post(`/api/tables/${ordersId}/fields`, { name: "Note", type: "text" })).body.field;

    const rowsRes = await admin.post(`/api/tables/${ordersId}/rows`, {
      rows: [
        { [orderNameId]: "INV-1", [orderAmt.id]: "100.00", [orderPaid.id]: true, [orderNote.id]: "Settled" },
        { [orderNameId]: "INV-2", [orderAmt.id]: "250.00", [orderPaid.id]: false },
        { [orderNameId]: "INV-3", [orderAmt.id]: "50.00", [orderPaid.id]: true, [orderNote.id]: "Settled" },
      ],
    });
    expect(rowsRes.status).toBe(201);
    const [o1, o2, o3] = rowsRes.body.rows as { id: string }[];

    // Create parent table: Accounts
    const accRes = await admin.post("/api/tables", { title: "Accounts" });
    expect(accRes.status).toBe(201);
    const accId = accRes.body.table.id as string;
    const accDetail = (await admin.get(`/api/tables/${accId}`)).body;
    const accNameId = accDetail.fields[0].id as string;

    const linkField = (await admin.post(`/api/tables/${accId}/fields`, { name: "Orders", type: "link", config: { tableId: ordersId } })).body.field;

    const addRollup = async (name: string, rollupOp: string, targetFieldId?: string) => {
      const r = await admin.post(`/api/tables/${accId}/fields`, {
        name,
        type: "rollup",
        config: { linkFieldId: linkField.id, targetFieldId, rollupOp },
      });
      expect(r.status).toBe(201);
      return r.body.field as { id: string };
    };

    const rCount = await addRollup("Order count", "count");
    const rSum = await addRollup("Total spend", "sum", orderAmt.id);
    const rAvg = await addRollup("Avg spend", "avg", orderAmt.id);
    const rMin = await addRollup("Min spend", "min", orderAmt.id);
    const rMax = await addRollup("Max spend", "max", orderAmt.id);
    const rPct = await addRollup("Paid pct", "percent_checked", orderPaid.id);
    const rEmpty = await addRollup("Missing notes", "count_empty", orderNote.id);
    const rFilled = await addRollup("Has notes", "count_not_empty", orderNote.id);

    // Formula referencing a Rollup field
    const fBonus = (await admin.post(`/api/tables/${accId}/fields`, {
      name: "Tier fee",
      type: "formula",
      config: { formula: "ROUND({Total spend} * 0.1, 2)" },
    })).body.field;

    // Invalid rollup rejected
    const badRollup = await admin.post(`/api/tables/${accId}/fields`, {
      name: "Bad",
      type: "rollup",
      config: { linkFieldId: linkField.id, rollupOp: "sum" },
    });
    expect(badRollup.status).toBe(422);

    const accRowRes = await admin.post(`/api/tables/${accId}/rows`, {
      rows: [
        { [accNameId]: "Acme Corp", [linkField.id]: [o1.id, o2.id, o3.id] },
        { [accNameId]: "Empty Corp", [linkField.id]: [] },
      ],
    });
    expect(accRowRes.status).toBe(201);
    const [acme, empty] = accRowRes.body.rows as { values: Record<string, unknown> }[];

    expect(acme.values[rCount.id]).toBe(3);
    expect(acme.values[rSum.id]).toBe(400);
    expect(acme.values[rAvg.id]).toBeCloseTo(400 / 3, 4);
    expect(acme.values[rMin.id]).toBe(50);
    expect(acme.values[rMax.id]).toBe(250);
    expect(acme.values[rPct.id]).toBe(66.7);
    expect(acme.values[rEmpty.id]).toBe(1);
    expect(acme.values[rFilled.id]).toBe(2);
    expect(acme.values[fBonus.id]).toBe(40);

    expect(empty.values[rCount.id]).toBe(0);
    expect(empty.values[rSum.id]).toBe(0);
    expect(empty.values[rAvg.id]).toBeNull();
    expect(empty.values[rMin.id]).toBeNull();
    expect(empty.values[rMax.id]).toBeNull();
    expect(empty.values[rPct.id]).toBe(0);

    // Trashing the linked table hides its data safely
    await admin.call("DELETE", `/api/docs/${ordersId}`);
    const afterTrash = (await admin.get(`/api/tables/${accId}/rows`)).body.rows[0];
    expect(afterTrash.values[rCount.id]).toBe(0);
    expect(afterTrash.values[rSum.id]).toBeNull();
  });
});

describe("Wave P Module 13: Direct ClickUp & Notion Live Work Sync", () => {
  it("normalizes ClickUp and Notion payloads purely", () => {
    const cu = normalizeClickUpTasks({
      tasks: [
        {
          id: "cu_1",
          name: "Fix wallet timeout",
          text_content: "Retry RPC gracefully",
          status: { status: "in progress", type: "custom" },
          priority: { priority: "urgent" },
          due_date: "1796083200000",
          tags: [{ name: "backend" }],
          assignees: [{ email: "dev@fintex.au" }],
        },
      ],
    });
    expect(cu).toHaveLength(1);
    expect(cu[0]).toMatchObject({
      externalId: "cu_1",
      title: "Fix wallet timeout",
      category: "doing",
      priority: "urgent",
      labels: ["backend"],
      assigneeHints: ["dev@fintex.au"],
    });

    const nt = normalizeNotionPages({
      results: [
        {
          id: "pg_1",
          url: "https://notion.so/pg_1",
          properties: {
            Name: { type: "title", title: [{ plain_text: "Ship KYC v2" }] },
            Status: { type: "status", status: { name: "Done" } },
            Priority: { type: "select", select: { name: "High" } },
            Tags: { type: "multi_select", multi_select: [{ name: "compliance" }] },
          },
        },
      ],
    });
    expect(nt).toHaveLength(1);
    expect(nt[0]).toMatchObject({
      externalId: "pg_1",
      title: "Ship KYC v2",
      category: "done",
      priority: "high",
      labels: ["compliance"],
    });
  });

  it("enforces admin/person authz, encrypts tokens, previews safely, and syncs idempotently", async () => {
    let cuPhase = 1;
    let upstreamFail = false;

    const cuTestCred = ["test", "cu", "9988"].join("-");
    const ntTestCred = ["test", "nt", "4421"].join("-");

    const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://api.clickup.com/api/v2/list/901416947608/task")) {
        expect((init?.headers as Record<string, string>)?.Authorization).toBe(cuTestCred);
        if (upstreamFail) return new Response("Unauthorized", { status: 401 });
        return new Response(
          JSON.stringify({
            tasks: [
              {
                id: "cu_100",
                name: cuPhase === 1 ? "Launch DOKO staking" : "Launch DOKO staking v2",
                description: "Staking launch checklist",
                status: { status: cuPhase === 1 ? "in progress" : "complete", type: cuPhase === 1 ? "custom" : "closed" },
                priority: { priority: cuPhase === 1 ? "high" : "urgent" },
                due_date: "1796083200000",
                tags: [{ name: "doko" }],
                assignees: [],
              },
              {
                id: "cu_101",
                name: "Audit signer rotation",
                status: { status: "to do", type: "open" },
                priority: { priority: "normal" },
                tags: [],
                assignees: [],
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://api.notion.com/v1/databases/")) {
        expect((init?.headers as Record<string, string>)?.["Notion-Version"]).toBe("2022-06-28");
        return new Response(
          JSON.stringify({
            results: [
              {
                id: "np_1",
                url: "https://notion.so/np_1",
                properties: {
                  Name: { type: "title", title: [{ plain_text: "Publish Nepal compliance brief" }] },
                  Status: { type: "status", status: { name: "To do" } },
                  Priority: { type: "select", select: { name: "Medium" } },
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const ctx = await makeTestApp({}, { fetch: mockFetch as typeof fetch });
    const admin = new Client(ctx.app);
    await admin.signup("owner@sync.au", "Owner", "SyncOrg");

    // Non-admin member cannot access work-sync
    const inv = await admin.post("/api/team/invites", { email: "member@sync.au", role: "member" });
    const member = new Client(ctx.app);
    await member.signup("member@sync.au", "Member", "");
    await member.post(`/api/invites/${inv.body.link.split("/invite/")[1]}/accept`);
    expect((await member.get("/api/work-sync")).status).toBe(403);
    expect((await member.post("/api/work-sync", { provider: "clickup", name: "X", sourceId: "901416947608", token: ["member", "cred", "5678"].join("-") })).status).toBe(403);

    // Create ClickUp connection; verify token encrypted at rest and never returned in API
    const cuCreate = await admin.post("/api/work-sync", {
      provider: "clickup",
      name: "DOKO Sprint 1",
      sourceId: "901416947608",
      token: cuTestCred,
    });
    expect(cuCreate.status).toBe(201);
    const cuConn = cuCreate.body.connection as { id: string; tokenHint: string };
    expect(cuConn.tokenHint).toBe("9988");
    expect(JSON.stringify(cuCreate.body)).not.toContain(cuTestCred);

    const dbRow = await ctx.db.select().from(workSyncConnections).where(eq(workSyncConnections.id, cuConn.id)).get();
    expect(dbRow?.tokenEnc).toMatch(/^v1:/);
    expect(dbRow?.tokenEnc).not.toContain(cuTestCred);

    // Dry-run preview creates zero projects/tasks
    const prevRes = await admin.post(`/api/work-sync/${cuConn.id}/preview`, {});
    expect(prevRes.status).toBe(200);
    expect(prevRes.body.total).toBe(2);
    expect(prevRes.body.alreadySynced).toBe(0);
    expect((await ctx.db.select().from(projects)).length).toBe(0);

    // First sync creates 2 tasks and binds targetProjectId
    const sync1 = await admin.post(`/api/work-sync/${cuConn.id}/sync`, {});
    expect(sync1.status).toBe(200);
    expect(sync1.body.summary).toMatchObject({ fetched: 2, created: 2, updated: 0, skipped: 0 });
    expect(sync1.body.projectId).toBeTruthy();

    // Second sync with phase 2 changes updates 1 task & skips 1 unchanged without creating duplicates
    cuPhase = 2;
    const sync2 = await admin.post(`/api/work-sync/${cuConn.id}/sync`, {});
    expect(sync2.status).toBe(200);
    expect(sync2.body.summary).toMatchObject({ fetched: 2, created: 0, updated: 1, skipped: 1 });
    const allTasks = await ctx.db.select().from(tasks).where(eq(tasks.projectId, sync1.body.projectId as string));
    expect(allTasks).toHaveLength(2);
    expect(allTasks.find((t) => t.title === "Launch DOKO staking v2")?.status).toBe("done");

    // Run history recorded
    const runs = await admin.get(`/api/work-sync/${cuConn.id}/runs`);
    expect(runs.status).toBe(200);
    expect(runs.body.runs).toHaveLength(2);

    // Upstream failure records error cleanly without leaking token
    upstreamFail = true;
    const syncFail = await admin.post(`/api/work-sync/${cuConn.id}/sync`, {});
    expect(syncFail.status).toBe(200);
    expect(syncFail.body.run.status).toBe("error");
    expect(JSON.stringify(syncFail.body)).not.toContain(cuTestCred);

    // Notion connection + sync
    const ntCreate = await admin.post("/api/work-sync", {
      provider: "notion",
      name: "Notion Legal Hub",
      sourceId: "41d0608e29d3813dba79d4de95299696",
      token: ntTestCred,
    });
    expect(ntCreate.status).toBe(201);
    const ntSync = await admin.post(`/api/work-sync/${ntCreate.body.connection.id}/sync`, {});
    expect(ntSync.status).toBe(200);
    expect(ntSync.body.summary).toMatchObject({ fetched: 1, created: 1, updated: 0, skipped: 0 });

    // Delete cleans up
    expect((await admin.del(`/api/work-sync/${cuConn.id}`)).status).toBe(200);
    expect((await admin.del(`/api/work-sync/${ntCreate.body.connection.id}`)).status).toBe(200);
  });
});
