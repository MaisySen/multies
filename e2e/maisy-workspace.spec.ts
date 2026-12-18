import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";

// Use normal members, a real project and the same streaming endpoint as the app.
for (const width of [1280, 390]) {
  test(`Maisy local lookup, sources and private history at ${width}px`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const headers = { origin: new URL(baseURL!).origin };
    const post = async (path: string, data: unknown) => {
      const res = await page.request.post("/api/" + path, { headers, data });
      expect(res.ok(), path + " returned " + res.status()).toBeTruthy();
      return res.json();
    };
    await post("auth/sign-up/email", {
      email: `maisy-${randomUUID()}@example.com`,
      name: "Taylor",
      password: randomUUID(),
    });
    expect(
      (
        await page.request.patch("/api/account/preferences", {
          data: { timezone: "UTC", locale: "en" },
          headers,
        })
      ).ok(),
    ).toBe(true);
    const projectId = (await post("projects", { name: "Orchard" })).project.id;
    for (const title of ["Pack apples", "Label boxes"])
      await post("tasks", { projectId, title });
    const state = async () => (await page.request.get("/api/ask/state")).json();
    const before = await state();
    expect(before.available).toBe(true);
    await page.goto("/app/ai");
    const lookup = page.getByRole("button", {
      name: "Local lookup",
      exact: true,
    });
    await expect(lookup).toBeVisible({ timeout: 20000 });
    await lookup.click();
    await expect(lookup).toHaveAttribute("aria-pressed", "true");
    const box = page.getByTestId("ask-box");
    await box.fill("How many open tasks are there?");
    await page.getByTestId("ask-submit").click();
    const result = page.getByTestId("ask-answer");
    await expect(result).toContainText("2 matching tasks");
    await expect(result).toContainText("Local lookup");
    for (const title of ["Pack apples", "Label boxes"])
      await expect(result.getByTestId("ask-sources")).toContainText(title);
    await expect(page).toHaveURL(/thread=/);
    await expect(result).toHaveCount(1);
    expect((await state()).usage.used).toBe(before.usage.used);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    if (process.env.SHOTS_DIR)
      await page.screenshot({
        path: process.env.SHOTS_DIR + "/maisy-" + width + ".png",
        fullPage: true,
      });
    await page.reload();
    await expect(result).toContainText("Local lookup");
    const textOnly = page.getByRole("button", {
      name: "Text only",
      exact: true,
    });
    if (before.lookupOnly) {
      await expect(textOnly).toHaveCount(0);
      await expect(lookup).toHaveAttribute("aria-pressed", "true");
    } else {
      await textOnly.click();
      await expect(page.getByTestId("chat-memory-consent")).toHaveCount(0);
      await expect(box).toHaveAttribute("placeholder", /Paste your text/);
      await box.fill(
        "Rewrite this line more concisely.\nPack apples into cartons.",
      );
      await page.getByTestId("ask-submit").click();
      await expect(result).toHaveCount(2);
      await expect(result.last()).toContainText("Text only");
      await expect(result.last().getByTestId("ask-source")).toHaveCount(0);
      await expect(result.last().getByTestId("ask-proposals")).toHaveCount(0);
    }
    const link = result
      .first()
      .getByTestId("ask-source")
      .filter({ hasText: "Label boxes" });
    const href = await link.getAttribute("href");
    expect(href).toMatch(/^\/app\/tasks\?task=.+/);
    await link.click();
    await expect(page).toHaveURL(new URL(href!, baseURL!).href);
    await expect(
      page.getByText("Label boxes", { exact: true }).first(),
    ).toBeVisible();
  });
}
