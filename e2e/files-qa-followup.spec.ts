import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

test.skip(!!process.env.E2E_BASE_URL, "Files and Chat checks use an isolated local database");

async function signup(page: Page, baseURL: string, host: number) {
  const headers = { origin: new URL(baseURL).origin, "x-forwarded-for": `10.229.0.${host}` };
  const r = await page.request.post("/api/auth/sign-up/email", {
    headers, data: { name: "Files and Chat QA", email: `files-chat-${randomUUID()}@example.com`, password: "a-strong-password" },
  });
  expect(r.ok(), await r.text()).toBe(true);
  await page.request.patch("/api/account/preferences", { headers, data: { locale: "en", timezone: "UTC" } });
  return headers;
}

test("Files recovers a lost upload acknowledgement; rows, links, move destination and trash are usable", async ({ page, baseURL, context }) => {
  await signup(page, baseURL!, 1);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/app/files?view=team");
  await expect(page.getByTestId("drive-nav-team")).toBeVisible();
  let sends = 0;
  await page.route("**/api/drive/upload?**", async (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    sends++;
    const saved = await route.fetch();
    expect(saved.ok(), await saved.text()).toBe(true);
    await route.abort("failed");
  });
  await page.getByTestId("drive-file-input").setInputFiles({ name: "receipt-test.txt", mimeType: "text/plain", buffer: Buffer.from("a real local receipt") });
  const row = page.getByTestId("drive-row").filter({ hasText: "receipt-test.txt" });
  await expect(row).toHaveCount(1);
  await expect(page.getByTestId("drive-uploads")).toContainText("Uploads done");
  expect(sends).toBe(1);
  const checkbox = row.getByRole("checkbox");
  await expect(checkbox.locator("..")).toHaveCSS("opacity", "1");
  await expect(row.getByRole("button", { name: "Star receipt-test.txt" })).toHaveCSS("opacity", "1");
  const more = row.getByRole("button", { name: "More for receipt-test.txt" });
  await more.click();
  await page.getByRole("menuitem", { name: "Copy workspace link" }).click();
  const url = await page.evaluate(() => navigator.clipboard.readText());
  expect(new URL(url).pathname).toBe("/app/files");
  expect(new URL(url).searchParams.get("open")).toBeTruthy();
  await page.goto(url);
  await expect(page.getByTestId("drive-preview-text")).toHaveText("a real local receipt");
  await page.getByRole("button", { name: "Close preview" }).click();
  await more.click();
  await page.getByRole("menuitem", { name: "Move to", exact: true }).click();
  const move = page.getByRole("dialog", { name: "Move receipt-test.txt" });
  await expect(move.getByRole("navigation", { name: "Destination" })).toContainText("Team files");
  await move.getByRole("button", { name: "Cancel" }).click();
  await more.click();
  await page.getByRole("menuitem", { name: "Move to trash" }).click();
  const trash = page.getByRole("dialog", { name: "Move receipt-test.txt to the trash?" });
  await expect(trash).toContainText("You can restore it from Trash for 30 days.");
  await trash.getByRole("button", { name: "Move to trash" }).click();
  await expect(row).toHaveCount(0);
  await page.getByTestId("drive-nav-brand").click();
  await expect(page.getByText(/After uploading, open a file and use Details to add tags/)).toBeVisible();
});

test("an actual failed Files upload is dismissible; a solo share has an invitation route", async ({ page, baseURL }) => {
  await signup(page, baseURL!, 2);
  await page.goto("/app/files?view=mine");
  await expect(page.getByTestId("drive-nav-mine")).toHaveAttribute("aria-current", "page");
  await page.route("**/api/drive/upload?**", (route) => route.fulfill({ status: 413, json: { error: { message: "Too large for QA" } } }));
  const input = page.getByTestId("drive-file-input");
  await input.setInputFiles({ name: "failed.txt", mimeType: "text/plain", buffer: Buffer.from("reject this attempt") });
  const tray = page.getByTestId("drive-uploads");
  await expect(tray).toContainText("Uploads need attention");
  await expect(tray).not.toContainText("Uploads done");
  await tray.getByRole("button", { name: "Dismiss upload for failed.txt" }).click();
  await expect(tray).toHaveCount(0);
  await page.unroute("**/api/drive/upload?**");
  await input.setInputFiles({ name: "private.txt", mimeType: "text/plain", buffer: Buffer.from("safely simulated") });
  await page.getByRole("button", { name: "More for private.txt" }).click();
  await page.getByRole("menuitem", { name: "Share", exact: true }).click();
  const share = page.getByRole("dialog", { name: "Share private.txt" });
  await expect(share.getByRole("link", { name: "Open Team settings" })).toHaveAttribute("href", "/app/settings/team");
  await expect(share.getByRole("button", { name: "Save" })).toBeDisabled();
});

test("cold Files route displays a skeleton while its code downloads", async ({ page, baseURL }) => {
  await signup(page, baseURL!, 4);
  let release!: () => void;
  const delay = new Promise<void>((resolve) => { release = resolve; });
  await page.route(/\/assets\/files-[^/]+\.js(?:\?.*)?$/, async (route) => { await delay; await route.continue(); });
  try {
    await page.goto("/app/files?view=team", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("files-loading")).toBeVisible();
  } finally { release(); }
  await expect(page.getByTestId("drive-nav-team")).toBeVisible();
});
