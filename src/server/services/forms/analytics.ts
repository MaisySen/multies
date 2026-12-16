/**
 * Forms v3 Analytics, 6-Dimension Visitor Breakdown, 30-Day Time-Series,
 * Cross-Form Smart Insights, and HMAC-Signed Shareable Submission Preview.
 */
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Deps } from "../../context";
import { formFieldErrors, formReachTd7, formStatsTd7, formSubmissions, forms } from "../../db/schema";
import { hmacSha256Hex, safeEqual, toB64, tryFromB64 } from "../../lib/crypto";
import { notFound } from "../../lib/errors";
import { synthesizeFormInsights } from "./ai-blocks";
import { getFormDefinitionV2 } from "./versions";
import type { SuiteActor } from "../suite/common";
import { isInputBlock, type FormBlockV2 } from "@/shared/form-engine-v2";

const enc = new TextEncoder();
const dec = new TextDecoder();

export interface VisitorAnalyticsMeta {
  source: string;
  browser: string;
  os: string;
  country: string;
  device: string;
  language: string;
}

export interface VisitorHeadersInput {
  userAgent?: string | null;
  acceptLanguage?: string | null;
  referer?: string | null;
  country?: string | null;
}

export interface DimensionBucket {
  label: string;
  count: number;
  share: number;
}

export interface DailySeriesPoint {
  date: string;
  views: number;
  starts: number;
  submissions: number;
}

const BOT_UA_RE = /\b(bot|crawler|spider|slurp|curl|wget|python-requests|httpclient|postman|insomnia|headlesschrome|phantomjs|playwright|puppeteer|lighthouse|bingpreview)\b/i;

function toB64Url(input: Uint8Array): string {
  return toB64(input).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function parseJsonObj(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore malformed JSON.
  }
  return {};
}

export function parseBrowser(ua: string): string {
  if (!ua) return "Unknown";
  if (/EdgA?\/|Edge\//i.test(ua)) return "Edge";
  if (/OPR\/|Opera/i.test(ua)) return "Opera";
  if (/Firefox\/|FxiOS\//i.test(ua)) return "Firefox";
  if (/CriOS\/|Chrome\//i.test(ua) && !/Edg/i.test(ua)) return "Chrome";
  if (/Safari\//i.test(ua) && !/Chrome|CriOS|Android/i.test(ua)) return "Safari";
  if (BOT_UA_RE.test(ua)) return "Automated";
  return "Other";
}

export function parseOs(ua: string): string {
  if (!ua) return "Unknown";
  if (/iPhone|iPad|iPod/i.test(ua)) return "iOS";
  if (/Android/i.test(ua)) return "Android";
  if (/CrOS/i.test(ua)) return "ChromeOS";
  if (/Windows/i.test(ua)) return "Windows";
  if (/Mac OS X|Macintosh/i.test(ua)) return "macOS";
  if (/Linux/i.test(ua)) return "Linux";
  return "Other";
}

export function parseDevice(ua: string, hiddenDevice?: string): string {
  if (hiddenDevice && hiddenDevice.trim()) {
    return hiddenDevice.trim().toLowerCase().slice(0, 32);
  }
  if (!ua) return "desktop";
  if (/iPad|Tablet|PlayBook|Silk/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) {
    return "tablet";
  }
  if (/Mobile|iPhone|iPod|Android.*Mobile|Windows Phone/i.test(ua)) {
    return "mobile";
  }
  return "desktop";
}

export function parseLanguage(acceptLanguage?: string | null, hiddenLocale?: string, fallbackLocale?: string): string {
  if (hiddenLocale && hiddenLocale.trim()) {
    return hiddenLocale.trim().toLowerCase().slice(0, 16);
  }
  if (acceptLanguage && acceptLanguage.trim()) {
    const first = acceptLanguage.split(",")[0]?.split(";")[0]?.trim().toLowerCase();
    if (first && /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i.test(first)) {
      return first;
    }
  }
  return (fallbackLocale || "en").trim().toLowerCase().slice(0, 16);
}

export function parseSource(
  referer?: string | null,
  utm?: Record<string, string>,
  hidden?: Record<string, string>,
): string {
  const utmSource = utm?.utm_source || hidden?.utm_source || hidden?.source || hidden?.ref;
  if (utmSource && utmSource.trim()) {
    return utmSource.trim().toLowerCase().slice(0, 64);
  }
  if (referer && referer.trim()) {
    try {
      const host = new URL(referer.trim()).hostname.replace(/^www\./i, "").toLowerCase();
      if (host) return host.slice(0, 80);
    } catch {
      // Ignore invalid referer URL.
    }
  }
  return "direct";
}

export function parseCountry(rawCountry?: string | null): string {
  const c = (rawCountry ?? "").trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(c) && c !== "XX" && c !== "T1") return c;
  return "Unknown";
}

export function parseVisitorAnalyticsMeta(input: {
  headers?: VisitorHeadersInput;
  utm?: Record<string, string>;
  hidden?: Record<string, string>;
  fallbackLocale?: string;
}): VisitorAnalyticsMeta {
  const ua = (input.headers?.userAgent ?? "").trim();
  const hidden = input.hidden ?? {};
  return {
    source: parseSource(input.headers?.referer, input.utm, hidden),
    browser: parseBrowser(ua),
    os: parseOs(ua),
    country: parseCountry(input.headers?.country),
    device: parseDevice(ua, hidden._device),
    language: parseLanguage(input.headers?.acceptLanguage, hidden._locale, input.fallbackLocale),
  };
}

export function detectIsHuman(input: {
  userAgent?: string | null;
  honeypot?: string;
  elapsedMs?: number;
  isSimulator?: boolean;
  explicitIsHuman?: boolean;
}): boolean {
  if (input.explicitIsHuman === false) return false;
  if (input.isSimulator === true) return false;
  if (input.honeypot && input.honeypot.trim().length > 0) return false;
  if (typeof input.elapsedMs === "number" && input.elapsedMs < 800) return false;
  const ua = (input.userAgent ?? "").trim();
  if (ua && BOT_UA_RE.test(ua)) return false;
  return true;
}

function toDimensionBuckets(counts: Map<string, number>, total: number): DimensionBucket[] {
  return [...counts.entries()]
    .map(([label, count]) => ({
      label,
      count,
      share: total > 0 ? Math.round((count / total) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

export async function buildFormTelemetryV3(deps: Deps, orgId: string, formId: string) {
  const form = await deps.db
    .select()
    .from(forms)
    .where(and(eq(forms.id, formId), eq(forms.orgId, orgId), isNull(forms.deletedAt)))
    .get();
  if (!form) throw notFound("Form");

  const fieldRows = await deps.db
    .select()
    .from(formFieldErrors)
    .where(eq(formFieldErrors.formId, form.id))
    .all();

  const statsRows = await deps.db
    .select()
    .from(formStatsTd7)
    .where(eq(formStatsTd7.formId, form.id))
    .all();

  const reachRows = await deps.db
    .select()
    .from(formReachTd7)
    .where(eq(formReachTd7.formId, form.id))
    .all();

  const aggRow = await deps.db
    .select({
      avgDurationMs: sql<number | null>`avg(${formSubmissions.durationMs})`,
      totalResponses: sql<number>`count(*)`,
      humanResponses: sql<number>`coalesce(sum(case when ${formSubmissions.isHuman} = 1 then 1 else 0 end), 0)`,
      favoritedCount: sql<number>`coalesce(sum(case when ${formSubmissions.favoritedAt} is not null then 1 else 0 end), 0)`,
    })
    .from(formSubmissions)
    .where(and(eq(formSubmissions.formId, form.id), isNull(formSubmissions.deletedAt)))
    .get();

  const now = deps.now();
  const startWindow = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 29));

  const recentSubs = await deps.db
    .select({
      meta: formSubmissions.meta,
      utmJson: formSubmissions.utmJson,
      analyticsMetaJson: formSubmissions.analyticsMetaJson,
      createdAt: formSubmissions.createdAt,
    })
    .from(formSubmissions)
    .where(and(eq(formSubmissions.formId, form.id), isNull(formSubmissions.deletedAt)))
    .orderBy(desc(formSubmissions.createdAt))
    .limit(2000)
    .all();

  const sourceCounts = new Map<string, number>();
  const browserCounts = new Map<string, number>();
  const osCounts = new Map<string, number>();
  const countryCounts = new Map<string, number>();
  const deviceCounts = new Map<string, number>();
  const langCounts = new Map<string, number>();
  const subsByDay = new Map<string, number>();

  const inc = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);

  for (const row of recentSubs) {
    const dayKey = row.createdAt.toISOString().slice(0, 10);
    subsByDay.set(dayKey, (subsByDay.get(dayKey) ?? 0) + 1);

    const metaObj = parseJsonObj(row.meta);
    const hid =
      metaObj.hidden && typeof metaObj.hidden === "object" && !Array.isArray(metaObj.hidden)
        ? (metaObj.hidden as Record<string, unknown>)
        : metaObj;
    const utmObj = parseJsonObj(row.utmJson);
    const analyticsObj = parseJsonObj(row.analyticsMetaJson);

    const source =
      (typeof analyticsObj.source === "string" && analyticsObj.source.trim()) ||
      (typeof utmObj.utm_source === "string" && utmObj.utm_source.trim().toLowerCase()) ||
      "direct";
    const browser = (typeof analyticsObj.browser === "string" && analyticsObj.browser.trim()) || "Unknown";
    const os = (typeof analyticsObj.os === "string" && analyticsObj.os.trim()) || "Unknown";
    const country = (typeof analyticsObj.country === "string" && analyticsObj.country.trim()) || "Unknown";
    const device =
      (typeof analyticsObj.device === "string" && analyticsObj.device.trim().toLowerCase()) ||
      (typeof hid._device === "string" && hid._device.trim().toLowerCase()) ||
      "desktop";
    const language =
      (typeof analyticsObj.language === "string" && analyticsObj.language.trim().toLowerCase()) ||
      (typeof hid._locale === "string" && hid._locale.trim().toLowerCase()) ||
      (form.locale || "en").toLowerCase();

    inc(sourceCounts, source);
    inc(browserCounts, browser);
    inc(osCounts, os);
    inc(countryCounts, country);
    inc(deviceCounts, device);
    inc(langCounts, language);
  }

  let views = 0;
  let starts = 0;
  const statsByDay = new Map<string, { views: number; starts: number; completions: number }>();
  for (const s of statsRows) {
    views += Number(s.views ?? 0);
    starts += Number(s.starts ?? 0);
    statsByDay.set(s.day, {
      views: Number(s.views ?? 0),
      starts: Number(s.starts ?? 0),
      completions: Number(s.completions ?? 0),
    });
  }

  const dailySeries: DailySeriesPoint[] = [];
  for (let i = 0; i < 30; i++) {
    const d = new Date(startWindow.getTime() + i * 86_400_000);
    const dateKey = d.toISOString().slice(0, 10);
    const st = statsByDay.get(dateKey);
    const subCount = subsByDay.get(dateKey) ?? st?.completions ?? 0;
    dailySeries.push({
      date: dateKey,
      views: st?.views ?? 0,
      starts: st?.starts ?? 0,
      submissions: subCount,
    });
  }

  const totalResponses = Number(aggRow?.totalResponses ?? 0);
  const humanResponses = Number(aggRow?.humanResponses ?? 0);
  const favoritedCount = Number(aggRow?.favoritedCount ?? 0);
  const sampleTotal = recentSubs.length;

  return {
    formId: form.id,
    submitCount: form.submitCount,
    totalResponses,
    humanResponses,
    favoritedCount,
    avgDurationMs: aggRow?.avgDurationMs ? Math.round(Number(aggRow.avgDurationMs)) : null,
    dailySeries,
    fields: fieldRows.map((r) => ({
      fieldId: r.fieldId,
      errorCount: r.errorCount,
      totalDwellMs: r.totalDwellMs,
      samples: r.samples,
      avgDwellMs: r.samples > 0 ? Math.round(r.totalDwellMs / r.samples) : 0,
    })),
    dropOff: {
      views,
      starts,
      completions: totalResponses,
      startRate: views > 0 ? Math.round((starts / views) * 1000) / 10 : 0,
      completionRate:
        starts > 0 && totalResponses > 0
          ? Math.min(100, Math.round((totalResponses / starts) * 1000) / 10)
          : 0,
      reachByField: reachRows.map((r) => ({ fieldId: r.fieldId, reached: r.n })),
    },
    dimensions: {
      source: toDimensionBuckets(sourceCounts, sampleTotal),
      browser: toDimensionBuckets(browserCounts, sampleTotal),
      os: toDimensionBuckets(osCounts, sampleTotal),
      country: toDimensionBuckets(countryCounts, sampleTotal),
      device: toDimensionBuckets(deviceCounts, sampleTotal),
      language: toDimensionBuckets(langCounts, sampleTotal),
      // Legacy aliases retained for backward compatibility with existing v2 telemetry callers
      byLanguage: [...langCounts.entries()]
        .map(([label, count]) => ({ label, count }))
        .sort((a, b) => b.count - a.count),
      byDevice: [...deviceCounts.entries()]
        .map(([label, count]) => ({ label, count }))
        .sort((a, b) => b.count - a.count),
    },
  };
}

export async function getWorkspaceFormInsights(
  deps: Deps,
  actor: SuiteActor,
  formIds: string[] = [],
) {
  const synthesis = await synthesizeFormInsights(deps, actor, formIds);

  const ownedForms = await deps.db
    .select({
      id: forms.id,
      name: forms.name,
      slug: forms.slug,
      submitCount: forms.submitCount,
    })
    .from(forms)
    .where(and(eq(forms.orgId, actor.orgId), isNull(forms.deletedAt)))
    .orderBy(desc(forms.submitCount))
    .limit(50)
    .all();

  const filterSet = formIds.length > 0 ? new Set(formIds) : null;
  const targetForms = filterSet ? ownedForms.filter((f) => filterSet.has(f.id)) : ownedForms;

  const formsComparison = await Promise.all(
    targetForms.map(async (f) => {
      const [stats, subAgg] = await Promise.all([
        deps.db
          .select({
            views: sql<number>`coalesce(sum(${formStatsTd7.views}), 0)`,
            starts: sql<number>`coalesce(sum(${formStatsTd7.starts}), 0)`,
          })
          .from(formStatsTd7)
          .where(eq(formStatsTd7.formId, f.id))
          .get(),
        deps.db
          .select({
            totalResponses: sql<number>`count(*)`,
            humanResponses: sql<number>`coalesce(sum(case when ${formSubmissions.isHuman} = 1 then 1 else 0 end), 0)`,
            favoritedCount: sql<number>`coalesce(sum(case when ${formSubmissions.favoritedAt} is not null then 1 else 0 end), 0)`,
          })
          .from(formSubmissions)
          .where(and(eq(formSubmissions.formId, f.id), isNull(formSubmissions.deletedAt)))
          .get(),
      ]);
      const views = Number(stats?.views ?? 0);
      const starts = Number(stats?.starts ?? 0);
      const totalResponses = Number(subAgg?.totalResponses ?? f.submitCount ?? 0);
      const humanResponses = Number(subAgg?.humanResponses ?? 0);
      const favoritedCount = Number(subAgg?.favoritedCount ?? 0);
      const denom = starts > 0 ? starts : views;
      const completionRate = denom > 0 ? Math.round((totalResponses / denom) * 1000) / 10 : 0;

      return {
        formId: f.id,
        name: f.name,
        slug: f.slug,
        views,
        starts,
        totalResponses,
        humanResponses,
        favoritedCount,
        completionRate,
      };
    }),
  );

  return {
    ...synthesis,
    formsComparison,
  };
}

/* ---------- HMAC-Signed Shareable Submission Preview ---------- */

export async function signSubmissionShareToken(
  deps: Deps,
  orgId: string,
  formId: string,
  submissionId: string,
): Promise<string> {
  const payloadB64 = toB64Url(enc.encode(JSON.stringify({ o: orgId, f: formId, s: submissionId })));
  const sig = await hmacSha256Hex(deps.config.appSecret, `form-share-v3:${payloadB64}`);
  return `${payloadB64}.${sig}`;
}

export async function verifySubmissionShareToken(
  deps: Deps,
  token: string,
): Promise<{ orgId: string; formId: string; submissionId: string } | null> {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [payloadB64, sig] = parts;
  const expected = await hmacSha256Hex(deps.config.appSecret, `form-share-v3:${payloadB64}`);
  if (!safeEqual(sig, expected)) return null;

  const rawBytes = tryFromB64(payloadB64);
  if (!rawBytes) return null;
  try {
    const parsed = JSON.parse(dec.decode(rawBytes)) as { o?: unknown; f?: unknown; s?: unknown };
    if (typeof parsed.o !== "string" || typeof parsed.f !== "string" || typeof parsed.s !== "string") return null;
    if (!parsed.o || !parsed.f || !parsed.s) return null;
    return { orgId: parsed.o, formId: parsed.f, submissionId: parsed.s };
  } catch {
    return null;
  }
}

function formatSharedValue(val: unknown, block?: FormBlockV2): string {
  if (val === undefined || val === null || val === "") return "";
  if (typeof val === "string" && val.trim().startsWith("data:image/")) {
    return block?.type === "signature" ? "Signed" : "[Image]";
  }
  if (Array.isArray(val)) {
    return val
      .map((item) => {
        const s = String(item);
        const opt = block?.options?.find((o) => o.id === s || o.value === s);
        return opt ? opt.label : s;
      })
      .join(", ");
  }
  if (typeof val === "object") return JSON.stringify(val);
  const str = String(val);
  if (block?.options?.length) {
    const opt = block.options.find((o) => o.id === str || o.value === str);
    if (opt) return opt.label;
  }
  return str;
}

export async function getSharedSubmissionPreview(deps: Deps, token: string): Promise<{
  formTitle: string;
  formSlug: string;
  submittedAt: string;
  score: number | null;
  outcomeId: string | null;
  answers: Array<{ id: string; label: string; type: string; value: string }>;
} | null> {
  const claims = await verifySubmissionShareToken(deps, token);
  if (!claims) return null;

  const sub = await deps.db
    .select()
    .from(formSubmissions)
    .where(
      and(
        eq(formSubmissions.id, claims.submissionId),
        eq(formSubmissions.formId, claims.formId),
        eq(formSubmissions.orgId, claims.orgId),
        isNull(formSubmissions.deletedAt),
      ),
    )
    .get();
  if (!sub) return null;

  const loaded = await getFormDefinitionV2(deps, claims.orgId, claims.formId, "draft").catch(() => null);
  if (!loaded) return null;

  const rawData = parseJsonObj(sub.data);
  const formatted: Array<{ id: string; label: string; type: string; value: string }> = [];
  const seen = new Set<string>();

  for (const b of loaded.definition.blocks) {
    if (!isInputBlock(b.type) || b.type === "hidden") continue;
    seen.add(b.id);
    if (rawData[b.id] === undefined || rawData[b.id] === null || rawData[b.id] === "") continue;
    formatted.push({
      id: b.id,
      label: b.label || b.id,
      type: b.type,
      value: formatSharedValue(rawData[b.id], b),
    });
  }

  for (const [k, v] of Object.entries(rawData)) {
    if (seen.has(k) || k.startsWith("_")) continue;
    const str = formatSharedValue(v);
    if (str) {
      formatted.push({ id: k, label: k, type: "text", value: str });
    }
  }

  return {
    formTitle: loaded.definition.title || loaded.form.name,
    formSlug: loaded.form.slug,
    submittedAt: sub.createdAt.toISOString(),
    score: sub.score ?? null,
    outcomeId: sub.outcomeId ?? null,
    answers: formatted,
  };
}
