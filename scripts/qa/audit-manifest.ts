/**
 * Stage 1 Phase 0: Deterministic full-product manifest and static pre-scan.
 * Produces .data/audit/manifest.json with:
 * - 100% tracked TS/TSX/CSS source files across Web/Shared and Server/Mobile
 * - Disjoint, auto-split shards (max 115 files per shard) with mathematical coverage assertions
 * - Complete Web routes, Console routes, Mobile screens, Server endpoints, MCP tools, Webhook events
 * - Per-file interactive control counts, API contract cross-check, internal link cross-check, and static smells
 *
 * Usage: npx tsx scripts/qa/audit-manifest.ts
 */
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { openSqlite } from "../../src/server/db/node";
import { migrate } from "../../src/server/db";
import { createApp } from "../../src/server/app";
import { loadConfig } from "../../src/server/config";
import { StaticResolver } from "../../src/server/services/dns/resolver";
import { LogOutbound } from "../../src/server/services/mail/outbound";
import { nullLogger } from "../../src/server/lib/logger";
import { WEBHOOK_EVENTS } from "../../src/server/services/developer/webhooks";
import { v1Routes } from "../../src/server/routes/v1";
import { consoleRoutes } from "../../src/server/routes/console";
import { r10Routes } from "../../src/server/routes/suite-r10";
import { r11Routes } from "../../src/server/routes/suite-r11";
import { APP_MOVES } from "../../src/web/lib/route-moves-qual1";

const MAX_SHARD_FILES = 115;

interface Hotspot {
  line: number;
  kind:
    | "noop_handler"
    | "swallowed_catch"
    | "raw_dialog"
    | "button_missing_type"
    | "icon_button_no_label"
    | "todo_fixme"
    | "api_mismatch"
    | "dead_link"
    | "hardcoded_light_color";
  detail: string;
}

interface FileScan {
  file: string;
  lines: number;
  buttons: number;
  forms: number;
  links: number;
  apiCalls: { line: number; method: string; path: string }[];
  navLinks: { line: number; target: string }[];
  hotspots: Hotspot[];
}

interface ShardDef {
  id: string;
  track: "A" | "B";
  label: string;
  files: string[];
  routesOrScreens: string[];
  hotspotsCount: number;
}

function normSlash(p: string): string {
  return p.replace(/\\/g, "/");
}

function listTrackedFiles(): string[] {
  const raw = execSync("git ls-files -co --exclude-standard", { encoding: "utf8" });
  return raw
    .split(/\r?\n/)
    .map((f) => normSlash(f.trim()))
    .filter(Boolean)
    .filter((f) => {
      if (f.startsWith("src/web/") || f.startsWith("src/shared/")) {
        return /\.(ts|tsx|css)$/.test(f) && !f.endsWith(".d.ts");
      }
      if (f.startsWith("src/server/")) {
        return /\.(ts|tsx)$/.test(f) && !f.endsWith(".d.ts");
      }
      if (f.startsWith("mobile/src/")) {
        return /\.(ts|tsx)$/.test(f) && !f.endsWith(".d.ts");
      }
      return false;
    })
    .sort();
}

function normalizePathPattern(p: string): string {
  const noQuery = p.split("?")[0].split("#")[0];
  const clean = noQuery.replace(/\/+$/, "") || "/";
  return clean
    .replace(/\$\{[^}]+\}/g, ":param")
    .replace(/\[([^\]]+)\]/g, ":$1")
    .replace(/:([A-Za-z0-9_]+)/g, ":param");
}

function routeMatches(callPath: string, registeredPatterns: Set<string>, prefixPatterns: string[]): boolean {
  const norm = normalizePathPattern(callPath);
  if (registeredPatterns.has(norm)) return true;
  for (const pref of prefixPatterns) {
    if (norm === pref || norm.startsWith(`${pref}/`)) return true;
  }
  const segs = norm.split("/");
  for (const pat of registeredPatterns) {
    const pSegs = pat.split("/");
    if (pSegs.length !== segs.length) {
      // Allow trailing wildcard
      if (pSegs[pSegs.length - 1] === "*" && segs.length >= pSegs.length - 1) {
        let ok = true;
        for (let i = 0; i < pSegs.length - 1; i++) {
          if (pSegs[i] !== ":param" && segs[i] !== ":param" && pSegs[i] !== segs[i]) { ok = false; break; }
          if (pSegs[i] !== ":param" && segs[i] !== ":param" && pSegs[i] !== segs[i]) { ok = false; break; }
        }
        if (ok) return true;
      }
      continue;
    }
    let ok = true;
    for (let i = 0; i < segs.length; i++) {
      if (pSegs[i] === ":param" || segs[i] === ":param" || pSegs[i] === "*") continue;
      if (pSegs[i] !== segs[i]) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

function collectWebRoutes(): { publicRoutes: string[]; authRoutes: string[]; appRoutes: string[]; settingsRoutes: string[]; consoleRoutesList: string[]; allWebRoutes: string[] } {
  const router = readFileSync("src/web/router.tsx", "utf8");
  const consoleRouter = readFileSync("src/web/pages/console/router.tsx", "utf8");
  const SETTINGS = new Set([
    "general", "ai", "branding", "appearance", "team", "team/onboarding", "team-ai", "channels",
    "apps", "apps/social", "apps/mail", "apps/webhooks", "billing", "account", "notifications",
    "calendar", "mail", "mailboxes", "domains", "domains/:id", "deliverability", "connections",
    "mail-apps", "mail-archive", "admin", "delegations", "sso", "data-requests", "developers",
    "sign-up-emails", "import", "tours",
  ]);
  const rawPaths = [...router.matchAll(/path:\s*"([^"]+)"/g)].map((m) => m[1]);
  const publicRoutes: string[] = [];
  const authRoutes: string[] = [];
  const appRoutes: string[] = [];
  const settingsRoutes: string[] = [];
  const AUTH_SET = new Set(["/login", "/signup", "/invite/:token", "/forgot-password", "/reset-password", "/email-verified", "/mnet/devices", "/mnet/authorize", "/oauth/authorize"]);

  for (const p of rawPaths) {
    if (p === "/app" || p === "settings" || p === "/console/*" || p === "*") continue;
    if (p.startsWith("/")) {
      if (AUTH_SET.has(p)) authRoutes.push(p);
      else publicRoutes.push(p);
    } else if (SETTINGS.has(p)) {
      settingsRoutes.push(`/app/settings/${p}`);
    } else {
      appRoutes.push(`/app/${p}`);
    }
  }
  appRoutes.unshift("/app");
  settingsRoutes.unshift("/app/settings");
  for (const m of APP_MOVES) {
    const full = `/app/${m.path}`;
    if (!appRoutes.includes(full)) appRoutes.push(full);
  }
  const consoleRoutesList = ["/console"];
  for (const m of consoleRouter.matchAll(/path="([^"]+)"/g)) {
    if (m[1] === "*") continue;
    consoleRoutesList.push(`/console/${m[1]}`);
  }
  const allWebRoutes = Array.from(new Set([...publicRoutes, ...authRoutes, ...appRoutes, ...settingsRoutes, ...consoleRoutesList]));
  return { publicRoutes, authRoutes, appRoutes, settingsRoutes, consoleRoutesList, allWebRoutes };
}

function collectMobileRoutes(): string[] {
  const mobileDir = "mobile/src/app";
  const screens: string[] = [];
  const walk = (d: string, rel = "") => {
    for (const f of readdirSync(d)) {
      const full = path.join(d, f);
      if (statSync(full).isDirectory()) {
        walk(full, `${rel}/${f}`);
      } else if (/\.tsx$/.test(f) && !f.startsWith("_")) {
        const cleanRel = rel.replace(/\/\([^)]+\)/g, "");
        const route = `${cleanRel}/${f.replace(/\.tsx$/, "")}`.replace(/\/index$/, "") || "/";
        screens.push(route);
      }
    }
  };
  if (existsSync(mobileDir)) walk(mobileDir);
  return Array.from(new Set(screens)).sort();
}

async function collectServerInventory() {
  const db = openSqlite(":memory:");
  await migrate(db);
  const app = createApp({
    db,
    config: loadConfig({ APP_SECRET: "x".repeat(40), DEMO_MODE: "true" }),
    dns: new StaticResolver(),
    outbound: new LogOutbound(),
    now: () => new Date(),
    fetch,
    log: nullLogger,
  });
  const consoleApp = consoleRoutes();
  const r10App = r10Routes(new WeakMap());
  const r11App = r11Routes(new WeakMap());
  const v1App = v1Routes();

  const seen = new Set<string>();
  const endpoints: { method: string; path: string }[] = [];
  const addRoutes = (routes: { method: string; path: string }[], prefix = "") => {
    for (const r of routes) {
      const fullPath = prefix ? `${prefix}${r.path === "/" ? "" : r.path}` : r.path;
      if (r.method === "ALL" || fullPath === "/api/v1/*" || fullPath === "/api/v1") continue;
      if (!fullPath.startsWith("/api") && !fullPath.startsWith("/forms-embed") && !fullPath.startsWith("/share/")) continue;
      const key = `${r.method} ${fullPath}`;
      if (seen.has(key)) continue;
      seen.add(key);
      endpoints.push({ method: r.method, path: fullPath });
    }
  };

  addRoutes(app.routes);
  addRoutes(v1App.routes, "/api/v1");
  addRoutes(consoleApp.routes);
  addRoutes(r10App.routes);
  addRoutes(r11App.routes);

  const mcpTools = [...readFileSync("src/server/routes/mcp-server.ts", "utf8").matchAll(/registerTool\("([a-z0-9_]+)"/g)].map((m) => m[1]);
  endpoints.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  return { endpoints, mcpTools };
}

function scanFile(
  file: string,
  serverPatterns: Set<string>,
  serverMethodPaths: Set<string>,
  webRoutePatterns: Set<string>,
  mobileRoutePatterns: Set<string>,
): FileScan {
  const content = readFileSync(file, "utf8");
  const lines = content.split("\n");
  const isMobile = file.startsWith("mobile/");
  const isWeb = file.startsWith("src/web/");
  const isUiFile = /\.(tsx)$/.test(file);

  const buttons = (content.match(/<button\b|<Button\b|<Pressable\b|<TouchableOpacity\b/g) || []).length;
  const forms = (content.match(/<form\b|onSubmit=/g) || []).length;
  const links = (content.match(/<Link\b|navigate\(|router\.(push|replace)\(/g) || []).length;

  const apiCalls: { line: number; method: string; path: string }[] = [];
  const navLinks: { line: number; target: string }[] = [];
  const hotspots: Hotspot[] = [];
  const hasFormTag = /<form\b/.test(content);

  const serverPrefixes = ["/api/auth", "/api/public", "/api/inbound", "/api/webhooks", "/api/v1/openapi"];

  lines.forEach((lineText, idx) => {
    const lineNo = idx + 1;
    const trimmed = lineText.trim();

    if (/on(?:Click|Press)=\{\(\)\s*=>\s*\{\s*\}\}/.test(lineText)) {
      hotspots.push({ line: lineNo, kind: "noop_handler", detail: trimmed.slice(0, 140) });
    }
    if (/\.catch\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/.test(lineText) && (isWeb || isMobile)) {
      hotspots.push({ line: lineNo, kind: "swallowed_catch", detail: trimmed.slice(0, 140) });
    }
    if (/\bwindow\.(alert|confirm|prompt)\s*\(|\b(?:^|[^.\w])(alert|confirm|prompt)\s*\(/.test(lineText) && isWeb && !/Alert\./.test(lineText)) {
      hotspots.push({ line: lineNo, kind: "raw_dialog", detail: trimmed.slice(0, 140) });
    }
    if (hasFormTag && isWeb && /<button\b/.test(lineText) && !/\btype=/.test(lineText) && !/type=/.test(lines[idx + 1] ?? "")) {
      hotspots.push({ line: lineNo, kind: "button_missing_type", detail: trimmed.slice(0, 140) });
    }
    if (/\b(?:TODO|FIXME|HACK|XXX)\b/.test(lineText)) {
      hotspots.push({ line: lineNo, kind: "todo_fixme", detail: trimmed.slice(0, 140) });
    }
    if (isWeb && isUiFile && /\b(?:bg-white|text-black)\b/.test(lineText) && !/dark:/.test(lineText)) {
      hotspots.push({ line: lineNo, kind: "hardcoded_light_color", detail: trimmed.slice(0, 140) });
    }

    // Extract API calls
    if (isWeb) {
      for (const m of lineText.matchAll(/\b(?:api|apiClient)\.(get|post|put|patch|delete|del)\s*(?:<[^>]+>)?\s*\(\s*([`'"])(\/[^`'"\s]+)\2/g)) {
        const meth = m[1] === "del" ? "DELETE" : m[1].toUpperCase();
        const apiPath = `/api${m[3].startsWith("/api") ? m[3].slice(4) : m[3]}`;
        apiCalls.push({ line: lineNo, method: meth, path: apiPath });
      }
      for (const m of lineText.matchAll(/\bconsoleGet\s*(?:<[^>]+>)?\s*\(\s*([`'"])(\/console[^`'"\s]+)\1/g)) {
        apiCalls.push({ line: lineNo, method: "GET", path: `/api${m[2]}` });
      }
      for (const m of lineText.matchAll(/\bfetch\s*\(\s*([`'"])(\/api\/[^`'"\s]+)\1/g)) {
        apiCalls.push({ line: lineNo, method: "FETCH", path: m[2] });
      }
    }
    if (isMobile) {
      for (const m of lineText.matchAll(/t\.request\s*(?:<[^>]+>)?\s*\(\s*"([A-Z]+)"\s*,\s*([`'"])(\/[^`'"\s]+)\2/g)) {
        const apiPath = `/api${m[3].startsWith("/api") ? m[3].slice(4) : m[3]}`;
        apiCalls.push({ line: lineNo, method: m[1], path: apiPath });
      }
    }

    // Extract internal navigation links
    if (isWeb && isUiFile) {
      for (const m of lineText.matchAll(/(?:<Link[^>]*\bto=|\bnavigate\()\s*([`'"])(\/[^`'"\s]+)\1/g)) {
        navLinks.push({ line: lineNo, target: m[2] });
      }
    }
    if (isMobile && isUiFile) {
      for (const m of lineText.matchAll(/\brouter\.(?:push|replace)\(\s*([`'"])(\/[^`'"\s]+)\1/g)) {
        navLinks.push({ line: lineNo, target: m[2] });
      }
    }
  });

  // Validate API calls
  for (const call of apiCalls) {
    if (call.path.includes("${") && call.path.endsWith("/")) continue;
    const okPath = routeMatches(call.path, serverPatterns, serverPrefixes);
    if (!okPath) {
      hotspots.push({ line: call.line, kind: "api_mismatch", detail: `${call.method} ${call.path} not found in server routes` });
    } else if (call.method !== "FETCH") {
      const norm = normalizePathPattern(call.path);
      const okMethod = serverMethodPaths.has(`${call.method} ${norm}`) || serverPrefixes.some((p) => norm.startsWith(p));
      if (!okMethod && !norm.includes(":param")) {
        hotspots.push({ line: call.line, kind: "api_mismatch", detail: `Method ${call.method} for ${call.path} not matched in server routes` });
      }
    }
  }

  // Validate navigation links
  for (const nav of navLinks) {
    const clean = nav.target.split("?")[0].split("#")[0];
    if (!clean || clean.startsWith("/api/") || clean.startsWith("/forms-embed") || clean.startsWith("/share/")) continue;
    const patterns = isMobile ? mobileRoutePatterns : webRoutePatterns;
    if (!routeMatches(clean, patterns, [])) {
      hotspots.push({ line: nav.line, kind: "dead_link", detail: `Navigation target ${nav.target} not found in registered routes` });
    }
  }

  return { file, lines: lines.length, buttons, forms, links, apiCalls, navLinks, hotspots };
}

function assignTrackAShard(file: string): string {
  if (file.startsWith("src/shared/")) return "A0-shared";
  if (file.startsWith("src/web/components/ui/") || file.startsWith("src/web/layouts/") || /^src\/web\/[^/]+\.css$/.test(file)) return "A1-web-ui-layouts";
  if (file.startsWith("src/web/components/")) return "A2-web-components";
  if (file.startsWith("src/web/lib/") || file.startsWith("src/web/i18n/") || file.startsWith("src/web/sw/") || /^src\/web\/[^/]+\.tsx?$/.test(file)) return "A3-web-lib-i18n";
  if (/^src\/web\/pages\/[^/]+\.tsx?$/.test(file)) return "A4-web-public-auth";
  if (file.startsWith("src/web/pages/console/")) return "A12-console";
  if (file.startsWith("src/web/pages/app/")) {
    const rel = file.slice("src/web/pages/app/".length);
    if (rel.startsWith("mail/") || /^(webmail|inbox|helpdesk|one-inbox|domains|domain-detail|mailboxes|deliverability|channels)/.test(rel)) return "A5-app-mail-inbox";
    if (rel.startsWith("workspace-ai/") || rel.startsWith("automations/") || /^(dashboard|my-work|activity|notifications|onboarding|home-widgets|agents|agent-trigger|ai-|teamai|approvals)/.test(rel)) return "A6-app-core-ai-auto";
    if (rel.startsWith("work/docs-visual/") || /^work\/(tasks|task-|triage|sprint|timeline|workload|table|tables|my-|paged-tasks|docs|mindmap|courses)/.test(rel) || /^(help-center|sites|blog|docs-links)/.test(rel)) return "A7-app-work-tasks-docs";
    if (rel.startsWith("people-r126/") || rel.startsWith("work/forms") || rel.startsWith("work/reports") || /^work\/(contacts|crm|deals|invoices|portal|portals|time|reports|dashboards|portfolio|goals|templates|schedule|repeat|share-sheet|slash-menu|guest)/.test(rel) || /^analyses/.test(rel)) return "A8-app-work-crm-ops";
    if (rel.startsWith("work/booking-plus/") || /^work\/(meetings|meeting-|prejoin|video|webinar|scheduling|chat)/.test(rel) || /^(spaces|lobby|social)/.test(rel)) return "A9-app-collab-social";
    if (/^(tools|files)/.test(rel)) return "A10-app-tools-files";
    return "A11-app-settings";
  }
  return "A3-web-lib-i18n";
}

function assignTrackBShard(file: string): string {
  if (file.startsWith("src/server/")) {
    const rel = file.slice("src/server/".length);
    if (/^(auth|collab|db|realtime|lib|emails|shims|generated)\//.test(rel) || !rel.includes("/")) return "B1-server-core-auth";
    if (/^services\/(mail|dns|deliverability|mailserver|dav|channels)\//.test(rel) || /^routes\/.*(mail|domain|address|inbox|channel|deliverability|dav|inbound|deliveries|helpdesk|one-inbox|thread)/.test(rel)) return "B2-server-mail-comms";
    if (/^services\/(suite|booking|docs-plus|forms|invoices|portal|expenses)\b/.test(rel) || /^routes\/(suite|tasks|triage|sprints|workload|checklists|doc-|thread-|chat-|computed|dashboards|forms|booking|invoices|expenses|bill-time|tables|courses|help-center|sites|blog|client-portal|portal-|crm-|mentions|teamai|reporting|share-links|calendar|flows|automation-recipes|catchup|counts|nav-menu|push|web-push|public|meeting)/.test(rel)) return "B3-server-work-suite";
    if (/^services\/(ai|agents|tools|links|campaigns|storage)\//.test(rel) || /^routes\/(mcp-server|ai|ask|agents|approvals|agent-|tools|vault|links|campaigns|attachment-index|translate|secure-share)/.test(rel)) return "B4-server-ai-tools";
    return "B5-server-platform-console";
  }
  if (file.startsWith("mobile/src/")) {
    const rel = file.slice("mobile/src/".length);
    if (/^(api|components|i18n)\//.test(rel) || !rel.includes("/") || /^app\/(\(tabs\)\/|_layout\.tsx|\+native-intent\.ts|index\.tsx|sign-in\.tsx|get-started\.tsx|blocked\.tsx|two-factor\.tsx)/.test(rel)) return "B6-mobile-core-tabs";
    if (/^app\/(compose|thread|one-inbox|email-setup|connect-mailbox|free-address|domains|mail-|chat|meetings|meeting-notes|spaces|space|lobby|calendar|scheduling|booking|social|search|notifications|visits)/.test(rel)) return "B7-mobile-comms-social";
    if (rel.startsWith("app/")) return "B8-mobile-work-tools-settings";
    return "B9-mobile-lib-sample";
  }
  return "B5-server-platform-console";
}

const SHARD_LABELS: Record<string, { track: "A" | "B"; label: string }> = {
  "A0-shared": { track: "A", label: "Shared contracts, flags, schemas, and copy" },
  "A1-web-ui-layouts": { track: "A", label: "Web UI primitives, layouts, and theme CSS" },
  "A2-web-components": { track: "A", label: "Web feature and tool components" },
  "A3-web-lib-i18n": { track: "A", label: "Web lib, API client, i18n, SW, and routers" },
  "A4-web-public-auth": { track: "A", label: "Web public, marketing, auth, booking, and legal pages" },
  "A5-app-mail-inbox": { track: "A", label: "App Mail, Webmail, Inbox, Helpdesk, Domains, Channels" },
  "A6-app-core-ai-auto": { track: "A", label: "App Dashboard, My Work, AI, Agents, Approvals, Automations" },
  "A7-app-work-tasks-docs": { track: "A", label: "App Work Suite 1: Tasks, Docs, Visuals, Sites, Help Center" },
  "A8-app-work-crm-ops": { track: "A", label: "App Work Suite 2: Contacts, CRM, Invoices, Forms, Reports" },
  "A9-app-collab-social": { track: "A", label: "App Meetings, Rooms, Chat, Spaces, Social" },
  "A10-app-tools-files": { track: "A", label: "App Tools, Editors, Vault, Campaigns, Files" },
  "A11-app-settings": { track: "A", label: "App Settings, Team, Billing, Connections, Admin" },
  "A12-console": { track: "A", label: "Operator Console (/console/*)" },
  "B1-server-core-auth": { track: "B", label: "Server Core, Auth, Collab, DB, Realtime, Lib" },
  "B2-server-mail-comms": { track: "B", label: "Server Mail, Domains, DNS, Deliverability, Channels, DAV" },
  "B3-server-work-suite": { track: "B", label: "Server Work Suite, Booking, Docs+, Forms, Invoices" },
  "B4-server-ai-tools": { track: "B", label: "Server AI, Agents, MCP, Tools, Links, Campaigns" },
  "B5-server-platform-console": { track: "B", label: "Server Platform, Billing, Connect, v1, Console" },
  "B6-mobile-core-tabs": { track: "B", label: "Mobile Core, API, Components, i18n, Auth, Tabs" },
  "B7-mobile-comms-social": { track: "B", label: "Mobile Comms & Social screens" },
  "B8-mobile-work-tools-settings": { track: "B", label: "Mobile Work, AI, Tools, Files, Settings screens" },
  "B9-mobile-lib-sample": { track: "B", label: "Mobile Lib & Sample data" },
};

async function main() {
  const allFiles = listTrackedFiles();
  const webRoutes = collectWebRoutes();
  const mobileRoutes = collectMobileRoutes();
  const serverInv = await collectServerInventory();

  const serverPatterns = new Set<string>(serverInv.endpoints.map((e) => normalizePathPattern(e.path)));
  const serverMethodPaths = new Set<string>(serverInv.endpoints.map((e) => `${e.method} ${normalizePathPattern(e.path)}`));
  const webRoutePatterns = new Set<string>(webRoutes.allWebRoutes.map((r) => normalizePathPattern(r)));
  const mobileRoutePatterns = new Set<string>(mobileRoutes.map((r) => normalizePathPattern(r)));

  const scans: Record<string, FileScan> = {};
  const buckets = new Map<string, string[]>();

  for (const file of allFiles) {
    scans[file] = scanFile(file, serverPatterns, serverMethodPaths, webRoutePatterns, mobileRoutePatterns);
    const baseShard = file.startsWith("src/web/") || file.startsWith("src/shared/") ? assignTrackAShard(file) : assignTrackBShard(file);
    const list = buckets.get(baseShard) ?? [];
    list.push(file);
    buckets.set(baseShard, list);
  }

  // Auto-split any shard > MAX_SHARD_FILES into deterministic sub-shards
  const shards: ShardDef[] = [];
  for (const [baseId, files] of [...buckets.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const meta = SHARD_LABELS[baseId];
    const parts = Math.ceil(files.length / MAX_SHARD_FILES);
    for (let i = 0; i < parts; i++) {
      const slice = files.slice(i * MAX_SHARD_FILES, (i + 1) * MAX_SHARD_FILES);
      const suffix = parts > 1 ? String.fromCharCode(97 + i) : "";
      const id = `${baseId}${suffix}`;
      const hotspotsCount = slice.reduce((acc, f) => acc + scans[f].hotspots.length, 0);
      const routesOrScreens =
        id.startsWith("A4") ? [...webRoutes.publicRoutes, ...webRoutes.authRoutes]
        : id.startsWith("A12") ? webRoutes.consoleRoutesList
        : id.startsWith("A11") ? webRoutes.settingsRoutes
        : id.startsWith("A") ? webRoutes.appRoutes
        : id.startsWith("B6") || id.startsWith("B7") || id.startsWith("B8") ? mobileRoutes
        : [];
      shards.push({ id, track: meta.track, label: meta.label + (parts > 1 ? ` (part ${i + 1}/${parts})` : ""), files: slice, routesOrScreens, hotspotsCount });
    }
  }

  // Mathematical assertions: 100% coverage and zero overlap
  const seenFiles = new Set<string>();
  let duplicates = 0;
  for (const s of shards) {
    for (const f of s.files) {
      if (seenFiles.has(f)) duplicates++;
      seenFiles.add(f);
    }
  }
  const missing = allFiles.filter((f) => !seenFiles.has(f));
  if (duplicates > 0 || missing.length > 0 || seenFiles.size !== allFiles.length) {
    console.error(`ASSERTION FAILED: total=${allFiles.length}, assigned=${seenFiles.size}, duplicates=${duplicates}, missing=${missing.length}`);
    process.exit(1);
  }

  const totals = {
    files: allFiles.length,
    trackAFiles: allFiles.filter((f) => f.startsWith("src/web/") || f.startsWith("src/shared/")).length,
    trackBFiles: allFiles.filter((f) => f.startsWith("src/server/") || f.startsWith("mobile/src/")).length,
    webRoutes: webRoutes.allWebRoutes.length,
    mobileScreens: mobileRoutes.length,
    serverEndpoints: serverInv.endpoints.length,
    mcpTools: serverInv.mcpTools.length,
    webhookEvents: WEBHOOK_EVENTS.length,
    buttons: Object.values(scans).reduce((a, s) => a + s.buttons, 0),
    forms: Object.values(scans).reduce((a, s) => a + s.forms, 0),
    links: Object.values(scans).reduce((a, s) => a + s.links, 0),
    hotspots: Object.values(scans).reduce((a, s) => a + s.hotspots.length, 0),
    shards: shards.length,
  };

  mkdirSync(".data/audit/shards", { recursive: true });
  writeFileSync(
    ".data/audit/manifest.json",
    JSON.stringify({ generatedAt: new Date().toISOString(), totals, webRoutes, mobileRoutes, server: serverInv, shards, scans }, null, 2),
  );

  console.log(`Manifest OK: ${totals.files} files (${totals.trackAFiles} Track A, ${totals.trackBFiles} Track B), ${totals.shards} shards, ${totals.webRoutes} web routes, ${totals.mobileScreens} mobile screens, ${totals.serverEndpoints} server endpoints, ${totals.buttons} buttons, ${totals.forms} forms, ${totals.hotspots} pre-scan hotspots`);
  for (const s of shards) {
    console.log(`  ${s.id.padEnd(30)} ${String(s.files.length).padStart(4)} files  ${String(s.hotspotsCount).padStart(4)} hotspots`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

