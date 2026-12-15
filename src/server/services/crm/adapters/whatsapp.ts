import { and, eq } from "drizzle-orm";
import { normalizePhoneE164 } from "@/shared/lead-contracts";
import type { Deps } from "../../../context";
import { msgConversations } from "../../../db/schema";
import { handleInboundOptOut } from "../consent";
import { ingestLead, type LeadIntakeResult } from "../intake";
import {
  matchAndApplyKeywordRules,
  type KeywordRuleMatchResult,
} from "../keyword-rules";

export interface AsyncWhatsAppLeadInput {
  orgId: string;
  conversationId: string;
  messageExternalId: string;
  contactExternalId: string;
  contactName?: string;
  text?: string;
  receivedAt?: Date;
}

/**
 * Processes an inbound WhatsApp message asynchronously (outside synchronous `channels/ingest.ts`):
 * 1. Idempotently ingests the lead (`C1 -> C2 -> C3`).
 * 2. Links the messaging conversation to the canonical contact.
 * 3. Evaluates inbound opt-out keywords (`C9`).
 * 4. If not opted out, evaluates workspace inbound keyword rules (`crm_inbound_keyword_rules`).
 */
export async function processAsyncWhatsAppInboundLead(
  deps: Deps,
  input: AsyncWhatsAppLeadInput,
): Promise<{
  lead: LeadIntakeResult;
  optedOut: boolean;
  keywordMatch: KeywordRuleMatchResult;
}> {
  const rawPhone = input.contactExternalId.startsWith("+")
    ? input.contactExternalId
    : `+${input.contactExternalId}`;
  const phoneE164 = normalizePhoneE164(rawPhone);

  const lead = await ingestLead(deps, input.orgId, {
    source: "whatsapp_inbound",
    externalEventId: input.messageExternalId,
    sourceRef: input.conversationId,
    name: input.contactName,
    phone: rawPhone,
    whatsappId: input.contactExternalId,
    notes: input.text,
    receivedAt:
      input.receivedAt && !Number.isNaN(input.receivedAt.getTime())
        ? input.receivedAt
        : undefined,
    payload: {
      conversationId: input.conversationId,
      contactExternalId: input.contactExternalId,
      messageExternalId: input.messageExternalId,
    },
  });

  await deps.db
    .update(msgConversations)
    .set({ contactId: lead.canonicalContactId })
    .where(
      and(
        eq(msgConversations.orgId, input.orgId),
        eq(msgConversations.id, input.conversationId),
      ),
    );

  let optedOut = false;
  let keywordMatch: KeywordRuleMatchResult = { matched: false };

  if (input.text?.trim()) {
    const optRes = await handleInboundOptOut(deps, {
      orgId: input.orgId,
      contactId: lead.canonicalContactId,
      channel: "whatsapp",
      text: input.text,
      sourceRef: `wa:${input.messageExternalId}`,
    });
    optedOut = optRes.optedOut;

    if (!optedOut) {
      keywordMatch = await matchAndApplyKeywordRules(deps, {
        orgId: input.orgId,
        contactId: lead.canonicalContactId,
        messageText: input.text,
        phoneE164,
      });
    }
  }

  return { lead, optedOut, keywordMatch };
}
