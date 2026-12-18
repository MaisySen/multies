import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";

// Signup and writes are restricted to the local test server. No existing workspace is required.
test("workspace search, tab navigation and contextual actions at desktop and phone widths", async ({ browser, baseURL }) => {
  test.skip(!baseURL || !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname));
  test.setTimeout(240_000);
  const context = await browser.newContext({ baseURL, hasTouch: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  const headers = { origin: new URL(baseURL!).origin };
  const create = async (path: string, data: object) => {
    const response = await page.request.post("/api/" + path, { headers, data });
    expect(response.ok(), path + " " + response.status()).toBe(true);
  };
  try {
    await create("auth/sign-up/email", { name: "Test owner", email: `ux-${crypto.randomUUID()}@example.com`, password: crypto.randomUUID() });
    await page.request.patch("/api/account/preferences", { headers, data: { locale: "en", timezone: "UTC" } });
    const { projects } = await (await page.request.get("/api/projects")).json();
    const projectId = projects[0].id;
    await create("tasks", { title: "Check delivery", projectId });
    await create("forms", { name: "Supplier intake", target: "task", fields: [{ label: "Name", type: "text", required: true }] });
    await create("contacts", { name: "Operations", email: "ops@example.org" });
    await create("docs", { title: "Release guide", text: "LongWord".repeat(16) });
    for (const width of [390, 1280, 320, 768]) {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ colorScheme: width === 320 || width === 768 ? "dark" : "light" });
      await page.goto("/app/contacts");
      const search = page.getByLabel("Search contacts", { exact: true });
      await search.fill("nonexistent");
      await expect(page.getByText("Nobody matches")).toBeVisible();
      await page.getByTestId("contacts-tab-people").press("ArrowRight");
      await expect(page.getByLabel("Search companies", { exact: true })).toHaveValue("");
      if (width === 1280) {
        await expect(page.getByTestId("breadcrumbs")).toContainText("Companies");
        await expect(page.getByTestId("context-sidebar").getByRole("link", { name: "Companies" })).toBeVisible();
      }
      await page.getByTestId("contacts-tab-companies").press("Home");
      await expect(search).toHaveValue("nonexistent");
      await page.getByRole("button", { name: "Clear search", exact: true }).click();
      await expect(search).toBeFocused();
      await expect(page.getByText("Operations", { exact: true }).first()).toBeVisible();
      await checkLayout(page, "contacts", width);

      await page.goto("/app/docs");
      const docs = page.getByTestId("doc-list");
      await expect(docs).toContainText("Release guide");
      await page.getByLabel("Search docs", { exact: true }).fill("nonexistent");
      await page.getByRole("button", { name: "Clear search", exact: true }).click();
      await expect(docs).toBeVisible();
      if (width === 1280) await expect(page.getByRole("treeitem", { name: "Release guide" })).toBeVisible();
      const intro = page.locator("#main .ds-page-header p").first();
      expect((await intro.boundingBox())!.width).toBeGreaterThanOrEqual(270);
      await checkLayout(page, "docs", width);

      await page.goto("/app/forms");
      const form = page.getByTestId("form-row").filter({ hasText: "Supplier intake" });
      await expect(form.getByRole("button", { name: /Copy link.*Supplier intake/i })).toBeVisible();
      await page.getByTestId("forms-search-input").fill("nonexistent");
      await page.getByTestId("forms-view-active").press("ArrowRight");
      await expect(page.getByTestId("forms-view-trash")).toHaveAttribute("aria-selected", "true");
      await expect(page.getByText("No matching forms", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Clear search", exact: true }).click();
      await expect(page.getByText("Trash is empty", { exact: true })).toBeVisible();
      await page.getByTestId("forms-view-trash").press("ArrowLeft");
      for (const layout of ["grid", "list"]) {
        await page.getByTestId("forms-layout-" + layout).click();
        await expect(form.getByRole("button", { name: /Embed and score.*Supplier intake/ })).toBeVisible();
        await checkLayout(page, "forms-" + layout, width);
      }

      await page.goto(`/app/tasks?view=board&project=${projectId}`);
      await expect(page.getByRole("button", { name: "Set a due date for Check delivery" })).toBeVisible();
      await expect(page.getByRole("button", { name: /Assign .*Check delivery/ })).toBeVisible();
      const status = page.getByTestId("column-pill").first().locator("span").last();
      expect(await status.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);
      await checkLayout(page, "tasks", width);
      const query = page.getByRole("combobox", { name: "Search tasks", exact: true });
      await query.fill("assi");
      const suggestions = page.locator("#task-query-suggestions");
      await expect(suggestions).toBeVisible();
      const popup = (await suggestions.boundingBox())!;
      expect(popup.x + popup.width).toBeLessThanOrEqual(width);
      await query.press("Escape");
      await page.goto("/app/one-inbox");
      await expect(page.getByTestId("one-lane-important")).toBeVisible();
      await checkLayout(page, "inbox", width);
      if (width === 1280) {
        const sidebar = page.getByTestId("context-sidebar");
        for (const path of ["lobby", "spaces"]) await expect(sidebar.locator(`a[href="/app/${path}"]`)).toHaveCount(1);
        await checkLayout(page, "navigation", width);
        const toggle = sidebar.getByRole("button", { name: "Spaces", exact: true });
        await toggle.click();
        await expect(sidebar.getByTestId("sidebar-spaces")).toHaveCount(0);
        await expect(sidebar.locator('a[href="/app/spaces"]')).toHaveCount(1);
        await toggle.click();
      } else {
        const menu = width < 768 ? page.getByTestId("tab-more") : page.getByRole("button", { name: "Open navigation" });
        await menu.click();
        const sheet = page.getByTestId("more-sheet");
        const formsLink = sheet.locator('a[href="/app/forms"]');
        await expect(formsLink).toBeInViewport();
        await checkLayout(page, "navigation", width);
        const docsTile = sheet.getByTestId("more-tile-docs");
        await docsTile.click();
        await page.getByTestId("more-back").click();
        await expect(docsTile).toBeFocused();
        await formsLink.click();
        await expect(page.getByTestId("form-row")).toBeVisible();
        await menu.click();
        await sheet.locator('a[href="/app/one-inbox"]').click();
        await expect(page.getByTestId("one-lane-important")).toBeVisible();
        await expect(sheet).toHaveCount(0);
      }
    }
  } finally {
    await context.close();
  }
});

test("dense boards and libraries keep the last record reachable and combine search requests", async ({ page, baseURL }) => {
  test.skip(!baseURL || !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname));
  test.setTimeout(180_000);
  const headers = { origin: new URL(baseURL!).origin };
  const create = async (path: string, data: object) => {
    const response = await page.request.post("/api/" + path, { headers, data });
    expect(response.ok(), path + " " + response.status()).toBe(true);
  };
  await create("auth/sign-up/email", { name: "QA owner", email: `dense-${crypto.randomUUID()}@example.com`, password: crypto.randomUUID() });
  await page.request.patch("/api/account/preferences", { headers, data: { locale: "en", timezone: "UTC" } });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { projects: [project] } = await (await page.request.get("/api/projects")).json();
  const size = 32;
  for (let i = 0; i < size; i++) {
    const title = "Operations " + i;
    await create("tasks", { title, projectId: project.id, statusId: project.statuses[0].id });
    await create("contacts", { name: title, email: `ops${i}@example.org` });
    await create("docs", { title, text: "Record for a scroll check." });
    await create("forms", { name: title, target: "task", fields: [{ label: "Name", type: "text", required: true }] });
  }
  const searches: string[] = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (/^\/api\/(contacts|crm\/contacts|docs)$/.test(url.pathname) && url.searchParams.has("q")) searches.push(url.searchParams.get("q")!);
  });
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/app/tasks?view=board&project=${project.id}`);
    const column = page.getByTestId("board-column-cards").first();
    await expect(column.getByTestId("board-card").first()).toBeVisible();
    expect(await column.getByTestId("board-card").count()).toBeLessThan(size);
    await column.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect(column.locator('[data-win-row="31"][data-task-id]')).toBeInViewport();
    // A transitioning virtual spacer could resize a frame late and trigger an endless scroll loop.
    const heights = await column.evaluate(async (el) => {
      const samples = new Set<number>();
      for (let frame = 0; frame < 12; frame++) {
        await new Promise(requestAnimationFrame);
        if (frame > 5) samples.add(el.scrollHeight);
      }
      return [...samples];
    });
    expect(heights).toHaveLength(1);
    await expect.poll(() => column.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
    await column.evaluate((el) => { el.scrollTop = 0; });
    await expect(column.locator('[data-win-row="0"][data-task-id]')).toBeInViewport();
    for (const [area, selector] of [["docs", '[data-testid="doc-list"] li'], ["contacts", "[data-crm-row]"], ["forms", '[data-testid="form-row"]']]) {
      await page.goto("/app/" + area);
      const rows = page.locator(selector);
      await expect(rows).toHaveCount(24);
      await rows.last().scrollIntoViewIfNeeded();
      await expect(rows).toHaveCount(size);
      await rows.last().scrollIntoViewIfNeeded();
      await expect(rows.last()).toBeInViewport();
      if (area === "forms") continue;
      searches.length = 0;
      const search = page.getByLabel("Search " + area, { exact: true });
      await search.pressSequentially("Operations 31", { delay: 20 });
      await expect(rows).toHaveCount(1);
      await expect(rows.first()).toContainText("Operations 31");
      expect(searches).toEqual(["Operations 31"]);
      await search.clear();
      await expect(rows.first()).toBeVisible();
    }
  }
});

async function checkLayout(page: Page, area: string, width: number) {
  const label = area + "-" + width;
  await page.evaluate(() => document.fonts.ready.then(() => true));
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main") ?? document.documentElement;
    const root = document.documentElement;
    return Math.max(root.scrollWidth - root.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect.soft(overflow, label + " horizontal overflow").toBeLessThanOrEqual(1);
  if (process.env.SHOTS_DIR) {
    mkdirSync(process.env.SHOTS_DIR, { recursive: true });
    await page.screenshot({ path: join(process.env.SHOTS_DIR, label + ".png"), animations: "disabled" });
  }
  if (width === 390 || width === 1280 || width === 320) {
    const target = area !== "navigation" ? "#main" : width === 1280 ? '[data-testid="context-sidebar"]' : '[data-testid="more-sheet"]';
    const { violations } = await new AxeBuilder({ page }).include(target).analyze();
    const issues = violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    expect.soft(issues.map((v) => [v.id, v.nodes.slice(0, 3).map((n) => n.target)]), label).toEqual([]);
  }
}
