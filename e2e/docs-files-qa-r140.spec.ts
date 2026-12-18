import { expect, test, type Page } from "@playwright/test";

async function demo(page: Page) {
  await page.goto("/login");
  const headers = { origin: new URL(page.url()).origin };
  expect((await page.request.post("/api/account/demo", { headers })).ok()).toBe(true);
  return headers;
}

test("Docs: slash table exits a numbered list, current editor copies to a reusable template, and folder entry is visible", async ({ page }) => {
  test.setTimeout(100_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const headers = await demo(page);
  const item = (text?: string) => ({ type: "listItem", content: [{ type: "paragraph", ...(text ? { content: [{ type: "text", text }] } : {}) }] });
  const title = "Launch plan " + "long ".repeat(28).trim();
  const response = await page.request.post("/api/docs", { headers, data: { title, content: { type: "doc", content: [
    { type: "orderedList", attrs: { start: 4 }, content: [item("Plan first"), item(), item("Keep this step")] },
  ] } } });
  expect(response.ok()).toBe(true);
  const { doc } = await response.json();
  await page.goto(`/app/docs/${doc.id}`);
  const editor = page.getByRole("textbox", { name: "Doc body" });
  await expect(editor.locator("ol > li")).toHaveCount(3);
  await editor.locator("ol > li > p").nth(1).click();
  await page.keyboard.type("/table");
  await expect(page.getByTestId("slash-table")).toBeVisible();
  await page.keyboard.press("Enter");
  // Resizable Tiptap tables have a wrapper; neither the wrapper nor the table is in an <li>.
  await expect(editor.locator("table")).toBeVisible();
  await expect(editor.locator("li table")).toHaveCount(0);
  await expect(editor.locator("ol").first()).toHaveAttribute("start", "4");
  await expect(editor.locator("ol").last()).toHaveAttribute("start", "5");
  await expect(editor.locator("ol").last()).toContainText("Keep this step");
  await page.keyboard.type("Live snapshot");
  await page.getByRole("button", { name: "Save as template" }).click();
  await expect(page.getByText("Saved as a doc template")).toBeVisible();
  await page.getByRole("button", { name: "Doc templates" }).click();
  const card = page.getByTestId("template-card").filter({ has: page.getByRole("heading", { name: title.slice(0, 120).trim(), exact: true }) });
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "Use template" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Create", exact: true }).click();
  await expect(editor.locator("table")).toContainText("Live snapshot");
  await page.goto("/app/docs");
  await page.getByRole("button", { name: "New folder" }).click();
  await page.getByRole("textbox", { name: "Folder name" }).fill("Planning folder");
  await page.getByRole("dialog").getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Doc title" })).toHaveValue("Planning folder");
});

test("Link Library keeps the original bookmark after a doc is deleted and offers a fallback on 522", async ({ page }) => {
  test.setTimeout(90_000);
  const headers = await demo(page);
  const url = "https://news.example.org/deleted-clip";
  const clip = await page.request.post("/api/docs-plus/clip", { headers, data: { url } });
  expect(clip.ok()).toBe(true);
  const { doc } = await clip.json();
  await page.goto("/app/docs/links");
  const card = page.getByTestId("link-card").filter({ has: page.locator(`[href="${url}"]`) });
  await expect(card.getByRole("link", { name: "Open doc" })).toBeVisible();
  expect((await page.request.delete(`/api/docs/${doc.id}`, { headers })).ok()).toBe(true);
  await page.reload();
  await expect(card.getByTestId("clip-doc-unavailable")).toBeVisible();
  await expect(card.getByRole("link", { name: "Open doc" })).toHaveCount(0);
  await expect(card.locator(`[href="${url}"]`)).toBeVisible();
  await page.goto(`/app/docs/${doc.id}`);
  await expect(page.getByText("Doc not found")).toBeVisible();

  await page.route("**/api/docs-plus/clip", (route) => route.fulfill({
    status: 422, json: { error: { code: "http_error", message: "That page answered with an error (522)." } },
  }));
  await page.goto("/app/docs/links");
  await page.getByTestId("save-page").click();
  const sameSite = "https://multies.si/fixture-522";
  await page.getByTestId("save-link-url").fill(sameSite);
  await page.getByTestId("save-link-tags").fill("review");
  await page.getByTestId("save-link-submit").click();
  await expect(page.getByRole("alert").filter({ hasText: "522" })).toBeVisible();
  await page.getByTestId("save-link-fallback").click();
  const bookmark = page.getByTestId("link-card").filter({ has: page.locator(`[href="${sameSite}"]`) });
  await expect(bookmark).toContainText("#review");
  await expect(bookmark.getByRole("link", { name: "Open doc" })).toHaveCount(0);
});

test("Files Share distinguishes a failed team lookup from a workspace with no teammates", async ({ page }) => {
  test.setTimeout(90_000);
  const headers = await demo(page);
  const folder = await page.request.post("/api/drive/folders", { headers, data: { space: "private", name: "Private QA folder" } });
  expect(folder.ok()).toBe(true);
  const { item } = await folder.json();
  let teamFailed = true;
  await page.route("**/api/team", async (route) => {
    if (teamFailed) {
      await route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "Team lookup unavailable" } } });
    } else {
      const { user } = await (await page.request.get("/api/account/me")).json();
      await route.fulfill({ status: 200, json: { members: [{ userId: user.id, name: user.name, email: user.email, kind: "human", role: "owner" }] } });
    }
  });
  await page.goto("/app/files?view=mine");
  const row = page.getByTestId("drive-row").filter({ hasText: "Private QA folder" });
  await row.getByRole("button", { name: "More for Private QA folder" }).click();
  await page.getByRole("menuitem", { name: "Share" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("load-error-inline")).toBeVisible({ timeout: 20_000 });
  await expect(dialog.getByText("Invite teammates first", { exact: false })).toHaveCount(0);
  await expect(dialog.getByTestId("drive-share-save")).toBeDisabled();
  teamFailed = false;
  await dialog.getByTestId("load-error-retry").click();
  await expect(dialog.getByText("Invite teammates first", { exact: false })).toBeVisible();
  await expect(dialog.getByTestId("drive-share-save")).toBeDisabled();
  expect(item.space).toBe("private");
});
