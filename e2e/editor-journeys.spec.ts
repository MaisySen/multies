import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

// Run against a local server with Forms V2, Docs Plus, CRM Leads V2 and CRM Timeline.
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, actionTimeout: 12_000 });
test.beforeEach(async ({ page, baseURL }) => {
  test.skip(!baseURL || !["127.0.0.1", "localhost"].includes(new URL(baseURL).hostname));
  const headers = { origin: new URL(baseURL!).origin };
  const data = { name: "Journey owner", email: crypto.randomUUID() + "@example.com", password: crypto.randomUUID() };
  expect((await page.request.post("/api/auth/sign-up/email", { headers, data })).ok()).toBeTruthy();
  expect((await page.request.patch("/api/account/preferences", { headers, data: { locale: "en", timezone: "UTC" } })).ok()).toBeTruthy();
});

async function shot(page: Page, name: string) {
  if (!process.env.SHOTS_DIR) return;
  mkdirSync(process.env.SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: join(process.env.SHOTS_DIR, name + ".png"), animations: "disabled" });
}

async function fits(controls: Locator) {
  await expect(controls.first()).toBeVisible();
  const clipped = await controls.evaluateAll((elements) => elements.flatMap((el) => {
    const b = el.getBoundingClientRect();
    if (!b.width || !b.height) return [];
    const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
    return b.left >= -1 && b.right <= innerWidth + 1 && hit && el.contains(hit) ? [] :
      [el.getAttribute("aria-label") || el.textContent?.slice(0, 50)];
  }));
  expect(clipped).toEqual([]);
}

async function createForm(page: Page, layout = "page", allowSaveResume = false, captureLead = false, checkpoint = false) {
  const name = "Project intake";
  const created = await page.request.post("/api/forms", { data: { name, target: "task", fields: [{ label: "Name", type: "text", required: true }] } });
  expect(created.status()).toBe(201);
  const { form } = await created.json();
  const api = "/api/forms/" + form.id + "/v2";
  const { definition, draftVersion } = await (await page.request.get(api)).json();
  definition.title = name;
  definition.blocks = [
    { id: "q_name", ref: "name", type: "text", label: "Your name", required: true },
    { id: "q_plan", ref: "plan", type: "select", label: "Choose a plan", required: true, options: [
      { id: "opt_a", label: "Starter", value: "starter" }, { id: "opt_b", label: "Growth", value: "growth" },
    ] },
  ];
  if (captureLead) {
    definition.blocks.push(
      { id: "q_notes", ref: "notes", type: "text", label: "Growth goals" },
      { id: "q_email", ref: "email", type: "email", label: "Work email", required: true },
    );
    definition.logic = [{ id: "rule", match: "all", conditions: [{ source: "q_plan", op: "equals", value: "growth" }],
      actions: [{ type: "show_block", blockId: "q_notes" }] }];
    definition.actions = [{ id: "lead", type: "lead_upsert", enabled: true, config: { name: "{{name}}", email: "{{email}}" } }];
  }
  if (checkpoint) definition.blocks.splice(3, 0,
    { id: "checkpoint", ref: "checkpoint", type: "partial_submit_point", label: "Save where you are" },
    { id: "next", ref: "next", type: "page", label: "Contact details" },
  );
  Object.assign(definition.settings, { layout, autoAdvance: layout !== "page", allowSaveResume });
  expect((await page.request.put(api + "/draft", { data: { definition, expectedDraftVersion: draftVersion } })).status()).toBe(200);
  expect((await page.request.post(api + "/publish", { data: {} })).status()).toBe(200);
  return { api, id: form.id, slug: form.url.split("/f/")[1] };
}

test("pause and resume preserve the same published link and responses", async ({ page, context }) => {
  const { id, slug } = await createForm(page);
  const guest = await context.newPage();
  await guest.goto("/f/" + slug);
  await guest.getByRole("textbox", { name: /Your name/ }).fill("Rowan QA");
  await guest.getByText("Growth", { exact: true }).click();
  await guest.getByRole("button", { name: "Submit", exact: true }).click();
  await expect.poll(async () => (await (await page.request.get("/api/forms/" + id + "/responses")).json()).total).toBe(1);
  await page.goto("/app/forms/" + id + "/edit?tab=results");
  await page.getByTestId("studio-overflow-menu").click();
  await page.getByText("Pause form", { exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Pause form" }).click();
  await expect(page.getByTestId("version-pill")).toHaveText("Paused");
  await expect(page.getByTestId("studio-share-btn")).toBeDisabled();
  await expect(page.getByText("Rowan QA", { exact: true }).first()).toBeVisible();
  let unavailableReads = 0;
  guest.on("request", request => {
    if (new URL(request.url()).pathname === "/api/public/forms/" + slug) unavailableReads++;
  });
  await guest.reload();
  await expect(guest.getByText("This form isn't available")).toBeVisible();
  await expect(guest.getByRole("textbox")).toHaveCount(0);
  await shot(guest, "paused-link");
  expect(unavailableReads).toBe(1);
  await page.getByRole("button", { name: "Resume form" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Resume form" }).click();
  await expect(page.getByTestId("studio-share-btn")).toBeEnabled();
  await guest.reload();
  await expect(guest.getByRole("textbox", { name: /Your name/ })).toBeVisible();
  expect((await (await page.request.get("/api/forms/" + id + "/responses")).json()).total).toBe(1);
});

test.describe("Sydney closing time", () => {
  test.use({ timezoneId: "Australia/Sydney" });
  test("published limits keep the local time and close an already open page at the deadline", async ({ page, context }) => {
    const { id, slug, api } = await createForm(page);
    await page.goto("/app/forms/" + id + "/edit");
    async function limits() {
      await page.getByTestId("studio-overflow-menu").click();
      await page.getByText("Response limits", { exact: true }).click();
    }
    await limits();
    const date = page.getByLabel("Close form on date (optional)");
    await date.fill("2031-01-10T17:30");
    await expect(date).toHaveValue("2031-01-10T17:30");
    await page.getByLabel("Maximum submissions (optional)").fill("25");
    await page.getByLabel("Closed message").fill("Workshop registration ended");
    await shot(page, "limits-phone");
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(page.getByTestId("studio-publish-btn")).toBeEnabled();
    const publish = page.waitForResponse(r => r.url().endsWith(api + "/publish"));
    await page.getByTestId("studio-publish-btn").click();
    expect((await publish).status()).toBe(200);
    const stored = await (await page.request.get(api + "?which=published")).json();
    expect(stored.definition.settings).toMatchObject({ closeAt: "2031-01-10T06:30:00.000Z", maxSubmissions: 25 });
    await page.reload();
    await limits();
    await expect(date).toHaveValue("2031-01-10T17:30");
    const guest = await context.newPage();
    await guest.clock.install({ time: new Date("2031-01-10T06:29:00Z") });
    await guest.goto("/f/" + slug);
    await expect(guest.getByRole("textbox", { name: /Your name/ })).toBeVisible();
    await guest.clock.fastForward(61_000);
    await expect(guest.getByTestId("v2-form-closed")).toContainText("Workshop registration ended");
    await expect(guest.getByRole("button", { name: "Submit" })).toHaveCount(0);
  });
});

test("Studio controls fit on phones and tablets, preview is isolated, failed autosave protects navigation", async ({ page }) => {
  const { api, id } = await createForm(page, "one_at_a_time");
  const responses: string[] = [];
  page.on("request", r => { if (r.method() === "POST" && /\/api\/public\/forms\/[^/]+$/.test(r.url())) responses.push(r.url()); });
  await page.goto("/app/forms/" + id + "/edit");
  const title = page.getByLabel("Studio form title");
  await expect(title).toHaveValue("Project intake");
  for (const width of [320, 640, 768, 1024, 1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await shot(page, "studio-" + width);
    await fits(page.getByTestId("form-studio-v2").locator("header").first().locator("button:visible,a:visible,input:visible"));
  }
  for (const button of ["toggle-outline-rail", "toggle-right-inspector"]) {
    await page.getByTestId(button).click();
    await page.getByRole("button", { name: "Back to canvas" }).click();
  }
  for (const tab of ["logic", "connect", "results", "build"]) {
    await page.getByTestId("studio-tab-" + tab).click();
    await expect(page.getByTestId("studio-tab-" + tab)).toHaveAttribute("aria-selected", "true");
    await shot(page, "studio-" + tab);
  }
  await page.getByTestId("studio-share-btn").click();
  await expect(page.getByTestId("share-direct-url")).toContainText("/f/");
  await page.getByRole("tab", { name: "Embed", exact: true }).click();
  for (const mode of ["standard", "fullpage", "popup", "slider", "popover", "sidetab"]) {
    await page.getByTestId("embed-mode-" + mode).click();
    await expect(page.getByTestId("share-embed-snippet")).toContainText("forms-embed");
  }
  await page.getByRole("tab", { name: /QR Code/ }).click();
  await expect.poll(() => page.getByTestId("share-qr-preview").evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByTestId("studio-preview-btn").click();
  await expect(page.getByText(/Preview only/)).toBeVisible();
  await page.locator('[name="q_name"]').fill("Preview");
  await page.getByTestId("v2-next-btn").click();
  await page.getByRole("radio", { name: /Growth/ }).click();
  await expect(page.getByTestId("v2-form-completed")).toBeVisible();
  expect(responses).toHaveLength(0);
  await page.getByTestId("form-studio-full-preview").locator("header button").first().click();
  await page.route("**" + api + "/draft", r => r.fulfill({ status: 503, json: { message: "Offline" } }), { times: 1 });
  await title.fill("Revised project intake");
  await expect(page.getByText(/Couldn’t save the draft/)).toBeVisible();
  await page.getByLabel("Back to forms").click();
  await page.getByRole("button", { name: "Retry save" }).click();
  await expect(page).toHaveURL(/\/app\/forms$/);
  expect((await (await page.request.get(api)).json()).definition.title).toBe("Revised project intake");
});

test("the validation summary jumps to the chosen question and updates as errors clear", async ({ page }) => {
  const { slug } = await createForm(page, "page", false, true);
  await page.goto("/f/" + slug);
  await page.getByTestId("v2-submit-btn").click();
  const summary = page.getByTestId("form-error-summary");
  await expect(summary.getByRole("status")).toHaveText("3 questions need attention");
  await summary.getByRole("button", { name: "Work email" }).press("Enter");
  const email = page.locator('[name="q_email"]');
  await expect(email).toBeFocused();
  await email.fill("not-an-email");
  // A submit on this page must focus the first invalid field before the next
  // interaction; deferring focus can send a correction intended for email elsewhere.
  const focusedName = await page.getByTestId("v2-submit-btn").evaluate((submit) => {
    (submit as HTMLButtonElement).click();
    return document.activeElement?.getAttribute("name");
  });
  expect(focusedName).toBe("q_name");
  await expect(page.getByText("Enter a valid email address.", { exact: true })).toBeVisible();
  await email.fill("qa-review@example.org");
  await expect(email).toHaveValue("qa-review@example.org");
  await expect(summary.getByRole("status")).toHaveText("2 questions need attention");
  await expect(summary.getByRole("button")).toHaveText(["Your name", "Choose a plan"]);
});

test("public form focuses the first error and never stores a disabled draft", async ({ page, browser }) => {
  const { slug } = await createForm(page);
  const guest = await browser.newPage({ viewport: { width: 320, height: 740 } });
  try {
    await guest.goto(new URL("/f/" + slug, test.info().project.use.baseURL).href);
    await guest.getByTestId("v2-submit-btn").click();
    await expect(guest.locator('[name="q_name"]')).toBeFocused();
    await guest.locator('[name="q_name"]').fill("Private answer");
    await guest.reload();
    await expect(guest.locator('[name="q_name"]')).toHaveValue("");
    expect(await guest.evaluate(key => localStorage.getItem(key), "multies_form_draft_" + slug)).toBeNull();
  } finally { await guest.close(); }
});

test("public last choice auto-advances with the new answer exactly once", async ({ page }) => {
  const { id, slug } = await createForm(page, "one_at_a_time");
  const answers: unknown[] = [];
  page.on("request", r => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/api/public/forms/" + slug) answers.push(r.postDataJSON().answers);
  });
  // Let V2 arrive first. Adding the workspace shell after typing used to unmount the form.
  await page.route("**/api/public/forms/" + slug, async route => {
    if (route.request().method() === "GET") await new Promise(resolve => setTimeout(resolve, 650));
    await route.continue();
  });
  await page.goto("/f/" + slug);
  await page.locator('[name="q_name"]').fill("Rae");
  await page.locator('[name="q_name"]').press("Enter");
  await page.getByRole("radio", { name: /Growth/ }).click();
  await expect(page.getByTestId("v2-form-completed")).toBeVisible();
  expect(answers).toEqual([{ q_name: "Rae", q_plan: "growth" }]);
  const stored = await (await page.request.get("/api/forms/" + id + "/responses")).json();
  expect(stored.responses.map((row: { answers: unknown }) => row.answers)).toEqual(answers);
});

for (const layout of ["page", "one_at_a_time", "chat"]) {
  test(`conditional Submit in ${layout} survives publish, correction and keyboard shortcuts`, async ({ page, browser, baseURL }) => {
    const { id, slug, api } = await createForm(page, layout);
    const message = "Choose Growth to request a workshop.";
    await page.goto("/app/forms/" + id + "/edit");
    await page.getByTestId("studio-tab-logic").click();
    await page.getByTestId("add-logic-rule-btn").click();
    await page.getByLabel("Condition source").selectOption("q_plan");
    await page.getByLabel("Condition value").selectOption("starter");
    await page.getByLabel("Action type").selectOption("hide_submit");
    await page.getByLabel(/Explain how to continue/).fill(message);
    await page.getByRole("button", { name: "Save rule", exact: true }).click();
    await page.getByLabel("Simulate Choose a plan").selectOption("starter");
    await expect(page.getByTestId("simulate-submit")).toContainText(message);
    await page.getByLabel("Simulate Choose a plan").selectOption("growth");
    await expect(page.getByTestId("simulate-submit")).toHaveText("Submit visible");
    const logic = page.getByTestId("logic-dag-simulator");
    expect(await logic.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    const published = page.waitForResponse(r => r.url().endsWith(api + "/publish") && r.request().method() === "POST");
    await page.getByTestId("studio-publish-btn").click();
    expect((await published).ok()).toBe(true);
    const guest = await browser.newPage({ baseURL, viewport: { width: 320, height: 720 }, hasTouch: true });
    const sent: unknown[] = [];
    guest.on("request", r => {
      if (r.method() === "POST" && new URL(r.url()).pathname === "/api/public/forms/" + slug) sent.push(r.postDataJSON().answers);
    });
    try {
      await guest.goto("/f/" + slug);
      await guest.locator('[name="q_name"]').fill("Casey");
      if (layout !== "page") await guest.getByTestId("v2-next-btn").click();
      await guest.getByRole("radio", { name: /Starter/ }).click();
      const notice = guest.getByTestId("v2-submit-blocked");
      await expect(notice).toContainText(message);
      await expect(guest.getByTestId("v2-submit-btn")).toHaveCount(0);
      await guest.keyboard.press("Control+Enter");
      if (layout === "page") await guest.locator('[name="q_name"]').press("Enter");
      await notice.getByRole("button", { name: /Review answer to .*Choose a plan/ }).click();
      await expect(guest.getByRole("radio", { name: /Starter/ })).toBeFocused();
      await shot(guest, "blocked-" + layout);
      expect(sent).toHaveLength(0);
      const submitted = guest.waitForResponse((res) => new URL(res.url()).pathname === "/api/public/forms/" + slug && res.request().method() === "POST");
      await guest.getByRole("radio", { name: /Growth/ }).click();
      await expect(notice).toHaveCount(0);
      if (layout === "page") await guest.getByTestId("v2-submit-btn").click();
      expect((await submitted).ok()).toBe(true);
      await expect(guest.getByTestId("v2-form-completed")).toBeVisible();
      expect(sent).toEqual([{ q_name: "Casey", q_plan: "growth" }]);
      const saved = await (await page.request.get("/api/forms/" + id + "/responses")).json();
      expect(saved.responses.map((r: { answers: unknown }) => r.answers)).toEqual(sent);
    } finally { await guest.close(); }
  });
}

test("opt-in name-only intake updates open results without merging people who share a name", async ({ page, browser, baseURL }) => {
  test.setTimeout(70_000);
  const { id, slug, api } = await createForm(page);
  await page.goto("/app/forms/" + id + "/edit");
  await page.getByTestId("studio-tab-connect").click();
  await page.getByTestId("connect-subtab-actions").click();
  await page.getByTestId("add-action-node-select").selectOption("lead_upsert");
  const opt = page.getByRole("checkbox", { name: /Create contacts without a phone or email/ });
  await expect(opt).toBeDisabled();
  await page.getByLabel("Name block").selectOption("q_name");
  await opt.check();
  const published = page.waitForResponse(r => r.url().endsWith(api + "/publish"));
  await page.getByTestId("studio-publish-btn").click();
  expect((await published).ok()).toBe(true);
  await page.getByTestId("studio-tab-results").click();
  await expect(page.getByText("No responses yet", { exact: true })).toBeVisible();
  const head = "/api/forms/" + id + "/response-head";
  expect(await (await page.request.get(head)).json()).toEqual({ id: null, enabled: true });
  const guest = await browser.newPage({ baseURL, viewport: { width: 375, height: 812 }, hasTouch: true });
  try {
    for (const plan of ["Starter", "Growth"]) {
      await guest.goto("/f/" + slug);
      await guest.locator('[name="q_name"]').fill("Workshop QA");
      await guest.getByRole("radio", { name: new RegExp(plan) }).click();
      await guest.getByTestId("v2-submit-btn").click();
      await expect(guest.getByTestId("v2-form-completed")).toBeVisible();
    }
    const table = page.getByTestId("results-responses-table");
    await expect(table.getByText("Workshop QA", { exact: true })).toHaveCount(2, { timeout: 23_000 });
    await expect(page.getByTestId("results-filter-all")).toHaveText("All (2)");
    const { responses } = await (await page.request.get("/api/forms/" + id + "/responses")).json();
    expect(await (await page.request.get(head)).json()).toEqual({ id: responses[0].id, enabled: true });
    expect(responses[0].contactId).toBeTruthy();
    expect(responses[1].contactId).toBeTruthy();
    expect(responses[0].contactId).not.toEqual(responses[1].contactId);
    expect(await table.evaluate(t => t.scrollWidth - t.clientWidth)).toBeLessThanOrEqual(1);
    await fits(table.getByRole("button"));
    await shot(page, "live-results");
    await table.getByText("Workshop QA", { exact: true }).first().click();
    await expect(page.getByRole("link", { name: "Open contact" })).toHaveAttribute("href", "/app/contacts/" + responses[0].contactId);
  } finally { await guest.close(); }
});

test("resume link fallback is usable without clipboard permission and leaves the address unchanged", async ({ page }) => {
  const { slug } = await createForm(page, "page", true);
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
  await page.goto("/f/" + slug);
  await page.locator('[name="q_name"]').fill("Rae");
  await page.getByTestId("v2-save-resume-btn").click();
  const url = await page.getByLabel("Copy your private resume link").inputValue();
  expect(url).toContain("#resume=");
  expect(page.url()).not.toContain("#resume");
  await page.goto("about:blank");
  await page.addInitScript(() => localStorage.clear());
  await page.goto(url);
  await expect(page.locator('[name="q_name"]')).toHaveValue("Rae");
});

test("Docs fits long titles, opens nested pages and preserves an edit through a failed save and exit", async ({ page }) => {
  const create = async (title: string, parentId?: string) => {
    const r = await page.request.post("/api/docs", { data: { title, parentId, text: "Original" } });
    expect(r.ok()).toBeTruthy();
    return (await r.json()).doc.id as string;
  };
  const parent = await create("Planning");
  const child = await create("Checklist", parent);
  const long = "Handbook".repeat(23);
  await create(long);
  await page.goto("/app/docs");
  await expect(page.getByText(long, { exact: true })).toBeVisible();
  expect(await page.locator("main").first().evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: "Pages", exact: true }).click();
  await shot(page, "doc-pages");
  await page.getByTestId("tree-row-Checklist").getByRole("link").click();
  const body = page.locator(".ProseMirror").first();
  await expect(body).toBeVisible();
  await page.route("**/api/docs/" + child, r => r.fulfill({ status: 503, json: { message: "Offline" } }), { times: 1 });
  await body.press("Control+End");
  await body.pressSequentially(" new notes");
  await page.getByTestId("doc-bar").getByRole("link", { name: "Docs" }).click();
  await page.getByRole("button", { name: "Retry save" }).click();
  await expect(page).toHaveURL(/\/app\/docs$/);
  expect((await (await page.request.get("/api/docs/" + child)).json()).doc.text).toContain("new notes");
});

test("Contacts hands a phone-only lead to intake, finds it and keeps its next step", async ({ page }) => {
  await page.goto("/app/contacts");
  await page.getByRole("button", { name: /Add contact/i }).first().click();
  await page.getByRole("dialog").locator('input[type=tel]').fill("+61400000123");
  await page.getByText("Add a phone-only lead").click();
  await expect(page.getByTestId("quick-add-phone")).toHaveValue("+61400000123");
  await page.getByTestId("quick-add-lead-submit").click();
  await expect(page.getByTestId("quick-add-phone")).toBeHidden();
  await page.goto("/app/contacts");
  await page.getByLabel("Search contacts", { exact: true }).fill("400000123");
  await expect(page.getByText("Nobody matches", { exact: true })).toBeVisible();
  await page.getByRole("combobox", { name: "Lead membership" }).selectOption("lead");
  const lead = page.locator("[data-crm-row]").filter({ hasText: "+61 400 000 123" });
  await expect(lead).toHaveCount(1);
  await lead.click();
  const actions = page.getByTestId("contact-actions");
  await expect(actions).toBeVisible();
  await expect(actions.getByRole("link", { name: "Call" })).toHaveAttribute("href", "tel:+61400000123");
  await expect(actions.getByText("Email")).toHaveCount(0);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await shot(page, "contact-" + width);
    await fits(actions.locator("button,a"));
  }
  await page.getByTestId("set-next-step").click();
  await page.getByLabel("What happens next").fill("Confirm details");
  await page.getByRole("button", { name: "Tomorrow", exact: true }).click();
  await expect(page.getByRole("button", { name: "Tomorrow", exact: true })).toHaveAttribute("aria-pressed", "true");
  const saving = page.waitForRequest(r => r.url().endsWith("/api/crm/next-step") && r.method() === "POST");
  await shot(page, "contact-follow-up");
  await page.getByRole("button", { name: "Set next step" }).click();
  expect((await saving).postDataJSON().due).toBe(new Date(Date.now() + 86400000).toISOString().slice(0, 10));
  await expect(page.getByTestId("next-step")).toContainText("Confirm details");
  await page.reload();
  await expect(page.getByTestId("next-step")).toContainText("Confirm details");
});

test("changing a branch omits its answer, records the response and creates one searchable lead", async ({ page, browser, baseURL }) => {
  const { id, slug } = await createForm(page, "page", false, true);
  const guest = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    await guest.goto("/f/" + slug);
    await guest.locator('[name="q_name"]').fill("Rae Lee");
    await expect(guest.locator('[name="q_notes"]')).toHaveCount(0);
    await guest.getByRole("radio", { name: /Growth/ }).click();
    await guest.locator('[name="q_notes"]').fill("Must not be sent");
    await guest.getByRole("radio", { name: /Starter/ }).click();
    await expect(guest.locator('[name="q_notes"]')).toHaveCount(0);
    await guest.locator('[name="q_email"]').fill("rae@example.org");
    await shot(guest, "public-intake");
    await guest.getByTestId("v2-submit-btn").click();
    await expect(guest.getByTestId("v2-form-completed")).toBeVisible();
  } finally { await guest.close(); }
  const results = await (await page.request.get("/api/forms/" + id + "/responses?limit=50&offset=0")).json();
  expect(results.total).toBe(1);
  expect(results.responses[0].answers).toMatchObject({ q_name: "Rae Lee", q_email: "rae@example.org", q_plan: "starter" });
  expect(results.responses[0].answers).not.toHaveProperty("q_notes");
  await expect.poll(async () => (await (await page.request.get("/api/crm/leads/contacts?q=rae%40example.org")).json()).total).toBe(1);
  await page.goto("/app/leads");
  await page.getByLabel("Search leads", { exact: true }).fill("rae@example.org");
  const lead = page.getByTestId("lead-inbox-list").getByRole("button", { name: /Rae Lee/ });
  await expect(lead).toHaveCount(1);
  await lead.click();
  await expect(page.getByTestId("lead-detail-panel")).toContainText("rae@example.org");
  await page.goto("/app/forms/" + id + "/edit");
  await page.getByTestId("studio-tab-results").click();
  await page.getByTestId("results-search-input").fill("unrelated");
  await expect(page.getByText("No matching responses")).toBeVisible();
  await page.getByRole("button", { name: "Show all responses" }).click();
  await page.getByRole("button", { name: "Favorite response", exact: true }).click();
  await expect(page.getByRole("button", { name: "Unfavorite response" })).toBeVisible();
  await page.getByRole("button", { name: /^Favorited \(/ }).click();
  await page.getByRole("button", { name: /Open response submitted/ }).press("Enter");
  await expect(page.getByTestId("submission-detail-drawer")).toContainText("rae@example.org");
  await fits(page.getByTestId("submission-actions").locator("button,a"));
  await shot(page, "submission-details");
  const close = page.getByRole("button", { name: "Close drawer" });
  await close.focus();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByTestId("submission-actions").getByRole("button", { name: "Move to Trash" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: /Open response submitted/ })).toBeFocused();
});

test("Docs saves title and body edits made during an earlier save before leaving", async ({ page }) => {
  const r = await page.request.post("/api/docs", { data: { title: "Planning", text: "Starting notes" } });
  const { doc } = await r.json();
  const path = "/api/docs/" + doc.id;
  await page.goto("/app/docs/" + doc.id);
  const title = page.getByLabel("Doc title", { exact: true });
  await expect(title).toHaveValue("Planning");
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**" + path, async route => {
    if (route.request().method() === "PATCH") await gate;
    await route.continue();
  });
  const saving = page.waitForRequest(req => req.method() === "PATCH" && req.url().endsWith(path));
  await title.fill("First title");
  await saving;
  try {
    await title.fill("Final title");
    const body = page.locator(".ProseMirror").first();
    await body.press("Control+End");
    await body.pressSequentially(" final words");
    await page.getByTestId("doc-bar").getByRole("link", { name: "Docs" }).click();
    await expect(page.getByRole("dialog", { name: /Saving changes/ })).toBeVisible();
  } finally { release(); }
  await expect(page).toHaveURL(/\/app\/docs$/);
  const latest = (await (await page.request.get(path)).json()).doc;
  expect(latest.title).toBe("Final title");
  expect(latest.text).toContain("final words");
});

test("a saved Docs version can be compared and restored on a phone", async ({ page }) => {
  const r = await page.request.post("/api/docs", { data: { title: "Brief", text: "Original message" } });
  const { doc } = await r.json();
  const path = "/api/docs/" + doc.id;
  expect((await page.request.post(path + "/versions", { data: { name: "Approved draft" } })).ok()).toBeTruthy();
  expect((await page.request.patch(path, { data: { text: "Revision" } })).ok()).toBeTruthy();
  await page.goto("/app/docs/" + doc.id);
  await expect(page.locator(".ProseMirror").first()).toHaveText("Revision");
  await page.getByTestId("doc-history-button").click();
  await expect(page.getByTestId("doc-version-save")).toHaveAccessibleName(/Save version/i);
  await page.getByTestId("doc-version-row").filter({ hasText: "Approved draft" }).click();
  await expect(page.getByTestId("doc-version-diff")).toContainText("Original message");
  await shot(page, "doc-diff");
  await page.getByTestId("doc-version-restore").click();
  await page.getByRole("dialog", { name: "Restore this version?" }).getByRole("button", { name: "Restore", exact: true }).click();
  await expect(page.locator(".ProseMirror").first()).toHaveText("Original message");
});

test("the contact directory reaches records after the first hundred and searches every page", async ({ page }) => {
  await page.goto("/app/contacts");
  await page.getByTestId("import-contacts").click();
  const csv = ["Name,Email", ...Array.from({ length: 101 }, (_, i) => {
    const code = String(i).padStart(3, "0");
    return "Person " + code + ",p" + code + "@example.org";
  })].join("\n");
  await page.getByTestId("import-file").setInputFiles({ name: "members.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(page.getByTestId("import-summary")).toContainText("101 ready to import");
  await page.getByTestId("import-run").click();
  await expect(page.getByTestId("import-result")).toContainText("101 added", { timeout: 60_000 });
  await page.getByRole("button", { name: "Done", exact: true }).click();
  const rows = page.locator("[data-crm-row]");
  await expect(rows.first()).toBeVisible();
  for (let n = 0; n < 4; n++) {
    await rows.last().scrollIntoViewIfNeeded();
    await expect.poll(() => rows.count()).toBeGreaterThanOrEqual(Math.min(100, (n + 2) * 24));
  }
  const more = page.getByRole("button", { name: /Load more contacts/ });
  await more.click();
  await expect(rows).toHaveCount(101);
  await expect(more).toHaveCount(0);
  await page.getByLabel("Search contacts", { exact: true }).fill("p100@example.org");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Person 100");
});

test("a checkpoint excludes hidden answers and a signed reminder restores in a fresh browser", async ({ page, browser, baseURL }) => {
  const { slug } = await createForm(page, "page", true, true, true);
  await page.goto("/f/" + slug);
  await page.locator('[name="q_name"]').fill("Rae");
  await page.getByRole("radio", { name: /Growth/ }).click();
  await page.locator('[name="q_notes"]').fill("Private old answer");
  await page.getByRole("radio", { name: /Starter/ }).click();
  await expect(page.getByText(/Continuing saves the answers above/)).toBeVisible();
  const saving = page.waitForResponse(r => r.url().endsWith("/v2/partial"));
  await page.getByTestId("v2-next-btn").click();
  const saved = await saving;
  expect(saved.request().postDataJSON().answers).toEqual({ q_name: "Rae", q_plan: "starter" });
  expect(saved.ok()).toBeTruthy();
  const { resumeUrl, reminderScheduled } = await saved.json();
  expect(reminderScheduled).toBe(false);
  expect(resumeUrl).toContain("#resume=fpt_");
  const guest = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 } });
  try {
    await guest.route("**/v2/partial/load", r => r.fulfill({ status: 503, json: { message: "Offline" } }), { times: 1 });
    await guest.goto(resumeUrl);
    await expect(guest.getByText(/Could not restore your answers/)).toBeVisible();
    await guest.getByRole("button", { name: "Try again" }).click();
    await expect(guest.locator('[name="q_name"]')).toHaveValue("Rae");
    await expect(guest.locator('[name="q_notes"]')).toHaveCount(0);
    await guest.getByTestId("v2-next-btn").click();
    await expect(guest.locator('[name="q_email"]')).toBeVisible();
  } finally { await guest.close(); }
});

for (const width of [390, 1280]) {
  test(`a response opens its exact contact, follow-up and selected Doc at ${width}`, async ({ page, browser, baseURL }) => {
    await page.setViewportSize({ width, height: 844 });
    const { id, slug } = await createForm(page, "page", false, true);
    const guest = await browser.newPage({ baseURL, viewport: { width, height: 844 } });
    try {
      await guest.goto("/f/" + slug);
      await guest.locator('[name="q_name"]').fill("Rae Lee");
      await guest.getByRole("radio", { name: /Growth/ }).click();
      await guest.locator('[name="q_notes"]').fill("Build a second workshop");
      await guest.locator('[name="q_email"]').fill("rae@example.org");
      await guest.getByTestId("v2-submit-btn").click();
      await expect(guest.getByTestId("v2-form-completed")).toBeVisible();
    } finally { await guest.close(); }
    const { responses } = await (await page.request.get(`/api/forms/${id}/responses`)).json();
    expect(responses).toHaveLength(1);
    const response = responses[0];
    expect(response.entityType).toBe("task");
    expect(response.contactId).toBeTruthy();
    const target = `/app/forms/${id}/edit?tab=results&response=${response.id}`;
    await page.goto(target);
    const actions = page.getByRole("region", { name: "Response actions" });
    await expect(actions.getByText("Open contact")).toHaveAttribute("href", "/app/contacts/" + response.contactId);
    await fits(actions.locator("a,button"));
    await actions.getByRole("button", { name: "Follow up" }).click();
    await actions.getByRole("button", { name: "Tomorrow" }).click();
    await shot(page, "follow-direct-" + width);
    await actions.getByRole("button", { name: "Set next step" }).click();
    await expect(actions.getByRole("status")).toContainText("Follow up on Project intake");
    await actions.getByRole("button", { name: "Create brief" }).click();
    await expect(actions.getByRole("button", { name: "Create Doc (0)" })).toBeDisabled();
    await actions.getByLabel("Doc title").fill("Rae Lee workshop brief");
    await actions.getByRole("checkbox", { name: "Your name" }).check();
    await actions.getByRole("checkbox", { name: "Growth goals" }).check();
    await shot(page, "create-brief-" + width);
    await actions.getByRole("button", { name: "Create Doc (2)" }).click();
    const brief = actions.getByRole("link", { name: /Open brief/ });
    await expect(brief).toBeVisible();
    const path = await brief.getAttribute("href");
    const { doc } = await (await page.request.get(path!.replace("/app/", "/api/"))).json();
    expect(doc.text).toContain("Build a second workshop");
    expect(doc.text).not.toContain("rae@example.org");
    for (const [linkedType, linkedId] of [["contact", response.contactId], ["task", response.entityId]]) {
      const linked = await (await page.request.get(`/api/docs?linkedType=${linkedType}&linkedId=${linkedId}`)).json();
      expect(linked.docs.map((d: { id: string }) => d.id)).toEqual([doc.id]);
    }
    await actions.getByText("Open contact").click();
    await expect(page.getByTestId("contact-name")).toContainText("Rae Lee");
    await expect(page.getByTestId("next-step")).toContainText("Follow up on Project intake");
    await page.getByRole("button", { name: /Linked Docs/ }).click();
    const linkedBrief = page.getByRole("link", { name: "Rae Lee workshop brief" });
    await expect(linkedBrief).toHaveAttribute("href", path!);
    await shot(page, "connected-contact-" + width);
    await page.locator(`a[href="${target}"]`).first().click();
    await expect(page.getByTestId("submission-detail-drawer")).toContainText("Build a second workshop");
    await page.getByRole("button", { name: "Close drawer" }).click();
    await expect(page).not.toHaveURL(/response=/);
    await page.goto(path!);
    await expect(page.locator(".ProseMirror").first()).toContainText("Build a second workshop");
    await shot(page, "brief-doc-" + width);
    await page.goto(target);
    await page.getByRole("button", { name: "Move to Trash" }).click();
    await expect(page.getByTestId("submission-detail-drawer")).not.toBeVisible();
    const timeline = await (await page.request.get(`/api/crm/timeline?type=contact&id=${response.contactId}&kinds=form`)).json();
    expect(timeline.items).toEqual([]);
  });
}

test("touch preview shows the next prompt without opening a keyboard on auto-advance", async ({ page }) => {
  const { id } = await createForm(page, "one_at_a_time", false, true);
  await page.goto(`/app/forms/${id}/edit`);
  await page.getByTestId("studio-preview-btn").tap();
  const preview = page.getByTestId("form-studio-full-preview");
  await preview.locator('[name="q_name"]').fill("Casey");
  await preview.getByTestId("v2-next-btn").tap();
  await preview.getByRole("radio", { name: /Growth/ }).tap();
  const next = preview.locator('[name="q_notes"]');
  await expect(next).toBeInViewport();
  await expect(next).not.toBeFocused();
  await next.tap();
  await expect(next).toBeFocused();
});

test("live preview explains conditional questions and jumps straight to editing one", async ({ page }) => {
  const { id } = await createForm(page, "page", false, true);
  await page.goto(`/app/forms/${id}/edit`);
  await page.getByTestId("studio-preview-btn").click();
  const path = page.getByTestId("preview-path");
  await path.locator("summary").click();
  await expect(path).toContainText("1 skipped");
  await expect(path).toContainText("Skipped by logic");
  await page.getByRole("radio", { name: /Growth/ }).click();
  await expect(path).toContainText("0 skipped");
  await page.getByRole("radio", { name: /Starter/ }).click();
  await expect(path).toContainText("1 skipped");
  await path.scrollIntoViewIfNeeded();
  await shot(page, "preview-path");
  await path.getByRole("button", { name: "Edit Growth goals" }).click();
  await expect(page.getByTestId("studio-tab-build")).toHaveAttribute("aria-selected", "true");
  const text = page.getByTestId("inspector-question-text");
  await expect(text).toHaveValue("Growth goals");
  const save = page.waitForResponse(r => r.url().endsWith("/v2/draft") && r.request().method() === "PUT");
  await text.fill("What would help you grow?");
  expect((await save).ok()).toBeTruthy();
  await page.reload();
  await page.getByTestId("studio-preview-btn").click();
  await path.locator("summary").click();
  await expect(path.getByRole("button", { name: "Edit What would help you grow?" })).toBeVisible();
  expect((await (await page.request.get(`/api/forms/${id}/responses`)).json()).total).toBe(0);
});

test("email-only matches require review before contact actions and retain an existing follow-up", async ({ page, browser, baseURL }) => {
  const { id, slug } = await createForm(page, "page", false, true);
  for (const name of ["Alex One", "Alex Two"]) {
    const guest = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true });
    try {
      await guest.goto("/f/" + slug);
      await guest.locator('[name="q_name"]').fill(name);
      await guest.getByRole("radio", { name: /Starter/ }).click();
      await guest.locator('[name="q_email"]').fill("same@example.org");
      await guest.getByTestId("v2-submit-btn").click();
      await expect(guest.getByTestId("v2-form-completed")).toBeVisible();
    } finally { await guest.close(); }
  }
  const rows = async () => (await (await page.request.get(`/api/forms/${id}/responses`)).json()).responses;
  const [pending, original] = await rows();
  expect(original.contactId).toBeTruthy();
  expect(pending.contactId).toBeNull();
  expect(pending.reviewContactId).toBeTruthy();
  const followUpAt = "2039-12-19T00:10:00.000Z";
  // Regression for a reminder saved by an older mobile build before review.
  expect((await page.request.put(`/api/crm/leads/contacts/${pending.reviewContactId}/follow-up`,
    { data: { followUpAt } })).ok()).toBe(true);
  const path = `/app/forms/${id}/edit?tab=results&response=${pending.id}`;
  await page.goto(path);
  const review = page.getByRole("link", { name: "Review duplicate" });
  await expect(review).toBeVisible();
  await expect(page.getByRole("link", { name: "Open contact" })).toHaveCount(0);
  await review.click();
  await expect(page.getByTestId("dedupe-review-list")).toContainText("Alex Two");
  await page.getByRole("button", { name: "Merge into existing" }).click();
  await expect.poll(async () => (await rows()).map((r: {contactId: string}) => r.contactId))
    .toEqual([original.contactId, original.contactId]);
  const { contact } = await (await page.request.get("/api/contacts/" + original.contactId)).json();
  expect(contact.followUpAt).toBe(followUpAt);
  await page.goto(path);
  await expect(page.getByRole("link", { name: "Open contact" })).toHaveAttribute("href", "/app/contacts/" + original.contactId);
});

test("question analytics opens the exact field after a respondent validation error", async ({ page, browser, baseURL }) => {
  const { id, slug } = await createForm(page, "page", false, true);
  const guest = await browser.newPage({ baseURL });
  try {
    await guest.goto("/f/" + slug);
    await guest.locator('[name="q_name"]').fill("Rae");
    await guest.getByRole("radio", { name: /Starter/ }).click();
    const recorded = guest.waitForResponse(r => r.url().endsWith("/v2/telemetry") &&
      r.request().postDataJSON()?.fieldId === "q_email", { timeout: 8000 });
    await guest.getByTestId("v2-submit-btn").click();
    expect((await recorded).ok()).toBeTruthy();
  } finally { await guest.close(); }
  await page.goto(`/app/forms/${id}/edit?tab=results`);
  await page.getByRole("tab", { name: "Analytics" }).click();
  const chart = page.getByTestId("analytics-dropoff-waterfall");
  await expect(chart).toContainText("1 validation error");
  const counts = await (await page.request.get(`/api/forms/${id}/v2/telemetry`)).json();
  expect(counts.dropOff).toMatchObject({ views: 1, starts: 1, completions: 0 });
  expect(counts.dropOff.reachByField).toHaveLength(3);
  expect(counts.dropOff.reachByField.every((r: { reached: number }) => r.reached === 1)).toBe(true);
  await expect(chart.getByRole("button", { name: "Edit Growth goals" })).toBeVisible();
  const edit = chart.getByRole("button", { name: "Edit Work email" });
  await edit.scrollIntoViewIfNeeded();
  await shot(page, "analytics-path");
  await edit.click();
  await expect(page.getByTestId("inspector-question-text")).toHaveValue("Work email");
});
