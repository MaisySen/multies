import { writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";

test.skip(!!process.env.E2E_BASE_URL, "Chat QA writes only to an isolated local database");

async function start(page: Page, baseURL: string, suffix: string) {
  const headers = { origin: new URL(baseURL).origin, "x-forwarded-for": `10.210.0.${suffix === "desktop" ? 1 : suffix === "attachment" ? 2 : suffix === "touch" ? 3 : 4}` };
  const signup = await page.request.post("/api/auth/sign-up/email", {
    headers, data: { name: "Chat QA", email: `chat-${randomUUID()}@example.com`, password: "a-strong-password" },
  });
  expect(signup.ok()).toBe(true);
  expect((await page.request.patch("/api/account/preferences", { headers, data: { locale: "en", timezone: "UTC" } })).ok()).toBe(true);
  const created = await page.request.post("/api/chat/channels", { headers, data: { name: `qa-chat-${suffix}` } });
  expect(created.ok()).toBe(true);
  const { channel } = await created.json();
  return { id: channel.id as string, headers };
}

test("desktop Chat keeps AI reachable, renders formatting, and allows real pointer and keyboard actions", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { id, headers } = await start(page, baseURL!, "desktop");
  const seeded = await page.request.post(`/api/chat/channels/${id}/messages`, {
    headers, data: { body: "**Bold** and *italics* with `inline code` and ~~strike~~. [Read docs](https://example.com/docs) <b>literal</b>" },
  });
  expect(seeded.ok()).toBe(true);
  await page.goto(`/app/chat/${id}`);
  const ai = page.getByTestId("topbar-ai-sidecar");
  await expect(ai).toBeVisible();
  await expect(page.getByTestId("maisy-launcher")).toHaveCount(0);
  await ai.click();
  await expect(page.getByTestId("ai-sidecar")).toBeVisible();
  await page.keyboard.press("Escape");
  const msg = page.getByTestId("chat-message").first();
  await expect(msg.locator("strong")).toHaveText("Bold");
  await expect(msg.locator("em")).toHaveText("italics");
  await expect(msg.locator("code")).toHaveText("inline code");
  await expect(msg.locator("s")).toHaveText("strike");
  await expect(msg.getByRole("link", { name: "Read docs" })).toHaveAttribute("href", "https://example.com/docs");
  await expect(msg.getByText("<b>literal</b>", { exact: false })).toBeVisible();
  await expect(msg.locator("b")).toHaveCount(0);
  const more = msg.getByRole("button", { name: "More message actions" });
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem").nth(1)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await more.click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "Edit message" });
  await edit.getByRole("textbox").fill("Edited with a real click");
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(msg).toContainText("Edited with a real click");
});

test("lost attachment acknowledgement retries once with the same client ID and keeps one attachment", async ({ page, baseURL }, info) => {
  const { id } = await start(page, baseURL!, "attachment");
  const path = `/api/chat/channels/${id}/messages`;
  const requests: string[] = [];
  await page.route(`**${path}`, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON();
    requests.push(body.clientMsgId);
    expect(body.attachments).toHaveLength(1);
    const result = await route.fetch();
    expect(result.status()).toBe(requests.length === 1 ? 201 : 200);
    if (requests.length === 1) return route.abort("failed");
    await route.fulfill({ response: result });
  });
  await page.goto(`/app/chat/${id}`);
  await page.getByTestId("chat-composer").fill("One attachment only");
  const file = info.outputPath("qa.txt");
  writeFileSync(file, "synthetic attachment");
  const input = page.locator("input[type=file]").last();
  await input.setInputFiles(file);
  await input.setInputFiles(file);
  await expect(page.getByRole("button", { name: "Remove qa.txt" })).toHaveCount(1);
  const send = page.getByTestId("chat-send");
  await send.click();
  await expect(page.getByText(/couldn.t reach Multies/i)).toBeVisible();
  await expect(page.getByTestId("chat-composer")).toHaveValue("One attachment only");
  await send.click();
  await expect(page.getByTestId("chat-composer")).toHaveValue("");
  await expect(page.getByTestId("chat-message").filter({ hasText: "One attachment only" })).toHaveCount(1);
  await expect(page.getByRole("link", { name: /qa\.txt/ })).toHaveCount(1);
  expect(requests).toHaveLength(2);
  expect(requests[1]).toBe(requests[0]);
});

test("touch Chat can tap Edit and Send, and a solo workspace explains its empty DMs", async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ baseURL, isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });
  try {
    const page = await ctx.newPage();
    const { id } = await start(page, baseURL!, "touch");
    await page.goto("/app/chat?list=1");
    await page.getByRole("button", { name: "Start a direct message" }).tap();
    const dm = page.getByRole("dialog", { name: "New direct message" });
    await expect(dm.getByRole("link", { name: "Open Team settings" })).toHaveAttribute("href", "/app/settings/team");
    await expect(dm.getByRole("button", { name: "Start", exact: true })).toHaveCount(0);
    await dm.getByRole("button", { name: "Message yourself" }).tap();
    await expect(page.getByRole("heading", { name: "Just you" })).toBeVisible();
    await page.getByTestId("chat-composer").fill("Private note to myself");
    await page.getByTestId("chat-send").tap();
    await expect(page.getByTestId("chat-message").filter({ hasText: "Private note to myself" })).toBeVisible();

    await page.goto(`/app/chat/${id}`);
    await expect(page.getByTestId("topbar-ai-sidecar-mobile")).toBeVisible();
    await expect(page.getByTestId("maisy-launcher")).toHaveCount(0);
    await page.getByTestId("chat-composer").fill("Touch test");
    await page.getByTestId("chat-send").tap();
    const msg = page.getByTestId("chat-message").filter({ hasText: "Touch test" });
    await msg.getByTestId("message-more").tap();
    await page.getByTestId("message-action-sheet").getByRole("button", { name: "Edit", exact: true }).tap();
    const edit = page.getByRole("dialog", { name: "Edit message" });
    await edit.getByRole("textbox").fill("Edited with a tap");
    await edit.getByRole("button", { name: "Save", exact: true }).tap();
    await expect(page.getByTestId("chat-message")).toContainText("Edited with a tap");
  } finally { await ctx.close(); }
});

test("channel rename, leave, rejoin, archive and restore work with pointer input and keep messages", async ({ page, baseURL }) => {
  const { id, headers } = await start(page, baseURL!, "lifecycle");
  const path = `/api/chat/channels/${id}`;
  expect((await page.request.post(`${path}/messages`, { headers, data: { body: "Preserved QA history" } })).ok()).toBe(true);
  await page.goto(`/app/chat/${id}`);
  const option = async (label: string) => {
    await page.getByTestId("chat-channel-options").click();
    await page.getByRole("menuitem", { name: label, exact: true }).click();
  };
  await option("Edit channel");
  const edit = page.getByRole("dialog", { name: "Edit channel" });
  await edit.getByLabel("Name").fill("QA new channel name");
  await edit.getByLabel("Topic (optional)").fill("Lifecycle QA");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("chat-head")).toContainText("#qa-new-channel-name");
  await option("Leave channel");
  await page.getByRole("dialog", { name: "Leave channel" }).getByRole("button", { name: "Leave channel" }).click();
  await expect.poll(async () => (await (await page.request.get(path)).json()).channel.joined).toBe(false);
  await page.reload();
  await expect(page.getByText("Preserved QA history")).toBeVisible();
  expect((await (await page.request.get(path)).json()).channel.joined).toBe(false);
  await option("Join channel");
  await expect.poll(async () => (await (await page.request.get(path)).json()).channel.joined).toBe(true);
  await option("Archive channel");
  await page.getByRole("dialog", { name: "Archive channel" }).getByRole("button", { name: "Archive channel" }).click();
  await expect(page.getByTestId("chat-composer")).toHaveCount(0);
  await expect(page.getByText("This channel is archived. Restore it to post or reply.")).toBeVisible();
  await expect(page.getByText("Preserved QA history")).toBeVisible();
  const blocked = await page.request.post(`${path}/messages`, { headers, data: { body: "Should not post" } });
  expect(blocked.status()).toBe(409);
  await option("Restore channel");
  await expect(page.getByTestId("chat-composer")).toBeVisible();
  await expect(page.getByText("Preserved QA history")).toBeVisible();
});
