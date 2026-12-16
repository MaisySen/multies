import { test, expect } from "@playwright/test";

test("Maisy is enabled by default, persists opt-out on this device, and opens the existing sidecar without asking a question", async ({ browser }, info) => {
  test.setTimeout(45_000);
  const baseURL = info.project.use.baseURL!;
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1280, height: 860 },
    timezoneId: "UTC",
    extraHTTPHeaders: process.env.E2E_BASE_URL ? {} : { "x-forwarded-for": `10.246.${info.workerIndex % 200}.17` },
  });
  try {
    const page = await context.newPage();
    const headers = { origin: new URL(baseURL).origin };
    const email = `maisy-${Date.now()}-${info.workerIndex}@example.com`;
    const signup = await page.request.post("/api/auth/sign-up/email", {
      headers, data: { name: "Sam Founder", email, password: "a-strong-password" },
    });
    expect(signup.status()).toBe(200);
    const preferences = await page.request.patch("/api/account/preferences", {
      headers, data: { timezone: "UTC", locale: "en" },
    });
    expect(preferences.status()).toBe(200);
    if (process.env.E2E_BASE_URL) {
      const config = await page.request.get("/api/config");
      expect(config.status()).toBe(200);
      test.skip((await config.json()).askR110 === false, "Workspace AI is disabled on this server");
    }

    // Opening the panel can read workspace state. It must never start an AI request by itself.
    const submissions: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() === "POST" && /^\/api\/(ask|ai)(\/|$)/.test(path)) submissions.push(path);
    });
    await page.goto("/app/settings");
    await expect(page.getByTestId("topbar-ai-sidecar")).toBeVisible({ timeout: 20_000 });
    const launcher = page.getByTestId("maisy-launcher");
    const dialog = page.getByRole("dialog", { name: "Maisy companion" });
    const toggle = dialog.getByTestId("maisy-enabled");
    async function setEnabled(next: boolean) {
      await page.getByTestId("sidebar-account").filter({ visible: true }).first().click();
      await page.getByTestId("menu-maisy").click();
      await expect(toggle).toHaveAttribute("aria-checked", String(!next));
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-checked", String(next));
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
    }

    const button = launcher.getByRole("button");
    await expect(button).toBeVisible({ timeout: 15_000 });
    await page.reload();
    await expect(button).toBeVisible({ timeout: 20_000 });
    await button.focus();
    await page.keyboard.press("Enter");
    const sidecar = page.getByTestId("ai-sidecar");
    await expect(sidecar.getByTestId("maisy-avatar")).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press("Escape");
    await expect(sidecar).toBeHidden();
    await expect(button).toBeFocused();
    expect(submissions).toEqual([]);

    await setEnabled(false);
    await expect(launcher).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId("topbar-ai-sidecar")).toBeVisible({ timeout: 20_000 });
    await expect(launcher).toHaveCount(0);

    await setEnabled(true);
    await expect(button).toBeVisible({ timeout: 15_000 });
  } finally {
    await context.close();
  }
});
