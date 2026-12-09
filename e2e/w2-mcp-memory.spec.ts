import { test, expect } from "@playwright/test";

let n = 0;
const ip = () => `10.197.2.${++n}`;

test.describe("Wave 2: Compact MCP Docs & Composed Memory Tiers", () => {
  test("MCP docs shows /api/v1/mcp/compact and AI Memory tab refreshes composed tiers", async ({ browser }) => {
    const base = test.info().project.use.baseURL!;
    const ctx = await browser.newContext({ baseURL: base, extraHTTPHeaders: { "x-forwarded-for": ip() } });
    const page = await ctx.newPage();
    const headers = { origin: new URL(base).origin };
    const email = `w2-${Date.now()}-${n}@example.com`;
    expect((await page.request.post("/api/auth/sign-up/email", { data: { name: "Wave Two", email, password: "a-strong-password" }, headers })).status()).toBe(200);
    expect((await page.request.patch("/api/account/preferences", { data: { timezone: "UTC", locale: "en" }, headers })).status()).toBe(200);
    await page.setViewportSize({ width: 1280, height: 860 });

    await page.goto("/developers/mcp");
    await expect(page.getByTestId("mcp-compact-url")).toContainText("/api/v1/mcp/compact");
    await expect(page.getByRole("heading", { name: "Compact mode" })).toBeVisible();

    await page.goto("/app/ai");
    await page.getByRole("tab", { name: /Memory/i }).or(page.getByRole("button", { name: /Memory/i })).first().click();
    await page.getByTestId("memory-input").fill("Deploy window starts at 09:00 AEST.");
    await page.getByTestId("memory-add").click();
    await page.getByTestId("memory-rollup-refresh").click();
    await expect(page.getByTestId("memory-rollups-card")).toContainText("Deploy window starts at 09:00 AEST.", { timeout: 10_000 });

    await ctx.close();
  });
});
