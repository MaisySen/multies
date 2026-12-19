import { test, expect, type Page } from "@playwright/test";

let seq = 0;
const ip = () => `10.211.${test.info().workerIndex % 200}.${++seq}`;

async function signup(page: Page, _tag: string) {
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": ip() });
  await page.goto("/login");
  await page.getByRole("button", { name: "Explore a demo workspace" }).click();
  await expect(page).toHaveURL(/\/app/, { timeout: 20_000 });
}

test("Phone-First Lead Inbox, Sequences, Content Library, Team Dashboard, and Tracked /t/:token viewer", async ({ page }) => {
  await signup(page, "inbox");

  // 1. Ingest a phone-only lead (null email) via /api/crm/leads/intake
  const intakeRes = await page.request.post("/api/crm/leads/intake", {
    data: {
      source: "manual",
      externalEventId: `e2e-lead-${Date.now()}`,
      name: "Priya PhoneLead",
      phone: "0412 555 019",
      email: null,
    },
  });
  expect(intakeRes.status()).toBe(201);
  const intakeBody = (await intakeRes.json()) as { contactId: string; canonicalContactId: string };
  expect(intakeBody.canonicalContactId).toBeTruthy();

  // 2. Verify Lead Inbox (/app/leads) renders with Duty switch and tabs
  await page.goto("/app/leads");
  await expect(page.getByText(/Uncontacted/i).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/Dedupe Review/i).first()).toBeVisible();

  // 3. Verify Sequences & Actions Command Center (/app/leads/sequences)
  await page.goto("/app/leads/sequences");
  await expect(page.getByText(/Sequences/i).first()).toBeVisible({ timeout: 15_000 });

  // 4. Verify Content Library (/app/contacts/content)
  await page.goto("/app/contacts/content");
  await expect(page.getByText(/Content/i).first()).toBeVisible({ timeout: 15_000 });

  // 5. Verify Revenue Command Center (/app/leads/team)
  await page.goto("/app/leads/team");
  await expect(page.getByText(/Speed-to-Lead|Revenue/i).first()).toBeVisible({ timeout: 15_000 });

  await page.getByRole("tab", { name: "Assignment Rules & Stages" }).click();
  await expect(page.getByText("No assignment rules yet. New leads stay unassigned unless a matching rule assigns them or someone assigns them manually.")).toBeVisible();

  // 6. Create a personalized tracked micro-page and open public /t/:token viewer
  const assetRes = await page.request.post("/api/crm/engage/assets", {
    data: {
      kind: "page",
      title: "Proposal for @clientName",
      description: "Custom proposal details",
      pageBlocks: [
        { type: "heading", text: "Hello @clientName" },
        { type: "paragraph", text: "Ready when you are." },
      ],
    },
  });
  expect(assetRes.status()).toBe(201);
  const { id: assetId } = (await assetRes.json()) as { id: string };

  const linkRes = await page.request.post("/api/crm/engage/tracked-links", {
    data: { assetId, contactId: intakeBody.canonicalContactId },
  });
  expect(linkRes.status()).toBe(201);
  const { token } = (await linkRes.json()) as { token: string };

  await page.goto(`/t/${token}`);
  await expect(page.getByText("Proposal for Priya PhoneLead")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Hello Priya PhoneLead")).toBeVisible();
});
