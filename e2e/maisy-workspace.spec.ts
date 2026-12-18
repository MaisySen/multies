import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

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
      await expect(
        page.getByRole("button", { name: "Selected records", exact: true }),
      ).toHaveCount(0);
      await expect(lookup).toHaveAttribute("aria-pressed", "true");
    } else {
      await textOnly.click();
      // Controlled transcription adapter. Browsers never need microphone permission in this check.
      let uploads = 0;
      await page.route("**/api/ask/voice*", async route => {
        const upload = route.request().method() === "PUT";
        if (upload) uploads++;
        await route.fulfill({ json: upload ? { text: "Review my Friday notes." } : { provider: "openai" } });
      });
      await page.getByRole("button", { name: "Voice", exact: true }).click();
      await page.getByLabel("Choose audio file").setInputFiles({ name: "clip.webm", mimeType: "audio/webm", buffer: Buffer.from([0, 1, 2]) });
      expect(uploads).toBe(0);
      await page.getByRole("button", { name: "Transcribe with openai" }).click();
      await page.getByLabel("Edit transcript").fill("Review my Saturday notes.");
      await page.getByRole("button", { name: "Add to question" }).click();
      await expect(box).toHaveValue("Review my Saturday notes.");
      expect(uploads).toBe(1);
      await expect(result).toHaveCount(1);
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
      await page
        .getByRole("button", { name: "Selected records", exact: true })
        .click();
      const dialog = page.getByRole("dialog", { name: "Choose records" });
      const search = dialog.getByRole("searchbox", { name: "Find records" });
      for (const title of ["Label boxes", "Pack apples"]) {
        await search.fill(title);
        await search.press("Enter");
        await dialog.getByRole("checkbox", { name: new RegExp(title) }).check();
      }
      await expect(dialog.getByTestId("accept-records")).toContainText(
        "Use 2 records",
      );
      if (process.env.SHOTS_DIR)
        await page.screenshot({
          path: process.env.SHOTS_DIR + "/picker-" + width + ".png",
        });
      await dialog.getByTestId("accept-records").click();
      await expect(page.getByTestId("pick-records")).toContainText(
        "Label boxes",
      );
      await box.fill("Compare these records.");
      await page.getByTestId("ask-submit").click();
      await expect(result).toHaveCount(3);
      await expect(result.last()).toContainText("Records sent to the model");
      await expect(result.last().getByTestId("ask-source")).toHaveCount(2);
      await expect(result.last().getByTestId("ask-proposals")).toHaveCount(0);
      await expect(page.getByTestId("pick-records")).toHaveText(
        "Choose records",
      );
      await page.getByTestId("pick-records").click();
      await expect(dialog.getByTestId("accept-records")).toBeDisabled();
      await dialog.getByRole("button", { name: "Select all 2" }).click();
      await expect(dialog.getByTestId("accept-records")).toContainText("Use 2 records");
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await box.fill("Try again");
      await expect(page.getByTestId("ask-submit")).toBeDisabled();
      await expect(page.getByTestId("chat-memory-consent")).toHaveCount(0);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
    }
    await result.first().getByRole("button", { name: "Save privately" }).click();
    await expect(result.first().getByText("Open library")).toBeVisible();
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

    await page.goto("/app/ai?tab=library");
    await page.getByRole("button", { name: "Favorite", exact: true }).click();
    await expect(page.getByRole("button", { name: "Unfavorite" })).toBeVisible();
    await page.getByRole("button", { name: "Edit & versions" }).click();
    await page.getByLabel("Entry title").fill("Friday packing list");
    await page.getByLabel("Entry text").fill("Check the boxes twice.");
    await page.getByRole("button", { name: "Save version" }).click();
    await expect(page.getByText("Friday packing list")).toBeVisible();
    await page.getByRole("button", { name: "Edit & versions" }).click();
    await page.getByRole("combobox", { name: "Version" }).selectOption("1");
    await page.getByRole("button", { name: "Restore as new version" }).click();
    await expect(page.getByText("Friday packing list")).toHaveCount(0);
    await expect(page.getByText(/2 matching tasks/).first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (process.env.SHOTS_DIR) await page.screenshot({ path: process.env.SHOTS_DIR + "/library-" + width + ".png" });

    // Memory downloads never include library contents.
    await page.goto("/app/ai?tab=memory");
    const scope = page.getByLabel("Memory scope");
    await expect(scope).toHaveValue("personal");
    const note = page.getByTestId("memory-input");
    const save = page.getByTestId("memory-add");
    const list = page.getByTestId("memory-list");
    await scope.selectOption("workspace");
    await note.fill("The team reviews releases on Fridays.");
    await save.click();
    await expect(list).toContainText("The team reviews releases");
    await expect(scope).toHaveValue("personal");
    const text = "Keep my briefings to three lines.";
    await note.fill(text);
    await save.click();
    await expect(list).toContainText(text);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("download-memory").click(),
    ]);
    expect(download.suggestedFilename()).toBe("maisy-personal-memory.json");
    expect(JSON.parse(await readFile(await download.path(), "utf8"))).toEqual({
      version: 1,
      notes: [
        {
          text,
          createdAt: expect.any(String),
          updatedAt: expect.any(String),
          expiresAt: null,
        },
      ],
    });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  });
}
