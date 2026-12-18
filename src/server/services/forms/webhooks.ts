/**
 * Forms Engine v2 durable webhooks: HMAC-SHA256 signing ON by default, custom headers,
 * exact 5-step retry ladder (5m, 30m, 1h, 6h, 1d), one-time owner failure notification,
 * and manual replay.
 */
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Deps } from "../../context";
import { formSubmissions, formWebhookEvents, forms, members, users } from "../../db/schema";
import { decryptSecret, encryptSecret, hmacSha256Hex, randomToken } from "../../lib/crypto";
import { forbidden, HttpError, notFound } from "../../lib/errors";
import { assertPublicHost, checkUrlShape, UnsafeUrlError } from "../../lib/safe-fetch";
import { isPublicHost } from "../../lib/ssrf";
import { assertWritable, sortableId, type SuiteActor } from "../suite/common";
import { canManageForm } from "./common";
import { enqueue, registerJob, runDueJobs } from "../jobs";
import { sendSystemEmail } from "../system-mail";

/** Exact 5-step retry ladder: 5m, 30m, 1h, 6h, 1d. */
export const WEBHOOK_RETRY_DELAYS_MS = [300_000, 1_800_000, 3_600_000, 21_600_000, 86_400_000] as const;

const WEBHOOK_TIMEOUT_MS = 10_000;
const MAX_CUSTOM_HEADERS = 20;
const RESERVED_HEADERS = new Set([
  "host",
  "content-type",
  "content-length",
  "transfer-encoding",
  "connection",
  "user-agent",
  "x-multies-signature",
  "x-multies-timestamp",
  "x-multies-event-id",
]);

function assertPublicWebhookUrl(raw: string): string {
  let u: URL;
  try {
    u = checkUrlShape(raw);
  } catch (e) {
    throw new HttpError(
      422,
      "validation_failed",
      e instanceof UnsafeUrlError ? "Use a public https address for the webhook." : "That is not a web address.",
    );
  }
  if (u.protocol !== "https:") {
    throw new HttpError(422, "validation_failed", "The webhook address must start with https.");
  }
  if (!isPublicHost(u.hostname)) {
    throw new HttpError(422, "validation_failed", "Use a public https address for the webhook.");
  }
  if (u.toString().length > 600) {
    throw new HttpError(422, "validation_failed", "The webhook address is too long.");
  }
  return u.toString();
}

function parseHeaders(raw: string | null | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function sanitizeHeaders(input: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  let count = 0;
  for (const [rawKey, rawVal] of Object.entries(input)) {
    if (count >= MAX_CUSTOM_HEADERS) break;
    const key = rawKey.replace(/[\r\n:]/g, "").trim().slice(0, 64);
    if (!key || !/^[A-Za-z0-9_-]+$/.test(key)) continue;
    if (RESERVED_HEADERS.has(key.toLowerCase())) continue;
    const val = String(rawVal ?? "").replace(/[\r\n]/g, "").trim().slice(0, 512);
    out[key] = val;
    count++;
  }
  return out;
}

function mintWebhookSecret(): string {
  return `whsec_${randomToken(24).replace(/[^A-Za-z0-9]/g, "")}`;
}

async function readSnippet(res: Response, maxChars = 500): Promise<string | null> {
  try {
    const text = await res.text();
    const cleaned = text.trim();
    return cleaned ? cleaned.slice(0, maxChars) : null;
  } catch {
    return null;
  }
}

export async function updateFormWebhookConfig(
  deps: Deps,
  actor: SuiteActor,
  formId: string,
  input: { url: string | null; headers?: Record<string, string>; signingEnabled?: boolean; rotateSecret?: boolean },
): Promise<{ url: string | null; signingEnabled: boolean; headers: Record<string, string>; secret?: string }> {
  assertWritable(actor);
  const form = await deps.db
    .select()
    .from(forms)
    .where(and(eq(forms.id, formId), eq(forms.orgId, actor.orgId), isNull(forms.deletedAt)))
    .get();
  if (!form) throw notFound("Form");
  if (!canManageForm(actor, form.createdById)) {
    throw forbidden("Only workspace admins and the person who made this form can change webhook settings.");
  }

  const headers = input.headers !== undefined ? sanitizeHeaders(input.headers) : parseHeaders(form.webhookHeadersJson);
  const signingEnabled = input.signingEnabled !== undefined ? Boolean(input.signingEnabled) : form.webhookSigningEnabled !== false;
  const now = deps.now();

  let url: string | null;
  let webhookSecret: string | null = form.webhookSecret;
  let secret: string | undefined;
  let webhookFailures = form.webhookFailures ?? 0;
  let webhookFailureNotifiedAt = form.webhookFailureNotifiedAt ?? null;

  if (input.url === null || input.url === "") {
    url = null;
    webhookSecret = null;
    webhookFailures = 0;
    webhookFailureNotifiedAt = null;
  } else {
    url = assertPublicWebhookUrl(input.url);
    if (url !== form.webhookUrl) {
      webhookFailures = 0;
      webhookFailureNotifiedAt = null;
    }
    if (!form.webhookSecret || input.rotateSecret) {
      secret = mintWebhookSecret();
      webhookSecret = await encryptSecret(deps.config.appSecret, secret);
    }
  }

  await deps.db
    .update(forms)
    .set({
      webhookUrl: url,
      webhookSecret,
      webhookHeadersJson: JSON.stringify(headers),
      webhookSigningEnabled: signingEnabled,
      webhookFailures,
      webhookFailureNotifiedAt,
      updatedAt: now,
    })
    .where(eq(forms.id, form.id));

  return {
    url,
    signingEnabled,
    headers,
    ...(secret ? { secret } : {}),
  };
}

export async function enqueueFormWebhookV2(
  deps: Deps,
  input: {
    defer?: (work: Promise<unknown>) => void;
    orgId: string;
    formId: string;
    submissionId: string;
    payload: Record<string, unknown>;
    url?: string;
    headers?: Record<string, string>;
  },
): Promise<{ eventId: string } | null> {
  const form = await deps.db
    .select()
    .from(forms)
    .where(and(eq(forms.id, input.formId), eq(forms.orgId, input.orgId), isNull(forms.deletedAt)))
    .get();
  const targetUrl = input.url ? assertPublicWebhookUrl(input.url) : form?.webhookUrl ?? null;
  if (!form || !targetUrl) return null;

  const now = deps.now();
  const eventId = sortableId("fwe", now.getTime());
  const requestId = sortableId("req", now.getTime());
  // 1 initial attempt + 5 retry steps (5m, 30m, 1h, 6h, 1d) = 6 total attempts.
  const maxAttempts = WEBHOOK_RETRY_DELAYS_MS.length + 1;

  await deps.db.insert(formWebhookEvents).values({
    id: eventId,
    orgId: input.orgId,
    formId: input.formId,
    submissionId: input.submissionId,
    url: targetUrl,
    status: "pending",
    attempt: 0,
    maxAttempts,
    requestId,
    nextRetryAt: now,
    createdAt: now,
    updatedAt: now,
  });

  const overrideHeaders = input.headers ? sanitizeHeaders(input.headers) : undefined;
  const jobId = await enqueue(
    deps,
    "form.webhook_deliver",
    {
      eventId,
      payload: input.payload,
      ...(input.url ? { overrideUrl: targetUrl } : {}),
      ...(overrideHeaders ? { overrideHeaders } : {}),
    },
    { orgId: input.orgId, maxAttempts: 1 },
  );

  // Race safely with scheduled maintenance via the same durable job lease.
  // Only this new event is eligible. Older retries keep their own due dates.
  if (input.defer) {
    input.defer(runDueJobs(deps, 1, { jobId, orgId: input.orgId, types: ["form.webhook_deliver"] })
      .catch(err => deps.reportError?.(err, { where: "form_webhook_dispatch" })));
  }
  return { eventId };
}

async function notifyWebhookFailureOnce(
  deps: Deps,
  form: typeof forms.$inferSelect,
  url: string,
  lastStatus: number | null,
  lastSnippet: string | null,
): Promise<void> {
  const now = deps.now();
  const claimed = await deps.db
    .update(forms)
    .set({ webhookFailureNotifiedAt: now, updatedAt: now })
    .where(and(eq(forms.id, form.id), isNull(forms.webhookFailureNotifiedAt)))
    .returning({ id: forms.id });
  if (!claimed.length) return;

  const admins = await deps.db
    .select({ email: users.email })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(and(eq(members.organizationId, form.orgId), inArray(members.role, ["owner", "admin"])))
    .all();

  const recipients = [...new Set(admins.map((a) => a.email.trim().toLowerCase()).filter(Boolean))];
  const reason = lastStatus !== null ? `HTTP ${lastStatus}` : (lastSnippet || "connection error");
  for (const email of recipients) {
    await sendSystemEmail(deps, {
      to: email,
      orgId: form.orgId,
      template: "form-webhook-failed",
      subject: `Form webhook failed: ${form.name}`,
      text: `Deliveries to ${url} for form "${form.name}" failed after all retries (last response: ${reason}). Check your endpoint and replay failed events from your form settings.`,
      action: { label: "Inspect webhook deliveries", url: `${deps.config.appUrl}/app/forms/${form.id}/edit?tab=results` },
    }).catch(() => undefined);
  }
}

export async function deliverFormWebhookEvent(
  deps: Deps,
  eventId: string,
  payload: Record<string, unknown>,
  opts: { overrideUrl?: string; overrideHeaders?: Record<string, string> } = {},
): Promise<{ delivered: boolean; status: string; attempt: number; httpStatus: number | null; nextRetryAt: Date | null }> {
  const event = await deps.db
    .select()
    .from(formWebhookEvents)
    .where(eq(formWebhookEvents.id, eventId))
    .get();
  if (!event) throw notFound("Webhook event");

  const form = await deps.db
    .select()
    .from(forms)
    .where(and(eq(forms.id, event.formId), eq(forms.orgId, event.orgId)))
    .get();
  const targetUrl = opts.overrideUrl ?? form?.webhookUrl ?? null;
  if (!form || !targetUrl) {
    const now = deps.now();
    await deps.db
      .update(formWebhookEvents)
      .set({ status: "failed", responseSnippet: "Webhook URL removed.", nextRetryAt: null, updatedAt: now })
      .where(eq(formWebhookEvents.id, event.id));
    return { delivered: false, status: "failed", attempt: event.attempt, httpStatus: null, nextRetryAt: null };
  }

  const now = deps.now();
  const nextAttempt = event.attempt + 1;
  const startedMs = Date.now();
  const body = JSON.stringify(payload);
  const ts = Math.floor(now.getTime() / 1000);

  let delivered = false;
  let httpStatus: number | null = null;
  let responseSnippet: string | null;

  try {
    const safeUrl = assertPublicWebhookUrl(targetUrl);
    const parsedUrl = new URL(safeUrl);
    if (deps.config.mode !== "development") {
      await assertPublicHost(deps.fetch, parsedUrl.hostname.toLowerCase());
    }

    const customHeaders = sanitizeHeaders({
      ...parseHeaders(form.webhookHeadersJson),
      ...(opts.overrideHeaders ?? {}),
    });
    const headers: Record<string, string> = {
      ...customHeaders,
      "Content-Type": "application/json",
      "User-Agent": "Multies-Forms/2.0",
      "X-Multies-Timestamp": String(ts),
      "X-Multies-Event-Id": event.id,
    };

    const signingEnabled = form.webhookSigningEnabled !== false;
    if (signingEnabled && form.webhookSecret) {
      const secret = await decryptSecret(deps.config.appSecret, form.webhookSecret);
      headers["X-Multies-Signature"] = `sha256=${await hmacSha256Hex(secret, `${ts}.${body}`)}`;
    }

    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), WEBHOOK_TIMEOUT_MS);
    try {
      const res = await deps.fetch(safeUrl, {
        method: "POST",
        redirect: "manual",
        signal: ctl.signal,
        headers,
        body,
      });
      httpStatus = res.status;
      responseSnippet = await readSnippet(res, 500);
      delivered = res.status >= 200 && res.status < 300;
      if (!delivered && !responseSnippet) {
        responseSnippet = res.status >= 300 && res.status < 400
          ? "Endpoint answered with a redirect."
          : `Endpoint answered HTTP ${res.status}.`;
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    responseSnippet = (err instanceof Error && err.name === "AbortError"
      ? "Timed out after 10 seconds."
      : msg).slice(0, 500);
  }

  const durationMs = Math.max(0, Date.now() - startedMs);

  if (delivered) {
    await deps.db
      .update(formWebhookEvents)
      .set({
        status: "delivered",
        attempt: nextAttempt,
        httpStatus,
        durationMs,
        responseSnippet,
        nextRetryAt: null,
        updatedAt: now,
      })
      .where(eq(formWebhookEvents.id, event.id));

    if (!opts.overrideUrl && ((form.webhookFailures ?? 0) > 0 || form.webhookFailureNotifiedAt)) {
      await deps.db
        .update(forms)
        .set({ webhookFailures: 0, webhookFailureNotifiedAt: null, updatedAt: now })
        .where(eq(forms.id, form.id));
    }

    return { delivered: true, status: "delivered", attempt: nextAttempt, httpStatus, nextRetryAt: null };
  }

  const delayMs = nextAttempt < event.maxAttempts ? WEBHOOK_RETRY_DELAYS_MS[nextAttempt - 1] : undefined;
  if (delayMs !== undefined) {
    const nextRetryAt = new Date(now.getTime() + delayMs);
    await deps.db
      .update(formWebhookEvents)
      .set({
        status: "retrying",
        attempt: nextAttempt,
        httpStatus,
        durationMs,
        responseSnippet,
        nextRetryAt,
        updatedAt: now,
      })
      .where(eq(formWebhookEvents.id, event.id));

    await enqueue(
      deps,
      "form.webhook_deliver",
      {
        eventId: event.id,
        payload,
        ...(opts.overrideUrl ? { overrideUrl: opts.overrideUrl } : {}),
        ...(opts.overrideHeaders ? { overrideHeaders: opts.overrideHeaders } : {}),
      },
      { orgId: event.orgId, delayMs, maxAttempts: 1 },
    );

    return { delivered: false, status: "retrying", attempt: nextAttempt, httpStatus, nextRetryAt };
  }

  // Final failure after exhausting the retry ladder.
  await deps.db
    .update(formWebhookEvents)
    .set({
      status: "failed",
      attempt: nextAttempt,
      httpStatus,
      durationMs,
      responseSnippet,
      nextRetryAt: null,
      updatedAt: now,
    })
    .where(eq(formWebhookEvents.id, event.id));

  if (!opts.overrideUrl) {
    await deps.db
      .update(forms)
      .set({ webhookFailures: sql`${forms.webhookFailures} + 1`, updatedAt: now })
      .where(eq(forms.id, form.id));

    await notifyWebhookFailureOnce(deps, form, targetUrl, httpStatus, responseSnippet);
  }

  return { delivered: false, status: "failed", attempt: nextAttempt, httpStatus, nextRetryAt: null };
}

/** Dispatches a single non-retried test ping to the form's configured webhook URL and logs the event. */
export async function sendTestFormWebhook(
  deps: Deps,
  actor: SuiteActor,
  formId: string,
): Promise<{
  ok: boolean;
  eventId: string;
  status: "delivered" | "failed";
  httpStatus: number | null;
  durationMs: number;
  responseSnippet: string | null;
}> {
  assertWritable(actor);
  const form = await deps.db
    .select()
    .from(forms)
    .where(and(eq(forms.id, formId), eq(forms.orgId, actor.orgId), isNull(forms.deletedAt)))
    .get();
  if (!form) throw notFound("Form");
  if (!canManageForm(actor, form.createdById)) {
    throw forbidden("Only workspace admins and the person who made this form can test webhooks.");
  }
  if (!form.webhookUrl) {
    throw new HttpError(422, "validation_failed", "Configure a webhook URL before sending a test ping.");
  }

  const safeUrl = assertPublicWebhookUrl(form.webhookUrl);
  const now = deps.now();
  const eventId = sortableId("fwe", now.getTime());
  const requestId = sortableId("req", now.getTime());
  const payload: Record<string, unknown> = {
    event: "form.webhook_test",
    test: true,
    form: { id: form.id, name: form.name, slug: form.slug },
    timestamp: now.toISOString(),
  };

  await deps.db.insert(formWebhookEvents).values({
    id: eventId,
    orgId: actor.orgId,
    formId: form.id,
    submissionId: "test",
    url: safeUrl,
    status: "pending",
    attempt: 0,
    maxAttempts: 1,
    requestId,
    nextRetryAt: null,
    createdAt: now,
    updatedAt: now,
  });

  const startedMs = Date.now();
  const body = JSON.stringify(payload);
  const ts = Math.floor(now.getTime() / 1000);
  let delivered = false;
  let httpStatus: number | null = null;
  let responseSnippet: string | null;

  try {
    const parsedUrl = new URL(safeUrl);
    if (deps.config.mode !== "development") {
      await assertPublicHost(deps.fetch, parsedUrl.hostname.toLowerCase());
    }
    const customHeaders = sanitizeHeaders(parseHeaders(form.webhookHeadersJson));
    const headers: Record<string, string> = {
      ...customHeaders,
      "Content-Type": "application/json",
      "User-Agent": "Multies-Forms/2.0",
      "X-Multies-Timestamp": String(ts),
      "X-Multies-Event-Id": eventId,
    };
    const signingEnabled = form.webhookSigningEnabled !== false;
    if (signingEnabled && form.webhookSecret) {
      const secret = await decryptSecret(deps.config.appSecret, form.webhookSecret);
      headers["X-Multies-Signature"] = `sha256=${await hmacSha256Hex(secret, `${ts}.${body}`)}`;
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), WEBHOOK_TIMEOUT_MS);
    try {
      const res = await deps.fetch(safeUrl, {
        method: "POST",
        redirect: "manual",
        signal: ctl.signal,
        headers,
        body,
      });
      httpStatus = res.status;
      responseSnippet = await readSnippet(res, 500);
      delivered = res.status >= 200 && res.status < 300;
      if (!delivered && !responseSnippet) {
        responseSnippet = res.status >= 300 && res.status < 400
          ? "Endpoint answered with a redirect."
          : `Endpoint answered HTTP ${res.status}.`;
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    responseSnippet = (err instanceof Error && err.name === "AbortError"
      ? "Timed out after 10 seconds."
      : msg).slice(0, 500);
  }

  const durationMs = Math.max(0, Date.now() - startedMs);
  const status: "delivered" | "failed" = delivered ? "delivered" : "failed";

  await deps.db
    .update(formWebhookEvents)
    .set({
      status,
      attempt: 1,
      httpStatus,
      durationMs,
      responseSnippet,
      nextRetryAt: null,
      updatedAt: deps.now(),
    })
    .where(eq(formWebhookEvents.id, eventId));

  return { ok: delivered, eventId, status, httpStatus, durationMs, responseSnippet };
}

export async function listFormWebhookEvents(
  deps: Deps,
  orgId: string,
  formId: string,
  limit = 50,
): Promise<Array<typeof formWebhookEvents.$inferSelect>> {
  const form = await deps.db
    .select({ id: forms.id })
    .from(forms)
    .where(and(eq(forms.id, formId), eq(forms.orgId, orgId), isNull(forms.deletedAt)))
    .get();
  if (!form) throw notFound("Form");

  const cap = Math.max(1, Math.min(200, Math.round(limit)));
  return deps.db
    .select()
    .from(formWebhookEvents)
    .where(and(eq(formWebhookEvents.orgId, orgId), eq(formWebhookEvents.formId, formId)))
    .orderBy(desc(formWebhookEvents.createdAt))
    .limit(cap)
    .all();
}

export async function replayFormWebhookEvent(
  deps: Deps,
  actor: SuiteActor,
  formId: string,
  eventId: string,
): Promise<{ ok: true; eventId: string }> {
  assertWritable(actor);
  const form = await deps.db
    .select()
    .from(forms)
    .where(and(eq(forms.id, formId), eq(forms.orgId, actor.orgId), isNull(forms.deletedAt)))
    .get();
  if (!form) throw notFound("Form");
  if (!canManageForm(actor, form.createdById)) {
    throw forbidden("Only workspace admins and the person who made this form can replay webhooks.");
  }
  if (!form.webhookUrl) {
    throw new HttpError(422, "validation_failed", "Configure a webhook URL before replaying events.");
  }

  const event = await deps.db
    .select()
    .from(formWebhookEvents)
    .where(and(eq(formWebhookEvents.id, eventId), eq(formWebhookEvents.formId, form.id), eq(formWebhookEvents.orgId, actor.orgId)))
    .get();
  if (!event) throw notFound("Webhook event");

  const sub = await deps.db
    .select()
    .from(formSubmissions)
    .where(and(eq(formSubmissions.id, event.submissionId), eq(formSubmissions.formId, form.id), eq(formSubmissions.orgId, actor.orgId)))
    .get();

  let answers: Record<string, unknown> = {};
  let hidden: Record<string, string> = {};
  let variables: Record<string, number> = {};
  if (sub) {
    try { answers = JSON.parse(sub.data || "{}") as Record<string, unknown>; } catch { answers = {}; }
    try {
      const m = sub.meta ? (JSON.parse(sub.meta) as { hidden?: Record<string, string> }) : {};
      hidden = m.hidden ?? {};
    } catch { hidden = {}; }
    try { variables = sub.variablesJson ? (JSON.parse(sub.variablesJson) as Record<string, number>) : {}; } catch { variables = {}; }
  }

  const now = deps.now();
  const payload: Record<string, unknown> = {
    event: "form.submitted",
    replay: true,
    form: { id: form.id, name: form.name },
    submission: {
      id: event.submissionId,
      createdAt: (sub?.createdAt ?? event.createdAt).toISOString(),
      answers,
      hidden,
      score: sub?.score ?? null,
      variables,
      outcomeId: sub?.outcomeId ?? null,
      paymentStatus: sub?.paymentStatus ?? null,
    },
  };

  await deps.db
    .update(formWebhookEvents)
    .set({
      url: form.webhookUrl,
      status: "pending",
      attempt: 0,
      maxAttempts: WEBHOOK_RETRY_DELAYS_MS.length + 1,
      httpStatus: null,
      responseSnippet: null,
      nextRetryAt: now,
      updatedAt: now,
    })
    .where(eq(formWebhookEvents.id, event.id));

  await enqueue(
    deps,
    "form.webhook_deliver",
    { eventId: event.id, payload },
    { orgId: actor.orgId, maxAttempts: 1 },
  );

  return { ok: true, eventId: event.id };
}

export function registerFormWebhookJob(): void {
  registerJob("form.webhook_deliver", async (deps, rawPayload) => {
    const p = rawPayload as {
      eventId?: string;
      payload?: Record<string, unknown>;
      overrideUrl?: string;
      overrideHeaders?: Record<string, string>;
    };
    if (!p?.eventId) return;
    await deliverFormWebhookEvent(deps, p.eventId, p.payload ?? {}, {
      overrideUrl: p.overrideUrl,
      overrideHeaders: p.overrideHeaders,
    });
  });
}

// Register immediately so any caller importing this module has the handler ready.
registerFormWebhookJob();
