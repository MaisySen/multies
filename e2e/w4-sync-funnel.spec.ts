import { test, expect } from "@playwright/test";

test.describe("Wave 4: Funnel Calculator, UTM Attribution & In-App Browser Notice", () => {
  test("pricing and switch render interactive cost savings calculator, preserve first-touch UTM, and show in-app notice", async ({ page }) => {
    // 1. Land on pricing with first-touch UTM query params
    await page.goto("/pricing?utm_source=newsletter&utm_campaign=spring-wave");
    const calc = page.getByTestId("cost-savings-calculator");
    await expect(calc).toBeVisible();

    const annualBefore = await page.getByTestId("savings-annual-total").textContent();
    await page.getByTestId("savings-seats-input").fill("25");
    const annualAfter = await page.getByTestId("savings-annual-total").textContent();
    expect(annualAfter).not.toBe(annualBefore);

    // 2. Navigate to /switch with different UTM; verify first-touch remains stored & calculator present
    await page.waitForFunction(() => !!localStorage.getItem("multies_first_touch_v1"));
    await page.goto("/switch?utm_source=second-touch");
    await expect(page.getByTestId("cost-savings-calculator")).toBeVisible();

    // Trigger trackFunnel storage initialization cleanly on /login?inapp_preview=1
    await page.goto("/login?inapp_preview=1");
    await expect(page.getByTestId("in-app-browser-banner")).toBeVisible();

    // Check first-touch UTM on /signup
    await page.goto("/signup");
    const stored = await page.evaluate(() => localStorage.getItem("multies_first_touch_v1"));
    expect(stored).toContain("newsletter");
    expect(stored).not.toContain("second-touch");

    // Confirm Mnet device bridge route is active (400 invalid_request rather than 404 Not found)
    const mnetStatus = await page.evaluate(async () => (await fetch("/api/mnet/authorize")).status);
    expect(mnetStatus).toBe(400);
  });
});
