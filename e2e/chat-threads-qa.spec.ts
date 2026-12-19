import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

test.skip(!!process.env.E2E_BASE_URL, "Files and Chat checks use an isolated local database");

async function signup(page: Page, baseURL: string, host: number) {
  const headers = { origin: new URL(baseURL).origin, "x-forwarded-for": `10.229.0.${host}` };
  const r = await page.request.post("/api/auth/sign-up/email", {
    headers, data: { name: "Files and Chat QA", email: `files-chat-${randomUUID()}@example.com`, password: "a-strong-password" },
  });
  expect(r.ok(), await r.text()).toBe(true);
  await page.request.patch("/api/account/preferences", { headers, data: { locale: "en", timezone: "UTC" } });
  return headers;
}

test("Chat can reopen a thread, hides deleted leaf messages and shows one customer connect CTA", async ({ page, baseURL }) => {
  const headers = await signup(page, baseURL!, 3);
  const created = await page.request.post("/api/chat/channels", { headers, data: { name: "threads-list-qa" } });
  expect(created.ok()).toBe(true);
  const { channel } = await created.json();
  const post = async (body: string, parentId?: string) => {
    const r = await page.request.post(`/api/chat/channels/${channel.id}/messages`, { headers, data: { body, parentId } });
    expect(r.ok(), await r.text()).toBe(true);
    return (await r.json()).message.id as string;
  };
  const root = await post("Thread starter");
  await post("Visible thread reply", root);
  const leaf = await post("A message that will be removed");
  const deleted = await page.request.delete(`/api/chat/messages/${leaf}`, { headers });
  expect(deleted.ok(), await deleted.text()).toBe(true);
  await page.goto(`/app/chat/${channel.id}`);
  await expect(page.getByText("Thread starter")).toBeVisible();
  await expect(page.getByText("Message deleted")).toHaveCount(0);
  await page.locator("summary").filter({ hasText: /^Threads$/ }).click();
  await page.getByTestId("chat-thread-nav").filter({ hasText: "Thread starter" }).click();
  await expect(page.getByRole("complementary", { name: "Thread" })).toContainText("Visible thread reply");
  await page.getByRole("button", { name: "Close thread" }).click();
  const composer = page.getByTestId("chat-composer");
  await composer.fill("from the toolbar");
  await composer.selectText();
  await page.getByRole("button", { name: "Format message" }).click();
  await page.getByRole("menuitem", { name: "Bold", exact: true }).click();
  await expect(composer).toHaveValue("**from the toolbar**");
  await page.getByTestId("chat-send").click();
  await expect(page.getByTestId("chat-message").locator("strong")).toHaveText("from the toolbar");
  await page.getByRole("tab", { name: "Customers" }).click();
  await expect(page.getByRole("link", { name: "Connect WhatsApp", exact: true })).toHaveCount(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("link", { name: "Connect WhatsApp", exact: true })).toHaveCount(1);
});
