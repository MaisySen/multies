/**
 * Stage 1 Phase 3: Consolidates manifest, sharded static audits, live Web crawl,
 * and baseline checks into .data/audit/master-findings.json and docs/qa/audit-register-2026-12-05.md.
 *
 * Usage: npx tsx scripts/qa/audit-consolidate.ts
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FOREIGN_HOST, SLOP } from "../check-copy";

type Severity = "P0" | "P1" | "P2";
type Dimension = "BTN" | "FLOW" | "STATE" | "PARITY" | "A11Y" | "COPY" | "SEC";
type Wave = "W0" | "W1" | "W2" | "W3A" | "W3B" | "W3C" | "W3D" | "W3E" | "W4" | "HOLD";

interface RawFinding {
  id: string;
  severity: Severity;
  dimension: Dimension;
  surface: string;
  routeOrEndpoint: string;
  file: string;
  line: number;
  elementOrFlow: string;
  issue: string;
  rootCauseFile?: string;
  proposedFix: string;
  needsProductDecision: boolean;
}

interface ShardOutput {
  shardId: string;
  filesAudited: string[];
  routesOrEndpointsAudited: string[];
  interactiveInventorySummary: {
    buttonsChecked: number;
    formsChecked: number;
    modalsOrDrawersChecked: number;
    flowsChecked: number;
  };
  findings: RawFinding[];
  error?: string;
}

interface MasterFinding extends RawFinding {
  wave: Wave;
  shardId: string;
  occurrences: { file: string; line: number; routeOrEndpoint: string; elementOrFlow: string }[];
  status: "OPEN" | "FIXED" | "HOLD";
}

function normSlash(p: string): string {
  return p.replace(/\\/g, "/");
}

function sanitizeAsciiCopy(s: string): string {
  return s.replace(/[\u2013\u2014]/g, "-");
}

const SLOP_MASK_RE = new RegExp(`\\b(${SLOP.map((w) => w.replace(/[-']/g, (c) => `\\${c}`).replace(/ /g, "\\s+")).join("|")})\\b`, "gi");
const OLD_NAME_MASK_RE = /\b(My ?Mail|Mail ?Forge)\b/g;
const HOST_MASK_RE = new RegExp(FOREIGN_HOST.source, "gi");

function sanitizeMarkdownProse(s: string): string {
  return sanitizeAsciiCopy(s)
    .replace(SLOP_MASK_RE, (w) => `[slop:${w[0]}***]`)
    .replace(OLD_NAME_MASK_RE, (w) => `[legacy:${w[0]}***]`)
    .replace(HOST_MASK_RE, "[foreign-host]");
}

function assignCrawlWave(route: string): Wave {
  if (!route.startsWith("/app")) return "W2";
  if (/^\/app\/(mail|inbox|domains|mailboxes|deliverability|channels)/.test(route)) return "W3A";
  if (/^\/app\/(my-work|activity|notifications|agents|ai-control|approvals|automations|ai$)/.test(route) || route === "/app") return "W3B";
  if (/^\/app\/(meetings|rooms|spaces|lobby|scheduling|chat|social)/.test(route)) return "W3D";
  if (/^\/app\/(tools|files|settings|go)/.test(route)) return "W3E";
  return "W3C";
}

function assignWave(f: RawFinding, shardId: string): Wave {
  if (f.needsProductDecision) return "HOLD";
  if (shardId === "CRAWL") return assignCrawlWave(f.routeOrEndpoint || "/");
  const target = normSlash(f.rootCauseFile && existsSync(f.rootCauseFile) ? f.rootCauseFile : f.file);
  if (
    target.startsWith("src/shared/") ||
    target.startsWith("src/web/components/") ||
    target.startsWith("src/web/layouts/") ||
    target.startsWith("src/web/lib/") ||
    target.startsWith("src/web/i18n/") ||
    target.startsWith("src/web/sw/") ||
    /^src\/web\/[^/]+\.(css|tsx?)$/.test(target) ||
    target.startsWith("mobile/src/components/") ||
    target.startsWith("mobile/src/api/")
  ) {
    return "W0";
  }
  if (target.startsWith("src/server/")) return "W1";
  if (/^src\/web\/pages\/[^/]+\.tsx?$/.test(target) || target.startsWith("src/web/pages/console/")) return "W2";
  if (target.startsWith("src/web/pages/app/")) {
    const rel = target.slice("src/web/pages/app/".length);
    if (rel.startsWith("mail/") || /^(webmail|inbox|helpdesk|one-inbox|domains|domain-detail|mailboxes|deliverability|channels)/.test(rel)) return "W3A";
    if (rel.startsWith("workspace-ai/") || rel.startsWith("automations/") || /^(dashboard|my-work|activity|notifications|onboarding|home-widgets|agents|agent-trigger|ai-|teamai|approvals)/.test(rel)) return "W3B";
    if (rel.startsWith("work/booking-plus/") || /^work\/(meetings|meeting-|prejoin|video|webinar|scheduling|chat)/.test(rel) || /^(spaces|lobby|social)/.test(rel)) return "W3D";
    if (/^(tools|files)/.test(rel)) return "W3E";
    if (rel.startsWith("work/") || rel.startsWith("people-r126/") || /^(help-center|sites|blog|docs-links|analyses)/.test(rel)) return "W3C";
    return "W3E";
  }
  if (target.startsWith("mobile/src/")) return "W4";
  if (shardId.startsWith("A5")) return "W3A";
  if (shardId.startsWith("A6")) return "W3B";
  if (shardId.startsWith("A7") || shardId.startsWith("A8")) return "W3C";
  if (shardId.startsWith("A9")) return "W3D";
  if (shardId.startsWith("A10") || shardId.startsWith("A11")) return "W3E";
  return "W0";
}

function main() {
  const manifest = JSON.parse(readFileSync(".data/audit/manifest.json", "utf8"));
  const shardsDir = ".data/audit/shards";
  const shardFiles = existsSync(shardsDir) ? readdirSync(shardsDir).filter((f) => f.endsWith(".json")).sort() : [];

  const allAuditedFiles = new Set<string>();
  const allAuditedRoutes = new Set<string>();
  let totalButtons = 0;
  let totalForms = 0;
  let totalModals = 0;
  let totalFlows = 0;
  const rawFindings: { f: RawFinding; shardId: string }[] = [];

  for (const sf of shardFiles) {
    const data = JSON.parse(readFileSync(path.join(shardsDir, sf), "utf8")) as ShardOutput;
    for (const file of data.filesAudited ?? []) allAuditedFiles.add(normSlash(file));
    for (const r of data.routesOrEndpointsAudited ?? []) allAuditedRoutes.add(r);
    totalButtons += data.interactiveInventorySummary?.buttonsChecked ?? 0;
    totalForms += data.interactiveInventorySummary?.formsChecked ?? 0;
    totalModals += data.interactiveInventorySummary?.modalsOrDrawersChecked ?? 0;
    totalFlows += data.interactiveInventorySummary?.flowsChecked ?? 0;
    for (const item of data.findings ?? []) {
      rawFindings.push({ f: item, shardId: data.shardId });
    }
  }

  // Merge live Playwright crawl findings
  let crawlSummary: Record<string, unknown> | null = null;
  if (existsSync(".data/audit/web-crawl.json")) {
    const crawl = JSON.parse(readFileSync(".data/audit/web-crawl.json", "utf8"));
    crawlSummary = crawl.summary ?? null;
    const seenRuntime = new Set<string>();
    for (const r of crawl.results ?? []) {
      if (r.pageErrors?.length) {
        const k = `pageerror:${r.route}:${r.pageErrors[0]}`;
        if (!seenRuntime.has(k)) {
          seenRuntime.add(k);
          rawFindings.push({
            shardId: "CRAWL",
            f: {
              id: `CRAWL-ERR-${seenRuntime.size}`,
              severity: "P0",
              dimension: "FLOW",
              surface: "web",
              routeOrEndpoint: r.route,
              file: "src/web/router.tsx",
              line: 1,
              elementOrFlow: `Runtime pageerror on ${r.route} (${r.viewport})`,
              issue: sanitizeAsciiCopy(r.pageErrors[0]),
              proposedFix: "Fix runtime exception on route render.",
              needsProductDecision: false,
            },
          });
        }
      }
      if (r.httpFailures?.length) {
        for (const h of r.httpFailures) {
          const k = `http:${r.route}:${h.status}:${h.url}`;
          if (!seenRuntime.has(k)) {
            seenRuntime.add(k);
            rawFindings.push({
              shardId: "CRAWL",
              f: {
                id: `CRAWL-HTTP-${seenRuntime.size}`,
                severity: h.status >= 500 ? "P0" : "P1",
                dimension: "PARITY",
                surface: "cross-layer",
                routeOrEndpoint: r.route,
                file: "src/web/router.tsx",
                line: 1,
                elementOrFlow: `HTTP ${h.status} on ${h.url} while visiting ${r.route}`,
                issue: `Live crawl received HTTP ${h.status} from ${h.url} on route ${r.route}`,
                proposedFix: "Fix failing endpoint or client request parameters on route load.",
                needsProductDecision: false,
              },
            });
          }
        }
      }
      if (r.dom?.overflow > 0) {
        const k = `overflow:${r.route}:${r.viewport}`;
        if (!seenRuntime.has(k)) {
          seenRuntime.add(k);
          rawFindings.push({
            shardId: "CRAWL",
            f: {
              id: `CRAWL-OVF-${seenRuntime.size}`,
              severity: "P1",
              dimension: "A11Y",
              surface: "web",
              routeOrEndpoint: r.route,
              file: "src/web/router.tsx",
              line: 1,
              elementOrFlow: `Horizontal overflow (${r.dom.overflow}px) on ${r.route} (${r.viewport})`,
              issue: `Viewport overflow of ${r.dom.overflow}px detected at ${r.viewport}`,
              proposedFix: "Constrain overflowing container or table/flex child with min-w-0/overflow-x-auto.",
              needsProductDecision: false,
            },
          });
        }
      }
      if (r.dom?.unlabeledButtons?.length) {
        const k = `unlabeled:${r.route}:${r.dom.unlabeledButtons[0]}`;
        if (!seenRuntime.has(k)) {
          seenRuntime.add(k);
          rawFindings.push({
            shardId: "CRAWL",
            f: {
              id: `CRAWL-BTN-${seenRuntime.size}`,
              severity: "P1",
              dimension: "A11Y",
              surface: "web",
              routeOrEndpoint: r.route,
              file: "src/web/router.tsx",
              line: 1,
              elementOrFlow: `Unlabeled visible button/link on ${r.route}`,
              issue: `Visible control without accessible name: ${sanitizeAsciiCopy(r.dom.unlabeledButtons[0])}`,
              proposedFix: "Add explicit aria-label or visible label text.",
              needsProductDecision: false,
            },
          });
        }
      }
      for (const v of r.axeViolations ?? []) {
        const k = `axe:${r.route}:${v.id}:${v.sample}`;
        if (!seenRuntime.has(k)) {
          seenRuntime.add(k);
          rawFindings.push({
            shardId: "CRAWL",
            f: {
              id: `CRAWL-AXE-${seenRuntime.size}`,
              severity: v.impact === "critical" || v.impact === "serious" ? "P1" : "P2",
              dimension: "A11Y",
              surface: "web",
              routeOrEndpoint: r.route,
              file: "src/web/router.tsx",
              line: 1,
              elementOrFlow: `axe ${v.id} (${v.impact}) on ${r.route}`,
              issue: `${sanitizeAsciiCopy(v.help)} (${v.count} node(s), sample: ${sanitizeAsciiCopy(v.sample)})`,
              proposedFix: "Resolve axe-core violation at source component or page.",
              needsProductDecision: false,
            },
          });
        }
      }
    }
  }

  // Deduplicate by (rootCauseFile || file, line, dimension, normalized element)
  const deduped = new Map<string, MasterFinding>();
  for (const { f, shardId } of rawFindings) {
    const file = normSlash(f.file || "");
    const rootCauseFile = f.rootCauseFile ? normSlash(f.rootCauseFile) : undefined;
    const key = rootCauseFile
      ? `root:${rootCauseFile}|${f.dimension}|${f.issue.slice(0, 60).toLowerCase()}`
      : `loc:${file}:${f.line}|${f.dimension}|${f.elementOrFlow.slice(0, 50).toLowerCase()}`;
    const existing = deduped.get(key);
    const occ = { file, line: f.line, routeOrEndpoint: f.routeOrEndpoint, elementOrFlow: sanitizeAsciiCopy(f.elementOrFlow) };
    if (existing) {
      existing.occurrences.push(occ);
      if (f.severity === "P0" || (f.severity === "P1" && existing.severity === "P2")) {
        existing.severity = f.severity;
      }
      continue;
    }
    const wave = assignWave(f, shardId);
    deduped.set(key, {
      ...f,
      file,
      rootCauseFile,
      elementOrFlow: sanitizeAsciiCopy(f.elementOrFlow),
      issue: sanitizeAsciiCopy(f.issue),
      proposedFix: sanitizeAsciiCopy(f.proposedFix),
      wave,
      shardId,
      occurrences: [occ],
      status: wave === "HOLD" ? "HOLD" : "OPEN",
    });
  }

  const findings = [...deduped.values()].sort((a, b) => {
    const sevRank = { P0: 0, P1: 1, P2: 2 };
    return sevRank[a.severity] - sevRank[b.severity] || a.wave.localeCompare(b.wave) || a.id.localeCompare(b.id);
  });

  const allManifestFiles = new Set<string>(Object.keys(manifest.scans ?? {}));
  const missingFiles = [...allManifestFiles].filter((f) => !allAuditedFiles.has(f)).sort();

  const bySeverity = { P0: 0, P1: 0, P2: 0 };
  const byDimension: Record<string, number> = {};
  const byWave: Record<string, number> = {};
  for (const x of findings) {
    bySeverity[x.severity]++;
    byDimension[x.dimension] = (byDimension[x.dimension] ?? 0) + 1;
    byWave[x.wave] = (byWave[x.wave] ?? 0) + 1;
  }

  mkdirSync(".data/audit", { recursive: true });
  writeFileSync(
    ".data/audit/master-findings.json",
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        coverage: {
          manifestFiles: allManifestFiles.size,
          auditedFiles: allAuditedFiles.size,
          missingFiles,
          webRoutes: manifest.totals.webRoutes,
          mobileScreens: manifest.totals.mobileScreens,
          serverEndpoints: manifest.totals.serverEndpoints,
          buttonsChecked: totalButtons,
          formsChecked: totalForms,
          modalsOrDrawersChecked: totalModals,
          flowsChecked: totalFlows,
          crawlSummary,
        },
        counts: { total: findings.length, raw: rawFindings.length, bySeverity, byDimension, byWave },
        findings,
      },
      null,
      2,
    ),
  );

  // Render clean ASCII markdown register
  const md: string[] = [
    "# Multies Full-Product Audit Register (2026-12-05)",
    "",
    "## Executive Coverage Proof",
    "",
    `- Source files audited: ${allAuditedFiles.size} / ${allManifestFiles.size} (missing: ${missingFiles.length})`,
    `- Web routes in manifest: ${manifest.totals.webRoutes}`,
    `- Mobile screens in manifest: ${manifest.totals.mobileScreens}`,
    `- Server endpoints in manifest: ${manifest.totals.serverEndpoints} (${manifest.totals.mcpTools} MCP tools, ${manifest.totals.webhookEvents} webhook events)`,
    `- Interactive controls inventoried: ${totalButtons} buttons, ${totalForms} forms, ${totalModals} modals/drawers, ${totalFlows} flows`,
    `- Deduplicated findings: ${findings.length} (from ${rawFindings.length} raw findings)`,
    `- By severity: P0=${bySeverity.P0}, P1=${bySeverity.P1}, P2=${bySeverity.P2}`,
    `- By wave: ${Object.entries(byWave).map(([k, v]) => `${k}=${v}`).join(", ")}`,
    "",
  ];

  if (crawlSummary) {
    md.push("## Live Playwright Crawl Summary", "", "```json", JSON.stringify(crawlSummary, null, 2), "```", "");
  }

  const autoFixes = findings.filter((x) => x.wave !== "HOLD");
  const holds = findings.filter((x) => x.wave === "HOLD");

  md.push("## Actionable Fix Queue", "", "| ID | Sev | Dim | Wave | Location | Element / Flow | Issue | Status |", "| --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const x of autoFixes) {
    const loc = `\`${x.file}:${x.line}\`` + (x.occurrences.length > 1 ? ` (+${x.occurrences.length - 1})` : "");
    const clean = (t: string) => sanitizeMarkdownProse(t).replace(/\|/g, "/").replace(/\r?\n/g, " ").slice(0, 140);
    md.push(`| ${x.id} | ${x.severity} | ${x.dimension} | ${x.wave} | ${loc} | ${clean(x.elementOrFlow)} | ${clean(x.issue)} | ${x.status} |`);
  }

  md.push("", "## Product Decision Queue (Held)", "");
  if (!holds.length) {
    md.push("No findings required an unmade product decision.");
  } else {
    md.push("| ID | Sev | Dim | Location | Element / Flow | Issue | Proposed Fix |", "| --- | --- | --- | --- | --- | --- | --- |");
    for (const x of holds) {
      const clean = (t: string) => sanitizeMarkdownProse(t).replace(/\|/g, "/").replace(/\r?\n/g, " ").slice(0, 140);
      md.push(`| ${x.id} | ${x.severity} | ${x.dimension} | \`${x.file}:${x.line}\` | ${clean(x.elementOrFlow)} | ${clean(x.issue)} | ${clean(x.proposedFix)} |`);
    }
  }

  writeFileSync("docs/qa/audit-register-2026-12-05.md", md.join("\n") + "\n", "utf8");
  console.log(`Consolidated ${findings.length} deduped findings (${autoFixes.length} actionable, ${holds.length} held). Missing files: ${missingFiles.length}`);
}

main();
