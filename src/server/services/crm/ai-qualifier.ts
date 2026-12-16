import { and, asc, desc, eq, isNull } from "drizzle-orm";
import type { Deps } from "../../context";
import {
  contacts,
  crmAiQualifierMessages,
  crmAiQualifierSessions,
} from "../../db/schema";
import { newId } from "../../lib/crypto";
import { badRequest, conflict, notFound } from "../../lib/errors";
import { aiAllowed } from "../ai-trust-td1";
import { featureOn } from "../console/flags";
import { assignLead } from "./assignment";
import { getCrmAutomationSettings } from "./metadata";
import { resolveGreetingName } from "./outreach";
import { appendContactTimelineEvent } from "./timeline";

export type QualifierChannel = "whatsapp" | "email" | "web";
export type QualifierSessionStatus =
  | "active"
  | "handed_over"
  | "completed"
  | "budget_exhausted";
export type QualifierIntentLabel = "unknown" | "low" | "medium" | "high";
export type QualifierIntentTier = "cold" | "warm" | "hot";

export interface QualifierAnswersState {
  questions: string[];
  answers: Record<string, string>;
  extracted: {
    budget?: string;
    timeline?: string;
    wantsHuman?: boolean;
    highIntentSignals: string[];
    negativeSignals: string[];
  };
}

export interface PresentedQualifierSession {
  id: string;
  orgId: string;
  contactId: string;
  channel: QualifierChannel;
  status: QualifierSessionStatus;
  intentScore: number;
  intentLabel: QualifierIntentLabel;
  intentTier: QualifierIntentTier;
  turnsUsed: number;
  maxTurns: number;
  answers: QualifierAnswersState;
  handoverReason: string | null;
  handedOverAt: string | null;
  assignedToUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

const DEFAULT_QUALIFIER_QUESTIONS = [
  "What are you looking to accomplish or purchase?",
  "What timeline are you working toward?",
  "Do you have a target budget range in mind?",
];

const BUDGET_RE =
  /(?:\$|usd|aud|eur|gbp|sgd|myr)\s?\d[\d,.]*(?:\s?[km]\b)?|\b\d[\d,.]*\s?(?:k|m|dollars?|bucks|usd|aud)\b|\bbudget\b[^\n.!?]{0,40}\d[\d,.]*(?:\s?[km]\b)?/i;
const URGENT_TIMELINE_RE =
  /\b(today|asap|immediately|right away|urgent|this week|next week|this month|within\s+(?:a\s+)?(?:week|few days|7 days|14 days|30 days))\b/i;
const MEDIUM_TIMELINE_RE =
  /\b(next month|in\s+[1-3]\s+months?|this quarter|q[1-4]|soon|within\s+(?:60|90)\s+days)\b/i;
const HUMAN_HANDOVER_RE =
  /\b(speak\s+(?:to|with)\s+(?:a\s+)?(?:human|person|agent|rep|someone)|call\s+me|human\s+(?:agent|rep)|talk\s+to\s+sales|transfer\s+me)\b/i;
const HIGH_INTENT_RE =
  /\b(ready\s+to\s+(?:buy|start|proceed|sign)|book(?:\s+a)?\s+(?:call|demo|viewing|appointment)|schedule|quote|pricing|proposal|buy\s+now|sign\s+up|interested\s+in\s+buying|let'?s\s+go\s+ahead)\b/gi;
const NEGATIVE_INTENT_RE =
  /\b(not\s+interested|wrong\s+number|no\s+thanks|don'?t\s+contact|stop\s+messaging|just\s+browsing\s+only)\b/gi;

export function intentLabelForScore(score: number): QualifierIntentLabel {
  if (score >= 70) return "high";
  if (score >= 40) return "medium";
  if (score > 0) return "low";
  return "unknown";
}

export function intentTierForLabel(label: QualifierIntentLabel): QualifierIntentTier {
  if (label === "high") return "hot";
  if (label === "medium") return "warm";
  return "cold";
}

function parseAnswersState(raw: string | null | undefined): QualifierAnswersState {
  const fallback: QualifierAnswersState = {
    questions: [...DEFAULT_QUALIFIER_QUESTIONS],
    answers: {},
    extracted: {
      highIntentSignals: [],
      negativeSignals: [],
    },
  };
  if (!raw) return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return fallback;
    const obj = parsed as Record<string, unknown>;
    const questions = Array.isArray(obj.questions)
      ? obj.questions.filter((q): q is string => typeof q === "string" && q.trim().length > 0)
      : fallback.questions;
    const answers =
      obj.answers && typeof obj.answers === "object" && !Array.isArray(obj.answers)
        ? Object.fromEntries(
            Object.entries(obj.answers as Record<string, unknown>).filter(
              (entry): entry is [string, string] => typeof entry[1] === "string",
            ),
          )
        : {};
    const extRaw =
      obj.extracted && typeof obj.extracted === "object" && !Array.isArray(obj.extracted)
        ? (obj.extracted as Record<string, unknown>)
        : {};

    return {
      questions: questions.length > 0 ? questions : fallback.questions,
      answers,
      extracted: {
        ...(typeof extRaw.budget === "string" ? { budget: extRaw.budget } : {}),
        ...(typeof extRaw.timeline === "string" ? { timeline: extRaw.timeline } : {}),
        ...(typeof extRaw.wantsHuman === "boolean" ? { wantsHuman: extRaw.wantsHuman } : {}),
        highIntentSignals: Array.isArray(extRaw.highIntentSignals)
          ? extRaw.highIntentSignals.filter((s): s is string => typeof s === "string")
          : [],
        negativeSignals: Array.isArray(extRaw.negativeSignals)
          ? extRaw.negativeSignals.filter((s): s is string => typeof s === "string")
          : [],
      },
    };
  } catch {
    return fallback;
  }
}

function presentSession(
  row: typeof crmAiQualifierSessions.$inferSelect,
): PresentedQualifierSession {
  return {
    id: row.id,
    orgId: row.orgId,
    contactId: row.contactId,
    channel: row.channel,
    status: row.status,
    intentScore: row.intentScore,
    intentLabel: row.intentLabel,
    intentTier: intentTierForLabel(row.intentLabel),
    turnsUsed: row.turnsUsed,
    maxTurns: row.maxTurns,
    answers: parseAnswersState(row.answersJson),
    handoverReason: row.handoverReason ?? null,
    handedOverAt: row.handedOverAt ? row.handedOverAt.toISOString() : null,
    assignedToUserId: row.assignedToUserId ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function stripDashes(value: string): string {
  return value.replace(/[\u2013\u2014]/g, "-");
}

async function resolveQualifierAiGate(
  deps: Deps,
  orgId: string,
): Promise<"ready" | "off" | "no_key"> {
  if (!(await aiAllowed(deps, orgId))) return "off";
  const { providerFor } = await import("../ai/keys");
  if (await providerFor(deps, orgId)) return "ready";
  return featureOn(deps, "aiConnectAi2", orgId) && deps.ai ? "ready" : "no_key";
}

function extractAndScoreLeadTurn(
  state: QualifierAnswersState,
  leadMessage: string,
  totalLeadTurns: number,
): {
  nextState: QualifierAnswersState;
  intentScore: number;
  intentLabel: QualifierIntentLabel;
  wantsHuman: boolean;
  nextUnansweredQuestion: string | null;
} {
  const answers = { ...state.answers };
  const nextQuestion =
    state.questions.find((q) => !answers[q]) ?? null;
  if (nextQuestion) {
    answers[nextQuestion] = leadMessage;
  } else {
    answers[`follow_up_${totalLeadTurns}`] = leadMessage;
  }

  const highSignals = new Set(state.extracted.highIntentSignals);
  const negSignals = new Set(state.extracted.negativeSignals);

  const budgetMatch = leadMessage.match(BUDGET_RE);
  const budget = budgetMatch ? budgetMatch[0].trim() : state.extracted.budget;

  const urgentMatch = leadMessage.match(URGENT_TIMELINE_RE);
  const medMatch = leadMessage.match(MEDIUM_TIMELINE_RE);
  const timeline =
    urgentMatch?.[0]?.trim() ?? medMatch?.[0]?.trim() ?? state.extracted.timeline;

  const wantsHuman = Boolean(state.extracted.wantsHuman || HUMAN_HANDOVER_RE.test(leadMessage));

  for (const m of leadMessage.matchAll(HIGH_INTENT_RE)) {
    if (m[0]) highSignals.add(m[0].trim().toLowerCase());
  }
  for (const m of leadMessage.matchAll(NEGATIVE_INTENT_RE)) {
    if (m[0]) negSignals.add(m[0].trim().toLowerCase());
  }

  const nextState: QualifierAnswersState = {
    questions: state.questions,
    answers,
    extracted: {
      ...(budget ? { budget } : {}),
      ...(timeline ? { timeline } : {}),
      ...(wantsHuman ? { wantsHuman: true } : {}),
      highIntentSignals: [...highSignals],
      negativeSignals: [...negSignals],
    },
  };

  // Deterministic intent score calculation (0..100)
  const answeredCount = Object.values(answers).filter((v) => v.trim().length >= 4).length;
  let score = Math.min(30, answeredCount * 15);
  if (budget) score += 25;
  if (timeline) {
    score += URGENT_TIMELINE_RE.test(timeline) ? 25 : 15;
  }
  if (highSignals.size > 0) {
    score += Math.min(25, 15 + highSignals.size * 5);
  }
  if (wantsHuman) {
    score += 15;
  }
  if (negSignals.size > 0) {
    score -= 45;
  }

  const intentScore = Math.max(0, Math.min(100, Math.round(score)));
  const intentLabel = intentLabelForScore(intentScore);
  const nextUnansweredQuestion =
    nextState.questions.find((q) => !nextState.answers[q]) ?? null;

  return {
    nextState,
    intentScore,
    intentLabel,
    wantsHuman,
    nextUnansweredQuestion,
  };
}

export async function listQualifierSessions(
  deps: Deps,
  orgId: string,
  filter: { contactId?: string; status?: QualifierSessionStatus } = {},
): Promise<PresentedQualifierSession[]> {
  const conds = [eq(crmAiQualifierSessions.orgId, orgId)];
  if (filter.contactId?.trim()) {
    conds.push(eq(crmAiQualifierSessions.contactId, filter.contactId.trim()));
  }
  if (filter.status) {
    conds.push(eq(crmAiQualifierSessions.status, filter.status));
  }

  const rows = await deps.db
    .select()
    .from(crmAiQualifierSessions)
    .where(and(...conds))
    .orderBy(desc(crmAiQualifierSessions.updatedAt));

  return rows.map(presentSession);
}

export async function startQualifierSession(
  deps: Deps,
  input: {
    orgId: string;
    contactId: string;
    channel?: QualifierChannel;
    maxTurns?: number;
    questions?: string[];
    actorId?: string | null;
  },
): Promise<{
  session: PresentedQualifierSession;
  messages: Array<typeof crmAiQualifierMessages.$inferSelect>;
}> {
  const [contact] = await deps.db
    .select()
    .from(contacts)
    .where(
      and(
        eq(contacts.orgId, input.orgId),
        eq(contacts.id, input.contactId),
        isNull(contacts.deletedAt),
      ),
    )
    .limit(1);

  if (!contact) {
    throw notFound("Contact");
  }

  const settings = await getCrmAutomationSettings(deps, input.orgId);
  const customQuestions = (input.questions ?? [])
    .map((q) => q.trim().slice(0, 240))
    .filter((q) => q.length > 0)
    .slice(0, 10);
  const questions =
    customQuestions.length > 0
      ? customQuestions
      : settings.aiQualifier.questions.length > 0
        ? settings.aiQualifier.questions
        : [...DEFAULT_QUALIFIER_QUESTIONS];

  const maxTurns =
    typeof input.maxTurns === "number" && Number.isFinite(input.maxTurns)
      ? Math.max(1, Math.min(20, Math.round(input.maxTurns)))
      : 6;

  const now = deps.now();
  const sessionId = newId("aqs");
  const channel: QualifierChannel = input.channel ?? "whatsapp";
  const initialState: QualifierAnswersState = {
    questions,
    answers: {},
    extracted: {
      highIntentSignals: [],
      negativeSignals: [],
    },
  };

  await deps.db.insert(crmAiQualifierSessions).values({
    id: sessionId,
    orgId: input.orgId,
    contactId: contact.id,
    channel,
    status: "active",
    intentScore: 0,
    intentLabel: "unknown",
    turnsUsed: 0,
    maxTurns,
    answersJson: JSON.stringify(initialState),
    handoverReason: null,
    handedOverAt: null,
    assignedToUserId: contact.ownerUserId ?? null,
    createdAt: now,
    updatedAt: now,
  });

  const greetingName = resolveGreetingName(contact);
  const welcomeBase = settings.aiQualifier.welcomeMessage.trim()
    ? settings.aiQualifier.welcomeMessage
        .trim()
        .replace(/@clientName\b/gi, greetingName)
        .replace(/\{\{\s*clientName\s*\}\}/gi, greetingName)
    : `Hi ${greetingName}, thanks for reaching out!`;
  const greetingText = stripDashes(`${welcomeBase} ${questions[0]}`);

  await deps.db.insert(crmAiQualifierMessages).values({
    id: newId("aqm"),
    orgId: input.orgId,
    sessionId,
    role: "assistant",
    content: greetingText,
    createdAt: now,
  });

  await appendContactTimelineEvent(deps, {
    orgId: input.orgId,
    contactId: contact.id,
    kind: "ai_qualifier.started",
    title: "AI qualification session started",
    summary: `Started ${channel} qualification (budget: ${maxTurns} turns).`,
    metadata: {
      sessionId,
      channel,
      maxTurns,
      questionCount: questions.length,
    },
    actorId: input.actorId ?? null,
    occurredAt: now,
  });

  return getQualifierSession(deps, input.orgId, sessionId);
}

export async function getQualifierSession(
  deps: Deps,
  orgId: string,
  sessionId: string,
): Promise<{
  session: PresentedQualifierSession;
  messages: Array<typeof crmAiQualifierMessages.$inferSelect>;
}> {
  const [row] = await deps.db
    .select()
    .from(crmAiQualifierSessions)
    .where(
      and(
        eq(crmAiQualifierSessions.orgId, orgId),
        eq(crmAiQualifierSessions.id, sessionId),
      ),
    )
    .limit(1);

  if (!row) {
    throw notFound("Qualifier session");
  }

  const messages = await deps.db
    .select()
    .from(crmAiQualifierMessages)
    .where(
      and(
        eq(crmAiQualifierMessages.orgId, orgId),
        eq(crmAiQualifierMessages.sessionId, sessionId),
      ),
    )
    .orderBy(asc(crmAiQualifierMessages.createdAt), asc(crmAiQualifierMessages.id));

  return {
    session: presentSession(row),
    messages,
  };
}

/**
 * Hands over a qualification session to a human rep, assigning one if needed
 * and recording a rich canonical summary on the contact's timeline.
 */
export async function handoverQualifierSession(
  deps: Deps,
  input: {
    orgId: string;
    sessionId: string;
    reason?: string;
    assignToUserId?: string | null;
    actorId?: string | null;
  },
): Promise<{
  session: PresentedQualifierSession;
  messages: Array<typeof crmAiQualifierMessages.$inferSelect>;
  assignedToUserId: string | null;
}> {
  const [existing] = await deps.db
    .select()
    .from(crmAiQualifierSessions)
    .where(
      and(
        eq(crmAiQualifierSessions.orgId, input.orgId),
        eq(crmAiQualifierSessions.id, input.sessionId),
      ),
    )
    .limit(1);

  if (!existing) {
    throw notFound("Qualifier session");
  }

  const [contact] = await deps.db
    .select()
    .from(contacts)
    .where(
      and(
        eq(contacts.orgId, input.orgId),
        eq(contacts.id, existing.contactId),
      ),
    )
    .limit(1);

  const now = deps.now();
  let assignedToUserId =
    input.assignToUserId?.trim() ||
    existing.assignedToUserId ||
    contact?.ownerUserId ||
    null;

  if (!assignedToUserId && contact) {
    try {
      const assigned = await assignLead(deps, {
        orgId: input.orgId,
        contactId: contact.id,
        source: "ai_qualifier_handover",
        subteamId: contact.subteamId,
      });
      assignedToUserId = assigned.assignedUserId;
    } catch {
      // No active assignment rule configured; fall back to actor if present.
    }
  }
  if (!assignedToUserId && input.actorId?.trim()) {
    assignedToUserId = input.actorId.trim();
  }

  if (assignedToUserId && contact && contact.ownerUserId !== assignedToUserId) {
    await deps.db
      .update(contacts)
      .set({
        ownerUserId: assignedToUserId,
        assignedAt: contact.assignedAt ?? now,
        updatedAt: now,
      })
      .where(and(eq(contacts.orgId, input.orgId), eq(contacts.id, contact.id)));
  }

  const handoverReason =
    input.reason?.trim().slice(0, 400) || "Handed over to sales representative";

  await deps.db
    .update(crmAiQualifierSessions)
    .set({
      status: "handed_over",
      handoverReason,
      handedOverAt: existing.handedOverAt ?? now,
      assignedToUserId,
      updatedAt: now,
    })
    .where(
      and(
        eq(crmAiQualifierSessions.orgId, input.orgId),
        eq(crmAiQualifierSessions.id, existing.id),
      ),
    );

  const answersState = parseAnswersState(existing.answersJson);
  const answerSummaryLines = Object.entries(answersState.answers)
    .slice(0, 6)
    .map(([q, a]) => `${q}: ${a.slice(0, 140)}`);

  const summaryParts = [
    `Reason: ${handoverReason}.`,
    `Intent score: ${existing.intentScore}/100 (${existing.intentLabel} / ${intentTierForLabel(existing.intentLabel)}).`,
    `Turns used: ${existing.turnsUsed}/${existing.maxTurns}.`,
    answersState.extracted.budget ? `Budget: ${answersState.extracted.budget}.` : "",
    answersState.extracted.timeline ? `Timeline: ${answersState.extracted.timeline}.` : "",
    answerSummaryLines.length > 0 ? `Answers: ${answerSummaryLines.join(" | ")}` : "",
  ].filter(Boolean);

  await deps.db.insert(crmAiQualifierMessages).values({
    id: newId("aqm"),
    orgId: input.orgId,
    sessionId: existing.id,
    role: "system",
    content: `Handed over to representative: ${handoverReason}`,
    createdAt: new Date(now.getTime() + 1),
  });

  await appendContactTimelineEvent(deps, {
    orgId: input.orgId,
    contactId: existing.contactId,
    kind: "ai_qualifier.handed_over",
    title: `AI Qualifier handover (${existing.intentScore}/100 ${intentTierForLabel(existing.intentLabel)})`,
    summary: summaryParts.join(" ").slice(0, 2000),
    metadata: {
      sessionId: existing.id,
      channel: existing.channel,
      intentScore: existing.intentScore,
      intentLabel: existing.intentLabel,
      intentTier: intentTierForLabel(existing.intentLabel),
      turnsUsed: existing.turnsUsed,
      maxTurns: existing.maxTurns,
      handoverReason,
      assignedToUserId,
      extracted: answersState.extracted,
      answers: answersState.answers,
    },
    actorId: input.actorId ?? assignedToUserId ?? null,
    occurredAt: now,
  });

  const detail = await getQualifierSession(deps, input.orgId, existing.id);
  return {
    ...detail,
    assignedToUserId,
  };
}

/**
 * Ingests a lead's reply turn, extracts structured answers, computes deterministic intent score,
 * enforces `maxTurns` budget cap and high-intent auto-handover, and generates the next reply.
 */
export async function replyToQualifierSession(
  deps: Deps,
  input: {
    orgId: string;
    sessionId: string;
    message: string;
    actorId?: string | null;
  },
): Promise<{
  session: PresentedQualifierSession;
  messages: Array<typeof crmAiQualifierMessages.$inferSelect>;
  latestReply: string;
  autoHandedOver: boolean;
}> {
  const leadMessage = input.message.trim().slice(0, 4000);
  if (!leadMessage) {
    throw badRequest("Inbound reply message is required.");
  }

  const [existing] = await deps.db
    .select()
    .from(crmAiQualifierSessions)
    .where(
      and(
        eq(crmAiQualifierSessions.orgId, input.orgId),
        eq(crmAiQualifierSessions.id, input.sessionId),
      ),
    )
    .limit(1);

  if (!existing) {
    throw notFound("Qualifier session");
  }

  if (existing.status !== "active") {
    throw conflict(`Qualifier session is already ${existing.status}.`);
  }

  const now = deps.now();
  await deps.db.insert(crmAiQualifierMessages).values({
    id: newId("aqm"),
    orgId: input.orgId,
    sessionId: existing.id,
    role: "lead",
    content: leadMessage,
    createdAt: now,
  });

  const nextTurnsUsed = existing.turnsUsed + 1;
  const currentState = parseAnswersState(existing.answersJson);
  const scored = extractAndScoreLeadTurn(currentState, leadMessage, nextTurnsUsed);

  const shouldAutoHandover =
    scored.wantsHuman ||
    (scored.intentScore >= 75 &&
      (nextTurnsUsed >= 2 || scored.nextUnansweredQuestion === null));
  const hitTurnBudget = !shouldAutoHandover && nextTurnsUsed >= existing.maxTurns;

  let nextStatus: QualifierSessionStatus = "active";
  if (hitTurnBudget) {
    nextStatus = "budget_exhausted";
  }

  await deps.db
    .update(crmAiQualifierSessions)
    .set({
      turnsUsed: nextTurnsUsed,
      intentScore: scored.intentScore,
      intentLabel: scored.intentLabel,
      answersJson: JSON.stringify(scored.nextState),
      status: nextStatus,
      updatedAt: now,
    })
    .where(
      and(
        eq(crmAiQualifierSessions.orgId, input.orgId),
        eq(crmAiQualifierSessions.id, existing.id),
      ),
    );

  if (shouldAutoHandover) {
    const handoverReason = scored.wantsHuman
      ? "Lead requested a human representative"
      : `High intent score (${scored.intentScore}/100) reached`;

    const closingReply =
      "Thanks for sharing those details. I am connecting you with a specialist on our team right now to help with next steps.";

    await deps.db.insert(crmAiQualifierMessages).values({
      id: newId("aqm"),
      orgId: input.orgId,
      sessionId: existing.id,
      role: "assistant",
      content: closingReply,
      createdAt: new Date(now.getTime() + 1),
    });

    const handed = await handoverQualifierSession(deps, {
      orgId: input.orgId,
      sessionId: existing.id,
      reason: handoverReason,
      actorId: input.actorId,
    });

    return {
      session: handed.session,
      messages: handed.messages,
      latestReply: closingReply,
      autoHandedOver: true,
    };
  }

  if (hitTurnBudget) {
    const closingReply =
      "Thanks for the helpful details. I have shared your responses with our team and someone will follow up with you directly.";

    await deps.db.insert(crmAiQualifierMessages).values({
      id: newId("aqm"),
      orgId: input.orgId,
      sessionId: existing.id,
      role: "assistant",
      content: closingReply,
      createdAt: new Date(now.getTime() + 1),
    });

    await appendContactTimelineEvent(deps, {
      orgId: input.orgId,
      contactId: existing.contactId,
      kind: "ai_qualifier.budget_exhausted",
      title: `AI Qualifier turn cap reached (${nextTurnsUsed}/${existing.maxTurns})`,
      summary: `Qualification ended at score ${scored.intentScore}/100 (${scored.intentLabel}).`,
      metadata: {
        sessionId: existing.id,
        turnsUsed: nextTurnsUsed,
        maxTurns: existing.maxTurns,
        intentScore: scored.intentScore,
        intentLabel: scored.intentLabel,
        answers: scored.nextState.answers,
      },
      actorId: input.actorId ?? null,
      occurredAt: now,
    });

    const detail = await getQualifierSession(deps, input.orgId, existing.id);
    return {
      ...detail,
      latestReply: closingReply,
      autoHandedOver: false,
    };
  }

  // Generate next assistant question: use workspace BYO-AI only when enabled & configured.
  let assistantReply = scored.nextUnansweredQuestion
    ? `Got it, thanks! ${scored.nextUnansweredQuestion}`
    : "Thanks for sharing all of that. Would you like me to connect you with our specialist to book a quick call?";

  const gate = await resolveQualifierAiGate(deps, input.orgId);
  if (gate === "ready") {
    try {
      const { askWorkspaceAi } = await import("../ai");
      const aiRes = await askWorkspaceAi(deps, input.orgId, {
        system:
          "You are a concise, friendly sales qualification assistant. Acknowledge the lead's answer in one short sentence and ask the single next question provided. Plain language, under 240 characters, no em or en dashes.",
        user: `Lead said: ${leadMessage}\nNext question to ask: ${scored.nextUnansweredQuestion ?? "Offer to connect them with a specialist to schedule a call."}`,
        maxTokens: 120,
      });
      if (aiRes.text && aiRes.text.trim()) {
        assistantReply = stripDashes(aiRes.text.trim()).slice(0, 600);
      }
    } catch {
      // Clean deterministic fallback already prepared above.
    }
  }

  await deps.db.insert(crmAiQualifierMessages).values({
    id: newId("aqm"),
    orgId: input.orgId,
    sessionId: existing.id,
    role: "assistant",
    content: assistantReply,
    createdAt: new Date(now.getTime() + 1),
  });

  const detail = await getQualifierSession(deps, input.orgId, existing.id);
  return {
    ...detail,
    latestReply: assistantReply,
    autoHandedOver: false,
  };
}
