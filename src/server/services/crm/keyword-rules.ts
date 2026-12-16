import { and, asc, eq, sql } from "drizzle-orm";
import { OPT_OUT_RE } from "@/shared/lead-contracts";
import type { Deps } from "../../context";
import {
  contacts,
  crmInboundKeywordRules,
  crmMessageTemplates,
} from "../../db/schema";
import { newId } from "../../lib/crypto";
import { badRequest, notFound } from "../../lib/errors";
import { assignLead } from "./assignment";
import { getCurrentConsent } from "./consent";
import { enrollContactInSequence } from "./sequences";
import { appendContactTimelineEvent } from "./timeline";

export type KeywordMatchMode = "contains" | "exact" | "starts_with";

export interface KeywordRuleRecord {
  id: string;
  orgId: string;
  name: string;
  keywords: string[];
  matchMode: KeywordMatchMode;
  templateId: string | null;
  assetId: string | null;
  sequenceId: string | null;
  assignSubteamId: string | null;
  enabled: boolean;
  hitCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface KeywordRuleMatchResult {
  matched: boolean;
  ruleId?: string;
  ruleName?: string;
  matchedKeyword?: string;
  matchMode?: KeywordMatchMode;
  hitCount?: number;
  canAutoReply?: boolean;
  enrolledSequenceId?: string | null;
  assignedUserId?: string | null;
  action?: {
    templateId: string | null;
    templateBody: string | null;
    assetId: string | null;
    sequenceId: string | null;
    assignSubteamId: string | null;
  };
}

function parseKeywords(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === "string")
      .map((kw) => kw.trim())
      .filter((kw) => kw.length > 0);
  } catch {
    return [];
  }
}

function normalizeKeywordsInput(raw: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed.slice(0, 120));
    if (out.length >= 50) break;
  }
  return out;
}

function presentKeywordRule(
  row: typeof crmInboundKeywordRules.$inferSelect,
): KeywordRuleRecord {
  return {
    id: row.id,
    orgId: row.orgId,
    name: row.name,
    keywords: parseKeywords(row.keywordsJson),
    matchMode: row.matchMode,
    templateId: row.templateId ?? null,
    assetId: row.assetId ?? null,
    sequenceId: row.sequenceId ?? null,
    assignSubteamId: row.assignSubteamId ?? null,
    enabled: row.enabled,
    hitCount: row.hitCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listKeywordRules(
  deps: Deps,
  orgId: string,
): Promise<KeywordRuleRecord[]> {
  const rows = await deps.db
    .select()
    .from(crmInboundKeywordRules)
    .where(eq(crmInboundKeywordRules.orgId, orgId))
    .orderBy(asc(crmInboundKeywordRules.createdAt));

  return rows.map(presentKeywordRule);
}

export async function createKeywordRule(
  deps: Deps,
  input: {
    orgId: string;
    name: string;
    keywords: string[];
    matchMode?: KeywordMatchMode;
    templateId?: string | null;
    assetId?: string | null;
    sequenceId?: string | null;
    assignSubteamId?: string | null;
    enabled?: boolean;
  },
): Promise<KeywordRuleRecord> {
  const name = input.name.trim().slice(0, 160);
  if (!name) {
    throw badRequest("Keyword rule name is required.");
  }

  const keywords = normalizeKeywordsInput(input.keywords ?? []);
  if (keywords.length === 0) {
    throw badRequest("At least one keyword is required.");
  }

  const now = deps.now();
  const id = newId("kwr");
  const matchMode: KeywordMatchMode = input.matchMode ?? "contains";

  const record: typeof crmInboundKeywordRules.$inferInsert = {
    id,
    orgId: input.orgId,
    name,
    keywordsJson: JSON.stringify(keywords),
    matchMode,
    templateId: input.templateId?.trim() || null,
    assetId: input.assetId?.trim() || null,
    sequenceId: input.sequenceId?.trim() || null,
    assignSubteamId: input.assignSubteamId?.trim() || null,
    enabled: input.enabled ?? true,
    hitCount: 0,
    createdAt: now,
    updatedAt: now,
  };

  await deps.db.insert(crmInboundKeywordRules).values(record);

  const [created] = await deps.db
    .select()
    .from(crmInboundKeywordRules)
    .where(
      and(
        eq(crmInboundKeywordRules.orgId, input.orgId),
        eq(crmInboundKeywordRules.id, id),
      ),
    )
    .limit(1);

  return presentKeywordRule(created!);
}

export async function updateKeywordRule(
  deps: Deps,
  orgId: string,
  ruleId: string,
  patch: {
    name?: string;
    keywords?: string[];
    matchMode?: KeywordMatchMode;
    templateId?: string | null;
    assetId?: string | null;
    sequenceId?: string | null;
    assignSubteamId?: string | null;
    enabled?: boolean;
  },
): Promise<KeywordRuleRecord> {
  const [existing] = await deps.db
    .select()
    .from(crmInboundKeywordRules)
    .where(
      and(
        eq(crmInboundKeywordRules.orgId, orgId),
        eq(crmInboundKeywordRules.id, ruleId),
      ),
    )
    .limit(1);

  if (!existing) {
    throw notFound("Keyword rule");
  }

  const nextName = patch.name !== undefined ? patch.name.trim().slice(0, 160) : existing.name;
  if (!nextName) {
    throw badRequest("Keyword rule name is required.");
  }

  let nextKeywordsJson = existing.keywordsJson;
  if (patch.keywords !== undefined) {
    const normalized = normalizeKeywordsInput(patch.keywords);
    if (normalized.length === 0) {
      throw badRequest("At least one keyword is required.");
    }
    nextKeywordsJson = JSON.stringify(normalized);
  }

  const now = deps.now();
  const updates = {
    name: nextName,
    keywordsJson: nextKeywordsJson,
    matchMode: patch.matchMode ?? existing.matchMode,
    templateId:
      patch.templateId !== undefined
        ? patch.templateId?.trim() || null
        : existing.templateId,
    assetId:
      patch.assetId !== undefined ? patch.assetId?.trim() || null : existing.assetId,
    sequenceId:
      patch.sequenceId !== undefined
        ? patch.sequenceId?.trim() || null
        : existing.sequenceId,
    assignSubteamId:
      patch.assignSubteamId !== undefined
        ? patch.assignSubteamId?.trim() || null
        : existing.assignSubteamId,
    enabled: patch.enabled !== undefined ? patch.enabled : existing.enabled,
    updatedAt: now,
  };

  await deps.db
    .update(crmInboundKeywordRules)
    .set(updates)
    .where(
      and(
        eq(crmInboundKeywordRules.orgId, orgId),
        eq(crmInboundKeywordRules.id, ruleId),
      ),
    );

  return presentKeywordRule({ ...existing, ...updates });
}

export async function deleteKeywordRule(
  deps: Deps,
  orgId: string,
  ruleId: string,
): Promise<{ ok: true; id: string }> {
  const deleted = await deps.db
    .delete(crmInboundKeywordRules)
    .where(
      and(
        eq(crmInboundKeywordRules.orgId, orgId),
        eq(crmInboundKeywordRules.id, ruleId),
      ),
    )
    .returning({ id: crmInboundKeywordRules.id });

  if (deleted.length === 0) {
    throw notFound("Keyword rule");
  }

  return { ok: true, id: ruleId };
}

function findMatchedKeyword(
  normalizedMessage: string,
  keywords: string[],
  matchMode: KeywordMatchMode,
): string | null {
  for (const kw of keywords) {
    const needle = kw.trim().toLowerCase();
    if (!needle) continue;
    if (matchMode === "exact" && normalizedMessage === needle) return kw;
    if (matchMode === "starts_with" && normalizedMessage.startsWith(needle)) return kw;
    if (matchMode === "contains" && normalizedMessage.includes(needle)) return kw;
  }
  return null;
}

/**
 * Matches an inbound WhatsApp message against enabled workspace keyword rules.
 * On first match: increments hitCount, logs `keyword_rule_matched`, optionally enrolls
 * the contact into a sequence, optionally routes to a subteam, and returns matched actions.
 */
export async function matchAndApplyKeywordRules(
  deps: Deps,
  input: {
    orgId: string;
    contactId: string;
    messageText: string;
    phoneE164?: string | null;
  },
): Promise<KeywordRuleMatchResult> {
  const trimmed = (input.messageText ?? "").trim();
  if (!trimmed) {
    return { matched: false };
  }

  // Never trigger keyword auto-replies on opt-out commands.
  if (OPT_OUT_RE.test(trimmed)) {
    return { matched: false };
  }

  const normalizedMessage = trimmed.toLowerCase();
  const rules = await deps.db
    .select()
    .from(crmInboundKeywordRules)
    .where(
      and(
        eq(crmInboundKeywordRules.orgId, input.orgId),
        eq(crmInboundKeywordRules.enabled, true),
      ),
    )
    .orderBy(asc(crmInboundKeywordRules.createdAt));

  for (const rule of rules) {
    const keywords = parseKeywords(rule.keywordsJson);
    const matchedKeyword = findMatchedKeyword(normalizedMessage, keywords, rule.matchMode);
    if (!matchedKeyword) continue;

    const now = deps.now();
    await deps.db
      .update(crmInboundKeywordRules)
      .set({
        hitCount: sql`${crmInboundKeywordRules.hitCount} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          eq(crmInboundKeywordRules.orgId, input.orgId),
          eq(crmInboundKeywordRules.id, rule.id),
        ),
      );

    let enrolledSequenceId: string | null = null;
    if (rule.sequenceId) {
      try {
        await enrollContactInSequence(deps, {
          orgId: input.orgId,
          sequenceId: rule.sequenceId,
          contactId: input.contactId,
          enrolledBy: "system",
        });
        enrolledSequenceId = rule.sequenceId;
      } catch {
        // Non-blocking if sequence is missing or archived.
      }
    }

    let assignedUserId: string | null = null;
    if (rule.assignSubteamId) {
      try {
        await deps.db
          .update(contacts)
          .set({
            subteamId: rule.assignSubteamId,
            updatedAt: now,
          })
          .where(
            and(
              eq(contacts.orgId, input.orgId),
              eq(contacts.id, input.contactId),
            ),
          );
        const assigned = await assignLead(deps, {
          orgId: input.orgId,
          contactId: input.contactId,
          source: "whatsapp_keyword",
          subteamId: rule.assignSubteamId,
        });
        assignedUserId = assigned.assignedUserId;
      } catch {
        // Non-blocking if no matching assignment rule exists.
      }
    }

    let templateBody: string | null = null;
    if (rule.templateId) {
      const [tpl] = await deps.db
        .select({ body: crmMessageTemplates.body })
        .from(crmMessageTemplates)
        .where(
          and(
            eq(crmMessageTemplates.orgId, input.orgId),
            eq(crmMessageTemplates.id, rule.templateId),
          ),
        )
        .limit(1);
      templateBody = tpl?.body ?? null;
    }

    const consent = await getCurrentConsent(
      deps,
      input.orgId,
      input.contactId,
      "whatsapp",
    );
    const canAutoReply = consent.status === "GRANTED";

    await appendContactTimelineEvent(deps, {
      orgId: input.orgId,
      contactId: input.contactId,
      kind: "keyword_rule_matched",
      title: `Keyword rule matched: ${rule.name}`,
      summary: `Matched keyword "${matchedKeyword}" (${rule.matchMode}).`,
      metadata: {
        ruleId: rule.id,
        ruleName: rule.name,
        matchedKeyword,
        matchMode: rule.matchMode,
        phoneE164: input.phoneE164 ?? null,
        templateId: rule.templateId ?? null,
        assetId: rule.assetId ?? null,
        sequenceId: rule.sequenceId ?? null,
        enrolledSequenceId,
        assignSubteamId: rule.assignSubteamId ?? null,
        assignedUserId,
        canAutoReply,
      },
      actorId: null,
      occurredAt: now,
    });

    return {
      matched: true,
      ruleId: rule.id,
      ruleName: rule.name,
      matchedKeyword,
      matchMode: rule.matchMode,
      hitCount: rule.hitCount + 1,
      canAutoReply,
      enrolledSequenceId,
      assignedUserId,
      action: {
        templateId: rule.templateId ?? null,
        templateBody,
        assetId: rule.assetId ?? null,
        sequenceId: rule.sequenceId ?? null,
        assignSubteamId: rule.assignSubteamId ?? null,
      },
    };
  }

  return { matched: false };
}
