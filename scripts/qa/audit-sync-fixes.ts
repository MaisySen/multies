/**
 * Syncs .data/audit/fixes/*.json results back into .data/audit/master-findings.json
 * and prints remaining OPEN / DEFERRED counts per wave.
 *
 * Usage: npx tsx scripts/qa/audit-sync-fixes.ts
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

interface FixBatch {
  batchId: string;
  fixed?: { id: string; file: string; summary: string }[];
  falsePositives?: { id: string; reason: string }[];
  deferred?: { id: string; reason: string }[];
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
  for (const finding of master.findings) {
    const w = finding.wave;
    counts[w] ??= { OPEN: 0, FIXED: 0, FALSE_POSITIVE: 0, HOLD: 0 };
    counts[w][finding.status] = (counts[w][finding.status] ?? 0) + 1;
  }
  console.log("Synced fix batches:", files.length);
  console.table(counts);
}

main();

