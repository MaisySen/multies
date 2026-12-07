/**
 * Stage 1 Phase 2 (and Stage 2 Wave 5 re-crawl):
 * Crawls every Web route from .data/audit/manifest.json against an isolated local Node server
 * (or --base <url> pointing at localhost/127.0.0.1).
 *
 * Usage:
 *   node scripts/qa/web-crawl-audit.mjs [--out .data/audit/web-crawl.json] [--base http://127.0.0.1:8795]
 */
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import Database from "better-sqlite3";
import { spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

function argValue(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const outPath = argValue("--out", ".data/audit/web-crawl.json");
const explicitBase = argValue("--base", "");
const onlyRoutes = argValue("--only", "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const port = Number(argValue("--port", "8795"));

function e2eVapid() {
  const jwk = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
  const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]).toString("base64url");
  return { VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_KEY: jwk.d, VAPID_SUBJECT: "mailto:security@multies.si" };
}

async function waitForHealth(baseUrl, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/health`);
}

function startLocalServer(serverPort) {
  for (const p of [".data/audit-crawl.db", ".data/audit-crawl.db-wal", ".data/audit-crawl.db-shm", ".data/audit-crawl-index.db", ".data/audit-crawl-index.db-wal", ".data/audit-crawl-index.db-shm", ".data/audit-crawl-outbox"]) {
    rmSync(p, { recursive: true, force: true });
  }
  mkdirSync(".data/audit", { recursive: true });
  const env = {
    ...process.env,
    ...e2eVapid(),
    PORT: String(serverPort),
    DATABASE_PATH: ".data/audit-crawl.db",
    OUTBOX_DIR: ".data/audit-crawl-outbox",
    DEMO_MODE: "true",
    FREE_MAIL_DOMAIN: "free.multies.test",
    BILL_TD4: "on",
    TOURS_R130: "on",
    AI_CONNECT_AI2: "on",
    OPENROUTER_AUTH_URL: "https://openrouter.mock/auth",
    MOBILE_WEB_LINK: "on",
    VAULT_R128: "on",
    PEOPLE_R126: "on",
    TEAMAI_TD8: "on",
    INBOX_TD6: "on",
    MENTIONS_TD5: "on",
    REPORTING_R112: "on",
    POLISH_POL1: "on",
    NAV_P2_R121: "on",
    FILES_PLUS_R101: "on",
    MAIL_ARCHIVE_R111: "on",
    OFFICE_EDIT_R113: "on",
    HOME_WIDGETS_R131: "on",
    MEET_TD3: "on",
    CLIENT_PORTAL: "on",
    SOCIAL_P3_R132: "on",
    SOCIAL_MULTI_SOC1: "off",
    COURSES_R129: "on",
    SCHEDULING_ENABLED: "true",
    BOOKING_PLUS: "true",
    FORMS_PLUS_R93: "true",
    FORMS_TD2: "on",
    FORMS_TD7: "on",
    SHIELD_DIFFICULTY: "4",
    INVOICES_ENABLED: "true",
    TABLES_R125: "on",
    SITES_R123: "on",
    BLOG_R124: "on",
    EXPENSES_R106: "on",
    EXPENSES_FAKE_READ: "1",
    CRM_TIMELINE: "on",
    DASHBOARDS_PLUS: "test",
    SEARCH_R98: "on",
    TRUST_PROXY: "true",
    E2E_LOCAL_RATE_KEYS: "1",
    AI_FAKE: "1",
    IMPORT_FILES: "memory",
    TOOL_FILES: "memory",
    CALLS_TEST_HOOK: "true",
    CHANNELS_MOCK: "on",
    CHAT_CHANNELS: "on",
    HELP_CENTER: "on",
    TASKS_PLUS_R95: "on",
    CONTRACTS_R108: "on",
    WEBINAR_R114: "on",
    MAPS_R115: "on",
    MAPS_GEO_MOCK: "1",
    ASK_R110: "on",
    ASK_TD1: "on",
    ASK_AI_FAKE: "1",
    DOCS_PLUS_R103: "on",
    DOCS_PLUS_FAKE_WEB: "1",
    DAV_SYNC_R99: "on",
    COMPOSIO_API_KEY: "mock",
    COMPOSIO_BASE_URL: "https://composio.mock",
    TIKTOK_CLIENT_KEY: "mock-key",
    TIKTOK_CLIENT_SECRET: "mock-secret",
    TIKTOK_API_BASE: "https://tiktok.mock",
    TIKTOK_AUTH_URL: "https://tiktok.mock/auth",
    THREADS_APP_ID: "mock-app",
    THREADS_APP_SECRET: "mock-secret",
    THREADS_API_BASE: "https://threads.mock",
    THREADS_AUTH_URL: "https://threads.mock/auth",
    APP_URL: `http://127.0.0.1:${serverPort}`,
    PLATFORM_ADMIN_EMAILS: "ops-audit@example.com",
    OPERATOR_REQUIRE_2FA: "off",
    PASSKEY_DES1: "on",
    CRM_TD10: "on",
    PORTAL_TD9: "on",
    TRANSLATE_R116: "on",
    LANG_R104: "on",
    MNET_DEVICE_BRIDGE: "on",
  };
  const child = spawn(process.execPath, ["--import", "tsx", "src/entry/node.ts"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
  });
  let logs = "";
  child.stdout.on("data", (d) => {
    const s = d.toString();
    logs += s;
    if (s.includes("[multies]") || s.includes("[db]")) process.stdout.write(`[server] ${s}`);
  });
  child.stderr.on("data", (d) => {
    const s = d.toString();
    logs += s;
    process.stderr.write(`[server-err] ${s}`);
  });
  return { child, getLogs: () => logs };
}

function stopLocalServer(child) {
  if (!child?.pid) return;
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      child.kill("SIGTERM");
    }
  } catch {
    // ignore
  }
}

function buildUrlList(manifest, ids) {
  const routes = [];
  const skipParamRoutes = new Set([
    "/switch/:source", "/features/:area", "/invite/:token", "/mnet/authorize", "/oauth/authorize",
    "/f/:slug", "/f/:slug/embed", "/fb/:slug", "/report/:slug", "/data-request/verify/:token",
    "/data-request/download/:token", "/data-request/:slug", "/m/:token", "/r/:orgSlug/:slug",
    "/book/poll/:token", "/book/event/:slug", "/book/ticket/:id", "/w/:slug", "/w/a/:token",
    "/w/a/:token/replay", "/book/:slug", "/i/:token", "/dash/:token", "/book/:slug/cancel/:id",
    "/g/:token", "/guest", "/go/*",
  ]);

  const resolveRoute = (raw) => {
    if (skipParamRoutes.has(raw)) return null;
    let u = raw;
    if (u.includes(":id")) {
      if (u.startsWith("/app/domains/")) u = u.replace(":id", ids.domainId || "missing-id");
      else if (u.startsWith("/app/agents/")) u = u.replace(":id", ids.agentId || "missing-id");
      else if (u.startsWith("/app/docs/")) u = u.replace(":id", ids.docId || "missing-id");
      else if (u.startsWith("/app/contacts/companies/")) u = u.replace(":id", ids.companyId || "missing-id");
      else if (u.startsWith("/app/contacts/portals/")) u = u.replace(":id", ids.portalId || "missing-id");
      else if (u.startsWith("/app/contacts/assets/")) u = u.replace(":id", ids.assetId || "missing-id");
      else if (u.startsWith("/app/contacts/invoices/")) u = u.replace(":id", ids.invoiceId || "missing-id");
      else if (u.startsWith("/app/contacts/")) u = u.replace(":id", ids.contactId || "missing-id");
      else if (u.startsWith("/app/chat/")) u = u.replace(":id", ids.channelId || "missing-id");
      else if (u.startsWith("/app/dashboards/")) u = u.replace(":id", ids.dashboardId || "missing-id");
      else if (u.startsWith("/app/meetings/")) u = u.replace(":id", ids.meetingId || "missing-id");
      else if (u.startsWith("/app/rooms/")) u = u.replace(":id", ids.roomId || "missing-id");
      else if (u.startsWith("/app/spaces/")) u = u.replace(":id", ids.spaceId || "missing-id");
      else if (u.startsWith("/app/automations/flows/")) u = u.replace(":id", ids.flowId || "missing-id");
      else if (u.startsWith("/app/automations/runs/")) u = u.replace(":id", ids.runId || "missing-id");
      else if (u.startsWith("/app/tools/utilities/")) u = u.replace(":id", "json-format");
      else if (u.startsWith("/app/files/edit/")) u = u.replace(":id", ids.fileId || "missing-id");
      else if (u.startsWith("/console/workspaces/")) u = u.replace(":id", ids.orgId || "org_missing").replace(":tab", "overview");
      else if (u.startsWith("/console/users/")) u = u.replace(":id", ids.userId || "usr_missing");
      else return null;
    }
    if (u.includes(":ref")) u = u.replace(":ref", ids.taskRef || "missing-ref");
    if (u.includes(":editor")) u = u.replace(":editor", "pages");
    if (u.includes(":")) return null;
    if (u.includes("*")) return null;
    return u;
  };

  for (const r of [...manifest.webRoutes.publicRoutes, "/switch/trello", "/features/mail", ...manifest.webRoutes.authRoutes]) {
    const resolved = resolveRoute(r);
    if (resolved) routes.push({ route: resolved, auth: "public" });
  }
  routes.push({ route: "/does-not-exist-404-audit", auth: "public", expect404: true });

  for (const r of [...manifest.webRoutes.appRoutes, ...manifest.webRoutes.settingsRoutes]) {
    const resolved = resolveRoute(r);
    if (resolved) routes.push({ route: resolved, auth: "app" });
  }
  for (const r of manifest.webRoutes.consoleRoutesList) {
    const resolved = resolveRoute(r);
    if (resolved) routes.push({ route: resolved, auth: "console" });
  }

  const seen = new Set();
  return routes.filter((x) => {
    const k = `${x.auth}:${x.route}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

async function setupDemoAndIds(browser, baseUrl) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await page.goto(`${baseUrl}/signup`, { waitUntil: "networkidle" });
  const res = await page.evaluate(async () => {
    const r = await fetch("/api/account/demo", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    return { status: r.status, text: await r.text() };
  });
  if (res.status >= 400) {
    // Fallback to signup
    const email = `audit-${Date.now()}@example.com`;
    await page.getByLabel("Your name").fill("Audit User");
    await page.getByLabel("Work email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill("audit-strong-password-123");
    await page.getByRole("button", { name: "Create account" }).click();
    await page.waitForURL(/\/app/, { timeout: 20_000 });
  } else {
    await page.goto(`${baseUrl}/app`, { waitUntil: "networkidle" });
  }

  const ids = await page.evaluate(async () => {
    const grab = async (url, pick) => {
      try {
        const r = await fetch(url);
        if (!r.ok) return null;
        const j = await r.json();
        return pick(j) ?? null;
      } catch {
        return null;
      }
    };
    const postJson = async (url, body) => {
      try {
        const r = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        if (!r.ok) return null;
        return await r.json();
      } catch {
        return null;
      }
    };
    const putUpload = async (url, text, contentType) => {
      try {
        const r = await fetch(url, {
          method: "PUT",
          headers: { "content-type": contentType, "x-multies-upload": "1" },
          body: text,
        });
        if (!r.ok) return null;
        return await r.json();
      } catch {
        return null;
      }
    };
    const me = await grab("/api/account/me", (j) => j);
    const contactId = await grab("/api/contacts", (j) => j.contacts?.[0]?.id);
    const companyId = await grab("/api/companies", (j) => j.companies?.[0]?.id);

    let assetId = await grab("/api/people/assets", (j) => j.assets?.[0]?.id);
    if (!assetId) {
      assetId = (await postJson("/api/people/assets", { name: "Audit Laptop", kind: "other" }))?.asset?.id ?? null;
    }

    let portalId = await grab("/api/portals", (j) => j.portals?.[0]?.id);
    if (!portalId && contactId) {
      portalId = (await postJson("/api/portals", { contactId, name: "Audit Portal" }))?.portal?.id ?? null;
    }

    let invoiceId = await grab("/api/invoices/docs?kind=invoice", (j) => j.docs?.[0]?.id);
    if (!invoiceId) {
      invoiceId = (await postJson("/api/invoices/docs", { kind: "invoice", buyerName: "Audit Client" }))?.doc?.id ?? null;
    }

    let flowId = await grab("/api/flows", (j) => j.flows?.[0]?.id);
    if (!flowId) {
      const createdFlow = await postJson("/api/flows", {
        name: "Audit Flow",
        graph: {
          nodes: [
            { id: "n1", kind: "trigger", config: { trigger: "manual" }, x: 0, y: 0 },
            { id: "n2", kind: "stop", config: {}, x: 200, y: 0 },
          ],
          edges: [{ id: "e1", from: "n1", to: "n2", branch: "next" }],
        },
      });
      flowId = createdFlow?.flow?.id ?? createdFlow?.id ?? null;
    }

    let runId = await grab("/api/flows/runs", (j) => j.runs?.[0]?.id);
    if (!runId && flowId) {
      const startedRun = await postJson(`/api/flows/${flowId}/run`, {});
      runId = startedRun?.run?.id ?? startedRun?.id ?? (await grab("/api/flows/runs", (j) => j.runs?.[0]?.id));
    }

    let dashboardId = await grab("/api/dashboards", (j) => j.dashboards?.[0]?.id);
    if (!dashboardId) {
      dashboardId = (await postJson("/api/dashboards", { starter: "team" }))?.dashboard?.id ?? null;
    }

    let roomId = await grab("/api/meeting-rooms", (j) => j.rooms?.[0]?.id);
    if (!roomId) {
      roomId = (await postJson("/api/meeting-rooms", { title: "Audit Room" }))?.room?.id ?? null;
    }

    let spaceId = await grab("/api/spaces", (j) => j.spaces?.[0]?.unit?.id ?? j.spaces?.[0]?.id);
    if (!spaceId) {
      spaceId = (await postJson("/api/org/units", { name: "Audit Space", kind: "team" }))?.unit?.id ?? null;
    }

    let fileId = await grab("/api/drive/list?view=team", (j) => j.items?.find((it) => it.kind === "file" && it.name?.endsWith(".csv"))?.id);
    if (!fileId) {
      fileId = (await putUpload("/api/drive/upload?space=team&name=audit-sheet.csv", "Item,Qty,Price\nWidget,2,10\n", "text/csv"))?.item?.id ?? null;
    }

    return {
      orgId: me?.organization?.id ?? null,
      userId: me?.user?.id ?? null,
      domainId: await grab("/api/domains", (j) => j.domains?.[0]?.id),
      agentId: await grab("/api/agents", (j) => j.agents?.[0]?.id),
      taskRef: await grab("/api/tasks", (j) => j.tasks?.[0]?.ref ?? j.tasks?.[0]?.id),
      docId: await grab("/api/docs", (j) => j.docs?.[0]?.id),
      contactId,
      companyId,
      assetId,
      portalId,
      invoiceId,
      channelId: await grab("/api/chat/channels", (j) => j.channels?.[0]?.id),
      dashboardId,
      meetingId: await grab("/api/meetings", (j) => j.meetings?.[0]?.id),
      roomId,
      spaceId,
      flowId,
      runId,
      fileId,
    };
  });

  const missingIds = Object.entries(ids).filter(([, v]) => !v).map(([k]) => k);
  if (missingIds.length > 0) {
    console.log(`[crawl] Note - null seeded IDs: ${missingIds.join(", ")}`);
  }

  const cookies = await ctx.cookies();
  await ctx.close();
  return { cookies, ids };
}

async function setupOperatorCookies(browser, baseUrl, dbPath = ".data/audit-crawl.db") {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await page.goto(`${baseUrl}/signup`, { waitUntil: "networkidle" });
  await page.getByLabel("Your name").fill("Ops Audit");
  await page.getByLabel("Work email").fill("ops-audit@example.com");
  await page.getByLabel("Password", { exact: true }).fill("ops-audit-strong-password-123");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.waitForURL(/\/app/, { timeout: 20_000 });
  if (!explicitBase && existsSync(dbPath)) {
    const sqlite = new Database(dbPath);
    try {
      sqlite.prepare("UPDATE users SET email_verified = 1, role = 'owner' WHERE email = ?").run("ops-audit@example.com");
    } finally {
      sqlite.close();
    }
  }
  const meCheck = await page.evaluate(async () => {
    const r = await fetch("/api/console/me");
    return { status: r.status, body: await r.text() };
  });
  if (meCheck.status !== 200) {
    throw new Error(`Operator console setup failed: GET /api/console/me returned ${meCheck.status}: ${meCheck.body}`);
  }
  const cookies = await ctx.cookies();
  await ctx.close();
  return cookies;
}

async function inspectPageDom(page) {
  return page.evaluate(() => {
    const overflow = document.documentElement.scrollWidth - window.innerWidth;
    const h1Count = document.querySelectorAll("h1").length;
    const brokenImages = [];
    for (const img of document.querySelectorAll("img")) {
      if (img.complete && img.naturalWidth === 0) brokenImages.push(img.getAttribute("src") || "(no src)");
    }
    const unlabeledButtons = [];
    const clippedControls = [];
    const vw = window.innerWidth;
    for (const el of document.querySelectorAll("button, a[href], [role='button']")) {
      if (el.getAttribute("aria-hidden") === "true" && el.getAttribute("tabindex") === "-1") continue;
      const style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const text = (el.textContent || "").trim();
      const aria = (el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("aria-labelledby") || "").trim();
      if (!text && !aria) {
        unlabeledButtons.push(el.outerHTML.slice(0, 120));
      }
      if (rect.right > vw + 4 && rect.left < vw) {
        clippedControls.push({ text: (text || aria).slice(0, 40), right: Math.round(rect.right), vw });
      }
    }
    return {
      overflow: overflow > 2 ? overflow : 0,
      h1Count,
      brokenImages: brokenImages.slice(0, 10),
      unlabeledButtons: unlabeledButtons.slice(0, 10),
      clippedControls: clippedControls.slice(0, 10),
      bodyLength: (document.body?.innerText || "").trim().length,
    };
  });
}

async function runCrawl(baseUrl) {
  const manifest = JSON.parse(readFileSync(".data/audit/manifest.json", "utf8"));
  const browser = await chromium.launch();
  try {
    console.log("Setting up demo workspace session...");
    const { cookies: appCookies, ids } = await setupDemoAndIds(browser, baseUrl);
    console.log("Setting up operator session...");
    const consoleCookies = await setupOperatorCookies(browser, baseUrl);
    const allPlan = buildUrlList(manifest, ids);
    const plan = onlyRoutes.length ? allPlan.filter((x) => onlyRoutes.includes(x.route)) : allPlan;
    console.log(`Crawling ${plan.length} routes across desktop + phone...`);
    const viewports = [
      { name: "desktop", width: 1280, height: 800, colorScheme: "light" },
      { name: "phone", width: 390, height: 844, colorScheme: "light" },
    ];
    const darkSpot = new Set(["/", "/login", "/app", "/app/mail", "/app/tasks", "/app/settings", "/console"]);
    const results = [];

    for (const vp of viewports) {
      const contexts = {
        public: await browser.newContext({ viewport: { width: vp.width, height: vp.height }, colorScheme: vp.colorScheme }),
        app: await browser.newContext({ viewport: { width: vp.width, height: vp.height }, colorScheme: vp.colorScheme }),
        console: await browser.newContext({ viewport: { width: vp.width, height: vp.height }, colorScheme: vp.colorScheme }),
      };
      await contexts.app.addCookies(appCookies);
      await contexts.console.addCookies(consoleCookies);

      const pages = {
        public: await contexts.public.newPage(),
        app: await contexts.app.newPage(),
        console: await contexts.console.newPage(),
      };

      let pageErrors = [];
      let consoleErrors = [];
      let httpFailures = [];
      let currentItem = null;
      let runningAxe = false;

      for (const [role, page] of Object.entries(pages)) {
        page.on("dialog", (d) => {
          void d.dismiss().catch(() => {});
        });
        page.on("pageerror", (e) => {
          if (currentItem?.auth === role) pageErrors.push(String(e));
        });
        page.on("console", (msg) => {
          if (runningAxe && msg.text().includes("about:srcdoc")) return;
          if (currentItem?.auth === role && msg.type() === "error") consoleErrors.push(msg.text().slice(0, 200));
        });
        page.on("response", (res) => {
          if (currentItem?.auth !== role) return;
          const st = res.status();
          const u = res.url();
          if (st >= 400 && !(currentItem?.expect404 && st === 404)) {
            if (!u.includes("favicon") && !u.includes("/api/auth/")) {
              httpFailures.push({ status: st, url: u.replace(baseUrl, "") });
            }
          }
        });
      }

      try {
        for (let i = 0; i < plan.length; i++) {
          const item = plan[i];
          const t0 = Date.now();
          currentItem = item;
          pageErrors = [];
          consoleErrors = [];
          httpFailures = [];
          const page = pages[item.auth];

          await page.goto(`${baseUrl}${item.route}`, { waitUntil: "domcontentloaded", timeout: 10_000 }).catch(() => {});
          await Promise.race([page.waitForLoadState("networkidle").catch(() => {}), page.waitForTimeout(1800)]);
          await page.waitForTimeout(200);

          const dom = await Promise.race([
            inspectPageDom(page).catch(() => ({ overflow: 0, h1Count: 0, brokenImages: [], unlabeledButtons: [], clippedControls: [], bodyLength: 0 })),
            new Promise((resolve) => setTimeout(() => resolve({ overflow: 0, h1Count: 0, brokenImages: [], unlabeledButtons: [], clippedControls: [], bodyLength: -1 }), 4000)),
          ]);
          let axeViolations = [];
          runningAxe = true;
          try {
            const axe = await Promise.race([
              new AxeBuilder({ page }).exclude("iframe[sandbox]").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze(),
              new Promise((_, rej) => setTimeout(() => rej(new Error("axe timeout")), 7000)),
            ]);
            axeViolations = axe.violations
              .filter((v) => v.impact === "serious" || v.impact === "critical" || v.impact === "moderate")
              .map((v) => ({ id: v.id, impact: v.impact, help: v.help, count: v.nodes.length, sample: v.nodes[0]?.target?.join(" ") ?? "", failureSummary: v.nodes[0]?.failureSummary ?? "" }));
          } catch {
            // ignore axe timeout or redirect race
          } finally {
            runningAxe = false;
          }
          results.push({
            route: item.route,
            auth: item.auth,
            viewport: vp.name,
            colorScheme: vp.colorScheme,
            finalUrl: page.url().replace(baseUrl, ""),
            pageErrors,
            consoleErrors,
            httpFailures,
            dom,
            axeViolations,
          });
          const elapsed = Date.now() - t0;
          if (elapsed > 6000) console.log(`[slow ${elapsed}ms] ${vp.name} ${item.route}`);
          if ((i + 1) % 10 === 0 || i === plan.length - 1) {
            console.log(`[${vp.name}] ${i + 1}/${plan.length} routes crawled`);
          }
        }
      } finally {
        await Promise.all(Object.values(contexts).map((c) => c.close().catch(() => {})));
      }
    }

    // Dark mode spot pass on desktop
    for (const route of onlyRoutes.length ? [] : darkSpot) {
      const auth = route.startsWith("/console") ? "console" : route.startsWith("/app") ? "app" : "public";
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: "dark" });
      if (auth === "app") await ctx.addCookies(appCookies);
      else if (auth === "console") await ctx.addCookies(consoleCookies);
      const page = await ctx.newPage();
      await page.goto(`${baseUrl}${route}`, { waitUntil: "networkidle", timeout: 20_000 }).catch(() => {});
      await page.waitForTimeout(350);
      let axeViolations = [];
      try {
        const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
        axeViolations = axe.violations
          .filter((v) => v.impact === "serious" || v.impact === "critical")
          .map((v) => ({ id: v.id, impact: v.impact, help: v.help, count: v.nodes.length, sample: v.nodes[0]?.target?.join(" ") ?? "" }));
      } catch {
        // ignore
      }
      results.push({ route, auth, viewport: "desktop", colorScheme: "dark", finalUrl: page.url().replace(baseUrl, ""), pageErrors: [], consoleErrors: [], httpFailures: [], dom: await inspectPageDom(page), axeViolations });
      await ctx.close();
    }

    const summary = {
      crawledEntries: results.length,
      uniqueRoutes: new Set(results.map((r) => r.route)).size,
      routesWithPageErrors: results.filter((r) => r.pageErrors.length > 0).length,
      routesWithConsoleErrors: results.filter((r) => r.consoleErrors.length > 0).length,
      routesWithHttpFailures: results.filter((r) => r.httpFailures.length > 0).length,
      routesWithOverflow: results.filter((r) => r.dom.overflow > 0).length,
      routesWithUnlabeledButtons: results.filter((r) => r.dom.unlabeledButtons.length > 0).length,
      routesWithSeriousCriticalAxe: results.filter((r) => r.axeViolations.some((v) => v.impact === "serious" || v.impact === "critical")).length,
      routesWithModerateAxe: results.filter((r) => r.axeViolations.some((v) => v.impact === "moderate")).length,
    };

    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify({ generatedAt: new Date().toISOString(), baseUrl, ids, summary, results }, null, 2));
    console.log("Web crawl summary:", JSON.stringify(summary, null, 2));
  } finally {
    await browser.close();
  }
}

async function main() {
  if (!existsSync(".data/audit/manifest.json")) {
    throw new Error("Missing .data/audit/manifest.json. Run npx tsx scripts/qa/audit-manifest.ts first.");
  }
  if (explicitBase) {
    if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(explicitBase)) {
      throw new Error(`Refusing remote crawl target ${explicitBase}`);
    }
    await runCrawl(explicitBase);
    return;
  }
  const baseUrl = `http://127.0.0.1:${port}`;
  const srv = startLocalServer(port);
  try {
    await waitForHealth(baseUrl);
    await runCrawl(baseUrl);
  } catch (err) {
    console.error("Server logs tail:\n" + srv.getLogs().slice(-2000));
    throw err;
  } finally {
    stopLocalServer(srv.child);
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
