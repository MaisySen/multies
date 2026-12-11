import { test, expect } from "@playwright/test";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const BASE = process.env.E2E_BASE_URL ?? "";
const SHOT_DIR = process.env.STAGING_SHOT_DIR ?? "";

function shotPath(name: string) {
  return SHOT_DIR ? `${SHOT_DIR}/${name}` : undefined;
}

test.describe("Staging Live Authenticated Waves 1-5", () => {
  test("staging-live-w1-w5: exercises Waves 1-5 end-to-end on live Staging", async ({ browser }) => {
    test.skip(!BASE, "Requires E2E_BASE_URL (run manually against Staging with E2E_ALLOW_REMOTE=1)");
    test.setTimeout(120_000);

    const ctx = await browser.newContext({
      baseURL: BASE,
      permissions: ["clipboard-read", "clipboard-write"],
      viewport: { width: 1280, height: 860 },
    });
    const page = await ctx.newPage();
    const origin = new URL(BASE).origin;
    const apiHeaders = { origin };

    // 1. Open ONE live Staging demo session (respects DEMO_DAILY_LIMIT=2)
    await page.goto("/");
    const demoPromise = page.waitForResponse((r) => r.url().endsWith("/api/account/demo") && r.request().method() === "POST", { timeout: 30_000 });
    await page.getByRole("button", { name: "Try the live demo" }).first().click();
    const demoRes = await demoPromise;
    expect(demoRes.status(), await demoRes.text().catch(() => "")).toBe(201);
    await page.waitForURL(/\/app/, { timeout: 30_000 });

    const meRes = await page.request.get("/api/account/me");
    expect(meRes.status()).toBe(200);
    const cfgRes = await page.request.get("/api/config");
    expect(cfgRes.status()).toBe(200);
    const cfg = await cfgRes.json() as { chatChannels?: boolean; mnetDeviceBridge?: boolean };
    expect(cfg.chatChannels).toBe(true);
    expect(cfg.mnetDeviceBridge).toBe(true);

    // WAVE 1: Tasks availability, Search `type:task` operator, and One Inbox
    const projs = (await (await page.request.get("/api/projects")).json()).projects as { id: string }[];
    const projectId = projs[0]!.id;
    const tag = Date.now().toString(36);
    await page.request.post("/api/tasks", { data: { projectId, title: `Staging alpha ${tag} checklist` }, headers: apiHeaders });
    await page.request.post("/api/tasks", { data: { projectId, title: `Staging alpha ${tag} draft` }, headers: apiHeaders });

    await page.goto("/app/tasks?view=calendar");
    await page.getByTestId("copy-availability-btn").waitFor({ state: "visible", timeout: 20_000 });
    await page.getByTestId("copy-availability-btn").click();
    await expect(page.getByText(/Availability copied|Copied|No open slots/i).first()).toBeVisible({ timeout: 5_000 });

    await page.keyboard.press("Control+k");
    const cmdDlg = page.getByRole("dialog");
    await cmdDlg.waitFor({ state: "visible", timeout: 5_000 });
    await cmdDlg.getByRole("combobox").first().fill(`type:task alpha ${tag} -draft`);
    await expect(cmdDlg.getByText(`Staging alpha ${tag} checklist`).first()).toBeVisible({ timeout: 15_000 });
    await expect(cmdDlg.getByText(`Staging alpha ${tag} draft`)).toHaveCount(0);
    await page.keyboard.press("Escape");

    await page.goto("/app/one-inbox");
    await expect(page.getByRole("heading").first()).toBeVisible({ timeout: 15_000 });
    if (shotPath("staging-w1-one-inbox.png")) await page.screenshot({ path: shotPath("staging-w1-one-inbox.png") });

    // WAVE 2: Compact MCP live over HTTPS + Composed Memory Rollups
    await page.goto("/developers/mcp");
    await expect(page.getByTestId("mcp-compact-url")).toContainText("/api/v1/mcp/compact", { timeout: 15_000 });
    await expect(page.getByRole("heading", { name: "Compact mode" })).toBeVisible();

    const keyCreate = await page.request.post("/api/developer/keys", { data: { name: `Staging MCP ${tag}`, scope: "full" }, headers: apiHeaders });
    expect(keyCreate.status()).toBe(201);
    const keyBody = await keyCreate.json() as { id?: string; apiKey?: { id?: string }; secret: string };
    const keyId = keyBody.id ?? keyBody.apiKey?.id;
    const mcpClient = new McpClient({ name: "staging-live-probe", version: "1.0.0" });
    await mcpClient.connect(new StreamableHTTPClientTransport(new URL(`${origin}/api/v1/mcp/compact`), {
      requestInit: { headers: { authorization: `Bearer ${keyBody.secret}` } },
    }));
    const listedTools = (await mcpClient.listTools()).tools.map((t) => t.name).sort();
    expect(listedTools).toEqual([
      "multies_batch_read",
      "multies_call_tool",
      "multies_describe_tool",
      "multies_discover_tools",
    ]);
    const discovered = await mcpClient.callTool({ name: "multies_discover_tools", arguments: { area: "tasks", query: "task" } });
    const discPayload = JSON.parse((discovered.content as { text: string }[])[0]!.text) as { tools: { name: string }[] };
    expect(discPayload.tools.some((t) => t.name === "list_tasks")).toBe(true);
    await mcpClient.close();
    if (keyId) await page.request.delete(`/api/developer/keys/${keyId}`, { headers: apiHeaders });

    await page.goto("/app/ai");
    await page.getByRole("tab", { name: /Memory/i }).or(page.getByRole("button", { name: /Memory/i })).first().click();
    await page.getByTestId("memory-input").fill(`Staging rollup note ${tag}.`);
    const saveMem = page.waitForResponse((r) => r.url().endsWith("/api/team-ai/memory") && r.request().method() === "POST", { timeout: 20_000 });
    await page.getByTestId("memory-add").click();
    expect((await saveMem).status()).toBe(201);
    const rebuildMem = page.waitForResponse((r) => r.url().endsWith("/api/team-ai/memory/rollup") && r.request().method() === "POST", { timeout: 20_000 });
    await page.getByTestId("memory-rollup-refresh").click();
    expect((await rebuildMem).status()).toBe(200);
    await expect(page.getByTestId("memory-rollups-card")).toContainText(`Staging rollup note ${tag}.`, { timeout: 15_000 });
    if (shotPath("staging-w2-memory.png")) await page.screenshot({ path: shotPath("staging-w2-memory.png") });

    // WAVE 3: Task Dedup UI, Routine Dry Run, Table Stage Guards / Conflict / Idempotency, Atomic CRM Merge
    await page.goto(`/app/tasks?project=${projectId}&view=list`);
    await page.getByRole("button", { name: /New task/i }).first().click();
    const taskDlg = page.getByRole("dialog");
    await taskDlg.getByLabel(/Title/i).fill(`Staging alpha ${tag} checklists`);
    await expect(taskDlg.getByTestId("task-dedup-hint")).toContainText(`Staging alpha ${tag} checklist`, { timeout: 10_000 });
    if (shotPath("staging-w3-dedup.png")) await page.screenshot({ path: shotPath("staging-w3-dedup.png") });
    await page.keyboard.press("Escape");

    const insRes = await page.request.post("/api/team-ai/instructions", {
      data: { name: `Staging Check ${tag}`, body: "List open items.", shared: true },
      headers: apiHeaders,
    });
    expect(insRes.status()).toBe(201);
    const ins = await insRes.json() as { id: string };
    const rtRes = await page.request.post("/api/team-ai/routines", {
      data: { name: `Staging Routine ${tag}`, instructionId: ins.id, trigger: "daily", hour: 9, output: "draft" },
      headers: apiHeaders,
    });
    expect(rtRes.status()).toBe(201);
    const rt = await rtRes.json() as { id: string };
    const dryRes = await page.request.post(`/api/team-ai/routines/${rt.id}/dry-run`, { data: {}, headers: apiHeaders });
    expect(dryRes.status()).toBe(200);
    const dryBody = await dryRes.json() as { ok: boolean; dryRun: boolean; unusableItems: unknown[] };
    expect(dryBody.ok).toBe(true);
    expect(dryBody.dryRun).toBe(true);
    expect(Array.isArray(dryBody.unusableItems)).toBe(true);

    const tblRes = await page.request.post("/api/tables", { data: { title: `Staging Table ${tag}` }, headers: apiHeaders });
    expect(tblRes.status()).toBe(201);
    const tableId = ((await tblRes.json()) as { table: { id: string } }).table.id;
    const tblDetail = await (await page.request.get(`/api/tables/${tableId}`)).json() as {
      fields: { id: string; name: string; config: { options?: { id: string; label: string }[] } }[];
    };
    const notesField = tblDetail.fields.find((f) => f.name === "Notes")!;
    const statusField = tblDetail.fields.find((f) => f.name === "Status")!;
    const doneOpt = statusField.config.options!.find((o) => o.label === "Done")!;
    expect((await page.request.patch(`/api/tables/${tableId}/settings`, {
      data: { stageRequirements: { [doneOpt.id]: [notesField.id] } },
      headers: apiHeaders,
    })).status()).toBe(200);

    const intentId = `stg-intent-${tag}`;
    const add1 = await page.request.post(`/api/tables/${tableId}/rows`, {
      data: { rows: [{ [statusField.id]: statusField.config.options![0]!.id }], intentIds: [intentId] },
      headers: apiHeaders,
    });
    expect(add1.status()).toBe(201);
    const rowId = ((await add1.json()) as { rows: { id: string }[] }).rows[0]!.id;
    const add2 = await page.request.post(`/api/tables/${tableId}/rows`, {
      data: { rows: [{ [statusField.id]: statusField.config.options![0]!.id }], intentIds: [intentId] },
      headers: apiHeaders,
    });
    expect(add2.status()).toBe(201);
    expect(((await add2.json()) as { rows: { id: string }[] }).rows[0]!.id).toBe(rowId);

    const blockedMove = await page.request.patch(`/api/tables/${tableId}/rows`, {
      data: { rows: [{ id: rowId, cells: { [statusField.id]: doneOpt.id }, baseVersion: 1 }] },
      headers: apiHeaders,
    });
    expect(blockedMove.status()).toBe(422);

    const okMove = await page.request.patch(`/api/tables/${tableId}/rows`, {
      data: { rows: [{ id: rowId, cells: { [statusField.id]: doneOpt.id, [notesField.id]: "Approved" }, baseVersion: 1 }] },
      headers: apiHeaders,
    });
    expect(okMove.status()).toBe(200);

    const conflictMove = await page.request.patch(`/api/tables/${tableId}/rows`, {
      data: { rows: [{ id: rowId, cells: { [notesField.id]: "Stale" }, baseVersion: 1 }] },
      headers: apiHeaders,
    });
    expect(conflictMove.status()).toBe(409);

    const c1 = ((await (await page.request.post("/api/contacts", {
      data: { email: `merge-a-${tag}@example.test`, name: `Merge Primary ${tag}` },
      headers: apiHeaders,
    })).json()) as { contact: { id: string } }).contact;
    const c2 = ((await (await page.request.post("/api/contacts", {
      data: { email: `merge-b-${tag}@example.test`, phone: "+61400222333", notes: "Merged VIP note" },
      headers: apiHeaders,
    })).json()) as { contact: { id: string } }).contact;
    const merged = await page.request.post("/api/contacts/merge", {
      data: { primaryId: c1.id, duplicateId: c2.id },
      headers: apiHeaders,
    });
    expect(merged.status()).toBe(200);
    const mergedBody = await merged.json() as { primary: { phone?: string; notes?: string } };
    expect(mergedBody.primary.phone).toBe("+61400222333");
    expect(mergedBody.primary.notes).toContain("Merged VIP note");

    // WAVE 4: Funnel Calculator, First-Touch UTM Preservation, In-App Banner, Mnet Staging Active
    await page.goto("/pricing?utm_source=staging-verify&utm_campaign=w4-live");
    await expect(page.getByTestId("cost-savings-calculator")).toBeVisible({ timeout: 15_000 });
    await page.waitForFunction(() => !!localStorage.getItem("multies_first_touch_v1"), { timeout: 10_000 });
    const annualBefore = await page.getByTestId("savings-annual-total").textContent();
    await page.getByTestId("savings-seats-input").fill("25");
    expect(await page.getByTestId("savings-annual-total").textContent()).not.toBe(annualBefore);
    if (shotPath("staging-w4-calculator.png")) await page.screenshot({ path: shotPath("staging-w4-calculator.png") });

    await page.goto("/switch?utm_source=second-touch");
    await expect(page.getByTestId("cost-savings-calculator")).toBeVisible();
    await page.goto("/login?inapp_preview=1");
    await expect(page.getByTestId("in-app-browser-banner")).toBeVisible();
    const utmStored = await page.evaluate(() => localStorage.getItem("multies_first_touch_v1"));
    expect(utmStored).toContain("staging-verify");
    expect(utmStored).not.toContain("second-touch");

    const mnetRes = await page.request.get("/api/mnet/authorize");
    expect(mnetRes.status()).toBe(400);

    // WAVE 5: Channels Settings + Linked-Device Bridge (Mock Rejected, HTTPS Accepted + Clean Disconnect)
    await page.goto("/app/settings/channels");
    const chToggle = page.getByRole("switch", { name: "Chat channels in the shared inbox" });
    await expect(chToggle).toBeVisible({ timeout: 15_000 });
    if ((await chToggle.getAttribute("aria-checked")) !== "true") {
      const saveCh = page.waitForResponse((r) => r.url().endsWith("/api/channels/settings") && r.request().method() === "PUT", { timeout: 20_000 });
      await chToggle.click();
      expect((await saveCh).status()).toBe(200);
    }
    await expect(page.getByTestId("tile-whatsapp")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("wa-bridge-panel")).toBeVisible({ timeout: 10_000 });
    if (shotPath("staging-w5-channels.png")) await page.screenshot({ path: shotPath("staging-w5-channels.png") });

    const mockRefused = await page.request.post("/api/channels/bridge/connect", {
      data: { name: "Refused Mock", mock: true },
      headers: apiHeaders,
    });
    expect(mockRefused.status()).toBe(404);

    const liveBridge = await page.request.post("/api/channels/bridge/connect", {
      data: { name: `Staging Probe ${tag}`, bridgeUrl: "https://staging-bridge.example.test" },
      headers: apiHeaders,
    });
    expect(liveBridge.status()).toBe(201);
    const bridgeBody = await liveBridge.json() as { channel: { id: string }; qrToken: string; bridgeSecret: string };
    expect(bridgeBody.qrToken).toContain("qr_");
    expect(bridgeBody.bridgeSecret.length).toBeGreaterThan(10);

    const disc = await page.request.post(`/api/channels/${bridgeBody.channel.id}/disconnect`, { headers: apiHeaders });
    expect(disc.status()).toBe(200);

    await ctx.close();
  });
});
