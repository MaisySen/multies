/**
 * CRM Analytics v2 routes (feature flag: crmLeadsV2).
 *   Authenticated, mounted at /api/crm/analytics:
 *     GET /overview
 *     GET /funnel
 *     GET /reps
 *     GET /territory
 *     GET /export.xlsx
 *     GET /digest-preview
 */
import { eq } from "drizzle-orm";
import { Hono, type Context } from "hono";
import type { AppEnv } from "../context";
import { organizations } from "../db/schema";
import { notFound } from "../lib/errors";
import { requireAuth } from "../middleware";
import { flagOnNow } from "../services/console/flag-gate";
import {
  exportLeadAnalyticsXlsx,
  getRepLeaderboard,
  getSourceToRevenueFunnel,
  getSpeedToLeadOverview,
  getTerritoryMapPins,
  nextDailyDigestRunUtc,
  type AnalyticsScope,
  type CrmVisibilityMode,
} from "../services/crm/analytics";

function parseEpochMs(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && /^\d+$/.test(trimmed)) {
    return numeric;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function scopeFromQuery(c: Context<AppEnv>): AnalyticsScope {
  const { orgId, userId, role } = c.var.auth;
  const isAdmin = role === "owner" || role === "admin";
  const rawVis = c.req.query("visibility")?.trim();
  const visibility: CrmVisibilityMode =
    rawVis === "own_and_subteam" ? "own_and_subteam" : "workspace";

  let sinceMs = parseEpochMs(c.req.query("sinceMs") ?? c.req.query("since"));
  const untilMs = parseEpochMs(c.req.query("untilMs") ?? c.req.query("until"));

  const rawDays = c.req.query("days")?.trim();
  if (sinceMs === undefined && rawDays && rawDays !== "all") {
    const days = Number(rawDays);
    if (Number.isFinite(days) && days > 0 && days <= 3650) {
      sinceMs = c.var.deps.now().getTime() - days * 86_400_000;
    }
  }

  const rawSource = c.req.query("source")?.trim();
  const source = rawSource && rawSource !== "all" ? rawSource : undefined;

  // Non-admins cannot supply an arbitrary subteamId; server resolves it from memberDutyStatus.
  const rawSubteam = c.req.query("subteamId")?.trim();
  const subteamId = isAdmin && rawSubteam ? rawSubteam : undefined;

  return {
    orgId,
    userId,
    role,
    visibility,
    subteamId,
    sinceMs,
    untilMs,
    source,
  };
}

export function crmAnalyticsRoutes() {
  return new Hono<AppEnv>()
    .use("*", requireAuth)
    .use("*", async (c, next) => {
      if (!flagOnNow(c, "crmLeadsV2")) throw notFound("Page");
      await next();
    })
    .get("/overview", async (c) => {
      const overview = await getSpeedToLeadOverview(c.var.deps, scopeFromQuery(c));
      return c.json(overview);
    })
    .get("/funnel", async (c) => {
      const funnel = await getSourceToRevenueFunnel(c.var.deps, scopeFromQuery(c));
      return c.json(funnel);
    })
    .get("/reps", async (c) => {
      const reps = await getRepLeaderboard(c.var.deps, scopeFromQuery(c));
      return c.json({ reps });
    })
    .get("/territory", async (c) => {
      const pins = await getTerritoryMapPins(c.var.deps, scopeFromQuery(c));
      return c.json({ pins });
    })
    .get("/export.xlsx", async (c) => {
      const { bytes, filename } = await exportLeadAnalyticsXlsx(
        c.var.deps,
        scopeFromQuery(c),
      );
      const body = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer;
      return c.body(body, 200, {
        "content-type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition": `attachment; filename="${filename}"`,
        "cache-control": "no-store",
      });
    })
    .get("/digest-preview", async (c) => {
      const scope = scopeFromQuery(c);
      const org = await c.var.deps.db
        .select({ timezone: organizations.timezone })
        .from(organizations)
        .where(eq(organizations.id, scope.orgId))
        .get();
      const timezone =
        c.req.query("timezone")?.trim() || org?.timezone || "UTC";
      const rawHour = Number(c.req.query("hour"));
      const hour = Number.isFinite(rawHour) ? rawHour : 8;
      const rawMinute = Number(c.req.query("minute"));
      const minute = Number.isFinite(rawMinute) ? rawMinute : 0;

      const [overview, funnel] = await Promise.all([
        getSpeedToLeadOverview(c.var.deps, scope),
        getSourceToRevenueFunnel(c.var.deps, scope),
      ]);
      const nextRunUtc = nextDailyDigestRunUtc({
        now: c.var.deps.now(),
        timezone,
        hour,
        minute,
      });

      return c.json({
        timezone,
        hour: Math.min(23, Math.max(0, Math.floor(hour))),
        minute: Math.min(59, Math.max(0, Math.floor(minute))),
        nextRunAt: nextRunUtc.toISOString(),
        summary: {
          totalAssignedLeads: overview.totalAssignedLeads,
          contactedLeads: overview.contactedLeads,
          uncontactedLeads: overview.uncontactedLeads,
          activatedReps: overview.activatedReps,
          medianSpeedToLeadMs: overview.medianSpeedToLeadMs,
          averageSpeedToLeadMs: overview.averageSpeedToLeadMs,
          slaUnder15mPct: overview.slaUnder15mPct,
          breachCount: overview.uncontactedBreaches.length,
          dealsWonCount: funnel.dealsWonCount,
          dealsWonValueCents: funnel.dealsWonValueCents,
        },
        breaches: overview.uncontactedBreaches.slice(0, 10),
      });
    });
}
