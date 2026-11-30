import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect, type Page } from "@playwright/test";



/**
 * Round 8 end to end: a custom field set on a task and used as a filter, a guest invited to a
 * project who sees only that project, and the portfolio table. Co-editing is in collab.spec.ts.
 */
let visitor = 0;
test.beforeEach(async ({ context }) => {
  if (!process.env.E2E_BASE_URL) await context.setExtraHTTPHeaders({ "x-forwarded-for": `10.88.${test.info().workerIndex % 200}.${++visitor}` });
});

async function demo(page: Page) {
  await page.goto("/login");
  await page.getByRole("button", { name: "Explore a demo workspace" }).click();
  await expect(page).toHaveURL(/\/app/, { timeout: 20_000 });
  await expect.poll(async () => ((await (await page.request.get("/api/tasks")).json()).tasks ?? []).length, { timeout: 15_000 }).toBeGreaterThan(5);
  // The sample seed's second part (docs, deals, fields, forms) lands a moment after the tasks.
  await expect.poll(async () => {
  await page.request.post("/api/account/demo/seed", { headers: { origin: new URL(page.url()).origin } }).catch(() => null);
  return ((await (await page.request.get("/api/docs")).json().catch(() => ({}))).docs ?? []).length;
  }, { timeout: 30_000 }).toBeGreaterThan(0);
  const projects = (await (await page.request.get("/api/projects")).json()).projects as { id: string; name: string }[];
  return projects.find((p) => p.name === "Blue Harbor move")!;
}

test("add a custom field, set it on a task and filter the list by it", async ({ page }) => {
  const project = await demo(page);
  await page.goto(`/app/tasks?project=${project.id}&view=list`);
  // The demo's fields show as columns.
  await expect(page.getByTestId("task-table").getByRole("columnheader", { name: "Budget" })).toBeVisible();
  await page.getByTestId("project-actions").click();
  await page.getByRole("menuitem", { name: "Fields", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Custom fields" });
  await dialog.getByLabel("New field name").fill("Region");
  await dialog.getByLabel("New field type").selectOption("select");
  await dialog.getByLabel("New field options").fill("NSW, VIC");
  await dialog.getByRole("button", { name: "Add field" }).click();
  await expect(dialog.getByLabel("Name of Region")).toBeVisible();
  await page.keyboard.press("Escape");

  const tasks = (await (await page.request.get(`/api/tasks?projectId=${project.id}`)).json()).tasks as { id: string; title: string }[];
  const target = tasks.find((t) => t.title.startsWith("Check SPF"))!;
  await page.goto(`/app/tasks?project=${project.id}&view=list&task=${target.id}`);
  const panel = page.getByRole("complementary", { name: "Task details" }).or(page.getByRole("dialog", { name: "Task" })).first();
  await panel.getByRole("combobox", { name: "Region" }).selectOption({ label: "VIC" });
  await expect.poll(async () => {
    const d = await (await page.request.get(`/api/tasks/${target.id}`)).json();
    const region = d.customFields.find((f: { name: string }) => f.name === "Region");
    return region && d.task.fields[region.id] ? region.options.find((o: { id: string }) => o.id === d.task.fields[region.id])?.label : null;
  }).toBe("VIC");
  await page.keyboard.press("Escape");
  await page.goto(`/app/tasks?project=${project.id}&view=list`);

  await page.getByTestId("tasks-more-filters").click();
  await page.getByRole("button", { name: "Field filter" }).click();
  const picker = page.getByRole("group", { name: "Field filter" });
  await picker.getByLabel("Filter field").selectOption({ label: "Region" });
  await picker.getByLabel("Filter value").selectOption({ label: "VIC" });
  await picker.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/field\./);
  await expect(page.getByText("Region is VIC")).toBeVisible();
  const rows = page.getByTestId("task-table").locator("tbody tr[data-task-id]");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Check SPF");
});

test("invite a guest who sees only that project, and can comment", async ({ page, browser }) => {
  const project = await demo(page);
  await page.goto(`/app/tasks?project=${project.id}&view=list`);
  await page.getByTestId("project-actions").click();
  await page.getByRole("menuitem", { name: "Guests" }).click();
  const dialog = page.getByRole("dialog", { name: /Guests on/ });
  await dialog.getByLabel("Guest email").fill("maria.guest@example.com");
  await dialog.getByLabel("Guest name").fill("Maria");
  const [res] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/api/guests") && r.request().method() === "POST"),
    dialog.getByRole("button", { name: "Invite" }).click(),
  ]);
  const invite = await res.json();
  expect(invite.guest.status).toBe("pending");
  await expect(dialog.getByRole("list", { name: "Guests" })).toContainText("maria.guest@example.com");
  // No email provider in this run, so the link comes back to share by hand.
  const url: string = invite.inviteUrl;
  expect(url).toContain("/g/");

  const guestCtx = await browser.newContext();
  const guest = await guestCtx.newPage();
  await guest.goto(new URL(url).pathname);
  await expect(guest).toHaveURL(/\/guest$/);
  await expect(guest.getByTestId("guest-project")).toHaveText("Blue Harbor move");
  const all = (await (await page.request.get(`/api/tasks?projectId=${project.id}`)).json()).tasks.length;
  await expect(guest.getByTestId("guest-tasks").locator("li")).toHaveCount(all);
  // Nothing from the rest of the workspace.
  expect((await guest.request.get("/api/tasks")).status()).toBe(401);
  expect((await guest.request.get("/api/mail/messages")).status()).toBe(401);
  expect((await guest.request.get("/api/projects")).status()).toBe(401);

  await guest.getByTestId("guest-tasks").getByRole("button").first().click();
  const task = guest.getByTestId("guest-task");
  await task.getByLabel("Write a comment").fill("Cutover on Saturday works for us.");
  await task.getByRole("button", { name: "Comment" }).click();
  await expect(task.getByText("Cutover on Saturday works for us.")).toBeVisible();
  await expect(task.getByText("Maria (guest)")).toBeVisible();
  await guestCtx.close();
});

test("the portfolio shows every project with progress and health", async ({ page }) => {
  await demo(page);
  await page.goto("/app/portfolio");
  const table = page.getByTestId("portfolio-table");
  await expect(table).toBeVisible();
  const row = table.locator("tr", { hasText: "Blue Harbor move" });
  await expect(row.getByRole("combobox", { name: "Health of Blue Harbor move" })).toHaveValue("at_risk");
  await expect(row.getByRole("progressbar")).toBeVisible();
  await row.getByRole("combobox", { name: "Health of Blue Harbor move" }).selectOption("on_track");
  await expect.poll(async () => ((await (await page.request.get("/api/portfolio")).json()).projects as { name: string; health: string }[]).find((p) => p.name === "Blue Harbor move")?.health).toBe("on_track");
});

// Wave R2B (dec77b715, intended): an agent's guest invite no longer goes out as mail from its inbox through the
// approval queue (the agent held a working link). It waits in the project's Guests, unsent and with no link, until
// a person presses Send invite, which mails a fresh link from Multies' own account mail.
test("an agent's guest invite waits in Guests until a person sends it", async ({ page, request, browser }) => {
  const project = await demo(page);
  await page.goto("/app/settings/developers");
  await page.getByRole("button", { name: "Create API key" }).click();
  await page.getByRole("dialog").getByLabel("Name").fill("Agents");
  await page.getByRole("dialog").getByRole("radio", { name: "Full access" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  const workspaceKey = (await page.getByRole("dialog", { name: "Copy your API key" }).locator("code").first().textContent())!.trim();
  const made = await request.post("/api/v1/agents", { headers: { authorization: `Bearer ${workspaceKey}` }, data: { name: "Client bot", localPart: `clients${Date.now() % 100000}`, allowedRecipients: ["@example.com"] } });
  expect(made.status()).toBe(201);
  const { agent } = await made.json();

  const email = `kai.${Date.now()}@example.com`;
  const res = await request.post("/api/v1/mcp", {
    headers: { authorization: `Bearer ${workspaceKey}`, accept: "application/json, text/event-stream" },
    data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "invite_guest", arguments: { projectId: project.id, email, name: "Kai", agentId: agent.id } } },
  });
  expect(res.status()).toBe(200);
  const out = JSON.parse((await res.json()).result.content[0].text);
  expect(out.delivery.status).toBe("awaiting_confirmation");
  expect(out.inviteUrl).toBeUndefined();

  await page.goto(`/app/tasks?project=${project.id}&view=list`);
  await page.getByTestId("project-actions").click();
  await page.getByRole("menuitem", { name: "Guests", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /Guests on/ });
  const row = dialog.getByRole("listitem").filter({ hasText: email });
  await expect(row).toContainText("Needs you");
  // Nothing was sent, and nothing the agent holds opens the project.
  expect(findInvite(email)).toBeUndefined();
  const [confirmRes] = await Promise.all([
    page.waitForResponse((r) => /\/api\/guests\/[^/]+\/confirm$/.test(r.url()) && r.request().method() === "POST"),
    row.getByRole("button", { name: `Send the invite to ${email}` }).click(),
  ]);
  expect(confirmRes.status()).toBe(200);
  const confirmed = await confirmRes.json();
  await expect(row).toContainText("Invited");
  await page.keyboard.press("Escape");

  const linkUrl: string = confirmed.inviteUrl ?? findInvite(email)?.text.match(/https?:\/\/\S+\/g\/[A-Za-z0-9_-]{20,100}/)?.[0] ?? "";
  expect(linkUrl).toContain("/g/");
  const link = new URL(linkUrl).pathname;
  const guestCtx = await browser.newContext();
  const guest = await guestCtx.newPage();
  await guest.goto(link);
  await expect(guest.getByTestId("guest-project")).toHaveText("Blue Harbor move");
  await guestCtx.close();
});

/** The guest invite in the local outbox (OUTBOX_DIR, .data/e2e-outbox), if it went out. */
function findInvite(address: string, outbox = ".data/e2e-outbox") {
  if (!existsSync(outbox)) return undefined;
  for (const f of readdirSync(outbox).sort().reverse()) {
    const m = JSON.parse(readFileSync(join(outbox, f), "utf8")) as { to: string[]; subject: string; text: string };
    if (m.to.includes(address) && /invited/i.test(m.subject)) return m;
  }
  return undefined;
}
