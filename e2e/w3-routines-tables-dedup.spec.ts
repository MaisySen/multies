import { test, expect } from "@playwright/test";

let n = 0;
const ip = () => `10.197.3.${++n}`;

test.describe("Wave 3: Routine Dry Run & Zero-AI Task Dedup", () => {
  test("task modal warns on near-duplicate task and AI schedule tab executes dry run", async ({ browser }) => {
    const base = test.info().project.use.baseURL!;
    const ctx = await browser.newContext({ baseURL: base, extraHTTPHeaders: { "x-forwarded-for": ip() } });
    const page = await ctx.newPage();
    const headers = { origin: new URL(base).origin };
    const email = `w3-${Date.now()}-${n}@example.com`;
    expect((await page.request.post("/api/auth/sign-up/email", { data: { name: "Wave Three", email, password: "a-strong-password" }, headers })).status()).toBe(200);
    expect((await page.request.patch("/api/account/preferences", { data: { timezone: "UTC", locale: "en" }, headers })).status()).toBe(200);
    await page.setViewportSize({ width: 1280, height: 860 });

    const projs = (await (await page.request.get("/api/projects")).json()).projects as { id: string }[];
    await page.request.post("/api/tasks", { data: { projectId: projs[0].id, title: "Renew SSL certificates for gateway" }, headers });

    await page.goto(`/app/tasks?project=${projs[0].id}&view=list`);
    await page.getByRole("button", { name: /New task/i }).first().click();
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel(/Title/i).fill("Renew SSL certificate for gateway");
    await expect(dlg.getByTestId("task-dedup-hint")).toContainText("Renew SSL certificates for gateway", { timeout: 5_000 });
    await page.keyboard.press("Escape");

    // Create a routine and test Dry run in /app/ai
    const ins = await (await page.request.post("/api/team-ai/instructions", {
      data: { name: "Release check", body: "List open items.", shared: true },
      headers,
    })).json();
    await page.request.post("/api/team-ai/routines", {
      data: { name: "Morning Check", instructionId: ins.id, trigger: "daily", hour: 9, output: "draft" },
      headers,
    });

    await page.goto("/app/ai");
    await page.getByRole("tab", { name: /Schedules|Routines/i }).or(page.getByRole("button", { name: /Schedules|Routines/i })).first().click();
    await page.getByTestId("routine-dry-run-btn").first().click();
    await expect(page.getByTestId("routine-dry-run-result")).toContainText("Dry run: Ready", { timeout: 10_000 });

    await ctx.close();
  });
});
