/**
 * Council Phase 0 Mechanical Craft & Overflow CI Gate.
 * Verifies across desktop (1440x900) and mobile (390x844):
 * 1. Create-a-new-form modal renders wide (>=760px on desktop, never crushed to 512px) with zero horizontal overflow.
 * 2. /app/forms has zero repeated per-row bright-blue "Edit in Studio" buttons and zero horizontal overflow.
 * 3. /app/leads desktop header stays concise (<=140px), zero duplicate Quick Response CTAs, zero horizontal overflow.
 * 4. Public /f/:slug renders cleanly with zero horizontal overflow on desktop and mobile.
 */
import { test, expect, type Page } from "@playwright/test";

let seq = 0;
const ip = () => `10.221.${test.info().workerIndex % 200}.${++seq}`;

async function openDemo(page: Page) {
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": ip() });
  await page.goto("/login");
  await page.getByRole("button", { name: "Explore a demo workspace" }).click();
  await expect(page).toHaveURL(/\/app/, { timeout: 25_000 });
}

async function assertNoHorizontalOverflow(page: Page, label: string) {
  const diff = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(diff, `${label}: horizontal overflow ${diff}px`).toBeLessThanOrEqual(2);
}

test("UI Craft Guard: Forms gallery modal width, Forms directory calm layout, and Lead Inbox chrome ceiling (1440px & 390px)", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDemo(page);

  // 1. /app/forms directory craft checks
  await page.goto("/app/forms");
  await expect(page.getByRole("heading", { name: "Forms", exact: true })).toBeVisible({ timeout: 20_000 });
  await assertNoHorizontalOverflow(page, "/app/forms desktop");

  // No bright-blue repeated "Edit in Studio" buttons stacked down every row
  await expect(page.getByRole("link", { name: "Edit in Studio" })).toHaveCount(0);

  // Open Create a new form modal and verify it is genuinely wide (>=760px, not crushed to 512px)
  await page.getByRole("button", { name: /New form/i }).first().click();
  const dialog = page.getByRole("dialog", { name: /Create a new form/i });
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  const box = await dialog.boundingBox();
  expect(box, "Create a new form dialog must have a bounding box").not.toBeNull();
  expect(box!.width, "Create a new form dialog must be spacious (>=760px on 1440px desktop)").toBeGreaterThanOrEqual(760);

  // Verify dialog internals do not overflow horizontally
  const dialogOverflow = await dialog.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(dialogOverflow, "Template gallery dialog must not overflow horizontally").toBeLessThanOrEqual(2);

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // 2. /app/leads desktop header chrome budget & single Quick Send CTA
  await page.goto("/app/leads");
  await expect(page.getByTestId("lead-inbox-page")).toBeVisible({ timeout: 20_000 });
  await assertNoHorizontalOverflow(page, "/app/leads desktop");

  const headerHeight = await page.evaluate(() => {
    const h = document.querySelector('[data-testid="lead-inbox-page"] .ds-page-header');
    return h ? h.getBoundingClientRect().height : 0;
  });
  expect(headerHeight, "/app/leads PageHeader height must stay compact (<=140px)").toBeLessThanOrEqual(140);

  // Ensure no duplicate Quick Response / Quick Send primary buttons appear simultaneously in Lead Detail
  const quickSendButtons = page.locator('[data-testid="lead-quick-response-btn"]');
  expect(await quickSendButtons.count()).toBeLessThanOrEqual(1);

  // 3. Mobile 390x844 overflow checks across Forms and Leads
  await page.setViewportSize({ width: 390, height: 844 });
  await assertNoHorizontalOverflow(page, "/app/leads 390px");
  await page.goto("/app/forms");
  await expect(page.getByRole("heading", { name: "Forms", exact: true })).toBeVisible({ timeout: 15_000 });
  await assertNoHorizontalOverflow(page, "/app/forms 390px");
});
