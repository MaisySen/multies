import { expect, test, type Page } from "@playwright/test";

const base = () => new URL(test.info().project.use.baseURL!).origin;
const headers = () => ({ origin: base() });

async function newOwner(page: Page) {
  const email = `qa-workspace-ai-${Date.now()}-${test.info().workerIndex}@example.test`;
  const signup = await page.request.post("/api/auth/sign-up/email", {
    headers: headers(), data: { name: "QA Owner", email, password: "a-local-test-password" },
  });
  expect(signup.status()).toBe(200);
  const onboarded = await page.request.post("/api/account/onboarding", {
    headers: headers(), data: { name: "QA Owner", company: "QA Workspace", country: "AU", timezone: "UTC", workspaceTimezone: "UTC", locale: "en" },
  });
  expect(onboarded.status()).toBe(200);
}

test("agent inbox displays the real shared domain and creates no credential", async ({ page }) => {
  await newOwner(page);
  await page.goto("/app/agents");
  await page.getByRole("button", { name: "New agent inbox" }).first().click();
  const make = page.getByRole("dialog", { name: "New agent inbox" });
  const fallback = process.env.FREE_MAIL_DOMAIN?.toLowerCase() ?? "free.multies.test";
  await expect(make.getByRole("combobox", { name: "Domain" })).toContainText(fallback);
  await expect(make.getByText("Multies hosts this address for you.")).toBeVisible();
  await make.getByLabel("Agent name").fill("QA housekeeper");
  const created = page.waitForResponse((r) => r.url().endsWith("/api/agents") && r.request().method() === "POST");
  await make.getByRole("button", { name: "Create inbox" }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  const result = await response.json();
  expect(result.agent.address.endsWith(`@${fallback}`)).toBe(true);
  expect(result.apiKey).toBeNull();
  await expect(page.getByText("No key was created.", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Open agent" }).click();
  await expect(page.getByText("No keys. Create one to connect the agent.")).toBeVisible();
  expect((await (await page.request.get(`/api/agents/${result.agent.id}/keys`)).json()).keys).toEqual([]);
});

test("Team AI Try it announces progress, shows the actual draft and renders clean run metadata", async ({ page }) => {
  await newOwner(page);
  const key = await page.request.put("/api/ai/key", {
    headers: headers(), data: { provider: "openai", apiKey: ["local", "fixture", "not", "a", "key"].join("-") },
  });
  expect(key.status()).toBe(200);
  const instruction = await page.request.post("/api/team-ai/instructions", {
    headers: headers(), data: { name: "QA one-sentence preview", body: "Write one sentence about our pricing launch." },
  });
  expect(instruction.status()).toBe(201);
  const { id } = await instruction.json();
  // Hold delivery of the real local route response so progress can be asserted without depending on model latency.
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**/api/team-ai/instructions/${id}/run`, async (route) => {
    const response = await route.fetch();
    await hold;
    await route.fulfill({ response });
  });
  await page.goto("/app/settings/team-ai?tab=instructions");
  try {
    await page.getByRole("button", { name: "Try it", exact: true }).click();
    await expect(page.getByRole("button", { name: "Running…" })).toBeDisabled();
    await expect(page.getByText("Preparing a draft for QA one-sentence preview…")).toBeVisible();
  } finally { release(); }
  await expect(page.getByRole("dialog", { name: "Draft" })).toBeVisible();
  await expect(page.getByTestId("try-result")).toHaveText("The team agreed to ship the new pricing page this week.");
  await page.goto("/app/settings/team-ai?tab=runs");
  const row = page.getByTestId("run-list").getByRole("listitem").filter({ hasText: "QA one-sentence preview" });
  await expect(row).toContainText(/Try · QA Owner · /);
  await expect(row).not.toContainText(/Try\s+,/);
});

test("Team AI Try it discloses fallback outside the copyable draft", async ({ page }) => {
  await newOwner(page);
  const key = await page.request.put("/api/ai/key", {
    headers: headers(), data: { provider: "openai", apiKey: ["local", "fixture", "not", "a", "key"].join("-") },
  });
  expect(key.status()).toBe(200);
  const instruction = await page.request.post("/api/team-ai/instructions", {
    headers: headers(), data: { name: "QA fallback preview", body: "Write one sentence about our pricing launch." },
  });
  expect(instruction.status()).toBe(201);
  const { id } = await instruction.json();
  const draft = "The team agreed to ship the new pricing page this week.";
  const fallbackMessage = "Built-in AI wrote this because OpenAI refused your workspace's AI key. An admin can fix it in Settings, AI.";
  // The route's refusal handling is exercised with a synthetic 401 in QUAL1; here we exercise the dialog and copy control.
  await page.route(`**/api/team-ai/instructions/${id}/run`, (route) => route.fulfill({
    json: { status: "done", result: `${draft}\n\n${fallbackMessage}`, fallbackReason: "key_refused", preview: { draft, fallbackMessage } },
  }));
  await page.addInitScript(() => {
    Object.defineProperty(navigator.clipboard, "writeText", { value: async (value: string) => sessionStorage.setItem("teamai-test-copy", value) });
  });
  await page.goto("/app/settings/team-ai?tab=instructions");
  await page.getByRole("button", { name: "Try it", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Draft" });
  await expect(dialog.getByTestId("try-result")).toHaveText(draft);
  await expect(dialog.getByText(fallbackMessage, { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: /copy/i }).click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("teamai-test-copy"))).toBe(draft);
});

test("Automation Runs records matching rule activity without counting unrelated activity or Team AI", async ({ page }) => {
  await newOwner(page);
  const project = await page.request.post("/api/projects", { headers: headers(), data: { name: "QA workflow project" } });
  expect(project.status()).toBe(201);
  const { project: { id: projectId } } = await project.json();
  const create = async (name: string, condition: string) => page.request.post("/api/automations", {
    headers: headers(), data: { name, trigger: "task_created", conditions: { projectId, priority: condition }, action: "add_label", actionConfig: { label: "qa-workflow" } },
  });
  expect((await create("QA matching rule", "high")).status()).toBe(201);
  expect((await create("QA other rule", "low")).status()).toBe(201);

  await page.goto("/app/automations/runs");
  await expect(page.getByText("No rule activity yet")).toBeVisible();
  await expect(page.getByRole("link", { name: "Team AI run log" })).toHaveAttribute("href", "/app/settings/team-ai?tab=runs");
  const task = await page.request.post("/api/tasks", { headers: headers(), data: { title: "QA matching event", projectId, priority: "high" } });
  expect(task.status()).toBe(201);
  await expect.poll(async () => {
    const ruleList = await (await page.request.get("/api/automations")).json();
    return ruleList.automations.map(({ name, runCount }: { name: string; runCount: number }) => [name, runCount]);
  }).toEqual(expect.arrayContaining([["QA matching rule", 1], ["QA other rule", 0]]));
  await page.getByRole("button", { name: "Refresh rule activity" }).click();
  const activity = page.getByRole("region", { name: "Rule activity" });
  await expect(activity).toContainText("QA matching rule");
  await expect(activity).toContainText("1 run");
  await expect(activity).not.toContainText("QA other rule");
  await expect(page.getByText("No flow runs yet")).toBeVisible();
});
