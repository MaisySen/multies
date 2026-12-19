import { expect, test } from "vitest";
import { privacyWorld } from "./priv1a-world";

test("Contact Files shows only attachments from mail the caller can already open", async () => {
  const w = await privacyWorld();
  const r = await w.owner.post("/api/contacts", { email: "secret.sender.pers@private.example", name: "External contact" });
  expect(r.status).toBe(201);
  const id = r.body.contact.id;
  const route = `/api/contacts/${id}/files`;
  expect((await w.pat.c.get(route)).body.files).toMatchObject([{ filename: "secret.pdf", id: w.attId, available: true }]);
  expect((await w.dRead.c.get(route)).body.files).toMatchObject([{ id: w.attId }]);
  expect((await w.owner.get(route)).body.files).toEqual([]);
  expect((await w.nobody.c.get(route)).body.files).toEqual([]);
  expect((await w.outsider.get(route)).status).toBe(404);
  expect((await w.pat.c.get(`/api/mail/attachments/${w.attId}`)).status).toBe(200);
  expect((await w.nobody.c.get(`/api/mail/attachments/${w.attId}`)).status).toBe(404);
});
