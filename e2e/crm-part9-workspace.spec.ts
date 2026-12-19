import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

test.skip(!!process.env.E2E_BASE_URL, "CRM removal QA uses disposable local data only");

async function workspace(page: Page, baseURL: string, testNo: number) {
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": `10.219.0.${testNo}` });
  const headers = { origin: new URL(baseURL).origin };
  const signup = await page.request.post("/api/auth/sign-up/email", {
    headers, data: { name: "CRM QA", email: `crm-${randomUUID()}@example.com`, password: "a-strong-password" },
  });
  expect(signup.ok()).toBe(true);
  expect((await page.request.patch("/api/account/preferences", { headers, data: { locale: "en", timezone: "UTC" } })).ok()).toBe(true);
  return headers;
}

test("Sales Content opens from Leads with a warm duty-status cache and directly after reload", async ({ page, baseURL }) => {
  await workspace(page, baseURL!, 1);
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  const duty = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/crm/leads/duty" && r.ok());
  await page.goto("/app/leads");
  await duty;
  const nav = page.getByRole("link", { name: "Sales Content", exact: true }).filter({ visible: true }).first();
  await nav.click();
  await expect(page.getByTestId("content-library-page")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sales Content" })).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("content-library-page")).toBeVisible();
  expect(errors).toEqual([]);
});

test("Move deal works by click and deal removal undo returns it to the chosen stage", async ({ page, baseURL }) => {
  const headers = await workspace(page, baseURL!, 2);
  expect((await page.request.post("/api/deals", { headers, data: { title: "Move and restore QA" } })).ok()).toBe(true);
  await page.goto("/app/deals");
  const card = page.getByTestId("deal-card").filter({ hasText: "Move and restore QA" });
  await card.getByTestId("deal-move-button").click();
  const dialog = page.getByRole("dialog", { name: "Move deal" });
  await dialog.getByLabel("Deal stage").selectOption("qualified");
  await dialog.getByRole("button", { name: "Move deal", exact: true }).click();
  await expect(page.getByRole("region", { name: "Qualified" }).getByTestId("deal-card")).toContainText("Move and restore QA");
  await card.getByTestId("deal-open").click();
  await page.getByRole("dialog", { name: "Move and restore QA" }).getByRole("button", { name: "Delete deal" }).click();
  await page.getByRole("dialog", { name: "Delete deal?" }).getByRole("button", { name: "Delete deal" }).click();
  await expect(card).toHaveCount(0);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByRole("region", { name: "Qualified" }).getByTestId("deal-card")).toContainText("Move and restore QA");
});

test("phone-only lead is formatted and excluded from People, and moving to Contacted preserves outreach evidence", async ({ page, baseURL }) => {
  const headers = await workspace(page, baseURL!, 3);
  const created = await page.request.post("/api/crm/leads/intake", {
    headers, data: { source: "manual", externalEventId: `qa-${randomUUID()}`, name: "Phone QA lead", phone: "0491 570 159", defaultCountryCode: "61" },
  });
  expect(created.ok()).toBe(true);
  const { canonicalContactId: id } = await created.json();
  await page.goto(`/app/leads?contact=${id}`);
  const panel = page.getByTestId("lead-detail-panel");
  await expect(panel.getByText("+61 491 570 159", { exact: true })).toBeVisible();
  await expect(panel.getByTestId("uncontacted-action-bar")).toBeVisible();
  await panel.getByTestId("lead-stage-select").selectOption("contacted");
  await expect(panel.getByTestId("lead-contacted-status")).toHaveText("Contacted");
  await expect(panel.getByText("No outreach recorded")).toBeVisible();
  await expect.poll(async () => (await (await page.request.get("/api/crm/leads/stats/by-source")).json()).reportCard.uncontactedLeads).toBe(0);
  const response = await page.request.get(`/api/crm/leads/contacts/${id}`);
  expect((await response.json()).contact.firstResponseAt).toBeNull();
  const people = await page.request.get("/api/contacts?membership=contact&q=Phone%20QA%20lead");
  expect((await people.json()).contacts).toEqual([]);
  await page.goto("/app/contacts");
  await expect(page.getByRole("combobox", { name: "Lead membership" })).toHaveValue("contact");
  await expect(page.getByText("Phone QA lead", { exact: true })).toHaveCount(0);
  await page.goto(`/app/leads?contact=${id}`);
  await panel.getByRole("button", { name: "More lead actions" }).click();
  await page.getByRole("menuitem", { name: "Delete lead" }).click();
  await page.getByRole("dialog", { name: "Delete lead?" }).getByRole("button", { name: "Delete lead" }).click();
  await expect(panel).toHaveCount(0);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByText("Phone QA lead", { exact: true }).first()).toBeVisible();
});

test("contact deletion through its menu can be undone with the original name and ID", async ({ page, baseURL }) => {
  const headers = await workspace(page, baseURL!, 4);
  const r = await page.request.post("/api/contacts", { headers, data: { name: "Undo contact QA", email: "undo-contact@example.com" } });
  expect(r.ok()).toBe(true);
  const { contact } = await r.json();
  const path = `/api/contacts/${contact.id}`;
  await page.goto(`/app/contacts/${contact.id}`);
  await page.getByRole("button", { name: "More contact actions" }).click();
  await page.getByRole("menuitem", { name: "Delete contact" }).click();
  await page.getByRole("dialog", { name: "Delete contact?" }).getByRole("button", { name: "Delete contact" }).click();
  await expect(page).toHaveURL(/\/app\/contacts$/);
  expect((await page.request.get(path)).status()).toBe(404);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => (await page.request.get(path)).status()).toBe(200);
  expect((await (await page.request.get(path)).json()).contact).toMatchObject({ id: contact.id, name: "Undo contact QA" });
});

test("Contact Files and visible sequence step removal", async ({ page, baseURL }) => {
  const headers = await workspace(page, baseURL!, 5);
  const r = await page.request.post("/api/contacts", { headers, data: { name: "CRM QA Files", email: "qa-files@example.test" } });
  expect(r.ok()).toBe(true);
  const { contact } = await r.json();
  await page.goto(`/app/contacts/${contact.id}`);
  await page.getByRole("button", { name: "Files Show", exact: true }).click();
  await expect(page.getByTestId("contact-files")).toContainText("No email attachments for this contact yet.");
  await page.goto("/app/leads/sequences");
  await page.getByTestId("tab-sequences").click();
  await page.getByTestId("new-sequence-btn").click();
  const drawer = page.getByRole("dialog", { name: "Create Follow-Up Sequence" });
  await expect(drawer.getByText("Steps (1)")).toBeVisible();
  await drawer.getByRole("button", { name: "Add Step", exact: true }).click();
  const remove = drawer.getByRole("button", { name: "Remove step 2" });
  await expect(remove).toHaveText("Remove");
  await remove.click();
  await expect(drawer.getByText("Steps (1)")).toBeVisible();
});
