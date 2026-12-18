import { expect, test } from "@playwright/test";
import { DEFAULT_SETTINGS_V2, DEFAULT_THEME_V2, type FormDefinitionV2 } from "../src/shared/form-engine-v2";

test("Forms Studio validates new rules and exposes single-page progress without showing the spam trap", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/login");
  const headers = { origin: new URL(page.url()).origin };
  expect((await page.request.post("/api/account/demo", { headers })).ok()).toBe(true);
  const definition: FormDefinitionV2 = {
    schemaVersion: 2, title: "Forms QA example", blocks: [
      { id: "person", ref: "person", type: "text", label: "Your name", required: true },
      { id: "topic", ref: "topic", type: "text", label: "Your topic", required: true },
    ], logic: [], outcomes: [], variables: {}, actions: [],
    theme: DEFAULT_THEME_V2, settings: { ...DEFAULT_SETTINGS_V2, layout: "page", showProgressBar: true },
  };
  const created = await page.request.post("/api/forms/v2", {
    headers, data: { name: definition.title, definition, publish: true },
  });
  expect(created.ok()).toBe(true);
  const { form } = await created.json();
  await page.goto(`/f/${form.slug}`);
  const progress = page.getByRole("progressbar", { name: "Form progress" });
  await expect(progress).toBeVisible();
  await expect(progress).toHaveAttribute("aria-valuetext", "0 of 2 questions answered");
  await expect(page.locator('input[name="website"]')).toBeHidden();
  await expect(page.getByRole("textbox", { name: "Website", exact: true })).toHaveCount(0);
  await page.getByRole("textbox", { name: /Your name/ }).fill("Ada");
  await expect(progress).toHaveAttribute("aria-valuenow", "50");
  await page.getByRole("textbox", { name: /Your topic/ }).fill("Synthetic QA");
  await expect(progress).toHaveAttribute("aria-valuenow", "100");

  await page.goto("/app/forms");
  await page.getByTestId(`form-menu-${form.id}`).click();
  await expect(page.getByRole("menuitem", { name: "Legacy settings" })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Response delivery" }).click();
  await expect(page.getByRole("dialog", { name: "Response delivery" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: /field 1 label/i })).toHaveCount(0);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByTestId(`form-menu-${form.id}`).click();
  await page.getByRole("menuitem", { name: "Tracking and saved parts" }).click();
  const tracking = page.getByRole("dialog", { name: /tracking and saved parts/ });
  await expect(tracking.getByRole("link", { name: "Forms Studio" })).toHaveAttribute("href", `/app/forms/${form.id}/edit?tab=theme`);
  await expect(tracking.getByRole("tab", { name: /look|access/i })).toHaveCount(0);
  await tracking.getByRole("button", { name: "Done", exact: true }).click();

  await page.goto(`/app/forms/${form.id}/edit`);
  await page.getByTestId("studio-tab-logic").click();
  await page.getByTestId("add-logic-rule-btn").click();
  const saveRule = page.getByRole("button", { name: "Save rule", exact: true });
  await expect(saveRule).toBeDisabled();
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(page.getByText("No logic rules yet.", { exact: false })).toBeVisible();
  await page.getByTestId("add-logic-rule-btn").click();
  await page.getByRole("textbox", { name: "Condition value" }).fill("Ada");
  await expect(saveRule).toBeDisabled(); // A condition alone should not save.
  await page.getByRole("combobox", { name: "Target block" }).selectOption("topic");
  await expect(saveRule).toBeEnabled();
  await saveRule.click();
  await expect(saveRule).toHaveCount(0);
  await expect(page.getByText("Rule 1", { exact: true })).toBeVisible();
});

test("choice counts and question types are unmistakable in the public form and Studio", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/login");
  const headers = { origin: new URL(page.url()).origin };
  expect((await page.request.post("/api/account/demo", { headers })).ok()).toBe(true);
  const options = [{ id: "alpha", label: "Alpha" }, { id: "beta", label: "Beta" }];
  const definition: FormDefinitionV2 = {
    schemaVersion: 2, title: "Forms choices QA", blocks: [
      { id: "intro", ref: "intro", type: "welcome_screen", label: "Welcome" },
      { id: "name", ref: "name", type: "text", label: "Your name" },
      { id: "several", ref: "several", type: "multiselect", label: "Islands visited", required: true, options },
      { id: "one", ref: "one", type: "select", label: "Favorite island", required: true, options },
    ], logic: [], outcomes: [], variables: {}, actions: [],
    theme: DEFAULT_THEME_V2, settings: { ...DEFAULT_SETTINGS_V2, layout: "page" },
  };
  const created = await page.request.post("/api/forms/v2", {
    headers, data: { name: definition.title, definition, publish: true },
  });
  expect(created.ok()).toBe(true);
  const { form } = await created.json();
  await page.goto(`/f/${form.slug}`);
  await page.getByRole("button", { name: "Start", exact: true }).click();
  const multi = page.getByRole("group", { name: "Islands visited" });
  await expect(multi).toHaveAccessibleDescription("Select all that apply.");
  await multi.getByRole("checkbox", { name: "Alpha", exact: true }).click();
  await multi.getByRole("checkbox", { name: "Beta", exact: true }).focus();
  await page.keyboard.press("Space");
  await expect(multi.getByRole("checkbox", { checked: true })).toHaveCount(2);

  const single = page.getByRole("radiogroup", { name: "Favorite island" });
  await single.getByRole("radio", { name: /Alpha/ }).click();
  await single.getByRole("radio", { name: /Beta/ }).click();
  await expect(single.getByRole("radio", { name: /Alpha/ })).not.toBeChecked();
  await expect(single.getByRole("radio", { name: /Beta/ })).toBeChecked();
  await page.route(`**/api/public/forms/${form.slug}`, async (route) => {
    await route.continue({ headers: { ...route.request().headers(), "cf-ipcountry": "AU" } });
  });
  const submitted = page.waitForResponse((res) => new URL(res.url()).pathname === `/api/public/forms/${form.slug}` && res.request().method() === "POST");
  await page.getByTestId("v2-submit-btn").click();
  const result = await submitted;
  expect(result.ok()).toBe(true);
  expect(result.request().postDataJSON().answers).toMatchObject({ several: ["alpha", "beta"], one: "beta" });
  const { submissionId } = await result.json();
  expect(submissionId).toBeTruthy();
  const response = await page.request.get(`/api/forms/${form.id}/v2/responses/${submissionId}`);
  expect(response.ok()).toBe(true);
  expect((await response.json()).response.analyticsMeta).toMatchObject({ browser: "Chrome", country: "AU" });

  await page.goto(`/app/forms/${form.id}/edit`);
  await page.getByTestId("outline-block-name").click();
  const type = page.getByRole("combobox", { name: "Question type" });
  await expect(type.locator("option:checked")).toHaveText("Short text");
  await expect(type.locator('option[value="welcome_screen"]')).toHaveCount(0);
  await page.getByTestId("outline-block-intro").click();
  await expect(page.getByRole("combobox", { name: "Block type" }).locator('option[value="text"]')).toHaveCount(0);
  await expect(page.getByTestId("inspector-required-toggle")).toHaveCount(0);
});
