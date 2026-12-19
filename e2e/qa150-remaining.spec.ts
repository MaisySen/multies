import { expect, test, type Page } from "@playwright/test";
import { confirmEmail } from "./support/confirm-email";

test.use({ serviceWorkers: "block" });
let n = 0;
const ip = () => `10.199.${test.info().workerIndex % 200}.${++n}`;

async function signUp(page: Page, email: string, name: string) {
  const base = test.info().project.use.baseURL!;
  const headers = { origin: new URL(base).origin };
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": ip() });
  const r = await page.request.post("/api/auth/sign-up/email", {
    headers,
    data: { email, password: "Correct-Horse-Battery-123!", name },
  });
  expect(r.ok()).toBe(true);
  await page.request.patch("/api/account/preferences", { data: { timezone: "UTC", locale: "en" }, headers });
  return headers;
}

test("#50 Docs per-person sharing: restricted access, viewer read-only, and editor write", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const headers = await signUp(page, `owner-${stamp}@acme.io`, "Owner Ada");
  const mateEmail = `mate-${stamp}@acme.io`;
  const inv = await page.request.post("/api/team/invites", {
    headers,
    data: { email: mateEmail, role: "member" },
  });
  expect(inv.ok()).toBe(true);
  const inviteToken = (await inv.json()).link.split("/invite/")[1];

  // Second browser context for teammate
  const base = test.info().project.use.baseURL!;
  const mateCtx = await browser.newContext({ baseURL: base, serviceWorkers: "block", extraHTTPHeaders: { "x-forwarded-for": ip() } });
  const matePage = await mateCtx.newPage();
  const mateHeaders = { origin: new URL(base).origin };
  expect((await matePage.request.post("/api/auth/sign-up/email", {
    headers: mateHeaders,
    data: { email: mateEmail, password: "Correct-Horse-Battery-123!", name: "Mate Bob" },
  })).ok()).toBe(true);
  await matePage.request.patch("/api/account/preferences", { data: { timezone: "UTC", locale: "en" }, headers: mateHeaders });
  await confirmEmail(matePage.request, mateEmail);
  expect((await matePage.request.post(`/api/invites/${inviteToken}/accept`, { headers: mateHeaders })).ok()).toBe(true);

  // Owner creates a doc and opens Share dialog
  const docRes = await page.request.post("/api/docs", {
    headers,
    data: { title: "Board Pack", text: "Confidential numbers" },
  });
  expect(docRes.ok()).toBe(true);
  const { doc } = await docRes.json();

  await page.goto(`/app/docs/${doc.id}`);
  await page.getByTestId("share-button").click();
  await expect(page.getByTestId("doc-permissions-section")).toBeVisible();

  // Switch to Restricted and add Mate as Viewer
  await page.getByTestId("doc-access-scope").selectOption("restricted");
  await page.getByTestId("doc-share-role-select").selectOption("viewer");
  await page.getByTestId("doc-share-add").click();
  await expect(page.getByTestId("doc-share-row")).toHaveCount(1);

  // Mate opens doc and sees View only (cannot edit title or see delete button)
  await matePage.goto(`/app/docs/${doc.id}`);
  await expect(matePage.getByText("View only")).toBeVisible();
  await expect(matePage.getByRole("textbox", { name: "Doc title" })).toHaveAttribute("readonly", "");
  await expect(matePage.getByRole("button", { name: "Delete doc" })).toHaveCount(0);

  // Owner upgrades Mate to Editor
  await page.getByTestId("doc-share-row").getByRole("combobox").selectOption("editor");
  await expect(page.getByText("Permissions updated").first()).toBeVisible();

  await matePage.reload();
  await expect(matePage.getByText("View only")).toHaveCount(0);
  await expect(matePage.getByRole("textbox", { name: "Doc title" })).not.toHaveAttribute("readonly", "");

  // Owner removes Mate -> Mate sees access denied state
  await page.getByTestId("doc-share-row").getByRole("button", { name: /Remove/ }).click();
  await matePage.goto(`/app/docs/${doc.id}`);
  await expect(matePage.getByText("You don't have access to this doc")).toBeVisible();
  await mateCtx.close();
});

test("#69 Docs Trash: permanent delete forever removes trashed doc", async ({ page }) => {
  test.setTimeout(90_000);
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": ip() });
  await page.goto("/login");
  const headers = { origin: new URL(page.url()).origin };
  expect((await page.request.post("/api/account/demo", { headers })).ok()).toBe(true);

  const created = await page.request.post("/api/docs", { headers, data: { title: "Purge Me Doc", text: "Goodbye" } });
  expect(created.ok()).toBe(true);
  const { doc } = await created.json();
  expect((await page.request.delete(`/api/docs/${doc.id}`, { headers })).ok()).toBe(true);

  await page.goto("/app/docs");
  await page.getByTestId("docs-trash").click();
  const row = page.getByTestId("doc-trash-item").filter({ hasText: "Purge Me Doc" });
  await expect(row).toBeVisible();
  await row.getByTestId("doc-trash-purge").click();
  await page.getByRole("dialog").filter({ hasText: "Delete Purge Me Doc forever?" }).getByRole("button", { name: "Delete forever" }).click();
  await expect(page.getByTestId("doc-trash-item").filter({ hasText: "Purge Me Doc" })).toHaveCount(0);
});

test("#112 Invoices: enable Stripe test-mode card checkout and pay invoice online", async ({ page, browser }) => {
  test.setTimeout(90_000);
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": ip() });
  await page.goto("/login");
  const headers = { origin: new URL(page.url()).origin };
  expect((await page.request.post("/api/account/demo", { headers })).ok()).toBe(true);

  // Configure invoice settings via UI dialog
  await page.goto("/app/contacts/invoices");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("textbox", { name: "Business name" }).fill("Online Pay Studio");
  await page.getByRole("textbox", { name: "ABN" }).fill("51 824 753 556");
  await page.getByRole("switch", { name: "Online card payments" }).click();
  await page.getByRole("switch", { name: "Stripe test mode" }).click();
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Create and issue an invoice via API
  const invRes = await page.request.post("/api/invoices/docs", {
    headers,
    data: {
      kind: "invoice",
      buyerName: "Card Buyer",
      lines: [{ description: "Web design", quantityMilli: 1000, unitCents: 15000 }],
    },
  });
  expect(invRes.ok()).toBe(true);
  const { doc } = await invRes.json();
  const issueRes = await page.request.post(`/api/invoices/docs/${doc.id}/issue`, { headers, data: {} });
  expect(issueRes.ok()).toBe(true);
  const issued = (await issueRes.json()).doc;
  const viewPath = new URL(issued.viewUrl).pathname;

  // Logged-out buyer opens public invoice link and pays by card
  const buyerCtx = await browser.newContext({ baseURL: test.info().project.use.baseURL!, serviceWorkers: "block" });
  const buyerPage = await buyerCtx.newPage();
  await buyerPage.goto(viewPath);
  const payBtn = buyerPage.getByTestId("invoice-pay-card-btn");
  await expect(payBtn).toBeVisible();
  await payBtn.click();

  await expect(buyerPage.getByTestId("invoice-payment-notice")).toContainText("Card payment received");
  await expect(buyerPage.getByTestId("invoice-pay-card-btn")).toHaveCount(0);
  await expect(buyerPage.getByText("$0.00")).toBeVisible();
  await buyerCtx.close();
});
