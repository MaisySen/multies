
import { test, expect, type Page } from "@playwright/test";

test.use({ timezoneId: "America/Los_Angeles", viewport: { width: 1280, height: 900 } });
let sequence = 0;

async function signup(page: Page) {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Tasks regression");
  await page.getByLabel("Work email").fill(`tasks-regress-${Date.now()}-${++sequence}@example.com`);
  await page.getByLabel("Password", { exact: true }).fill("a-strong-password");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/app(?:\/|$)/, { timeout: 20_000 });
  const response = await page.request.post("/api/projects", { data: { name: "Schedule regression" } });
  expect(response.status()).toBe(201);
  return (await response.json()).project.id as string;
}

async function addTask(page: Page, data: Record<string, unknown>) {
  const response = await page.request.post("/api/tasks", { data });
  expect(response.status()).toBe(201);
  return (await response.json()).task as { id: string; title: string };
}

const taskDetails = (page: Page) => page.getByRole("complementary", { name: "Task details" }).or(page.getByRole("dialog", { name: "Task" })).first();

for (const smart of [false, true]) {
  test(`weekly uses the task due Tuesday in the ${smart ? "smart" : "classic"} picker`, async ({ page }) => {
    const projectId = await signup(page);
    const task = await addTask(page, { projectId, title: "Tuesday release", due: "2027-01-12" });
    await page.route("**/api/config", async (route) => {
      const headers = await route.request().allHeaders();
      delete headers["if-none-match"];
      const response = await route.fetch({ headers });
      await route.fulfill({ response, json: { ...await response.json(), tasksPlus: smart } });
    });
    await page.goto(`/app/tasks?task=${task.id}`);
    const panel = taskDetails(page);
    const repeat = panel.getByRole("combobox", { name: "Repeat", exact: true });
    await expect(repeat).toBeVisible();
    await expect(repeat.locator("option[value=weekdays]")).toHaveCount(smart ? 1 : 0);
    const saved = page.waitForResponse((r) => r.url().endsWith(`/api/tasks/${task.id}`) && r.request().method() === "PATCH");
    await repeat.selectOption("weekly");
    await expect(panel.getByRole("button", { name: "Tue", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(panel.getByRole("button", { name: "Mon", exact: true })).toHaveAttribute("aria-pressed", "false");
    expect((await (await saved).json()).task.repeat.weekdays).toEqual([2]);
    await panel.getByRole("button", { name: "Mark as done" }).click();
    await expect.poll(async () => {
      const { tasks } = await (await page.request.get(`/api/tasks?projectId=${projectId}`)).json();
      return tasks.find((t: { id: string; title: string }) => t.id !== task.id && t.title === task.title)?.due;
    }).toBe("2027-01-19T00:00:00.000Z");
  });
}

test("a short stopped timer shows the same seconds on its task and Timesheet", async ({ page }) => {
  const projectId = await signup(page);
  const task = await addTask(page, { projectId, title: "Short timer regression" });
  await page.goto(`/app/tasks?task=${task.id}`);
  const panel = taskDetails(page);
  await panel.getByTestId("timer-start").click();
  await expect(panel.getByTestId("timer-stop")).toContainText(/0:0[2-9]/);
  const stopped = page.waitForResponse((r) => r.url().endsWith("/api/time/stop") && r.request().method() === "POST");
  await panel.getByTestId("timer-stop").click();
  const seconds = (await (await stopped).json()).entry.seconds as number;
  expect(seconds).toBeGreaterThan(0);
  expect(seconds).toBeLessThan(60);
  await expect(panel.getByText(`${seconds}s logged`)).toBeVisible();
  await page.goto("/app/time");
  await expect(page.getByTestId("timesheet-total")).toHaveText(`${seconds}s`);
  await page.getByRole("tab", { name: "Day" }).click();
  await expect(page.getByTestId("day-timeline").getByText(`${seconds}s`, { exact: true })).toBeVisible();
});

test("goals can be edited or deleted without deleting their child goals", async ({ page }) => {
  await signup(page);
  const response = await page.request.post("/api/goals", { data: { name: "Old goal", due: "2027-01-12", description: "Old description" } });
  expect(response.status()).toBe(201);
  const parentId = (await response.json()).goal.id as string;
  const child = await page.request.post("/api/goals", { data: { name: "Keep this child", parentId } });
  expect(child.status()).toBe(201);
  await page.goto("/app/goals");
  const goal = page.getByTestId("goal").filter({ has: page.getByRole("heading", { name: "Old goal", exact: true }) });
  await goal.getByRole("button", { name: "Edit goal", exact: true }).first().click();
  const edit = page.getByRole("dialog", { name: "Edit goal", exact: true });
  await expect(edit.getByLabel("Due date (optional)")).toHaveValue(/^(?:01\/12\/2027|12\/01\/2027|2027-01-12)$/);
  await edit.getByLabel("Goal", { exact: true }).fill("New goal title");
  await edit.getByLabel("Description (optional)").fill("Updated description");
  await edit.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("heading", { name: "New goal title", exact: true })).toBeVisible();
  await expect(page.getByText("Updated description", { exact: true })).toBeVisible();
  const updated = page.getByTestId("goal").filter({ has: page.getByRole("heading", { name: "New goal title", exact: true }) });
  await updated.getByRole("button", { name: "Delete goal", exact: true }).first().click();
  const deletion = page.getByRole("dialog", { name: 'Delete "New goal title"?' });
  await deletion.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(updated).toBeVisible();
  await updated.getByRole("button", { name: "Delete goal", exact: true }).first().click();
  await deletion.getByRole("button", { name: "Delete goal", exact: true }).click();
  await expect(updated).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Keep this child", exact: true })).toBeVisible();
  const data = await (await page.request.get("/api/goals")).json();
  expect(data.goals.find((g: { name: string }) => g.name === "Keep this child").parentId).toBeNull();
});

test("task details expose custom fields, and calendar and automations have usable navigation", async ({ page }) => {
  const projectId = await signup(page);
  const task = await addTask(page, { projectId, title: "Fields regression" });
  await page.goto(`/app/tasks?project=${projectId}&task=${task.id}`);
  const fields = taskDetails(page).getByRole("region", { name: "Custom fields" });
  await expect(fields).toContainText("This project has no custom fields for tasks yet.");
  await fields.getByRole("button", { name: "Manage fields" }).click();
  const manager = page.getByRole("dialog", { name: "Custom fields" });
  await manager.getByLabel("New field name").fill("Review owner");
  await manager.getByRole("button", { name: "Add field" }).click();
  await expect(manager.getByLabel("Name of Review owner")).toBeVisible();
  await manager.getByRole("button", { name: "Close", exact: true }).click();
  await expect(fields.getByText("Review owner", { exact: true })).toBeVisible();

  await page.goto(`/app/tasks?project=${projectId}&view=calendar`);
  const calendar = page.getByTestId("task-calendar");
  const title = calendar.locator(".mm-fc-title");
  await expect(title).not.toBeEmpty();
  const thisMonth = await title.textContent();
  await calendar.getByRole("button", { name: /previous/i }).click();
  await expect(title).not.toHaveText(thisMonth!);
  await calendar.getByRole("button", { name: "Today", exact: true }).click();
  await expect(title).toHaveText(thisMonth!);
  await expect(calendar.getByRole("button", { name: "Today", exact: true })).toBeEnabled();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  const today = calendar.getByTestId("calendar-agenda");
  await today.getByRole("button", { name: "Today", exact: true }).click();
  await expect(today.getByRole("region", { name: "Today", exact: true })).toBeFocused();
  await page.getByTestId("project-actions").click();
  await page.getByRole("menuitem", { name: "Automations" }).click();
  await expect(page).toHaveURL(/\/app\/automations/);
});
