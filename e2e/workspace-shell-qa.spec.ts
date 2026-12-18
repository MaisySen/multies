import { expect, test } from "@playwright/test";

test("Free workspace settings, real plan comparison, and shell entry points", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const headers = { origin: new URL(baseURL!).origin, "x-forwarded-for": "10.189.76.12" };
  const tag = Date.now().toString(36);
  expect((await page.request.post("/api/auth/sign-up/email", {
    headers, data: { name: "Sally Shell", email: `shell-${tag}@example.com`, password: "a-strong-password" },
  })).status()).toBe(200);

  expect((await page.request.post("/api/account/onboarding", {
    headers, data: { name: "Sally Shell", timezone: "UTC", locale: "en", company: "Shell QA", workspaceTimezone: "UTC" },
  })).status()).toBeLessThan(300);

  const dash = await (await page.request.get("/api/dashboard")).json();
  const team = await (await page.request.get("/api/team")).json();
  const admin = await (await page.request.get("/api/org/admin/overview")).json();
  expect(team.seats.limit).toBe(3);
  expect(admin.seats).toEqual({ used: team.seats.members + team.seats.pendingInvites, limit: team.seats.limit });
  expect(dash.series).toHaveLength(1);

  await page.goto("/app/settings/team");
  await expect(page).toHaveTitle("Team · Settings · Multies");
  const rail = page.getByTestId("settings-rail");
  await expect(rail.getByRole("link", { name: "Mail preferences" })).toBeVisible();
  const setup = rail.getByRole("link");
  const labels = await setup.allTextContents();
  expect(labels.filter((s) => ["Domains", "Mailboxes", "Deliverability", "Mail preferences"].includes(s)))
    .toEqual(["Domains", "Mailboxes", "Deliverability", "Mail preferences"]);

  await page.goto("/app/settings/admin");
  await expect(page.getByText("Multies-managed MFA")).toBeVisible();
  await expect(page.getByText(/per-seat licence tiers are not available/i)).toBeVisible();

  await page.goto("/app/settings/billing");
  await page.getByRole("button", { name: "Compare limits" }).click();
  const comparison = page.getByRole("dialog", { name: "Compare limits" }).getByRole("table");
  await expect(comparison.getByRole("columnheader", { name: "Free (you)" })).toBeVisible();
  await expect(comparison.getByRole("row").filter({ hasText: /SSO/ }).first()).toContainText("Not included");
  await page.keyboard.press("Escape");

  await page.getByTestId("sidebar-account").click();
  await page.getByRole("menuitem", { name: /What's new/ }).click();
  await expect(page.getByRole("dialog", { name: "What's new" }).getByRole("list", { name: "Recent updates" })).toBeVisible();
  await expect(page).toHaveURL(/\/app\/settings\/billing$/);
  await page.keyboard.press("Escape");

  await page.goto("/app/docs");
  await expect(page.getByTestId("context-sidebar").getByRole("link", { name: "Sites" })).toBeVisible();
  await expect(page.getByTestId("context-sidebar").getByRole("link", { name: "My learning" })).toBeVisible();
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Command menu" });
  const search = palette.getByRole("combobox");
  await search.fill("help");
  await expect(palette.getByRole("option", { name: "Help and support" })).toBeVisible();
  await expect(palette.getByRole("option", { name: /help cent/i }).first()).toBeVisible();
  await expect(palette.getByText(/No workspace records found/)).toHaveCount(0);
  await search.fill("blog");
  await palette.getByRole("option", { name: "Blog", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Set up a site to start your blog" })).toBeVisible();
});
