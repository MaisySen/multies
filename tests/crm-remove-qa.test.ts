import { test, expect } from "vitest";
import { makeTestApp, Client } from "./helpers";

test("CRM deletion can undo only the caller's matching soft-delete version, retaining record identity and history", async () => {
  const ctx = await makeTestApp({ CRM_LEADS_V2: "on" });
  const c = new Client(ctx.app);
  await c.signup("crm-qa@example.test", "CRM QA", "CRM QA workspace");

  const contact = (await c.post("/api/contacts", {
    email: "test-qa-customer@example.test", name: "QA contact", notes: "Keep CRM history",
  })).body.contact;
  const contactPath = `/api/contacts/${contact.id}`;
  const del = await c.del(contactPath);
  expect(del.status).toBe(200);
  expect((await c.get(contactPath)).status).toBe(404);
  expect((await c.post(`${contactPath}/restore`, { version: del.body.version + 1 })).status).toBe(404);
  expect((await c.post(`${contactPath}/restore`, { version: del.body.version })).status).toBe(200);
  expect((await c.get(contactPath)).body.contact).toMatchObject({ id: contact.id, notes: "Keep CRM history" });
  expect((await c.post(`${contactPath}/restore`, { version: del.body.version })).status).toBe(404);

  const deal = (await c.post("/api/deals", { title: "QA deal", contactId: contact.id, stage: "proposal" })).body.deal;
  const dealPath = `/api/deals/${deal.id}`;
  const deleted = await c.del(dealPath);
  expect(deleted.status).toBe(200);
  expect((await c.get("/api/deals")).body.deals).toEqual([]);
  expect((await c.post(`${dealPath}/restore`, { version: deleted.body.version })).status).toBe(200);
  expect((await c.get("/api/deals")).body.deals).toMatchObject([{ id: deal.id, stage: "proposal", contactId: contact.id }]);
});
