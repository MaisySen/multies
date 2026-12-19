import { expect, test } from "@playwright/test";

test("new doc title is a placeholder and insert controls work on a 390px phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": "10.140.63.7" });
  await page.goto("/login");
  await page.getByRole("button", { name: "Explore a demo workspace" }).click();
  await expect(page).toHaveURL(/\/app/, { timeout: 20_000 });
  await page.goto("/app/docs");
  await expect(page.getByRole("link", { name: "Doc templates" })).toBeVisible();
  expect((await page.getByRole("link", { name: "Doc templates" }).boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await page.getByRole("button", { name: "New doc", exact: true }).first().click();
  const title = page.getByRole("textbox", { name: "Doc title" });
  await expect(title).toHaveValue("");
  await title.pressSequentially("Release notes");
  await expect(title).toHaveValue("Release notes");
  await page.getByRole("button", { name: "Insert block" }).click();
  await expect(page.getByRole("menuitem", { name: "Image", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Checklist" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Callout" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Comment" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Table", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Doc body" }).locator("table")).toBeVisible();
  await expect(page.getByRole("button", { name: "More doc actions" })).toBeVisible();
});
