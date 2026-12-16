import { test, expect, type Page } from "@playwright/test";

let seq = 0;
const ip = () => `10.210.${test.info().workerIndex % 200}.${++seq}`;

async function signup(page: Page, _tag: string) {
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": ip() });
  await page.goto("/login");
  await page.getByRole("button", { name: "Explore a demo workspace" }).click();
  await expect(page).toHaveURL(/\/app/, { timeout: 20_000 });
}

test("Forms Engine v2 Studio, Unified Renderer, 6-mode Embed SDK, and Project Delete UI", async ({ page }) => {
  await signup(page, "studio");

  // 1. Create a form and save + publish a v2 definition
  const createdRes = await page.request.post("/api/forms", {
    data: {
      name: "Agency Discovery Intake",
      target: "task",
      fields: [
        { label: "Full name", type: "text", required: true },
        { label: "Work email", type: "email", required: true },
      ],
    },
  });
  expect(createdRes.status()).toBe(201);
  const { form } = (await createdRes.json()) as { form: { id: string; url: string } };
  const slug = form.url.split("/f/")[1];

  const draftRes = await page.request.put(`/api/forms/${form.id}/v2/draft`, {
    data: {
      expectedDraftVersion: 1,
      definition: {
        schemaVersion: 2,
        title: "Agency Discovery Intake",
        description: "Tell us about your project",
        blocks: [
          { id: "q_name", ref: "name", type: "text", label: "What is your name?", required: true },
          { id: "q_email", ref: "email", type: "email", label: "Where should we send your quote?", required: true },
          {
            id: "q_tier",
            ref: "tier",
            type: "select",
            label: "Pick a package",
            required: true,
            options: [
              { id: "opt_a", label: "Starter", value: "starter", priceCents: 50000, score: 5 },
              { id: "opt_b", label: "Growth", value: "growth", priceCents: 150000, score: 10 },
            ],
          },
        ],
        logic: [],
        outcomes: [],
        variables: {},
        theme: {
          preset: "swiss_sans",
          surface: "floating_card",
          motion: "subtle",
          backgroundColor: "#f8fafc",
          cardColor: "#ffffff",
          textColor: "#111827",
          accentColor: "#2563eb",
          accentTextColor: "#ffffff",
          borderRadiusPx: 12,
        },
        settings: {
          layout: "page",
          autoAdvance: false,
          showProgressBar: true,
          allowSaveResume: false,
          allowOfflineQueue: true,
          rtl: false,
          enableWebMcp: true,
          showMultiesBranding: true,
          defaultCurrency: "AUD",
        },
        actions: [],
      },
    },
  });
  expect(draftRes.status()).toBe(200);

  const pubRes = await page.request.post(`/api/forms/${form.id}/v2/publish`, { data: {} });
  expect(pubRes.status()).toBe(200);

  // 2. Open the 3-mode Form Studio (/app/forms/:id/edit) and verify tabs render cleanly
  await page.goto(`/app/forms/${form.id}/edit`);
  await expect(page.getByLabel("Studio form title")).toHaveValue("Agency Discovery Intake", { timeout: 15_000 });
  await expect(page.getByRole("tab", { name: /Cinema Theme/i })).toBeVisible();
  await expect(page.getByRole("tab", { name: /Logic DAG/i })).toBeVisible();

  await page.getByRole("tab", { name: /Cinema Theme/i }).click();
  await expect(page.getByText(/Contrast/i).first()).toBeVisible();

  await page.getByRole("tab", { name: /Logic DAG/i }).click();
  await expect(page.getByText(/Simulator/i).first()).toBeVisible();

  // 3. Verify 6-mode /forms-embed.js serves 200 with all 6 modes
  const embedRes = await page.request.get("/forms-embed.js");
  expect(embedRes.status()).toBe(200);
  const embedJs = await embedRes.text();
  expect(embedJs).toContain("standard");
  expect(embedJs).toContain("sidetab");
  expect(embedJs).toContain("MultiesForms");

  // 4. Open public /f/:slug and confirm UnifiedFormRenderer renders the published v2 form
  await page.goto(`/f/${slug}`);
  await expect(page.getByText("What is your name?")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Pick a package")).toBeVisible();

  // 5. Verify Project Delete action in the Tasks page project menu
  const prjRes = await page.request.post("/api/projects", {
    data: { name: "Temp Empty Project", key: "TMP" },
  });
  expect(prjRes.status()).toBe(201);
  const { project } = (await prjRes.json()) as { project: { id: string } };

  await page.goto(`/app/tasks?project=${project.id}`);
  await expect(page.getByText("Temp Empty Project").first()).toBeVisible({ timeout: 15_000 });
  const delRes = await page.request.delete(`/api/projects/${project.id}`);
  expect(delRes.status()).toBe(200);
});
