import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test("Workspace AI completes a personal task summary; My Work opens a model-free brief", async ({ page, baseURL }) => {
  const headers = { origin: new URL(baseURL!).origin };
  const post = async (path: string, data: unknown) => {
    const res = await page.request.post(`/api/${path}`, { headers, data });
    expect(res.ok(), `${path} returned ${res.status()}`).toBeTruthy();
    return res.json();
  };
  await post("auth/sign-up/email", {
    email: `brief-${randomUUID()}@example.com`,
    name: "Taylor",
    password: randomUUID(),
  });
  await page.request.patch("/api/account/preferences", { headers, data: { timezone: "UTC", locale: "en" } });
  const me = await (await page.request.get("/api/account/me")).json();
  const project = (await post("projects", { name: "Orchard" })).project;
  const task = (await post("tasks", {
    title: "Pack apples for delivery",
    assigneeId: `member:${me.user.id}`,
    projectId: project.id,
    due: new Date(Date.now() - 2 * 86_400_000).toISOString(),
  })).task;
  await post("tasks", {
    title: "Unassigned work",
    projectId: project.id,
    due: new Date(Date.now() - 2 * 86_400_000).toISOString(),
  });

  await page.goto("/app/ai");
  await expect(page.getByRole("button", { name: "Workspace", exact: true })).toHaveAttribute("aria-pressed", "true", { timeout: 20_000 });
  await page.getByTestId("ask-box").fill("Summarise my tasks");
  await page.getByTestId("ask-submit").click();
  const answer = page.getByTestId("ask-answer");
  await expect(answer).toHaveAttribute("data-status", "answered", { timeout: 15_000 });
  await expect(answer).toContainText("Pack apples for delivery");
  await expect(answer).not.toContainText(/query_tasks\(|wait for the response|Unassigned work|Local lookup · No model/);
  await expect(answer.getByRole("link", { name: /Pack apples for delivery/ }).first()).toHaveAttribute("href", `/app/tasks?task=${task.id}`);
  await page.getByTestId("topbar-ai-sidecar").click();
  const sidecar = page.getByTestId("ai-sidecar");
  await expect(sidecar.getByTestId("ai-sidecar-usage")).toContainText(/\d+ of \d+ built-in Workspace AI questions left today/);
  await page.keyboard.press("Escape");
  const usageBefore = (await (await page.request.get("/api/ask/state")).json()).usage;
  const aiRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /^\/api\/ask(?:\/stream)?\/?$/.test(new URL(request.url()).pathname)) aiRequests.push(request.url());
  });
  await page.goto("/app/my-work");
  await page.getByTestId("mywork-ai-brief").click();
  const brief = page.getByRole("dialog", { name: "My Work brief" });
  await expect(brief).toBeVisible();
  await expect(brief).toContainText("No AI model used");
  const results = brief.getByTestId("mywork-brief-result");
  for (const label of ["Overdue tasks", "Tasks due today", "Pending approvals", "Upcoming meetings today", "Unread mail"]) {
    await expect(results).toContainText(label);
  }
  await expect(results).toContainText("Pack apples for delivery");
  await expect(results).not.toContainText(/Unassigned work|query_tasks\(/);
  await expect(results.getByRole("link", { name: "Pack apples for delivery" })).toHaveAttribute("href", new RegExp(`task=${task.id}$`));
  await brief.getByRole("button", { name: "Done" }).click();
  await expect(brief).toBeHidden();
  await expect(page.getByTestId("mywork-ai-brief")).toBeFocused();
  expect(aiRequests).toEqual([]);
  expect((await (await page.request.get("/api/ask/state")).json()).usage).toEqual(usageBefore);
});
