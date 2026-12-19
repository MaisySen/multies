import { test, expect } from "@playwright/test";

test("forwarded email preview does not ingest until the reviewed draft is confirmed", async ({ page }) => {
  const requests: Array<{ ingest: boolean; text: string }> = [];
  const nameOnly = "Name: Sample Inquiry";
  const firstDraft = "Name: First Sample\nEmail: first@example.test";
  const editedDraft = "Name: Updated Sample\nEmail: second@example.test";
  page.on("request", request => {
    if (request.method() === "POST" && request.url().endsWith("/api/crm/leads/adapters/email-parse")) {
      const { ingest, text } = request.postDataJSON() as { ingest: boolean; text: string };
      requests.push({ ingest, text });
    }
  });
  async function leadCount(email: string) {
    const response = await page.request.get(`/api/crm/leads/contacts?q=${encodeURIComponent(email)}`);
    expect(response.ok()).toBeTruthy();
    return (await response.json()).contacts.length;
  }

  await page.goto("/login");
  await page.getByRole("button", { name: "Explore a demo workspace" }).click();
  await expect(page).toHaveURL(/\/app/, { timeout: 20_000 });
  await page.goto("/app/leads");
  await page.getByRole("button", { name: "More leads workspace actions" }).click();
  await page.getByTestId("lead-sources-btn").click();

  const parser = page.getByTestId("lead-source-email-parser");
  await parser.getByRole("button", { name: "Parse email" }).click();
  const preview = parser.getByTestId("email-parse-preview");
  const body = parser.getByLabel("Forwarded email body");
  const previewButton = parser.getByRole("button", { name: "Preview lead" });
  const addButton = parser.getByRole("button", { name: "Add to Leads" });
  await expect(previewButton).toBeDisabled();
  await expect(addButton).toHaveCount(0);

  await body.fill(nameOnly);
  await previewButton.click();
  await expect(preview).toContainText("Include a phone number or email address");
  await expect(addButton).toHaveCount(0);

  await body.fill(firstDraft);
  await previewButton.click();
  await expect(preview).toContainText("Preview only. No lead has been added.");
  await expect(preview).toContainText("first@example.test");
  await expect(addButton).toBeEnabled();
  expect(requests).toEqual([
    { ingest: false, text: nameOnly },
    { ingest: false, text: firstDraft },
  ]);

  await body.fill(editedDraft);
  await expect(preview).toHaveCount(0);
  await expect(addButton).toHaveCount(0);
  await previewButton.click();
  await expect(preview).toContainText("second@example.test");
  expect(requests.at(-1)).toEqual({ ingest: false, text: editedDraft });

  expect(await leadCount("first@example.test")).toBe(0);
  expect(await leadCount("second@example.test")).toBe(0);
  await addButton.click();
  await expect(page.getByTestId("lead-sources-modal")).toBeHidden();
  expect(await leadCount("first@example.test")).toBe(0);
  expect(await leadCount("second@example.test")).toBe(1);
  expect(requests.filter((request) => request.ingest)).toEqual([
    { ingest: true, text: editedDraft },
  ]);
});
