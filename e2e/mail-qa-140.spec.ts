import { expect, test, type Page } from "@playwright/test";

async function demo(page: Page) {
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": `10.140.11.${test.info().workerIndex + 1}` });
  await page.goto("/login");
  await page.getByRole("button", { name: "Explore a demo workspace" }).click();
  await expect(page).toHaveURL(/\/app/, { timeout: 20_000 });
}

test("search attributes inbox and sent results, and Shared is reachable on a phone", async ({ page }) => {
  await demo(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/mail/messages?**", async (route) => {
    const q = new URL(route.request().url()).searchParams;
    if (q.get("q") !== "qa-fixture") return route.continue();
    const mailboxId = q.get("mailboxId");
    const item = { mailboxId, threadId: "fixture", date: "2026-12-18T00:00:00Z", isRead: true, isStarred: false, hasAttachments: false, snippet: "Local QA fixture" };
    const messages = [
      { ...item, id: "fixture-in", folder: "inbox", from: { address: "alice@example.com" }, to: [], subject: "From Alice" },
      { ...item, id: "fixture-out", folder: "sent", from: { address: "owner@example.com" }, to: [{ address: "bob@example.com" }], subject: "To Bob" },
    ];
    const folder = q.get("folder");
    await route.fulfill({ json: { nextCursor: null, messages: folder ? messages.filter((message) => message.folder === folder) : messages } });
  });
  await page.goto("/app/mail?folder=sent");
  const search = page.getByRole("searchbox", { name: "Search mail" }).or(page.getByRole("textbox", { name: "Search mail" }));
  await search.fill("qa-fixture");
  await search.press("Enter");
  const row = (text: string) => page.getByTestId("mail-row").filter({ hasText: text });
  await expect(row("To Bob")).toBeVisible();
  await expect(row("From Alice")).toHaveCount(0);
  await page.getByRole("button", { name: "Search all folders" }).click();
  await expect(row("From Alice").getByTestId("mail-result-folder")).toHaveText("Inbox");
  await expect(row("From Alice")).toContainText("alice@example.com");
  await expect(row("To Bob").getByTestId("mail-result-folder")).toHaveText("Sent");
  await expect(row("To Bob")).toContainText("To: bob@example.com");
  await page.getByRole("navigation", { name: "Mail view" }).getByRole("link", { name: "Shared" }).click();
  await expect(page.getByRole("heading", { name: "Shared mail" })).toBeVisible();
  await page.getByRole("navigation", { name: "Mail view" }).getByRole("link", { name: "Personal" }).click();
  await expect(page).toHaveURL(/\/app\/mail$/);
});

test("Mailboxes tells users about alias eligibility before showing a quota", async ({ page }) => {
  await demo(page);
  await page.route("**/api/domains", (route) => route.fulfill({ json: { domains: [] } }));
  await page.goto("/app/settings/mailboxes?tab=aliases");
  await expect(page.getByRole("tab", { name: "aliases Needs a domain" })).toBeVisible();
  await expect(page.getByText("Forwarding aliases require your own domain. A free Multies address can't have aliases.")).toBeVisible();
  await expect(page.getByRole("button", { name: "New alias" })).toHaveCount(0);
});

test("rules attach label validation to its input and distinguish an empty Inbox sample", async ({ page }) => {
  await demo(page);
  await page.route("**/api/mail/rules/test", (route) => route.fulfill({ json: { scanned: 0, matched: 0, sample: [] } }));
  await page.goto("/app/mail/rules");
  await page.getByTestId("rule-new").click();
  const form = page.getByTestId("rule-editor");
  await form.getByRole("textbox", { name: "Name", exact: true }).fill("Fixture rule");
  await form.getByRole("textbox", { name: "Condition 1 value" }).fill("sender@example.test");
  await page.getByTestId("rule-save").click();
  const label = form.getByRole("textbox", { name: "Action 1 setting" });
  await expect(label).toBeFocused();
  await expect(label).toHaveAccessibleDescription("Name the label.");
  await form.getByRole("button", { name: "Test on recent mail" }).click();
  await expect(form.getByTestId("rule-test-result")).toContainText("No Inbox messages to test yet.");
});

test("Schedule for later tells you when a recipient is missing", async ({ page }) => {
  await demo(page);
  await page.route("**/api/mail/send", (route) => route.abort());
  await page.route("**/api/mail-schedules/send", (route) => route.abort());
  await page.goto("/app/mail");
  await page.getByRole("button", { name: "Compose", exact: true }).click();
  const compose = page.getByRole("dialog", { name: "New message" });
  const schedule = compose.getByRole("button", { name: "Schedule for later" });
  await expect(schedule).toBeDisabled();
  await expect(schedule).toHaveAccessibleDescription("Add a recipient to schedule this message.");
  await compose.getByRole("textbox", { name: "To", exact: true }).fill("receiver@example.test");
  await expect(schedule).toBeEnabled();
  await schedule.click();
  await expect(compose.getByRole("menuitem", { name: "Pick date and time" })).toBeVisible();
});

test("bulk Move to offers labels and Inbox tabs without changing the sender's future mail", async ({ page }) => {
  await demo(page);
  const headers = { origin: new URL(page.url()).origin };
  expect((await page.request.put("/api/mail/splits/style", { headers, data: { style: "classic" } })).ok()).toBe(true);
  const overview = await (await page.request.get("/api/mail/overview")).json() as { mailboxes: { id: string; folders: { inbox?: { total: number } } }[] };
  const box = overview.mailboxes.sort((a, b) => (b.folders.inbox?.total ?? 0) - (a.folders.inbox?.total ?? 0))[0];
  const base = `/api/mail/messages?mailboxId=${box.id}&folder=inbox`;
  const list = async (split: string) => (await (await page.request.get(`${base}&split=${split}`)).json()).messages as { id: string; threadId: string; subject: string }[];
  const important = await list("important");
  const other = await list("other");
  const from = important.length > other.length ? "important" : "other";
  const to = from === "important" ? "other" : "important";
  const rows = from === "important" ? important : other;
  expect(rows.length).toBeGreaterThanOrEqual(2);
  const label = "QA organized";
  expect((await page.request.post("/api/mail/labels", { headers, data: { threadId: rows[0].threadId, label } })).ok()).toBe(true);
  await page.goto(`/app/mail?mailbox=${box.id}&split=${from}`);
  const selected = page.getByRole("checkbox", { name: `Select ${rows[1].subject}`, exact: true });
  const move = page.getByTestId("bulk-move");
  await selected.click();
  await move.selectOption({ value: `label:${label}` });
  await expect(page.getByText("Label applied", { exact: true })).toBeVisible();
  const labeled = await (await page.request.get(`/api/mail/messages?mailboxId=${box.id}&label=${encodeURIComponent(label)}`)).json();
  expect(labeled.messages.map((message: { id: string }) => message.id)).toContain(rows[1].id);
  const didTeach = page.waitForRequest((request) => request.url().includes("/api/mail/splits/teach"));
  await selected.click();
  await move.selectOption({ value: `tab:${to}` });
  expect((await didTeach).postDataJSON()).toEqual({ messageId: rows[1].id, tab: to, sender: false });
  await expect.poll(async () => (await list(to)).map((row) => row.id)).toContain(rows[1].id);
});
