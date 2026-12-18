import { expect, test } from "@playwright/test";

test("adds the existing directory contact to Leads", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("button", { name: "Explore a demo workspace" }).click();
  await expect(page).toHaveURL(/\/app/, { timeout: 20_000 });
  const email = `promotion-${Date.now()}@example.test`;
  const created = await page.request.post("/api/contacts", { data: { email, name: "Promote Example" } });
  expect(created.ok()).toBeTruthy();
  const { contact: { id } } = await created.json() as { contact: { id: string } };
  const leadsUrl = `/api/crm/leads/contacts?q=${encodeURIComponent(email)}`;
  async function leadIds() {
    const result = await page.request.get(leadsUrl);
    expect(result.ok()).toBeTruthy();
    return (await result.json()).contacts.map((row: { id: string }) => row.id);
  }
  expect(await leadIds()).toEqual([]);
  await page.goto(`/app/contacts/${id}`);
  const add = page.getByRole("button", { name: "Add to Leads" });
  await expect(add).toBeVisible();
  const reply = page.waitForResponse(r => r.url().endsWith(`/api/crm/leads/contacts/${id}/promote`) && r.request().method() === "POST");
  await add.click();
  const promoted = await reply;
  expect(promoted.ok()).toBeTruthy();
  expect(await promoted.json()).toEqual({ contactId: id, isLead: true });
  await expect(add).toHaveCount(0);
  expect(await leadIds()).toEqual([id]);
  await page.getByRole("link", { name: "View in Leads" }).click();
  await expect(page).toHaveURL(new RegExp(`contact=${id}`));
  await expect(page.getByText("Promote Example", { exact: true }).last()).toBeVisible();
});
