import { expect, test, type Page } from "@playwright/test";

const remote = !!process.env.E2E_BASE_URL && !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(process.env.E2E_BASE_URL);
test.skip(remote, "Uses only disposable invoice records on the local server.");

const lines = [{ description: "Fictional QA service", quantityMilli: 1000, unitCents: 10_000 }];

async function setup(page: Page, visitor: number) {
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": `10.213.${test.info().workerIndex % 200}.${visitor}` });
  const headers = { origin: new URL(test.info().project.use.baseURL!).origin };
  const tag = Math.random().toString(36).slice(2, 10);
  expect((await page.request.post("/api/auth/sign-up/email", {
    data: { name: "Invoice QA", email: `invoice-qa-${tag}@example.com`, password: "qa-only-testing-password" }, headers,
  })).ok()).toBeTruthy();
  expect((await page.request.patch("/api/account/preferences", { data: { locale: "en", timezone: "UTC" }, headers })).ok()).toBeTruthy();
  return headers;
}

test("old invoice URLs redirect; dashboard and editor agree after GST is turned off", async ({ page }) => {
  const headers = await setup(page, 1);
  const draftResponse = await page.request.post("/api/invoices/docs", { data: { kind: "invoice", buyerName: "Fictional QA Buyer", lines }, headers });
  expect(draftResponse.ok()).toBeTruthy();
  const { doc } = await draftResponse.json() as { doc: { id: string } };
  await page.goto("/app/invoices?tab=quotes");
  await expect(page).toHaveURL(/\/app\/contacts\/invoices\?tab=quotes$/);
  await expect(page.getByRole("tab", { name: "Quotes" })).toHaveAttribute("aria-selected", "true");

  await page.goto(`/app/invoices/${doc.id}`);
  await expect(page).toHaveURL(new RegExp(`/app/contacts/invoices/${doc.id}$`));
  await expect(page.getByText("$110.00", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Issue invoice" })).toBeDisabled();
  await page.getByRole("button", { name: "Open invoice settings" }).click();
  const setupDialog = page.getByRole("dialog", { name: "Invoice settings" });
  await setupDialog.getByLabel("Business name").fill("Fictional QA Business");
  await expect(setupDialog.getByText("Enter your ABN before saving GST registration.")).toBeVisible();
  await expect(setupDialog.getByRole("button", { name: "Save settings" })).toBeDisabled();
  await setupDialog.getByRole("switch", { name: /Registered for GST/ }).click();
  await setupDialog.getByRole("button", { name: "Save settings" }).click();
  await expect(setupDialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Issue invoice" })).toBeEnabled();
  await expect(page.getByText("$110.00", { exact: true })).toHaveCount(0);
  await expect(page.getByText("$100.00", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Issue invoice" }).click();
  await expect(page.getByRole("heading", { name: /^Invoice INV-/ })).toBeVisible();
  await expect(page.getByText("Total including GST")).toHaveCount(0);
});

test("issuing or converting a quote does not send or accept it", async ({ page }) => {
  const headers = await setup(page, 2);
  const created = await page.request.post("/api/invoices/docs", { data: { kind: "quote", buyerName: "Fictional Quote Buyer", lines }, headers });
  expect(created.ok()).toBeTruthy();
  const { doc } = await created.json() as { doc: { id: string } };
  const issued = await page.request.post(`/api/invoices/docs/${doc.id}/issue`, { data: {}, headers });
  expect(issued.ok()).toBeTruthy();
  await page.goto(`/app/contacts/invoices/${doc.id}`);
  await expect(page.getByText("Issued", { exact: true })).toBeVisible();
  await expect(page.getByText("Sent", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Make invoice" }).click();
  await expect(page.getByRole("heading", { name: "New invoice" })).toBeVisible();
  await page.goto(`/app/contacts/invoices/${doc.id}`);
  await expect(page.getByRole("link", { name: "Open the invoice" })).toBeVisible();
  await expect(page.getByText("Issued", { exact: true })).toBeVisible();
  await expect(page.getByText("Accepted", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Credit notes" })).toHaveCount(0);
});
