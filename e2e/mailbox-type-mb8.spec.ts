import { test, expect, type Page } from "@playwright/test";

/**
 * MB-8: the New mailbox dialog asks for the type. Personal belongs to one person (default: the admin) and shows as
 * Personal with the owner's name. Shared is a team inbox and shows as Shared. Create stays off until a type is picked.
 */
let visitor = 0;
const ip = () => `10.123.${test.info().workerIndex % 200}.${++visitor}`;

async function owner(page: Page) {
  const base = test.info().project.use.baseURL!;
  const headers = { origin: new URL(base).origin };
  const tag = Math.random().toString(36).slice(2, 8);
  expect((await page.request.post("/api/auth/sign-up/email", { data: { name: "Ada Owner", email: `ada-${tag}@example.com`, password: "a-strong-password" }, headers })).status()).toBe(200);
  await page.request.patch("/api/account/preferences", { data: { timezone: "UTC", locale: "en" }, headers });
  return { headers, tag };
}

test("an admin creates a personal address and a shared address, and each shows its type", async ({ page, context }) => {
  test.setTimeout(60_000);
  if (!process.env.E2E_BASE_URL) await context.setExtraHTTPHeaders({ "x-forwarded-for": ip() });
  const { headers, tag } = await owner(page);
  const domain = `mb8-${tag}.example.com`;
  expect((await page.request.post("/api/domains", { data: { name: domain }, headers })).status()).toBe(201);

  await page.setViewportSize({ width: 1360, height: 860 });
  await page.goto("/app/mailboxes?add=1");
  const dialog = page.getByRole("dialog");
  await dialog.getByPlaceholder("hello").fill("ada");
  await dialog.getByLabel("Display name").fill("Ada Owner");
  const create = dialog.getByRole("button", { name: "Create mailbox" });
  await expect(create).toBeDisabled();
  await dialog.getByRole("radio", { name: /Personal/ }).check();
  await expect(dialog.getByLabel("Belongs to")).toContainText("Ada Owner");
  await expect(create).toBeEnabled();
  await create.click();
  await expect(dialog).toHaveCount(0);

  const card = page.getByTestId("mailbox-card").filter({ hasText: `ada@${domain}` });
  await expect(card.getByTestId("mailbox-kind")).toHaveText(/Personal/);
  await expect(card).toContainText("personal address of Ada Owner");

  await page.getByRole("button", { name: "New mailbox" }).click();
  await dialog.getByPlaceholder("hello").fill("sales");
  await dialog.getByLabel("Display name").fill("Sales");
  await dialog.getByRole("radio", { name: /Shared/ }).check();
  await expect(dialog.getByLabel("Belongs to")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Create mailbox" }).click();
  const shared = page.getByTestId("mailbox-card").filter({ hasText: `sales@${domain}` });
  await expect(shared.getByTestId("mailbox-kind")).toHaveText(/Shared/);

  const list = (await (await page.request.get("/api/mailboxes")).json()).mailboxes as { address: string; personal: boolean; ownerUserId: string | null }[];
  expect(list.find((m) => m.address === `ada@${domain}`)).toMatchObject({ personal: true });
  expect(list.find((m) => m.address === `sales@${domain}`)).toMatchObject({ personal: false, ownerUserId: null });
});
