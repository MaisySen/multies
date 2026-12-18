import { expect, test, type Page } from "@playwright/test";

async function demo(page: Page) {
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": `10.140.11.${test.info().workerIndex + 1}` });
  await page.goto("/login");
  await page.getByRole("button", { name: "Explore a demo workspace" }).click();
  await expect(page).toHaveURL(/\/app/, { timeout: 20_000 });
}

test("search attributes inbox and sent results, and Shared is reachable on a phone", async ({ page }) => {
  await demo(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/mail/messages?**", async (route) => {
    const q = new URL(route.request().url()).searchParams;
    if (q.get("q") !== "qa-fixture") return route.continue();
    const mailboxId = q.get("mailboxId");
    const item = { mailboxId, threadId: "fixture", date: "2026-12-18T00:00:00Z", isRead: true, isStarred: false, hasAttachments: false, snippet: "Local QA fixture" };
    const messages = [
      { ...item, id: "fixture-in", folder: "inbox", from: { address: "alice@example.com" }, to: [], subject: "From Alice" },
      { ...item, id: "fixture-out", folder: "sent", from: { address: "owner@example.com" }, to: [{ address: "bob@example.com" }], subject: "To Bob" },
    ];
    const folder = q.get("folder");
    await route.fulfill({ json: { nextCursor: null, messages: folder ? messages.filter((message) => message.folder === folder) : messages } });
  });
  await page.goto("/app/mail?folder=sent");
  const search = page.getByRole("searchbox", { name: "Search mail" }).or(page.getByRole("textbox", { name: "Search mail" }));
  await search.fill("qa-fixture");
  await search.press("Enter");
  const row = (text: string) => page.getByTestId("mail-row").filter({ hasText: text });
  await expect(row("To Bob")).toBeVisible();
  await expect(row("From Alice")).toHaveCount(0);
  await page.getByRole("button", { name: "Search all folders" }).click();
  await expect(row("From Alice").getByTestId("mail-result-folder")).toHaveText("Inbox");
  await expect(row("From Alice")).toContainText("alice@example.com");
  await expect(row("To Bob").getByTestId("mail-result-folder")).toHaveText("Sent");
  await expect(row("To Bob")).toContainText("To: bob@example.com");
  await page.getByRole("navigation", { name: "Mail view" }).getByRole("link", { name: "Shared" }).click();
  await expect(page.getByRole("heading", { name: "Shared mail" })).toBeVisible();
  await page.getByRole("navigation", { name: "Mail view" }).getByRole("link", { name: "Personal" }).click();
  await expect(page).toHaveURL(/\/app\/mail$/);
});

test("Mailboxes tells users about alias eligibility before showing a quota", async ({ page }) => {
  await demo(page);
  await page.route("**/api/domains", (route) => route.fulfill({ json: { domains: [] } }));
  await page.goto("/app/settings/mailboxes?tab=aliases");
  await expect(page.getByRole("tab", { name: "aliases Needs a domain" })).toBeVisible();
  await expect(page.getByText("Forwarding aliases require your own domain. A free Multies address can't have aliases.")).toBeVisible();
  await expect(page.getByRole("button", { name: "New alias" })).toHaveCount(0);
});
