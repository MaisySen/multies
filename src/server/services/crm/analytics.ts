/**
 * CRM Analytics v2: Speed-to-Lead command center, source-to-revenue funnel,
 * rep leaderboard, Field Sales Territory Map pins, XLSX export, and DST-safe
 * daily digest scheduling.
 */
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { Temporal } from "temporal-polyfill";
import type { Deps } from "../../context";
import {
  bookings,
  contacts,
  contactTimelineEvents,
  crmEntries,
  crmOutboundRequests,
  crmTrackedViews,
  deals,
  forms,
  formStatsTd7,
  formSubmissions,
  memberDutyStatus,
  places,
  users,
} from "../../db/schema";
import { writeXlsx, type Sheet } from "../tools/xlsx-writer";
import { leadMembershipSql } from "./lead-membership";

export type CrmVisibilityMode = "workspace" | "own_and_subteam";

export interface AnalyticsScope {
  orgId: string;
  userId: string;
  role: string;
  visibility?: CrmVisibilityMode;
  subteamId?: string | null;
  sinceMs?: number;
  untilMs?: number;
  source?: string;
}

export interface ResolvedAnalyticsScope {
  visibility: CrmVisibilityMode;
  restricted: boolean;
  viewerUserId: string;
  viewerSubteamId: string | null;
  sinceMs: number | null;
  untilMs: number | null;
  source: string | null;
}

export interface UncontactedBreach {
  contactId: string;
  name: string;
  phone: string | null;
  email: string | null;
  leadSource: string | null;
  ownerUserId: string | null;
  ownerName: string | null;
  assignedAt: string;
  waitingMs: number;
}

export interface SpeedToLeadOverview {
  visibility: CrmVisibilityMode;
  restricted: boolean;
  totalAssignedLeads: number;
  contactedLeads: number;
  uncontactedLeads: number;
  activatedReps: number;
  medianSpeedToLeadMs: number | null;
  averageSpeedToLeadMs: number | null;
  slaUnder5mPct: number;
  slaUnder15mPct: number;
  slaUnder1hPct: number;
  uncontactedBreaches: UncontactedBreach[];
  sources: string[];
}

export interface FunnelSourceBreakdown {
  source: string;
  leadsAssigned: number;
  leadsContacted: number;
  contentViewed: number;
  meetingsBooked: number;
  dealsWonCount: number;
  dealsWonValueCents: number;
}

export interface SourceToRevenueFunnel {
  visibility: CrmVisibilityMode;
  restricted: boolean;
  formViews: number;
  formSubmissions: number;
  leadsAssigned: number;
  leadsContacted: number;
  contentViewed: number;
  meetingsBooked: number;
  dealsWonCount: number;
  dealsWonValueCents: number;
  bySource: FunnelSourceBreakdown[];
}

export interface RepLeaderboardEntry {
  userId: string;
  name: string;
  email: string;
  subteamId: string | null;
  assignedCount: number;
  contactedCount: number;
  uncontactedCount: number;
  medianSpeedToLeadMs: number | null;
  slaUnder15mPct: number;
  activitiesCount: number;
}

export interface TerritoryMapPin {
  contactId: string;
  name: string;
  phone: string | null;
  leadState: string;
  uncontacted: boolean;
  address: string;
  lat: number | null;
  lon: number | null;
}

const SLA_5M_MS = 5 * 60_000;
const SLA_15M_MS = 15 * 60_000;
const SLA_1H_MS = 60 * 60_000;
const CHUNK_SIZE = 90;

type ContactRow = typeof contacts.$inferSelect;

function isWorkspaceAdmin(role: string): boolean {
  return role === "owner" || role === "admin";
}

function roundPct(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Math.round((numerator / denominator) * 1000) / 10;
}

function computeMedian(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function computeAverage(values: number[]): number | null {
  if (!values.length) return null;
  const sum = values.reduce((acc, v) => acc + v, 0);
  return Math.round(sum / values.length);
}

function inDateRange(tsMs: number, sinceMs: number | null, untilMs: number | null): boolean {
  if (sinceMs !== null && tsMs < sinceMs) return false;
  if (untilMs !== null && tsMs > untilMs) return false;
  return true;
}

function normalizeSourceFilter(source: string | undefined): string | null {
  const trimmed = source?.trim();
  if (!trimmed || trimmed === "all") return null;
  return trimmed;
}

function isFormSource(source: string | null): boolean {
  if (!source) return true;
  return source === "multies_form" || source === "form" || source === "forms";
}

function contactSourceKey(c: ContactRow): string {
  const s = c.leadSource?.trim();
  if (s) return s;
  return c.source || "direct";
}

function contactBaselineMs(c: ContactRow): number {
  return (c.assignedAt ?? c.createdAt).getTime();
}

function isAssignedLead(c: ContactRow): boolean {
  return c.assignedAt !== null || c.ownerUserId !== null;
}

async function queryInChunks<R>(
  ids: string[],
  loader: (chunk: string[]) => PromiseLike<R[]> | R[],
): Promise<R[]> {
  if (!ids.length) return [];
  const unique = [...new Set(ids)];
  const out: R[] = [];
  for (let i = 0; i < unique.length; i += CHUNK_SIZE) {
    const part = await loader(unique.slice(i, i + CHUNK_SIZE));
    out.push(...part);
  }
  return out;
}

/**
 * Resolves effective server-enforced RBAC scope for CRM analytics queries.
 * When visibility is "own_and_subteam" and the viewer is not an owner/admin,
 * visibility is strictly restricted to the viewer's owned contacts and the
 * subteam recorded in memberDutyStatus.
 */
export async function resolveAnalyticsScope(
  deps: Deps,
  scope: AnalyticsScope,
): Promise<ResolvedAnalyticsScope> {
  const visibility: CrmVisibilityMode =
    scope.visibility === "own_and_subteam" ? "own_and_subteam" : "workspace";
  const sinceMs =
    typeof scope.sinceMs === "number" && Number.isFinite(scope.sinceMs) ? scope.sinceMs : null;
  const untilMs =
    typeof scope.untilMs === "number" && Number.isFinite(scope.untilMs) ? scope.untilMs : null;
  const source = normalizeSourceFilter(scope.source);

  if (visibility === "own_and_subteam" && !isWorkspaceAdmin(scope.role)) {
    const duty = await deps.db
      .select({ subteamId: memberDutyStatus.subteamId })
      .from(memberDutyStatus)
      .where(
        and(
          eq(memberDutyStatus.orgId, scope.orgId),
          eq(memberDutyStatus.userId, scope.userId),
        ),
      )
      .get();
    const viewerSubteamId = duty ? (duty.subteamId ?? null) : (scope.subteamId ?? null);
    return {
      visibility,
      restricted: true,
      viewerUserId: scope.userId,
      viewerSubteamId,
      sinceMs,
      untilMs,
      source,
    };
  }

  return {
    visibility,
    restricted: false,
    viewerUserId: scope.userId,
    viewerSubteamId: scope.subteamId ?? null,
    sinceMs,
    untilMs,
    source,
  };
}

/**
 * Loads canonical non-deleted contacts permitted under the resolved RBAC scope,
 * plus the distinct sources available in that scope before source filtering.
 */
async function loadScopedContacts(
  deps: Deps,
  scope: AnalyticsScope,
): Promise<{
  resolved: ResolvedAnalyticsScope;
  contacts: ContactRow[];
  availableSources: string[];
}> {
  const resolved = await resolveAnalyticsScope(deps, scope);

  const conditions = [
    eq(contacts.orgId, scope.orgId),
    isNull(contacts.deletedAt),
    leadMembershipSql(scope.orgId),
  ];

  if (resolved.restricted) {
    if (resolved.viewerSubteamId) {
      conditions.push(
        or(
          eq(contacts.ownerUserId, resolved.viewerUserId),
          eq(contacts.subteamId, resolved.viewerSubteamId),
        )!,
      );
    } else {
      conditions.push(eq(contacts.ownerUserId, resolved.viewerUserId));
    }
  } else if (resolved.viewerSubteamId) {
    conditions.push(eq(contacts.subteamId, resolved.viewerSubteamId));
  }

  const rows = await deps.db
    .select()
    .from(contacts)
    .where(and(...conditions))
    .all();

  const inRange = rows.filter((c) =>
    inDateRange(contactBaselineMs(c), resolved.sinceMs, resolved.untilMs),
  );

  const sourceSet = new Set<string>();
  for (const c of inRange) {
    sourceSet.add(contactSourceKey(c));
  }
  const availableSources = [...sourceSet].sort((a, b) => a.localeCompare(b));

  const filtered = resolved.source
    ? inRange.filter((c) => contactSourceKey(c) === resolved.source)
    : inRange;

  return { resolved, contacts: filtered, availableSources };
}

async function loadUsersMap(
  deps: Deps,
  userIds: string[],
): Promise<Map<string, { name: string; email: string }>> {
  const rows = await queryInChunks(userIds, (chunkIds) =>
    deps.db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(inArray(users.id, chunkIds))
      .all(),
  );
  return new Map(rows.map((u) => [u.id, { name: u.name, email: u.email }]));
}

/**
 * Computes Speed-to-Lead overview KPIs and uncontacted SLA breaches.
 * Strictly excludes uncontacted leads (firstResponseAt IS NULL) from
 * medianSpeedToLeadMs and averageSpeedToLeadMs so response times are never
 * diluted by uncontacted leads.
 */
export async function getSpeedToLeadOverview(
  deps: Deps,
  scope: AnalyticsScope,
): Promise<SpeedToLeadOverview> {
  const { resolved, contacts: scoped, availableSources } = await loadScopedContacts(deps, scope);
  const nowMs = deps.now().getTime();

  const assigned = scoped.filter(isAssignedLead);
  const contacted: ContactRow[] = [];
  const uncontacted: ContactRow[] = [];
  const responseDeltasMs: number[] = [];

  for (const lead of assigned) {
    if (lead.firstResponseAt !== null) {
      contacted.push(lead);
      const delta = Math.max(0, lead.firstResponseAt.getTime() - contactBaselineMs(lead));
      responseDeltasMs.push(delta);
    } else {
      uncontacted.push(lead);
    }
  }

  const under5m = responseDeltasMs.filter((d) => d <= SLA_5M_MS).length;
  const under15m = responseDeltasMs.filter((d) => d <= SLA_15M_MS).length;
  const under1h = responseDeltasMs.filter((d) => d <= SLA_1H_MS).length;

  const activatedRepSet = new Set<string>();
  for (const lead of contacted) {
    if (lead.ownerUserId) activatedRepSet.add(lead.ownerUserId);
  }

  const scopedContactIds = scoped.map((c) => c.id);
  if (scopedContactIds.length) {
    const outbounds = await queryInChunks(scopedContactIds, (chunkIds) =>
      deps.db
        .select({ sentBy: crmOutboundRequests.sentBy, createdAt: crmOutboundRequests.createdAt })
        .from(crmOutboundRequests)
        .where(
          and(
            eq(crmOutboundRequests.orgId, scope.orgId),
            inArray(crmOutboundRequests.contactId, chunkIds),
          ),
        )
        .all(),
    );
    for (const row of outbounds) {
      if (row.sentBy && inDateRange(row.createdAt.getTime(), resolved.sinceMs, resolved.untilMs)) {
        activatedRepSet.add(row.sentBy);
      }
    }
  }

  const breachCandidates = uncontacted
    .map((lead) => {
      const assignedMs = contactBaselineMs(lead);
      const waitingMs = Math.max(0, nowMs - assignedMs);
      return { lead, assignedMs, waitingMs };
    })
    .filter((entry) => entry.waitingMs >= SLA_15M_MS)
    .sort((a, b) => a.assignedMs - b.assignedMs);

  const ownerIds = breachCandidates
    .map((b) => b.lead.ownerUserId)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  const userMap = await loadUsersMap(deps, ownerIds);

  const uncontactedBreaches: UncontactedBreach[] = breachCandidates.map(({ lead, assignedMs, waitingMs }) => ({
    contactId: lead.id,
    name: lead.name || lead.email || lead.phone || "Unnamed lead",
    phone: lead.phoneE164 ?? lead.phone ?? null,
    email: lead.email ?? null,
    leadSource: contactSourceKey(lead),
    ownerUserId: lead.ownerUserId ?? null,
    ownerName: lead.ownerUserId ? (userMap.get(lead.ownerUserId)?.name ?? null) : null,
    assignedAt: new Date(assignedMs).toISOString(),
    waitingMs,
  }));

  return {
    visibility: resolved.visibility,
    restricted: resolved.restricted,
    totalAssignedLeads: assigned.length,
    contactedLeads: contacted.length,
    uncontactedLeads: uncontacted.length,
    activatedReps: activatedRepSet.size,
    medianSpeedToLeadMs: computeMedian(responseDeltasMs),
    averageSpeedToLeadMs: computeAverage(responseDeltasMs),
    slaUnder5mPct: roundPct(under5m, assigned.length),
    slaUnder15mPct: roundPct(under15m, assigned.length),
    slaUnder1hPct: roundPct(under1h, assigned.length),
    uncontactedBreaches,
    sources: availableSources,
  };
}

/**
 * Aggregates full Source-to-Revenue funnel metrics and per-source breakdown.
 */
export async function getSourceToRevenueFunnel(
  deps: Deps,
  scope: AnalyticsScope,
): Promise<SourceToRevenueFunnel> {
  const { resolved, contacts: scoped } = await loadScopedContacts(deps, scope);
  const assigned = scoped.filter(isAssignedLead);
  const contacted = assigned.filter((c) => c.firstResponseAt !== null);

  const scopedIdSet = new Set(scoped.map((c) => c.id));
  const contactById = new Map(scoped.map((c) => [c.id, c]));
  const contactByEmail = new Map<string, ContactRow>();
  for (const c of scoped) {
    if (c.email) {
      contactByEmail.set(c.email.trim().toLowerCase(), c);
    }
  }

  // 1. Form views & submissions
  let totalFormViews = 0;
  let totalFormSubmissions = 0;
  const includeForms = isFormSource(resolved.source);

  if (includeForms) {
    const orgForms = await deps.db
      .select({ id: forms.id })
      .from(forms)
      .where(and(eq(forms.orgId, scope.orgId), isNull(forms.deletedAt)))
      .all();
    const formIds = orgForms.map((f) => f.id);

    if (formIds.length && !resolved.restricted) {
      const sinceDay = resolved.sinceMs !== null ? new Date(resolved.sinceMs).toISOString().slice(0, 10) : null;
      const untilDay = resolved.untilMs !== null ? new Date(resolved.untilMs).toISOString().slice(0, 10) : null;
      const statsRows = await queryInChunks(formIds, (chunkIds) =>
        deps.db
          .select({ day: formStatsTd7.day, views: formStatsTd7.views })
          .from(formStatsTd7)
          .where(inArray(formStatsTd7.formId, chunkIds))
          .all(),
      );
      for (const s of statsRows) {
        if (sinceDay && s.day < sinceDay) continue;
        if (untilDay && s.day > untilDay) continue;
        totalFormViews += s.views;
      }
    }

    const subRows = await deps.db
      .select({
        id: formSubmissions.id,
        entityType: formSubmissions.entityType,
        entityId: formSubmissions.entityId,
        createdAt: formSubmissions.createdAt,
      })
      .from(formSubmissions)
      .where(and(eq(formSubmissions.orgId, scope.orgId), isNull(formSubmissions.deletedAt)))
      .all();

    for (const sub of subRows) {
      if (!inDateRange(sub.createdAt.getTime(), resolved.sinceMs, resolved.untilMs)) continue;
      if (resolved.restricted) {
        if (sub.entityId && scopedIdSet.has(sub.entityId)) {
          totalFormSubmissions++;
        }
      } else {
        totalFormSubmissions++;
      }
    }
  }

  // 2. Content viewed (distinct scoped contacts with lastViewedContentAt or non-bot tracked views)
  const viewedContactIds = new Set<string>();
  for (const c of scoped) {
    if (c.lastViewedContentAt !== null && inDateRange(c.lastViewedContentAt.getTime(), resolved.sinceMs, resolved.untilMs)) {
      viewedContactIds.add(c.id);
    }
  }
  const scopedIds = [...scopedIdSet];
  if (scopedIds.length) {
    const viewRows = await queryInChunks(scopedIds, (chunkIds) =>
      deps.db
        .select({
          contactId: crmTrackedViews.contactId,
          startedAt: crmTrackedViews.startedAt,
        })
        .from(crmTrackedViews)
        .where(
          and(
            eq(crmTrackedViews.orgId, scope.orgId),
            eq(crmTrackedViews.isBot, false),
            inArray(crmTrackedViews.contactId, chunkIds),
          ),
        )
        .all(),
    );
    for (const v of viewRows) {
      if (inDateRange(v.startedAt.getTime(), resolved.sinceMs, resolved.untilMs)) {
        viewedContactIds.add(v.contactId);
      }
    }
  }

  // 3. Meetings booked (confirmed bookings)
  const bookingRows = await deps.db
    .select({
      id: bookings.id,
      email: bookings.email,
      createdAt: bookings.createdAt,
    })
    .from(bookings)
    .where(and(eq(bookings.orgId, scope.orgId), eq(bookings.status, "confirmed")))
    .all();

  const sourceBuckets = new Map<string, FunnelSourceBreakdown>();
  const bucketFor = (src: string): FunnelSourceBreakdown => {
    let b = sourceBuckets.get(src);
    if (!b) {
      b = {
        source: src,
        leadsAssigned: 0,
        leadsContacted: 0,
        contentViewed: 0,
        meetingsBooked: 0,
        dealsWonCount: 0,
        dealsWonValueCents: 0,
      };
      sourceBuckets.set(src, b);
    }
    return b;
  };

  for (const c of scoped) {
    const b = bucketFor(contactSourceKey(c));
    if (isAssignedLead(c)) {
      b.leadsAssigned++;
      if (c.firstResponseAt !== null) {
        b.leadsContacted++;
      }
    }
    if (viewedContactIds.has(c.id)) {
      b.contentViewed++;
    }
  }

  let meetingsBooked = 0;
  for (const bk of bookingRows) {
    if (!inDateRange(bk.createdAt.getTime(), resolved.sinceMs, resolved.untilMs)) continue;
    const matched = contactByEmail.get(bk.email.trim().toLowerCase());
    if (resolved.restricted || resolved.source) {
      if (!matched) continue;
    }
    meetingsBooked++;
    if (matched) {
      bucketFor(contactSourceKey(matched)).meetingsBooked++;
    }
  }

  // 4. Deals won
  const wonDealRows = await deps.db
    .select({
      id: deals.id,
      contactId: deals.contactId,
      ownerUserId: deals.ownerUserId,
      valueCents: deals.valueCents,
      closedAt: deals.closedAt,
      updatedAt: deals.updatedAt,
      createdAt: deals.createdAt,
    })
    .from(deals)
    .where(and(eq(deals.orgId, scope.orgId), eq(deals.stage, "won"), isNull(deals.deletedAt)))
    .all();

  let dealsWonCount = 0;
  let dealsWonValueCents = 0;
  for (const d of wonDealRows) {
    const dealTs = (d.closedAt ?? d.updatedAt ?? d.createdAt).getTime();
    if (!inDateRange(dealTs, resolved.sinceMs, resolved.untilMs)) continue;
    const matchedContact = d.contactId ? contactById.get(d.contactId) : undefined;
    if (resolved.restricted) {
      const ownedByViewer = d.ownerUserId === resolved.viewerUserId;
      if (!ownedByViewer && !matchedContact) continue;
    }
    if (resolved.source && !matchedContact) continue;
    dealsWonCount++;
    dealsWonValueCents += d.valueCents;
    if (matchedContact) {
      const b = bucketFor(contactSourceKey(matchedContact));
      b.dealsWonCount++;
      b.dealsWonValueCents += d.valueCents;
    }
  }

  const bySource = [...sourceBuckets.values()].sort(
    (a, b) =>
      b.dealsWonValueCents - a.dealsWonValueCents ||
      b.leadsAssigned - a.leadsAssigned ||
      a.source.localeCompare(b.source),
  );

  return {
    visibility: resolved.visibility,
    restricted: resolved.restricted,
    formViews: totalFormViews,
    formSubmissions: totalFormSubmissions,
    leadsAssigned: assigned.length,
    leadsContacted: contacted.length,
    contentViewed: viewedContactIds.size,
    meetingsBooked,
    dealsWonCount,
    dealsWonValueCents,
    bySource,
  };
}

/**
 * Per-rep performance leaderboard strictly excluding uncontacted leads
 * from medianSpeedToLeadMs.
 */
export async function getRepLeaderboard(
  deps: Deps,
  scope: AnalyticsScope,
): Promise<RepLeaderboardEntry[]> {
  const { resolved, contacts: scoped } = await loadScopedContacts(deps, scope);
  const assigned = scoped.filter((c) => c.ownerUserId !== null);
  const repMap = new Map<
    string,
    { assigned: number; contacted: number; deltasMs: number[]; under15m: number }
  >();

  for (const lead of assigned) {
    const uid = lead.ownerUserId!;
    let entry = repMap.get(uid);
    if (!entry) {
      entry = { assigned: 0, contacted: 0, deltasMs: [], under15m: 0 };
      repMap.set(uid, entry);
    }
    entry.assigned++;
    if (lead.firstResponseAt !== null) {
      entry.contacted++;
      const delta = Math.max(0, lead.firstResponseAt.getTime() - contactBaselineMs(lead));
      entry.deltasMs.push(delta);
      if (delta <= SLA_15M_MS) entry.under15m++;
    }
  }

  const scopedIds = scoped.map((c) => c.id);
  const timelineCountByRep = new Map<string, number>();
  const outboundCountByRep = new Map<string, number>();
  const entryCountByRep = new Map<string, number>();

  if (scopedIds.length) {
    const [timelineRows, outboundRows, entryRows] = await Promise.all([
      queryInChunks(scopedIds, (chunkIds) =>
        deps.db
          .select({
            actorId: contactTimelineEvents.actorId,
            occurredAt: contactTimelineEvents.occurredAt,
          })
          .from(contactTimelineEvents)
          .where(
            and(
              eq(contactTimelineEvents.orgId, scope.orgId),
              inArray(contactTimelineEvents.contactId, chunkIds),
            ),
          )
          .all(),
      ),
      queryInChunks(scopedIds, (chunkIds) =>
        deps.db
          .select({
            sentBy: crmOutboundRequests.sentBy,
            createdAt: crmOutboundRequests.createdAt,
          })
          .from(crmOutboundRequests)
          .where(
            and(
              eq(crmOutboundRequests.orgId, scope.orgId),
              inArray(crmOutboundRequests.contactId, chunkIds),
            ),
          )
          .all(),
      ),
      queryInChunks(scopedIds, (chunkIds) =>
        deps.db
          .select({
            createdById: crmEntries.createdById,
            occurredAt: crmEntries.occurredAt,
          })
          .from(crmEntries)
          .where(
            and(
              eq(crmEntries.orgId, scope.orgId),
              eq(crmEntries.entityType, "contact"),
              isNull(crmEntries.deletedAt),
              inArray(crmEntries.entityId, chunkIds),
            ),
          )
          .all(),
      ),
    ]);

    for (const r of timelineRows) {
      if (!r.actorId || !inDateRange(r.occurredAt.getTime(), resolved.sinceMs, resolved.untilMs)) continue;
      timelineCountByRep.set(r.actorId, (timelineCountByRep.get(r.actorId) ?? 0) + 1);
    }
    for (const r of outboundRows) {
      if (!r.sentBy || !inDateRange(r.createdAt.getTime(), resolved.sinceMs, resolved.untilMs)) continue;
      outboundCountByRep.set(r.sentBy, (outboundCountByRep.get(r.sentBy) ?? 0) + 1);
    }
    for (const r of entryRows) {
      if (!r.createdById || !inDateRange(r.occurredAt.getTime(), resolved.sinceMs, resolved.untilMs)) continue;
      entryCountByRep.set(r.createdById, (entryCountByRep.get(r.createdById) ?? 0) + 1);
    }
  }

  const repIds = [...repMap.keys()];
  const [userMap, dutyRows] = await Promise.all([
    loadUsersMap(deps, repIds),
    queryInChunks(repIds, (chunkIds) =>
      deps.db
        .select({ userId: memberDutyStatus.userId, subteamId: memberDutyStatus.subteamId })
        .from(memberDutyStatus)
        .where(
          and(
            eq(memberDutyStatus.orgId, scope.orgId),
            inArray(memberDutyStatus.userId, chunkIds),
          ),
        )
        .all(),
    ),
  ]);
  const dutyByUser = new Map(dutyRows.map((d) => [d.userId, d.subteamId ?? null]));

  const rows: RepLeaderboardEntry[] = repIds.map((userId) => {
    const stats = repMap.get(userId)!;
    const u = userMap.get(userId);
    const tlCount = timelineCountByRep.get(userId) ?? 0;
    const obCount = outboundCountByRep.get(userId) ?? 0;
    const enCount = entryCountByRep.get(userId) ?? 0;
    const activitiesCount = Math.max(tlCount, obCount) + enCount;
    return {
      userId,
      name: u?.name || u?.email || userId,
      email: u?.email || "",
      subteamId: dutyByUser.get(userId) ?? null,
      assignedCount: stats.assigned,
      contactedCount: stats.contacted,
      uncontactedCount: stats.assigned - stats.contacted,
      medianSpeedToLeadMs: computeMedian(stats.deltasMs),
      slaUnder15mPct: roundPct(stats.under15m, stats.assigned),
      activitiesCount,
    };
  });

  rows.sort((a, b) => {
    if (b.contactedCount !== a.contactedCount) return b.contactedCount - a.contactedCount;
    if (b.slaUnder15mPct !== a.slaUnder15mPct) return b.slaUnder15mPct - a.slaUnder15mPct;
    const aMed = a.medianSpeedToLeadMs ?? Number.MAX_SAFE_INTEGER;
    const bMed = b.medianSpeedToLeadMs ?? Number.MAX_SAFE_INTEGER;
    if (aMed !== bMed) return aMed - bMed;
    return a.name.localeCompare(b.name);
  });

  return rows;
}

/**
 * Joins scoped contacts with saved addresses in the places table
 * (entityType = "contact") for Field Sales Territory Map routes.
 */
export async function getTerritoryMapPins(
  deps: Deps,
  scope: AnalyticsScope,
): Promise<TerritoryMapPin[]> {
  const { contacts: scoped } = await loadScopedContacts(deps, scope);
  if (!scoped.length) return [];

  const contactMap = new Map(scoped.map((c) => [c.id, c]));
  const placeRows = await queryInChunks(
    scoped.map((c) => c.id),
    (chunkIds) =>
      deps.db
        .select({
          entityId: places.entityId,
          address: places.address,
          lat: places.lat,
          lon: places.lon,
        })
        .from(places)
        .where(
          and(
            eq(places.orgId, scope.orgId),
            eq(places.entityType, "contact"),
            isNull(places.deletedAt),
            inArray(places.entityId, chunkIds),
          ),
        )
        .all(),
  );

  const pins: TerritoryMapPin[] = [];
  for (const p of placeRows) {
    const c = contactMap.get(p.entityId);
    if (!c) continue;
    pins.push({
      contactId: c.id,
      name: c.name || c.email || c.phone || "Unnamed lead",
      phone: c.phoneE164 ?? c.phone ?? null,
      leadState: c.leadState,
      uncontacted: c.firstResponseAt === null,
      address: p.address,
      lat: p.lat ?? null,
      lon: p.lon ?? null,
    });
  }

  pins.sort((a, b) => {
    if (a.uncontacted !== b.uncontacted) return a.uncontacted ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return pins;
}

/**
 * Exports Speed-to-Lead KPIs, Source Funnel, Rep Leaderboard, and Uncontacted
 * Breaches as a multi-sheet XLSX workbook.
 */
export async function exportLeadAnalyticsXlsx(
  deps: Deps,
  scope: AnalyticsScope,
): Promise<{ bytes: Uint8Array; filename: string }> {
  const [overview, funnel, reps] = await Promise.all([
    getSpeedToLeadOverview(deps, scope),
    getSourceToRevenueFunnel(deps, scope),
    getRepLeaderboard(deps, scope),
  ]);

  const toSec = (ms: number | null) => (ms === null ? null : Math.round((ms / 1000) * 10) / 10);
  const toAud = (cents: number) => Math.round((cents / 100) * 100) / 100;

  const sheets: Sheet[] = [
    {
      name: "Overview",
      rows: [
        ["Metric", "Value"],
        ["Total Assigned Leads", overview.totalAssignedLeads],
        ["Contacted Leads", overview.contactedLeads],
        ["Uncontacted Leads", overview.uncontactedLeads],
        ["Activated Reps", overview.activatedReps],
        ["Median Speed to Lead (sec)", toSec(overview.medianSpeedToLeadMs)],
        ["Average Speed to Lead (sec)", toSec(overview.averageSpeedToLeadMs)],
        ["SLA Under 5 min (%)", overview.slaUnder5mPct],
        ["SLA Under 15 min (%)", overview.slaUnder15mPct],
        ["SLA Under 1 hour (%)", overview.slaUnder1hPct],
        ["Form Views", funnel.formViews],
        ["Form Submissions", funnel.formSubmissions],
        ["Content Viewed", funnel.contentViewed],
        ["Meetings Booked", funnel.meetingsBooked],
        ["Deals Won", funnel.dealsWonCount],
        ["Deals Won Value (AUD)", toAud(funnel.dealsWonValueCents)],
      ],
    },
    {
      name: "Rep Leaderboard",
      rows: [
        ["Rep", "Email", "Assigned", "Contacted", "Median Speed (sec)", "SLA <15m (%)", "Activities"],
        ...reps.map((r) => [
          r.name,
          r.email,
          r.assignedCount,
          r.contactedCount,
          toSec(r.medianSpeedToLeadMs),
          r.slaUnder15mPct,
          r.activitiesCount,
        ]),
      ],
    },
    {
      name: "Source Funnel",
      rows: [
        [
          "Source",
          "Leads Assigned",
          "Leads Contacted",
          "Content Viewed",
          "Meetings Booked",
          "Deals Won",
          "Won Value (AUD)",
        ],
        ...funnel.bySource.map((s) => [
          s.source,
          s.leadsAssigned,
          s.leadsContacted,
          s.contentViewed,
          s.meetingsBooked,
          s.dealsWonCount,
          toAud(s.dealsWonValueCents),
        ]),
      ],
    },
    {
      name: "Uncontacted Breaches",
      rows: [
        ["Contact", "Phone", "Email", "Source", "Owner", "Assigned At", "Waiting (min)"],
        ...overview.uncontactedBreaches.map((b) => [
          b.name,
          b.phone ?? "",
          b.email ?? "",
          b.leadSource ?? "",
          b.ownerName ?? b.ownerUserId ?? "",
          b.assignedAt,
          Math.round((b.waitingMs / 60_000) * 10) / 10,
        ]),
      ],
    },
  ];

  const dateTag = deps.now().toISOString().slice(0, 10);
  return {
    bytes: writeXlsx(sheets),
    filename: `lead-analytics-${dateTag}.xlsx`,
  };
}

/**
 * Computes the next daily digest run timestamp in UTC using Temporal so
 * DST spring-forward and fall-back transitions preserve exact local wall-clock time.
 */
export function nextDailyDigestRunUtc(input: {
  now: Date;
  timezone: string;
  hour: number;
  minute?: number;
}): Date {
  const nowInstant = Temporal.Instant.fromEpochMilliseconds(input.now.getTime());
  let tz = input.timezone?.trim() || "UTC";
  let nowZdt: Temporal.ZonedDateTime;
  try {
    nowZdt = nowInstant.toZonedDateTimeISO(tz);
  } catch {
    tz = "UTC";
    nowZdt = nowInstant.toZonedDateTimeISO("UTC");
  }

  const hour = Math.min(23, Math.max(0, Math.floor(input.hour)));
  const minute = Math.min(59, Math.max(0, Math.floor(input.minute ?? 0)));
  const targetTime = new Temporal.PlainTime(hour, minute, 0, 0);

  let candidate = nowZdt.toPlainDate().toZonedDateTime({
    timeZone: tz,
    plainTime: targetTime,
  });

  if (Temporal.Instant.compare(candidate.toInstant(), nowInstant) <= 0) {
    candidate = nowZdt.toPlainDate().add({ days: 1 }).toZonedDateTime({
      timeZone: tz,
      plainTime: targetTime,
    });
  }

  return new Date(candidate.epochMilliseconds);
}
