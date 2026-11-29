import { test, expect } from "@playwright/test";
import { confirmEmail } from "./support/confirm-email";
import { mkdirSync } from "node:fs";
import { SHOTS_ROOT } from "./support/shots";

/**
 * Round 22 (R22.2) end to end: on a demo workspace, open a shared inbox thread, post a team note that
 * mentions a second member with the @ picker, see it labelled as internal, then sign in as that member
 * and open the thread from the notification.
 */
let visitor = 0;
const ip = () => `10.122.${test.info().workerIndex % 200}.${++visitor}`;

test("a team note on a thread mentions a teammate, who gets a notification that opens the thread", async ({ page, browser, context }) => {
  test.setTimeout(60_000);
  if (!process.env.E2E_BASE_URL) await context.setExtraHTTPHeaders({ "x-forwarded-for": ip() });
  const base = test.info().project.use.baseURL!;
  const headers = { origin: new URL(base).origin };
  const tag = Math.random().toString(36).slice(2, 8);
  const ownerEmail = `alex-${tag}@example.com`;
  expect((await page.request.post("/api/auth/sign-up/email", { data: { name: "Alex Rivera", email: ownerEmail, password: "a-strong-password" }, headers })).status()).toBe(200);
  await confirmEmail(page.request, ownerEmail);
  expect((await page.request.post("/api/account/onboarding", { data: { name: "Alex Rivera", timezone: "Australia/Sydney", locale: "en-AU", company: `Acme ${tag}`, workspaceTimezone: "Australia/Sydney" }, headers })).status()).toBeLessThan(300);
  await page.request.post("/api/org/plan", { data: { plan: "pro" }, headers });

  // Claim a shared team inbox mailbox via a workspace key (PRIV1a/b), and send mail from a separate user so each person claims one free address.
  const keyRes = await page.request.post("/api/developer/keys", { data: { name: "R22 Setup", scope: "full" }, headers });
  expect(keyRes.status()).toBe(201);
  const apiKey = (await keyRes.json()).secret as string;
  const deskRes = await page.request.post(`${base}/api/v1/free-address`, { headers: { authorization: `Bearer ${apiKey}` }, data: { localPart: `desk.${tag}`, displayName: "Desk Support" } });
  expect(deskRes.status(), await deskRes.text()).toBe(201);
  const deskJson = await deskRes.json();
  const desk = (deskJson.mailbox ?? deskJson) as { id: string; address: string };
  const sCtx = await browser.newContext({ baseURL: base, extraHTTPHeaders: process.env.E2E_BASE_URL ? {} : { "x-forwarded-for": ip() } });
  const sPage = await sCtx.newPage();
  const sEmail = `sender-${tag}@example.com`;
  expect((await sPage.request.post("/api/auth/sign-up/email", { data: { name: "Sam Sender", email: sEmail, password: "a-strong-password" }, headers })).status()).toBe(200);
  await confirmEmail(sPage.request, sEmail);
  const senderRes = await sPage.request.post("/api/free-address", { data: { localPart: `sender.${tag}`, displayName: "Sam Sender" }, headers });
  expect(senderRes.status(), await senderRes.text()).toBe(201);
  const sender = (await senderRes.json()).mailbox as { id: string; address: string };
  const sent = await sPage.request.post("/api/mail/send", { headers, data: { mailboxId: sender.id, to: [desk.address], subject: "Password reset not arriving", text: "Hi team, I have not received my password reset email yet." } });
  expect(sent.status(), await sent.text()).toBe(201);
  await sCtx.close();

  const threads = (await (await page.request.get("/api/agents/threads")).json()).data as { id: string; subject: string; mailboxId: string }[];
  const thread = threads.find((t) => t.subject === "Password reset not arriving") ?? threads[0];
  expect(thread).toBeTruthy();

  // A second member who can open the thread's mailbox.
  const email = `priya-${tag}@example.com`;
  const inv = await page.request.post("/api/team/invites", { data: { email, role: "member", mailboxIds: [thread.mailboxId] }, headers });
  expect(inv.status()).toBe(201);
  const token = ((await inv.json()).link as string).split("/invite/")[1];
  const priyaCtx = await browser.newContext({ baseURL: base, extraHTTPHeaders: process.env.E2E_BASE_URL ? {} : { "x-forwarded-for": ip() } });
  const priya = await priyaCtx.newPage();
  expect((await priya.request.post("/api/auth/sign-up/email", { data: { name: "Priya Shah", email, password: "a-strong-password" }, headers })).status()).toBe(200);
  await confirmEmail(priya.request, email);
  expect((await priya.request.post(`/api/invites/${token}/accept`, { headers })).status()).toBe(200);
  expect((await priya.request.patch("/api/account/preferences", { data: { timezone: "Australia/Sydney", locale: "en-AU" }, headers })).status()).toBe(200);
  // An earlier note from Priya, so the card reads like a real conversation.
  expect((await priya.request.post(`/api/threads/${thread.id}/comments`, { data: { body: "Kai is on the Pro plan. The reset mails bounced on Monday after their DNS change." }, headers })).status()).toBe(201);

  await page.setViewportSize({ width: 1360, height: 900 });
  await page.goto(`/app/inbox?thread=${encodeURIComponent(thread.id)}`);
  const notes = page.getByRole("region", { name: "Team notes" }).or(page.getByLabel("Team notes"));
  await expect(notes.getByText("Only your team sees these")).toBeVisible();
  await expect(notes.getByText("The reset mails bounced on Monday")).toBeVisible();

  const box = notes.getByRole("combobox", { name: "Write a team note" });
  await box.click();
  await box.pressSequentially("@Pri");
  const picker = page.getByRole("listbox", { name: "People to mention" });
  await expect(picker.getByRole("option", { name: /Priya Shah/ })).toBeVisible();
  await box.press("Enter");
  await expect(box).toHaveValue("@Priya Shah ");
  await box.pressSequentially("thanks. I resent the reset link from the agent. Can you check with Kai this afternoon?");
  await box.press("ControlOrMeta+Enter");
  const posted = notes.getByTestId("team-note").filter({ hasText: "I resent the reset link" });
  await expect(posted).toBeVisible();
  await expect(posted.getByText("@Priya Shah")).toBeVisible();
  await expect(box).toHaveValue("");
  // The thread's row in the list shows it has team notes (Priya's and this one).
  await expect(page.locator('button[aria-current="true"]').getByTestId("note-count")).toContainText("2");
  await notes.scrollIntoViewIfNeeded();

  const shots = `${SHOTS_ROOT}/multies-r22`;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: `${shots}/comments.png` });

  // The note is internal: the thread itself does not carry it.
  expect(JSON.stringify(await (await page.request.get(`/api/agents/threads/${thread.id}`)).json())).not.toContain("I resent the reset link");

  // Priya sees the mention in her notifications and it opens the thread.
  await priya.setViewportSize({ width: 1360, height: 900 });
  await priya.goto("/app/notifications");
  const item = priya.getByText(/mentioned you on: Password reset not arriving|mentioned you on:/).first();
  await expect(item).toBeVisible();
  await item.click();
  await expect(priya).toHaveURL(new RegExp(`/app/inbox\\?thread=`));
  await expect(priya.getByText("I resent the reset link from the agent")).toBeVisible();
  await priyaCtx.close();
});
