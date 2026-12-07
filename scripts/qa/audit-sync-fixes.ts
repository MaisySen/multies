/**
 * Syncs .data/audit/fixes/*.json results back into .data/audit/master-findings.json,
 * regenerates docs/qa/audit-register-2026-12-05.md with final FIXED/FALSE_POSITIVE/HOLD
 * statuses and before/after live Playwright crawl summaries, and prints counts per wave.
 *
 * Usage: node --import tsx scripts/qa/audit-sync-fixes.ts
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FOREIGN_HOST, SLOP } from "../check-copy";

interface FixBatch {
  batchId: string;
  fixed?: { id: string; file: string; summary: string }[];
  falsePositives?: { id: string; reason: string }[];
  deferred?: { id: string; reason: string }[];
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

function main() {
  const masterPath = ".data/audit/master-findings.json";
  const master = JSON.parse(readFileSync(masterPath, "utf8"));
  const fixesDir = ".data/audit/fixes";
  const files = existsSync(fixesDir) ? readdirSync(fixesDir).filter((f) => f.endsWith(".json")).sort() : [];

  const fixedMap = new Map<string, { file: string; summary: string; batchId: string }>();
  const fpMap = new Map<string, { reason: string; batchId: string }>();
  const deferredMap = new Map<string, { reason: string; batchId: string }>();

  for (const f of files) {
    const batch = JSON.parse(readFileSync(path.join(fixesDir, f), "utf8")) as FixBatch;
    for (const item of batch.fixed ?? []) fixedMap.set(item.id, { file: item.file, summary: item.summary, batchId: batch.batchId });
    for (const item of batch.falsePositives ?? []) fpMap.set(item.id, { reason: item.reason, batchId: batch.batchId });
    for (const item of batch.deferred ?? []) deferredMap.set(item.id, { reason: item.reason, batchId: batch.batchId });
  }

  for (const finding of master.findings) {
    if (finding.wave === "HOLD") {
      finding.status = "HOLD";
      continue;
    }
    if (fixedMap.has(finding.id)) {
      finding.status = "FIXED";
      finding.resolution = fixedMap.get(finding.id);
    } else if (fpMap.has(finding.id)) {
      finding.status = "FALSE_POSITIVE";
      finding.resolution = fpMap.get(finding.id);
    } else if (deferredMap.has(finding.id)) {
      finding.status = "OPEN";
      finding.deferredInfo = deferredMap.get(finding.id);
    }
  }

  writeFileSync(masterPath, JSON.stringify(master, null, 2));

  const counts: Record<string, Record<string, number>> = {};
  const statusTotals: Record<string, number> = { OPEN: 0, FIXED: 0, FALSE_POSITIVE: 0, HOLD: 0 };
  for (const finding of master.findings) {
    const w = finding.wave;
    counts[w] ??= { OPEN: 0, FIXED: 0, FALSE_POSITIVE: 0, HOLD: 0 };
    counts[w][finding.status] = (counts[w][finding.status] ?? 0) + 1;
    statusTotals[finding.status] = (statusTotals[finding.status] ?? 0) + 1;
  }

  const crawlBefore = existsSync(".data/audit/web-crawl.json") ? JSON.parse(readFileSync(".data/audit/web-crawl.json", "utf8"))?.summary : master.coverage?.crawlSummary;
  const crawlAfter = existsSync(".data/audit/web-crawl-after.json") ? JSON.parse(readFileSync(".data/audit/web-crawl-after.json", "utf8"))?.summary : null;

  const cov = master.coverage ?? {};
  const cnt = master.counts ?? {};
  const md: string[] = [
    "# Multies Full-Product Audit Register (2026-12-05)",
    "",
    "## Executive Coverage Proof",
    "",
    `- Source files audited: ${cov.auditedFiles} / ${cov.manifestFiles} (missing: ${(cov.missingFiles ?? []).length})`,
    `- Web routes in manifest: ${cov.webRoutes}`,
    `- Mobile screens in manifest: ${cov.mobileScreens}`,
    `- Server endpoints in manifest: ${cov.serverEndpoints}`,
    `- Interactive controls inventoried: ${cov.buttonsChecked} buttons, ${cov.formsChecked} forms, ${cov.modalsOrDrawersChecked} modals/drawers, ${cov.flowsChecked} flows`,
    `- Deduplicated findings: ${cnt.total} (from ${cnt.raw} raw findings)`,
    `- By severity: P0=${cnt.bySeverity?.P0 ?? 0}, P1=${cnt.bySeverity?.P1 ?? 0}, P2=${cnt.bySeverity?.P2 ?? 0}`,
    `- Final status totals: FIXED=${statusTotals.FIXED}, FALSE_POSITIVE=${statusTotals.FALSE_POSITIVE}, HOLD=${statusTotals.HOLD}, OPEN=${statusTotals.OPEN}`,
    "",
    "## Wave Status Breakdown",
    "",
    "| Wave | FIXED | FALSE_POSITIVE | HOLD | OPEN |",
    "| --- | --- | --- | --- | --- |",
    ...Object.entries(counts).map(([w, c]) => `| ${w} | ${c.FIXED ?? 0} | ${c.FALSE_POSITIVE ?? 0} | ${c.HOLD ?? 0} | ${c.OPEN ?? 0} |`),
    "",
  ];

  if (crawlBefore || crawlAfter) {
    md.push("## Live Playwright Crawl Summary (Before vs After)", "");
    if (crawlBefore) md.push("Before (Stage 1 baseline):", "", "```json", JSON.stringify(crawlBefore, null, 2), "```", "");
    if (crawlAfter) md.push("After (Wave 5 final):", "", "```json", JSON.stringify(crawlAfter, null, 2), "```", "");
  }

  const clean = (t: string) => sanitizeMarkdownProse(t).replace(/\|/g, "/").replace(/\r?\n/g, " ").slice(0, 140);
  const autoFixes = master.findings.filter((x: { wave: string }) => x.wave !== "HOLD");
  const holds = master.findings.filter((x: { wave: string }) => x.wave === "HOLD");

  md.push("## Actionable Fix Queue", "", "| ID | Sev | Dim | Wave | Location | Element / Flow | Issue | Status |", "| --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const x of autoFixes) {
    const loc = `\`${x.file}:${x.line}\`` + ((x.occurrences?.length ?? 1) > 1 ? ` (+${x.occurrences.length - 1})` : "");
    md.push(`| ${x.id} | ${x.severity} | ${x.dimension} | ${x.wave} | ${loc} | ${clean(x.elementOrFlow)} | ${clean(x.issue)} | ${x.status} |`);
  }

  md.push("", "## Product Decision Queue (Held)", "");
  if (!holds.length) {
    md.push("No findings required an unmade product decision.");
  } else {
    md.push("| ID | Sev | Dim | Location | Element / Flow | Issue | Proposed Fix |", "| --- | --- | --- | --- | --- | --- | --- |");
    for (const x of holds) {
      md.push(`| ${x.id} | ${x.severity} | ${x.dimension} | \`${x.file}:${x.line}\` | ${clean(x.elementOrFlow)} | ${clean(x.issue)} | ${clean(x.proposedFix)} |`);
    }
  }

  writeFileSync("docs/qa/audit-register-2026-12-05.md", md.join("\n") + "\n", "utf8");
  console.log("Synced fix batches:", files.length);
  console.table(counts);
}

main();
