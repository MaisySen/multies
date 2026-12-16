import { and, desc, eq, gte, isNull, or } from "drizzle-orm";
import { normalizePhoneE164 } from "@/shared/lead-contracts";
import type { Deps } from "../../../context";
import {
  appSettings,
  contacts,
  directSocialLinks,
  incomingHooks,
  leadEvents,
  socialAccountProfiles,
  socialAccountState,
  socialPages,
} from "../../../db/schema";
import { sha256Hex } from "../../../lib/crypto";
import { badRequest } from "../../../lib/errors";
import { ingestLead } from "../intake";

export type LeadAdOAuthProvider = "meta" | "linkedin" | "tiktok" | "google_ads";
export type LeadAdBackfillHours = 24 | 72 | 168;

const PROVIDERS: readonly LeadAdOAuthProvider[] = [
  "meta",
  "linkedin",
  "tiktok",
  "google_ads",
];

const PROVIDER_TO_LEAD_SOURCE: Record<LeadAdOAuthProvider, string> = {
  meta: "meta_lead_ads",
  linkedin: "linkedin_lead_gen",
  tiktok: "tiktok_leads",
  google_ads: "google_ads",
};

const PROVIDER_APP_MATCHERS: Record<LeadAdOAuthProvider, ReadonlySet<string>> = {
  meta: new Set(["facebook", "meta", "instagram", "meta_ads", "facebook_pages"]),
  linkedin: new Set(["linkedin", "linkedin_ads", "linkedin_pages"]),
  tiktok: new Set(["tiktok", "tiktok_ads"]),
  google_ads: new Set(["google", "google_ads", "googleads"]),
};

export interface LeadSourceOAuthStatusItem {
  provider: LeadAdOAuthProvider;
  leadSource: string;
  connected: boolean;
  mode: "oauth" | "webhook" | "disconnected";
  oauthConnected: boolean;
  webhookActive: boolean;
  accountLabel: string | null;
  accountId: string | null;
  lastSyncedAt: string | null;
  leadCount: number;
}

export interface LeadBackfillCandidate {
  externalEventId?: string;
  name?: string;
  displayName?: string | null;
  email?: string | null;
  phone?: string | null;
  notes?: string;
  sourceRef?: string | null;
  receivedAt?: string | number;
  payload?: Record<string, unknown>;
}

export interface LeadBackfillItemResult {
  externalEventId: string;
  name: string;
  phone: string | null;
  email: string | null;
  action: "imported" | "merged" | "duplicate_skipped" | "would_import" | "would_merge" | "would_skip_duplicate" | "invalid";
  contactId: string | null;
}

export interface LeadBackfillResult {
  provider: LeadAdOAuthProvider;
  pastHours: LeadAdBackfillHours;
  dryRun: boolean;
  found: number;
  imported: number;
  merged: number;
  duplicatesSkipped: number;
  items: LeadBackfillItemResult[];
}

function backfillStampKey(orgId: string, provider: LeadAdOAuthProvider): string {
  return `crm_oauth_backfill_last:${orgId}:${provider}`;
}

function maxIsoDate(...candidates: Array<Date | string | null | undefined>): string | null {
  let bestMs = -1;
  for (const c of candidates) {
    if (!c) continue;
    const ms = c instanceof Date ? c.getTime() : Date.parse(c);
    if (Number.isFinite(ms) && ms > bestMs) {
      bestMs = ms;
    }
  }
  return bestMs > 0 ? new Date(bestMs).toISOString() : null;
}

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const t = value.trim();
    return t || undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

/**
 * Inspects workspace social accounts, pages, direct OAuth links, incoming hooks, and lead event logs
 * to report 1-click OAuth vs webhook connection status per ad lead provider.
 */
export async function getLeadSourcesOAuthStatus(
  deps: Deps,
  orgId: string,
): Promise<{ providers: LeadSourceOAuthStatusItem[] }> {
  const [profiles, pages, states, directLinks, hooks, events, settingRows] = await Promise.all([
    deps.db
      .select()
      .from(socialAccountProfiles)
      .where(eq(socialAccountProfiles.orgId, orgId)),
    deps.db
      .select()
      .from(socialPages)
      .where(and(eq(socialPages.orgId, orgId), eq(socialPages.state, "ok"))),
    deps.db
      .select()
      .from(socialAccountState)
      .where(eq(socialAccountState.orgId, orgId)),
    deps.db
      .select()
      .from(directSocialLinks)
      .where(and(eq(directSocialLinks.orgId, orgId), eq(directSocialLinks.status, "active"))),
    deps.db
      .select()
      .from(incomingHooks)
      .where(and(eq(incomingHooks.orgId, orgId), eq(incomingHooks.enabled, true))),
    deps.db
      .select({
        source: leadEvents.source,
        receivedAt: leadEvents.receivedAt,
      })
      .from(leadEvents)
      .where(eq(leadEvents.orgId, orgId))
      .orderBy(desc(leadEvents.receivedAt))
      .limit(500),
    deps.db
      .select()
      .from(appSettings),
  ]);

  const settingsByKey = new Map(settingRows.map((s) => [s.key, s.value]));

  const providers: LeadSourceOAuthStatusItem[] = PROVIDERS.map((provider) => {
    const appMatchers = PROVIDER_APP_MATCHERS[provider];
    const leadSource = PROVIDER_TO_LEAD_SOURCE[provider];

    const matchedPage = pages.find((p) => appMatchers.has(p.app.toLowerCase()));
    const matchedProfile = profiles.find((p) => appMatchers.has(p.app.toLowerCase()));
    const matchedDirect =
      provider === "tiktok"
        ? directLinks.find((d) => d.provider === "tiktok")
        : undefined;
    const matchedState = states.find((s) => appMatchers.has(s.app.toLowerCase()));

    const oauthConnected = Boolean(matchedPage || matchedProfile || matchedDirect);
    const accountLabel =
      matchedPage?.name ??
      matchedDirect?.displayName ??
      matchedDirect?.username ??
      matchedProfile?.name ??
      null;
    const accountId =
      matchedPage?.pageId ??
      matchedDirect?.providerUserId ??
      matchedProfile?.accountId ??
      null;

    const matchingHooks = hooks.filter((h) => {
      const hay = `${h.name} ${h.config}`.toLowerCase();
      if (provider === "meta") return hay.includes("meta") || hay.includes("facebook");
      if (provider === "linkedin") return hay.includes("linkedin");
      if (provider === "tiktok") return hay.includes("tiktok");
      return hay.includes("google");
    });

    const providerEvents = events.filter((e) => e.source === leadSource);
    const latestEventAt = providerEvents[0]?.receivedAt ?? null;
    const latestHookAt = matchingHooks.reduce<Date | null>((acc, h) => {
      if (!h.lastCalledAt) return acc;
      return !acc || h.lastCalledAt > acc ? h.lastCalledAt : acc;
    }, null);
    const metaSecretConfigured =
      provider === "meta" && Boolean(deps.config.channels.meta?.appSecret);

    const webhookActive =
      matchingHooks.length > 0 || providerEvents.length > 0 || metaSecretConfigured;
    const connected = oauthConnected || webhookActive;
    const mode: "oauth" | "webhook" | "disconnected" = oauthConnected
      ? "oauth"
      : webhookActive
        ? "webhook"
        : "disconnected";

    const backfillStamp = settingsByKey.get(backfillStampKey(orgId, provider)) ?? null;
    const lastSyncedAt = maxIsoDate(
      backfillStamp,
      latestEventAt,
      latestHookAt,
      matchedState?.inboxSyncedAt,
      matchedState?.statsSyncedAt,
      matchedPage?.checkedAt,
      matchedDirect?.updatedAt,
      matchedProfile?.checkedAt,
    );

    return {
      provider,
      leadSource,
      connected,
      mode,
      oauthConnected,
      webhookActive,
      accountLabel,
      accountId,
      lastSyncedAt,
      leadCount: providerEvents.length,
    };
  });

  return { providers };
}

/**
 * Backfills historical leads from a provider window (24h, 72h, or 168h) through the
 * idempotent `ingestLead` pipeline (`C1 -> C2 -> C3`). Supports `dryRun` preview mode
 * and deterministic `sampleLeads` ingestion without making unconfigured external HTTP calls.
 */
export async function backfillLeadsFromProvider(
  deps: Deps,
  input: {
    orgId: string;
    provider: LeadAdOAuthProvider;
    pastHours: LeadAdBackfillHours;
    dryRun?: boolean;
    sampleLeads?: LeadBackfillCandidate[];
  },
): Promise<LeadBackfillResult> {
  if (!PROVIDERS.includes(input.provider)) {
    throw badRequest(`Unsupported lead backfill provider "${String(input.provider)}".`);
  }
  if (![24, 72, 168].includes(input.pastHours)) {
    throw badRequest("pastHours must be 24, 72, or 168.");
  }

  const dryRun = Boolean(input.dryRun);
  const leadSource = PROVIDER_TO_LEAD_SOURCE[input.provider];
  const now = deps.now();
  const windowStartMs = now.getTime() - input.pastHours * 3_600_000;

  let candidates: LeadBackfillCandidate[];

  if (Array.isArray(input.sampleLeads)) {
    candidates = input.sampleLeads.filter((item) => {
      if (item.receivedAt === undefined || item.receivedAt === null) return true;
      const ms =
        typeof item.receivedAt === "number"
          ? item.receivedAt
          : Date.parse(String(item.receivedAt));
      if (!Number.isFinite(ms)) return true;
      return ms >= windowStartMs;
    });
  } else {
    // Fall back to stored lead event buffer within the lookback window (zero network calls when no OAuth token).
    const buffered = await deps.db
      .select()
      .from(leadEvents)
      .where(
        and(
          eq(leadEvents.orgId, input.orgId),
          eq(leadEvents.source, leadSource),
          gte(leadEvents.receivedAt, new Date(windowStartMs)),
        ),
      )
      .orderBy(desc(leadEvents.receivedAt))
      .limit(200);

    candidates = buffered.map((ev) => {
      let payload: Record<string, unknown> = {};
      try {
        const parsed: unknown = JSON.parse(ev.payloadJson);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          payload = parsed as Record<string, unknown>;
        }
      } catch {
        payload = {};
      }
      return {
        externalEventId: ev.externalEventId,
        name: asTrimmedString(payload.name) ?? asTrimmedString(payload.full_name),
        displayName: asTrimmedString(payload.displayName) ?? null,
        email: asTrimmedString(payload.email) ?? null,
        phone:
          asTrimmedString(payload.phone) ??
          asTrimmedString(payload.phone_number) ??
          null,
        notes: asTrimmedString(payload.notes),
        sourceRef: asTrimmedString(payload.form_id) ?? asTrimmedString(payload.formId) ?? null,
        receivedAt: ev.receivedAt.getTime(),
        payload,
      };
    });
  }

  let imported = 0;
  let merged = 0;
  let duplicatesSkipped = 0;
  const items: LeadBackfillItemResult[] = [];

  for (let i = 0; i < candidates.length; i++) {
    const raw = candidates[i]!;
    const name = raw.name?.trim() ?? "";
    const email = raw.email?.trim().toLowerCase() || null;
    const phone = raw.phone?.trim() || null;
    const phoneE164 = normalizePhoneE164(phone);
    const externalEventId =
      raw.externalEventId?.trim() ||
      `bf_${input.provider}_${(await sha256Hex(`${i}:${name}:${email ?? ""}:${phone ?? ""}:${JSON.stringify(raw.payload ?? {})}`)).slice(0, 20)}`;

    if (!phoneE164 && !email) {
      items.push({
        externalEventId,
        name,
        phone,
        email,
        action: "invalid",
        contactId: null,
      });
      continue;
    }

    if (dryRun) {
      const [existingEvent] = await deps.db
        .select({
          id: leadEvents.id,
          canonicalContactId: leadEvents.canonicalContactId,
          contactId: leadEvents.contactId,
        })
        .from(leadEvents)
        .where(
          and(
            eq(leadEvents.orgId, input.orgId),
            eq(leadEvents.source, leadSource),
            eq(leadEvents.externalEventId, externalEventId),
          ),
        )
        .limit(1);

      if (existingEvent) {
        duplicatesSkipped++;
        items.push({
          externalEventId,
          name,
          phone: phoneE164 ?? phone,
          email,
          action: "would_skip_duplicate",
          contactId: existingEvent.canonicalContactId ?? existingEvent.contactId ?? null,
        });
        continue;
      }

      let matchedByPhone: { id: string } | undefined;
      if (phoneE164) {
        [matchedByPhone] = await deps.db
          .select({ id: contacts.id })
          .from(contacts)
          .where(
            and(
              eq(contacts.orgId, input.orgId),
              isNull(contacts.deletedAt),
              or(
                isNull(contacts.canonicalContactId),
                eq(contacts.canonicalContactId, contacts.id),
              ),
              eq(contacts.phoneE164, phoneE164),
            ),
          )
          .limit(1);
      }

      if (matchedByPhone) {
        merged++;
        items.push({
          externalEventId,
          name,
          phone: phoneE164 ?? phone,
          email,
          action: "would_merge",
          contactId: matchedByPhone.id,
        });
      } else {
        imported++;
        items.push({
          externalEventId,
          name,
          phone: phoneE164 ?? phone,
          email,
          action: "would_import",
          contactId: null,
        });
      }
      continue;
    }

    const receivedAt =
      raw.receivedAt !== undefined && raw.receivedAt !== null
        ? new Date(
            typeof raw.receivedAt === "number"
              ? raw.receivedAt
              : Date.parse(String(raw.receivedAt)),
          )
        : undefined;

    const res = await ingestLead(deps, input.orgId, {
      source: leadSource,
      externalEventId,
      sourceRef: raw.sourceRef ?? `backfill_${input.pastHours}h`,
      name,
      displayName: raw.displayName ?? null,
      email,
      phone,
      notes: raw.notes,
      receivedAt:
        receivedAt && !Number.isNaN(receivedAt.getTime()) ? receivedAt : undefined,
      payload: {
        backfill: true,
        provider: input.provider,
        pastHours: input.pastHours,
        ...(raw.payload ?? {}),
      },
    });

    if (res.duplicate) {
      duplicatesSkipped++;
      items.push({
        externalEventId,
        name,
        phone: phoneE164 ?? phone,
        email,
        action: "duplicate_skipped",
        contactId: res.canonicalContactId,
      });
    } else if (res.dedupeOutcome === "MERGED") {
      merged++;
      items.push({
        externalEventId,
        name,
        phone: phoneE164 ?? phone,
        email,
        action: "merged",
        contactId: res.canonicalContactId,
      });
    } else {
      imported++;
      items.push({
        externalEventId,
        name,
        phone: phoneE164 ?? phone,
        email,
        action: "imported",
        contactId: res.canonicalContactId,
      });
    }
  }

  if (!dryRun) {
    const key = backfillStampKey(input.orgId, input.provider);
    const stamp = now.toISOString();
    await deps.db
      .insert(appSettings)
      .values({ key, value: stamp })
      .onConflictDoUpdate({
        target: appSettings.key,
        set: { value: stamp },
      });
  }

  return {
    provider: input.provider,
    pastHours: input.pastHours,
    dryRun,
    found: candidates.length,
    imported,
    merged,
    duplicatesSkipped,
    items,
  };
}
