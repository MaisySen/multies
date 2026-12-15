/**
 * Forms Engine v2 submission notifications (owner + respondent receipts via jobs.ts)
 * and stateless HMAC-signed email OTP verification.
 */
import { and, asc, eq, inArray, lte, or } from "drizzle-orm";
import type { Deps } from "../../context";
import { formPartialReminders, forms, members, users } from "../../db/schema";
import { hmacSha256Hex, randomBytes, randomToken, safeEqual, toB64, tryFromB64 } from "../../lib/crypto";
import { badRequest } from "../../lib/errors";
import { enqueue, registerJob } from "../jobs";
import { sendSystemEmail } from "../system-mail";
import { sortableId } from "../suite/common";
import {
  fillRecall,
  isInputBlock,
  type FormDefinitionV2,
  type LogicCondition,
} from "@/shared/form-engine-v2";

const enc = new TextEncoder();
const dec = new TextDecoder();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OTP_TTL_MS = 10 * 60_000;

function toB64Url(input: Uint8Array): string {
  return toB64(input).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function matchesActionCondition(
  cond: LogicCondition | undefined,
  answers: Record<string, unknown>,
  hidden: Record<string, string>,
  variables: Record<string, number>,
): boolean {
  if (!cond) return true;
  let actual: unknown;
  if (cond.source.startsWith("hidden:")) actual = hidden[cond.source.slice(7)];
  else if (cond.source.startsWith("var:")) actual = variables[cond.source.slice(4)];
  else actual = answers[cond.source];

  const expected = cond.value;
  switch (cond.op) {
    case "is_empty":
      return actual === undefined || actual === null || String(actual).trim() === "";
    case "is_not_empty":
      return actual !== undefined && actual !== null && String(actual).trim() !== "";
    case "equals":
      return String(actual ?? "").trim().toLowerCase() === String(expected ?? "").trim().toLowerCase();
    case "not_equals":
      return String(actual ?? "").trim().toLowerCase() !== String(expected ?? "").trim().toLowerCase();
    case "contains":
      return String(actual ?? "").toLowerCase().includes(String(expected ?? "").toLowerCase());
    case "not_contains":
      return !String(actual ?? "").toLowerCase().includes(String(expected ?? "").toLowerCase());
    case "in": {
      const list = Array.isArray(expected) ? expected.map((x) => String(x).toLowerCase()) : [String(expected ?? "").toLowerCase()];
      return list.includes(String(actual ?? "").toLowerCase());
    }
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const a = Number(actual);
      const b = Number(expected);
      if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
      if (cond.op === "gt") return a > b;
      if (cond.op === "gte") return a >= b;
      if (cond.op === "lt") return a < b;
      return a <= b;
    }
  }
}

function buildDefaultSummary(def: FormDefinitionV2, answers: Record<string, unknown>): string {
  const lines: string[] = [];
  for (const b of def.blocks) {
    if (!isInputBlock(b.type) || b.type === "hidden") continue;
    const val = answers[b.id];
    if (val === undefined || val === null || val === "") continue;
    const text = Array.isArray(val) ? val.join(", ") : typeof val === "object" ? JSON.stringify(val) : String(val);
    lines.push(`${b.label || b.id}: ${text}`);
  }
  return lines.join("\n") || "New response submitted.";
}

interface NotifyJobPayload {
  orgId: string;
  formId: string;
  submissionId: string;
  to: string;
  subject: string;
  text: string;
  htmlBody?: string;
  action?: { label: string; url: string };
}

export async function queueFormNotificationsV2(
  deps: Deps,
  input: {
    orgId: string;
    formId: string;
    submissionId: string;
    definition: FormDefinitionV2;
    answers: Record<string, unknown>;
    hidden?: Record<string, string>;
    variables?: Record<string, number>;
    pdfUrl?: string;
  },
): Promise<{ queued: number }> {
  const hidden = input.hidden ?? {};
  const variables = input.variables ?? {};
  const recallCtx = {
    answers: input.answers,
    hidden,
    variables,
    blocks: input.definition.blocks,
  };

  let queued = 0;
  let cachedAdmins: string[] | null = null;
  const loadAdmins = async (): Promise<string[]> => {
    if (cachedAdmins !== null) return cachedAdmins;
    try {
      const rows = await deps.db
        .select({ email: users.email })
        .from(members)
        .innerJoin(users, eq(users.id, members.userId))
        .where(and(eq(members.organizationId, input.orgId), inArray(members.role, ["owner", "admin"])))
        .all();
      cachedAdmins = [...new Set(rows.map((r) => r.email.trim().toLowerCase()).filter((e) => EMAIL_RE.test(e)))];
    } catch {
      cachedAdmins = [];
    }
    return cachedAdmins;
  };

  const actions = input.definition.actions ?? [];
  for (const node of actions) {
    if (!node.enabled) continue;
    if (node.type !== "notify_owner" && node.type !== "notify_respondent") continue;
    if (!matchesActionCondition(node.when, input.answers, hidden, variables)) continue;

    const cfg = node.config ?? {};
    const recipients: string[] = [];

    if (node.type === "notify_owner") {
      if (Array.isArray(cfg.to)) {
        for (const item of cfg.to) {
          const email = String(item ?? "").trim().toLowerCase();
          if (EMAIL_RE.test(email)) recipients.push(email);
        }
      } else if (typeof cfg.to === "string" && cfg.to.trim()) {
        for (const part of cfg.to.split(/[,;\s]+/)) {
          const email = part.trim().toLowerCase();
          if (EMAIL_RE.test(email)) recipients.push(email);
        }
      } else {
        recipients.push(...(await loadAdmins()));
      }
    } else {
      const emailFieldId =
        (typeof cfg.toFieldId === "string" && cfg.toFieldId) ||
        (typeof cfg.emailBlockId === "string" && cfg.emailBlockId) ||
        input.definition.blocks.find((b) => b.type === "email" && typeof input.answers[b.id] === "string")?.id;
      const rawVal = emailFieldId ? input.answers[emailFieldId] : cfg.to;
      const email = String(rawVal ?? "").trim().toLowerCase();
      if (EMAIL_RE.test(email)) recipients.push(email);
    }

    const uniqueRecipients = [...new Set(recipients)];
    if (!uniqueRecipients.length) continue;

    const defaultSubject =
      node.type === "notify_owner"
        ? `New submission: ${input.definition.title}`
        : `We received your response: ${input.definition.title}`;
    const rawSubject = typeof cfg.subject === "string" && cfg.subject.trim() ? cfg.subject : defaultSubject;
    const rawBody =
      (typeof cfg.body === "string" && cfg.body.trim()) ||
      (typeof cfg.message === "string" && cfg.message.trim()) ||
      buildDefaultSummary(input.definition, input.answers);

    const subject = fillRecall(rawSubject, recallCtx, { htmlSafe: false }).slice(0, 200);
    const text = fillRecall(rawBody, recallCtx, { htmlSafe: false });
    const htmlBody = fillRecall(rawBody, recallCtx, { htmlSafe: true });
    const includePdf = Boolean(cfg.includePdf) && Boolean(input.pdfUrl);
    const action = includePdf && input.pdfUrl
      ? { label: "Download PDF copy", url: input.pdfUrl }
      : node.type === "notify_owner"
        ? { label: "View submission", url: `${deps.config.appUrl}/app/forms/${input.formId}/edit?tab=results` }
        : undefined;

    for (const to of uniqueRecipients) {
      try {
        const jobPayload: NotifyJobPayload = {
          orgId: input.orgId,
          formId: input.formId,
          submissionId: input.submissionId,
          to,
          subject,
          text,
          htmlBody,
          ...(action ? { action } : {}),
        };
        await enqueue(deps, "form.notify_email", jobPayload, { orgId: input.orgId, maxAttempts: 4 });
        queued++;
      } catch {
        // Notification failures must never break form submission.
      }
    }
  }

  return { queued };
}

export function registerFormNotificationJob(): void {
  registerJob("form.notify_email", async (deps, rawPayload) => {
    const p = rawPayload as NotifyJobPayload;
    if (!p?.to || !p?.subject) return;
    await sendSystemEmail(deps, {
      to: p.to,
      orgId: p.orgId,
      subject: p.subject,
      text: p.text ?? "",
      action: p.action,
      template: "form-notification",
    }).catch(() => undefined);
  });

  registerJob("form.partial_reminder_sweep", async (deps, rawPayload) => {
    const p = (rawPayload && typeof rawPayload === "object" ? rawPayload : {}) as { limit?: number };
    await processDuePartialFormReminders(deps, typeof p.limit === "number" ? p.limit : 50);
  });
}

/* ---------- Abandoned-Form Partial Completion Reminders (Forms v3) ---------- */

export async function schedulePartialFormReminder(
  deps: Deps,
  input: {
    orgId: string;
    formId: string;
    partialId: string;
    email: string;
    resumeUrl: string;
    delayMinutes: number;
  },
): Promise<{ id: string; scheduledAt: string } | null> {
  const cleanEmail = String(input.email ?? "").trim().toLowerCase();
  if (!EMAIL_RE.test(cleanEmail)) return null;
  const delayMinutes = Math.max(1, Math.min(10_080, Math.round(input.delayMinutes)));
  const now = deps.now();
  const scheduledAt = new Date(now.getTime() + delayMinutes * 60_000);

  const existing = await deps.db
    .select({ id: formPartialReminders.id })
    .from(formPartialReminders)
    .where(
      and(
        eq(formPartialReminders.orgId, input.orgId),
        eq(formPartialReminders.formId, input.formId),
        eq(formPartialReminders.partialId, input.partialId),
        eq(formPartialReminders.status, "scheduled"),
      ),
    )
    .get();

  if (existing) {
    await deps.db
      .update(formPartialReminders)
      .set({
        email: cleanEmail,
        resumeUrl: input.resumeUrl.slice(0, 1000),
        scheduledAt,
      })
      .where(eq(formPartialReminders.id, existing.id));
    return { id: existing.id, scheduledAt: scheduledAt.toISOString() };
  }

  const id = sortableId("fpr", now.getTime());
  await deps.db.insert(formPartialReminders).values({
    id,
    orgId: input.orgId,
    formId: input.formId,
    partialId: input.partialId,
    email: cleanEmail,
    resumeUrl: input.resumeUrl.slice(0, 1000),
    status: "scheduled",
    scheduledAt,
    sentAt: null,
    createdAt: now,
  });

  return { id, scheduledAt: scheduledAt.toISOString() };
}

export async function cancelPartialFormReminders(
  deps: Deps,
  input: { formId: string; partialId?: string | null; email?: string | null },
): Promise<number> {
  const matchers = [];
  if (input.partialId && input.partialId.trim()) {
    matchers.push(eq(formPartialReminders.partialId, input.partialId.trim()));
  }
  const cleanEmail = input.email?.trim().toLowerCase();
  if (cleanEmail && EMAIL_RE.test(cleanEmail)) {
    matchers.push(eq(formPartialReminders.email, cleanEmail));
  }
  if (matchers.length === 0) return 0;

  const updated = await deps.db
    .update(formPartialReminders)
    .set({ status: "cancelled" })
    .where(
      and(
        eq(formPartialReminders.formId, input.formId),
        eq(formPartialReminders.status, "scheduled"),
        matchers.length === 1 ? matchers[0] : or(...matchers),
      ),
    )
    .returning({ id: formPartialReminders.id });

  return updated.length;
}

export async function processDuePartialFormReminders(
  deps: Deps,
  limit = 50,
): Promise<{ processed: number; sent: number; cancelled: number; failed: number }> {
  const now = deps.now();
  const cappedLimit = Math.max(1, Math.min(200, Math.trunc(limit)));
  const due = await deps.db
    .select()
    .from(formPartialReminders)
    .where(and(eq(formPartialReminders.status, "scheduled"), lte(formPartialReminders.scheduledAt, now)))
    .orderBy(asc(formPartialReminders.scheduledAt))
    .limit(cappedLimit)
    .all();

  let sent = 0;
  let cancelled = 0;
  let failed = 0;

  for (const row of due) {
    const form = await deps.db
      .select({ id: forms.id, name: forms.name, enabled: forms.enabled, deletedAt: forms.deletedAt })
      .from(forms)
      .where(and(eq(forms.id, row.formId), eq(forms.orgId, row.orgId)))
      .get();

    if (!form || !form.enabled || form.deletedAt !== null) {
      await deps.db
        .update(formPartialReminders)
        .set({ status: "cancelled" })
        .where(eq(formPartialReminders.id, row.id));
      cancelled++;
      continue;
    }

    try {
      await sendSystemEmail(deps, {
        to: row.email,
        orgId: row.orgId,
        subject: `Continue your response: ${form.name}`,
        text: `You started filling out "${form.name}" and saved your progress. Use the link below to pick up right where you left off.`,
        action: { label: "Continue form", url: row.resumeUrl },
        template: "form-partial-reminder",
      });

      await deps.db
        .update(formPartialReminders)
        .set({ status: "sent", sentAt: deps.now() })
        .where(eq(formPartialReminders.id, row.id));
      sent++;
    } catch {
      await deps.db
        .update(formPartialReminders)
        .set({ status: "failed" })
        .where(eq(formPartialReminders.id, row.id));
      failed++;
    }
  }

  return { processed: due.length, sent, cancelled, failed };
}

// Register immediately so importing this module wires the handler on jobs.ts.
registerFormNotificationJob();

export async function issueEmailOtp(
  deps: Deps,
  formId: string,
  email: string,
): Promise<{ token: string; code: string; expiresAt: string }> {
  const cleanEmail = String(email ?? "").trim().toLowerCase();
  if (!EMAIL_RE.test(cleanEmail)) {
    throw badRequest("Enter a valid email address.");
  }

  const bytes = randomBytes(4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const code = String(view.getUint32(0) % 1_000_000).padStart(6, "0");

  const expiresMs = deps.now().getTime() + OTP_TTL_MS;
  const payloadB64 = toB64Url(
    enc.encode(JSON.stringify({ f: formId, e: cleanEmail, x: expiresMs, n: randomToken(8) })),
  );
  const sig = await hmacSha256Hex(deps.config.appSecret, `form-otp-v2:${payloadB64}:${code}`);
  const token = `${payloadB64}.${sig}`;

  await sendSystemEmail(deps, {
    to: cleanEmail,
    subject: `Your verification code: ${code}`,
    text: `Use verification code ${code} to confirm your email address. This code expires in 10 minutes.`,
    template: "form-email-otp",
  }).catch(() => undefined);

  return { token, code, expiresAt: new Date(expiresMs).toISOString() };
}

export async function verifyEmailOtp(
  deps: Deps,
  formId: string,
  email: string,
  code: string,
  token: string,
): Promise<boolean> {
  const cleanEmail = String(email ?? "").trim().toLowerCase();
  const cleanCode = String(code ?? "").trim();
  if (!formId || !cleanEmail || !/^\d{6}$/.test(cleanCode) || !token || typeof token !== "string") {
    return false;
  }

  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  const [payloadB64, sig] = parts;

  const rawBytes = tryFromB64(payloadB64);
  if (!rawBytes) return false;

  let parsed: { f?: unknown; e?: unknown; x?: unknown };
  try {
    parsed = JSON.parse(dec.decode(rawBytes)) as { f?: unknown; e?: unknown; x?: unknown };
  } catch {
    return false;
  }

  if (parsed.f !== formId || parsed.e !== cleanEmail) return false;
  if (typeof parsed.x !== "number" || deps.now().getTime() > parsed.x) return false;

  const expected = await hmacSha256Hex(deps.config.appSecret, `form-otp-v2:${payloadB64}:${cleanCode}`);
  return safeEqual(sig, expected);
}
