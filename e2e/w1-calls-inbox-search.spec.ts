import { test, expect } from "@playwright/test";

let n = 0;
const ip = () => `10.197.1.${++n}`;

test.describe("Wave 1: Frecency, One Inbox Holds, Search Operators & Copy Availability", () => {
  test("calendar Copy availability + unified search operators + One Inbox render cleanly", async ({ browser }) => {
    const base = test.info().project.use.baseURL!;
    const ctx = await browser.newContext({
      baseURL: base,
      permissions: ["clipboard-read", "clipboard-write"],
      extraHTTPHeaders: { "x-forwarded-for": ip() },
    });
    const page = await ctx.newPage();
    const headers = { origin: new URL(base).origin };
    const email = `w1-${Date.now()}-${n}@example.com`;
    expect((await page.request.post("/api/auth/sign-up/email", { data: { name: "Wave One", email, password: "a-strong-password" }, headers })).status()).toBe(200);
    expect((await page.request.patch("/api/account/preferences", { data: { timezone: "UTC", locale: "en" }, headers })).status()).toBe(200);
    await page.setViewportSize({ width: 1280, height: 860 });

    const projs = (await (await page.request.get("/api/projects")).json()).projects as { id: string }[];
    await page.request.post("/api/tasks", { data: { projectId: projs[0].id, title: "Alpha launch checklist" }, headers });
    await page.request.post("/api/tasks", { data: { projectId: projs[0].id, title: "Alpha launch draft" }, headers });

    await page.goto("/app/tasks?view=calendar");
    await page.getByTestId("copy-availability-btn").waitFor({ state: "visible", timeout: 15_000 });
    await page.getByTestId("copy-availability-btn").click();
    await expect(page.getByText(/Availability copied|Copied|No open slots/i).first()).toBeVisible({ timeout: 5_000 });

    await page.keyboard.press("Control+k");
    const dlg = page.getByRole("dialog");
    await dlg.waitFor({ state: "visible", timeout: 5_000 });
    const input = dlg.getByRole("combobox").first();
    await input.fill("type:task alpha -draft");
    await expect(dlg.getByText("Alpha launch checklist").first()).toBeVisible({ timeout: 10_000 });
    await expect(dlg.getByText("Alpha launch draft")).toHaveCount(0);

    await page.goto("/app/one-inbox");
    await expect(page.getByRole("heading").first()).toBeVisible({ timeout: 10_000 });

    await ctx.close();
  });
});
