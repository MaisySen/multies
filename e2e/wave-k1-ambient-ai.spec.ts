import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

let visitor = 0;
const ip = () => `10.201.${test.info().workerIndex % 200}.${++visitor}`;

async function axe(page: Page, label: string) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  const bad = violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(bad.map((v) => `${label}: ${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(", ")}`)).toEqual([]);
}

test("Wave K1: Cmd+. AI sidecar, My Work AI Brief, Doc BubbleMenu (+ Task & Ask AI), /ai slash writer, and width toggle", async ({ browser }) => {
  test.setTimeout(45_000);
  const base = test.info().project.use.baseURL!;
  const ctx = await browser.newContext({
    baseURL: base,
    viewport: { width: 1280, height: 860 },
    timezoneId: "UTC",
    colorScheme: "light",
    extraHTTPHeaders: process.env.E2E_BASE_URL ? {} : { "x-forwarded-for": ip() },
  });
  const page = await ctx.newPage();
  const headers = { origin: new URL(base).origin };
  const tag = Math.random().toString(36).slice(2, 8);

  try {
    expect((await page.request.post("/api/auth/sign-up/email", {
      data: { name: "Ada Founder", email: `ada-k1-${tag}@example.com`, password: "a-strong-password" },
      headers,
    })).status()).toBe(200);
    await page.request.patch("/api/account/preferences", { data: { timezone: "UTC", locale: "en" }, headers });

    // Configure fake OpenAI key so POST /api/ai/doc-assist runs end-to-end against AI_FAKE=1.
    const keyRes = await page.request.put("/api/ai/key", {
      data: { provider: "openai", apiKey: "sk-test-0123456789abcdefWXYZ" },
      headers,
    });
    expect(keyRes.status()).toBe(200);

    await page.request.post("/api/projects", { data: { name: "Launch", key: "LNC" }, headers });
    const createdDoc = await (await page.request.post("/api/docs", {
      data: { title: "Kestrel Launch Plan", text: "Schedule kickoff meeting with design team by Friday" },
      headers,
    })).json();
    const docId = createdDoc.doc.id as string;

    // 1. Open Doc, toggle Full Width, verify persistence across reload.
    await page.goto(`/app/docs/${docId}`);
    const widthBtn = page.getByTestId("doc-width-toggle");
    await expect(widthBtn).toBeVisible({ timeout: 20_000 });
    await expect(widthBtn).toHaveAttribute("aria-pressed", "false");
    await widthBtn.click();
    await expect(widthBtn).toHaveAttribute("aria-pressed", "true");
    await page.reload();
    await expect(page.getByTestId("doc-width-toggle")).toHaveAttribute("aria-pressed", "true", { timeout: 20_000 });

    // 2. Open ambient Cmd+. AI Sidecar from topbar / shortcut, check auto-context chip & answer + axe.
    const topbarAi = page.getByTestId("topbar-ai-sidecar");
    await expect(topbarAi).toBeVisible();
    await page.keyboard.press("Control+.");
    const sidecar = page.getByTestId("ai-sidecar");
    await expect(sidecar).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("ai-sidecar-scope")).toContainText("Kestrel Launch Plan");
    await axe(page, "ai sidecar on doc");

    await page.getByTestId("ai-sidecar-input").fill("Summarize this doc");
    await page.getByTestId("ai-sidecar-send").click();
    await expect(sidecar.getByTestId("ai-sidecar-answer-mode")).toHaveText("Workspace AI · openai", { timeout: 20_000 });
    await expect(sidecar.getByTestId("ai-sidecar-answer-sources")).toHaveText(/\d+ cited sources?/);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("ai-sidecar")).toHaveCount(0);

    // 3. Selection BubbleMenu: + Task and inline Ask AI.
    const prose = page.locator(".mm-prose").first();
    await prose.locator("p").first().click();
    await page.keyboard.press("Control+a");
    const bubble = page.getByTestId("doc-bubble-menu");
    await expect(bubble).toBeVisible({ timeout: 10_000 });

    await page.getByTestId("bubble-create-task").click();
    await expect(page.getByText(/Created [A-Z0-9]+-\d+/)).toBeVisible({ timeout: 15_000 });
    await prose.locator("p").first().click();
    await page.keyboard.press("Control+a");
    await expect(bubble).toBeVisible({ timeout: 10_000 });
    await page.getByTestId("bubble-ask-ai").click({ timeout: 5000 });
    await expect(page.getByTestId("bubble-ai-panel")).toBeVisible();
    await page.getByTestId("bubble-ai-panel").getByRole("button", { name: "Improve writing" }).click();
    await expect(page.getByTestId("bubble-ai-preview")).toBeVisible({ timeout: 15_000 });
    await page.getByTestId("bubble-ai-replace").click();
    await expect(page.getByTestId("doc-bubble-menu")).toHaveCount(0);

    // 4. Slash menu /ai writer.
    await prose.click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/ai");
    await expect(page.getByTestId("slash-ai")).toBeVisible({ timeout: 10_000 });
    await page.keyboard.press("Enter");
    const inlineAi = page.getByTestId("doc-inline-ai");
    await expect(inlineAi).toBeVisible({ timeout: 10_000 });
    await page.getByTestId("doc-inline-ai-input").fill("Draft release checklist");
    await page.getByTestId("doc-inline-ai-go").click();
    await expect(page.getByTestId("doc-inline-ai-preview")).toBeVisible({ timeout: 15_000 });
    await page.getByTestId("doc-inline-ai-insert").click();
    await expect(page.getByTestId("doc-inline-ai")).toHaveCount(0);

    // 5. My Work displays a live-record brief without asking a model.
    await page.goto("/app/my-work");
    const briefBtn = page.getByTestId("mywork-ai-brief");
    await expect(briefBtn).toBeVisible({ timeout: 20_000 });
    await briefBtn.click();
    await expect(page.getByRole("dialog", { name: "My Work brief" })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("mywork-brief-result")).toContainText("Overdue tasks");
    await expect(page.getByTestId("ai-sidecar")).toHaveCount(0);
    await page.keyboard.press("Escape");
  } finally {
    await ctx.close();
  }
});
