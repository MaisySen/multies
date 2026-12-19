import { expect, test } from "@playwright/test";

test("agent mailbox Compose holds mail until it is reviewed", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("button", { name: "Explore a demo workspace" }).click();
  await expect(page).toHaveURL(/\/app/, { timeout: 20_000 });
  const headers = { origin: new URL(page.url()).origin };
  const created = await page.request.post("/api/agents", {
    headers, data: { name: "QA Reviewer", allowedRecipients: ["reader@example.test"] },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { agent } = await created.json();
  const subject = "Synthetic approval proof";
  await page.goto(`/app/mail?mailbox=${agent.inboxId}`);
  await page.getByRole("button", { name: /compose|new message/i }).first().click();
  const compose = page.getByRole("dialog", { name: "New message" });
  await compose.getByLabel("From", { exact: true }).selectOption(agent.inboxId);
  await compose.getByLabel("To", { exact: true }).fill("reader@example.test");
  await compose.getByLabel("Subject", { exact: true }).fill(subject);
  await compose.getByLabel("Message", { exact: true }).fill("This mail should wait for review.");
  await compose.getByRole("button", { name: "Send", exact: true }).filter({ visible: true }).click();
  await expect(page.getByText("Your message is in Approvals and hasn’t been sent.")).toBeVisible({ timeout: 20_000 });
  const sent = async () => (await (await page.request.get(`/api/mail/messages?mailboxId=${agent.inboxId}&folder=sent`)).json()).messages;
  expect(await sent()).toHaveLength(0);
  await page.goto("/app/approvals");
  const card = page.getByRole("article", { name: /QA Reviewer: Synthetic approval proof/ });
  await expect(card).toContainText("reader@example.test");
  await card.getByRole("button", { name: "Approve and send" }).click();
  await expect.poll(async () => (await sent()).map((row: { subject: string }) => row.subject)).toEqual([subject]);
});
