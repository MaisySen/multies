/**
 * Forms Engine v2 routes (feature flag: formsV2).
 *   Authenticated, mounted at /api/forms:
 *     GET  /trash
 *     POST /import
 *     POST /insights
 *     POST /retention/sweep
 *     GET  /:id/v2
 *     PUT  /:id/v2/draft
 *     POST /:id/v2/publish
 *     GET  /:id/v2/versions
 *     POST /:id/v2/versions/:version/restore
 *     POST /:id/v2/trash
 *     POST /:id/v2/restore
 *     PUT  /:id/v2/webhook
 *     GET  /:id/v2/webhook/events
 *     POST /:id/v2/webhook/events/:eventId/replay
 *     GET  /:id/v2/responses/:sid/pdf
 *     GET  /:id/v2/responses.xlsx
 *     GET  /:id/v2/email-embed
 *     GET  /:id/v2/qr
 *     PUT  /:id/v2/stripe
 *     PUT  /:id/v2/settings
 *     GET  /:id/v2/telemetry
 *   Public, mounted at /api/public:
 *     GET  /forms/:slug/v2
 *     POST /forms/:slug/v2/telemetry
 *     POST /forms/:slug/v2/otp/send
 *     POST /forms/:slug/v2/otp/verify
 *     POST /forms/:slug/v2/payment-intent
 *     POST /forms/:slug/v2/ai/clarify
 *     POST /forms/:slug/v2/ai/faq
 *     GET  /forms/pdf/:token
 *     POST /webhooks/stripe-connect
 */
import { Hono, type Context } from "hono";
import { and, eq, isNull, sql } from "drizzle-orm";
import { renderSVG } from "uqr";
import { z } from "zod";
import type { AppEnv } from "../context";
import { formFieldErrors, formReachTd7, formStatsTd7, formSubmissions, forms } from "../db/schema";
import { HttpError, forbidden, notFound } from "../lib/errors";
import { checkRateLimit } from "../lib/rate-limit";
import { parseBody, requireAdmin, requireAuth } from "../middleware";
import { qrPng } from "../services/booking/qr-png";
import { flagOnForOwner, flagOnNow } from "../services/console/flag-gate";
import { featureOn, featureVariesByWorkspace } from "../services/console/flags";
import { runAiClarifyProbe, runAiFaqAnswer, synthesizeFormInsights } from "../services/forms/ai-blocks";
import { canManageForm, loadPublicFormBySlug } from "../services/forms/common";
import { detectAndImportForm } from "../services/forms/importer";
import { issueEmailOtp, verifyEmailOtp } from "../services/forms/notifications";
import { exportFormSubmissionsXlsx, generateSubmissionPdf, verifySubmissionPdfToken } from "../services/forms/pdf";
import {
  configureFormStripeConnect,
  createFormPaymentIntent,
  reconcileStripeConnectWebhook,
} from "../services/forms/stripe-connect";
import {
  getFormDefinitionV2,
  listFormVersions,
  listTrashedFormsV2,
  publishFormV2,
  restoreFormV2,
  restoreFormVersion,
  saveFormDraftV2,
  sweepFormRetention,
  trashFormV2,
} from "../services/forms/versions";
import {
  listFormWebhookEvents,
  replayFormWebhookEvent,
  updateFormWebhookConfig,
} from "../services/forms/webhooks";
import { assertWritable, recordWrite, type SuiteActor } from "../services/suite/common";
import { createForm } from "../services/suite/forms";
import {
  buildEmailEmbedQuestion1Html,
  checkThemeContrast,
  definitionV2ToLegacyFields,
  estimateCompletionSeconds,
  isInputBlock,
  type FormDefinitionV2,
} from "@/shared/form-engine-v2";

const actor = (c: Context<AppEnv>) => c.var.auth as unknown as SuiteActor;

const HOSTNAME_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

function safeAttachmentName(name: string, fallback: string): string {
  const clean = name.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._-]+/, "").slice(0, 120);
  return clean || fallback;
}

const ImportBody = z.object({
  format: z.string().max(40).optional(),
  payload: z.unknown(),
  title: z.string().max(120).optional(),
  create: z.boolean().optional(),
  target: z.enum(["task", "contact", "review"]).optional(),
});

const InsightsBody = z.object({
  formIds: z.array(z.string().max(80)).max(50).default([]),
});

const DraftBody = z.object({
  definition: z.record(z.string(), z.unknown()),
  expectedDraftVersion: z.number().int().min(0).optional(),
});

const WebhookBody = z.object({
  url: z.string().max(1000).nullable(),
  headers: z.record(z.string().max(80), z.string().max(1000)).optional(),
  signingEnabled: z.boolean().optional(),
  rotateSecret: z.boolean().optional(),
});

const StripeBody = z.object({
  stripeAccountId: z.string().max(100).nullable(),
  testMode: z.boolean().optional(),
});

const SettingsBody = z.object({
  retentionDays: z.number().int().min(1).max(3650).nullable().optional(),
  customDomain: z.string().max(253).nullable().optional(),
  locale: z.string().min(2).max(20).optional(),
  translationsJson: z.string().max(200_000).nullable().optional(),
  webmcpEnabled: z.boolean().optional(),
});

const TelemetryBody = z.object({
  fieldId: z.string().min(1).max(64),
  hasError: z.boolean().optional(),
  dwellMs: z.number().int().min(0).max(600_000).optional(),
});

const OtpSendBody = z.object({
  email: z.string().email().max(320),
});

const OtpVerifyBody = z.object({
  email: z.string().email().max(320),
  code: z.string().min(4).max(12),
  token: z.string().min(10).max(600),
});

const PaymentIntentBody = z.object({
  answers: z.record(z.string(), z.unknown()).default({}),
  hidden: z.record(z.string(), z.string()).optional(),
});

const AiClarifyBody = z.object({
  blockId: z.string().min(1).max(64),
  answer: z.string().max(4000),
  priorProbes: z.number().int().min(0).max(5).optional(),
});

const AiFaqBody = z.object({
  blockId: z.string().min(1).max(64),
  question: z.string().max(1000),
});

const formsV2OnForSlug = (c: Context<AppEnv>) =>
  flagOnForOwner(c, "formsV2", async () =>
    (
      await c.var.deps.db
        .select({ orgId: forms.orgId })
        .from(forms)
        .where(eq(forms.slug, (c.req.param("slug") ?? "").toLowerCase()))
        .get()
    )?.orgId,
  );

function buildWebMcpManifest(slug: string, name: string, def: FormDefinitionV2) {
  const properties: Record<string, { type: string; title: string; enum?: string[] }> = {};
  const required: string[] = [];

  for (const b of def.blocks) {
    if (!isInputBlock(b.type) || b.type === "hidden") continue;
    let jsonType = "string";
    if (b.type === "number" || b.type === "currency" || b.type === "rating" || b.type === "nps" || b.type === "opinion_scale") {
      jsonType = "number";
    } else if (b.type === "checkbox") {
      jsonType = "boolean";
    } else if (b.type === "multiselect" || b.type === "ranking") {
      jsonType = "array";
    }
    properties[b.id] = {
      type: jsonType,
      title: b.label || b.id,
      ...(b.options?.length && jsonType === "string"
        ? { enum: b.options.map((o) => o.value ?? o.label) }
        : {}),
    };
    if (b.required) required.push(b.id);
  }

  return {
    name: `submit_form_${slug}`,
    description: def.description || def.title || name,
    inputSchema: {
      type: "object",
      properties,
      required,
    },
  };
}

export function formsV2Routes() {
  return new Hono<AppEnv>()
    .get("/trash", requireAuth, async (c) => {
      if (!flagOnNow(c, "formsV2")) throw notFound("Form");
      const items = await listTrashedFormsV2(c.var.deps, actor(c).orgId);
      return c.json({ items });
    })
    .post("/import", requireAuth, async (c) => {
      if (!flagOnNow(c, "formsV2")) throw notFound("Form");
      const body = await parseBody(c, ImportBody);
      let imported;
      try {
        imported = detectAndImportForm({
          format: body.format,
          payload: body.payload,
          title: body.title,
        });
      } catch (err) {
        throw new HttpError(400, "invalid_import", err instanceof Error ? err.message : "Could not parse imported form.");
      }

      if (!body.create) {
        return c.json(imported);
      }

      const legacyFields = definitionV2ToLegacyFields(imported.definition);
      const created = await createForm(c.var.deps, actor(c), {
        name: imported.definition.title || "Imported Form",
        description: imported.definition.description ?? "",
        target: body.target ?? "task",
        fields: legacyFields.length ? legacyFields : [{ id: "q1", label: "Response", type: "text", required: false }],
      });
      const saved = await saveFormDraftV2(c.var.deps, actor(c), created.id, imported.definition);
      return c.json({ ...imported, form: created, draftVersion: saved.draftVersion, issues: saved.issues }, 201);
    })
    .post("/insights", requireAuth, async (c) => {
      if (!flagOnNow(c, "formsV2")) throw notFound("Form");
      const body = await parseBody(c, InsightsBody);
      return c.json(await synthesizeFormInsights(c.var.deps, actor(c), body.formIds));
    })
    .post("/retention/sweep", requireAuth, requireAdmin, async (c) => {
      if (!flagOnNow(c, "formsV2")) throw notFound("Form");
      return c.json(await sweepFormRetention(c.var.deps, actor(c).orgId));
    })
    .get("/:id/v2", requireAuth, async (c) => {
      if (!flagOnNow(c, "formsV2")) throw notFound("Form");
      const whichParam = c.req.query("which");
      const which = whichParam === "published" ? "published" : "draft";
      const res = await getFormDefinitionV2(c.var.deps, actor(c).orgId, c.req.param("id"), which);
      return c.json({
        formId: res.form.id,
        slug: res.form.slug,
        name: res.form.name,
        definition: res.definition,
        draftVersion: res.draftVersion,
        publishedVersion: res.publishedVersion,
        contrast: checkThemeContrast(res.definition.theme),
        estimatedSeconds: estimateCompletionSeconds(res.definition),
        settings: {
          retentionDays: res.form.retentionDays,
          customDomain: res.form.customDomain,
          locale: res.form.locale,
          translationsJson: res.form.translationsJson,
          webmcpEnabled: res.form.webmcpEnabled,
          stripeAccountId: res.form.stripeAccountId,
          stripeTestMode: res.form.stripeTestMode,
          webhookUrl: res.form.webhookUrl,
          webhookSigningEnabled: res.form.webhookSigningEnabled,
        },
      });
    })
    .put("/:id/v2/draft", requireAuth, async (c) => {
      if (!flagOnNow(c, "formsV2")) throw notFound("Form");
      const body = await parseBody(c, DraftBody);
      const saved = await saveFormDraftV2(
        c.var.deps,
        actor(c),
        c.req.param("id"),
        body.definition as unknown as FormDefinitionV2,
        body.expectedDraftVersion,
      );
      return c.json(saved);
    })
    .post("/:id/v2/publish", requireAuth, async (c) => {
      if (!flagOnNow(c, "formsV2")) throw notFound("Form");
      return c.json(await publishFormV2(c.var.deps, actor(c), c.req.param("id")));
    })
    .get("/:id/v2/versions", requireAuth, async (c) => {
      if (!flagOnNow(c, "formsV2")) throw notFound("Form");
      const versions = await listFormVersions(c.var.deps, actor(c).orgId, c.req.param("id"));
      return c.json({ versions });
    })
    .post("/:id/v2/versions/:version/restore", requireAuth, async (c) => {
      if (!flagOnNow(c, "formsV2")) throw notFound("Form");
      const version = Number(c.req.param("version"));
      if (!Number.isInteger(version) || version <= 0) {
        throw new HttpError(400, "bad_request", "Version must be a positive integer.");
      }
      return c.json(await restoreFormVersion(c.var.deps, actor(c), c.req.param("id"), version));
    })
    .post("/:id/v2/trash", requireAuth, async (c) => {
      if (!flagOnNow(c, "formsV2")) throw notFound("Form");
      return c.json(await trashFormV2(c.var.deps, actor(c), c.req.param("id")));
    })
    .post("/:id/v2/restore", requireAuth, async (c) => {
      if (!flagOnNow(c, "formsV2")) throw notFound("Form");
      return c.json(await restoreFormV2(c.var.deps, actor(c), c.req.param("id")));
    })
    .put("/:id/v2/webhook", requireAuth, async (c) => {
      if (!flagOnNow(c, "formsV2")) throw notFound("Form");
      const body = await parseBody(c, WebhookBody);
      return c.json(await updateFormWebhookConfig(c.var.deps, actor(c), c.req.param("id"), body));
    })
    .get("/:id/v2/webhook/events", requireAuth, async (c) => {
      if (!flagOnNow(c, "formsV2")) throw notFound("Form");
      const rawLimit = Number(c.req.query("limit") ?? 50);
      const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.trunc(rawLimit))) : 50;
      const events = await listFormWebhookEvents(c.var.deps, actor(c).orgId, c.req.param("id"), limit);
      return c.json({ events });
    })
    .post("/:id/v2/webhook/events/:eventId/replay", requireAuth, async (c) => {
      if (!flagOnNow(c, "formsV2")) throw notFound("Form");
      return c.json(await replayFormWebhookEvent(c.var.deps, actor(c), c.req.param("id"), c.req.param("eventId")));
    })
    .get("/:id/v2/responses/:sid/pdf", requireAuth, async (c) => {
      if (!flagOnNow(c, "formsV2")) throw notFound("Form");
      const pdf = await generateSubmissionPdf(c.var.deps, actor(c).orgId, c.req.param("id"), c.req.param("sid"));
      const filename = safeAttachmentName(pdf.filename, "submission.pdf");
      return new Response(pdf.bytes.slice(), {
        headers: {
          "content-type": "application/pdf",
          "content-disposition": `attachment; filename="${filename}"`,
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'",
        },
      });
    })
    .get("/:id/v2/responses.xlsx", requireAuth, async (c) => {
      if (!flagOnNow(c, "formsV2")) throw notFound("Form");
      const xlsx = await exportFormSubmissionsXlsx(c.var.deps, actor(c).orgId, c.req.param("id"));
      const filename = safeAttachmentName(xlsx.filename, "responses.xlsx");
      return new Response(xlsx.bytes.slice(), {
        headers: {
          "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "content-disposition": `attachment; filename="${filename}"`,
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
        },
      });
    })
    .get("/:id/v2/email-embed", requireAuth, async (c) => {
      if (!flagOnNow(c, "formsV2")) throw notFound("Form");
      const res = await getFormDefinitionV2(c.var.deps, actor(c).orgId, c.req.param("id"), "published");
      const publicUrl = `${c.var.deps.config.appUrl.replace(/\/+$/, "")}/f/${res.form.slug}`;
      return c.json({
        html: buildEmailEmbedQuestion1Html(res.definition, publicUrl),
        url: publicUrl,
      });
    })
    .get("/:id/v2/qr", requireAuth, async (c) => {
      if (!flagOnNow(c, "formsV2")) throw notFound("Form");
      const res = await getFormDefinitionV2(c.var.deps, actor(c).orgId, c.req.param("id"));
      const publicUrl = `${c.var.deps.config.appUrl.replace(/\/+$/, "")}/f/${res.form.slug}`;
      const format = (c.req.query("format") ?? "png").toLowerCase();
      if (format === "svg") {
        const svg = renderSVG(publicUrl, { ecc: "M", border: 2 });
        return new Response(svg, {
          headers: {
            "content-type": "image/svg+xml; charset=utf-8",
            "cache-control": "private, max-age=300",
            "x-content-type-options": "nosniff",
            "content-security-policy": "default-src 'none'",
          },
        });
      }
      const png = await qrPng(publicUrl);
      return new Response(png.slice(), {
        headers: {
          "content-type": "image/png",
          "cache-control": "private, max-age=300",
          "x-content-type-options": "nosniff",
        },
      });
    })
    .put("/:id/v2/stripe", requireAuth, async (c) => {
      if (!flagOnNow(c, "formsV2")) throw notFound("Form");
      const body = await parseBody(c, StripeBody);
      return c.json(await configureFormStripeConnect(c.var.deps, actor(c), c.req.param("id"), body));
    })
    .put("/:id/v2/settings", requireAuth, async (c) => {
      if (!flagOnNow(c, "formsV2")) throw notFound("Form");
      const a = actor(c);
      assertWritable(a);
      const body = await parseBody(c, SettingsBody);
      const form = await c.var.deps.db
        .select()
        .from(forms)
        .where(and(eq(forms.id, c.req.param("id")), eq(forms.orgId, a.orgId), isNull(forms.deletedAt)))
        .get();
      if (!form) throw notFound("Form");
      if (!canManageForm(a, form.createdById)) {
        throw forbidden("Only workspace admins and the form creator can update v2 settings.");
      }

      const patch: Partial<typeof forms.$inferInsert> = {
        updatedAt: c.var.deps.now(),
        version: form.version + 1,
      };

      if (body.retentionDays !== undefined) {
        patch.retentionDays = body.retentionDays;
      }
      if (body.customDomain !== undefined) {
        if (body.customDomain === null || body.customDomain.trim() === "") {
          patch.customDomain = null;
        } else {
          const host = body.customDomain.trim().toLowerCase();
          if (!HOSTNAME_RE.test(host)) {
            throw new HttpError(422, "validation_failed", "Enter a valid custom domain hostname.");
          }
          patch.customDomain = host;
        }
      }
      if (body.locale !== undefined) {
        patch.locale = body.locale.trim();
      }
      if (body.translationsJson !== undefined) {
        if (body.translationsJson === null || body.translationsJson.trim() === "") {
          patch.translationsJson = null;
        } else {
          try {
            const parsed: unknown = JSON.parse(body.translationsJson);
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
              throw new Error("not_object");
            }
          } catch {
            throw new HttpError(422, "validation_failed", "translationsJson must be a valid JSON object.");
          }
          patch.translationsJson = body.translationsJson;
        }
      }
      if (body.webmcpEnabled !== undefined) {
        patch.webmcpEnabled = body.webmcpEnabled;
      }

      await c.var.deps.db.update(forms).set(patch).where(eq(forms.id, form.id));
      await recordWrite(c.var.deps, a, {
        entityType: "form",
        entityId: form.id,
        op: "update",
        version: form.version + 1,
        verb: "form.v2_settings_updated",
      });

      return c.json({
        retentionDays: patch.retentionDays !== undefined ? patch.retentionDays : form.retentionDays,
        customDomain: patch.customDomain !== undefined ? patch.customDomain : form.customDomain,
        locale: patch.locale ?? form.locale,
        translationsJson: patch.translationsJson !== undefined ? patch.translationsJson : form.translationsJson,
        webmcpEnabled: patch.webmcpEnabled !== undefined ? patch.webmcpEnabled : form.webmcpEnabled,
      });
    })
    .get("/:id/v2/telemetry", requireAuth, async (c) => {
      if (!flagOnNow(c, "formsV2")) throw notFound("Form");
      const orgId = actor(c).orgId;
      const formId = c.req.param("id");
      const form = await c.var.deps.db
        .select()
        .from(forms)
        .where(and(eq(forms.id, formId), eq(forms.orgId, orgId), isNull(forms.deletedAt)))
        .get();
      if (!form) throw notFound("Form");

      const fieldRows = await c.var.deps.db
        .select()
        .from(formFieldErrors)
        .where(eq(formFieldErrors.formId, form.id))
        .all();

      const stats = await c.var.deps.db
        .select()
        .from(formStatsTd7)
        .where(eq(formStatsTd7.formId, form.id))
        .get();

      const reachRows = await c.var.deps.db
        .select()
        .from(formReachTd7)
        .where(eq(formReachTd7.formId, form.id))
        .all();

      const durationRow = await c.var.deps.db
        .select({
          avgDurationMs: sql<number | null>`avg(${formSubmissions.durationMs})`,
          totalResponses: sql<number>`count(*)`,
        })
        .from(formSubmissions)
        .where(and(eq(formSubmissions.formId, form.id), isNull(formSubmissions.deletedAt)))
        .get();

      const views = stats?.views ?? 0;
      const starts = stats?.starts ?? 0;
      const completions = Number(durationRow?.totalResponses ?? form.submitCount ?? 0);

      return c.json({
        formId: form.id,
        submitCount: form.submitCount,
        avgDurationMs: durationRow?.avgDurationMs ? Math.round(Number(durationRow.avgDurationMs)) : null,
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
          completions,
          startRate: views > 0 ? Math.round((starts / views) * 1000) / 10 : 0,
          completionRate: starts > 0 ? Math.round((completions / starts) * 1000) / 10 : 0,
          reachByField: reachRows.map((r) => ({ fieldId: r.fieldId, reached: r.n })),
        },
      });
    });
}

export function formsV2PublicRoutes() {
  return new Hono<AppEnv>()
    // Handlers check the flag themselves: a "*" middleware here would run for every /api/public path.
    .get("/forms/:slug/v2", async (c) => {
      if (!(await formsV2OnForSlug(c))) throw notFound("Form");
      const form = await loadPublicFormBySlug(c.var.deps, c.req.param("slug"));
      const { definition, publishedVersion } = await getFormDefinitionV2(
        c.var.deps,
        form.orgId,
        form.id,
        "published",
      );
      const includeWebMcp = Boolean(form.webmcpEnabled || definition.settings.enableWebMcp);
      return c.json({
        id: form.id,
        slug: form.slug,
        name: form.name,
        locale: form.locale,
        hasV2: Boolean(form.definitionV2 || publishedVersion > 0),
        publishedVersion,
        estimatedSeconds: estimateCompletionSeconds(definition),
        definition,
        ...(includeWebMcp ? { webmcp: buildWebMcpManifest(form.slug, form.name, definition) } : {}),
      });
    })
    .post("/forms/:slug/v2/telemetry", async (c) => {
      if (!(await formsV2OnForSlug(c))) throw notFound("Form");
      const slug = c.req.param("slug").toLowerCase();
      const limited = await checkRateLimit(c, "app", `fv2tel:${c.var.ip}:${slug}`);
      if (limited) return limited;

      const body = await parseBody(c, TelemetryBody);
      const form = await loadPublicFormBySlug(c.var.deps, slug);
      const errInc = body.hasError ? 1 : 0;
      const dwellInc = body.dwellMs ?? 0;

      await c.var.deps.db
        .insert(formFieldErrors)
        .values({
          formId: form.id,
          fieldId: body.fieldId,
          errorCount: errInc,
          totalDwellMs: dwellInc,
          samples: 1,
        })
        .onConflictDoUpdate({
          target: [formFieldErrors.formId, formFieldErrors.fieldId],
          set: {
            errorCount: sql`${formFieldErrors.errorCount} + ${errInc}`,
            totalDwellMs: sql`${formFieldErrors.totalDwellMs} + ${dwellInc}`,
            samples: sql`${formFieldErrors.samples} + 1`,
          },
        });

      return c.body(null, 204);
    })
    .post("/forms/:slug/v2/otp/send", async (c) => {
      if (!(await formsV2OnForSlug(c))) throw notFound("Form");
      const slug = c.req.param("slug").toLowerCase();
      const limited = await checkRateLimit(c, "auth", `fv2otp:${c.var.ip}:${slug}`);
      if (limited) return limited;

      const body = await parseBody(c, OtpSendBody);
      const form = await loadPublicFormBySlug(c.var.deps, slug);
      const issued = await issueEmailOtp(c.var.deps, form.id, body.email);
      return c.json({ token: issued.token, expiresAt: issued.expiresAt });
    })
    .post("/forms/:slug/v2/otp/verify", async (c) => {
      if (!(await formsV2OnForSlug(c))) throw notFound("Form");
      const slug = c.req.param("slug").toLowerCase();
      const limited = await checkRateLimit(c, "auth", `fv2otpv:${c.var.ip}:${slug}`);
      if (limited) return limited;

      const body = await parseBody(c, OtpVerifyBody);
      const form = await loadPublicFormBySlug(c.var.deps, slug);
      const verified = await verifyEmailOtp(c.var.deps, form.id, body.email, body.code, body.token);
      return c.json({ verified });
    })
    .post("/forms/:slug/v2/payment-intent", async (c) => {
      if (!(await formsV2OnForSlug(c))) throw notFound("Form");
      const slug = c.req.param("slug").toLowerCase();
      const limited = await checkRateLimit(c, "app", `fv2pay:${c.var.ip}:${slug}`);
      if (limited) return limited;

      const body = await parseBody(c, PaymentIntentBody);
      const form = await loadPublicFormBySlug(c.var.deps, slug);
      const intent = await createFormPaymentIntent(c.var.deps, {
        formId: form.id,
        answers: body.answers,
        hidden: body.hidden,
      });
      return c.json(intent);
    })
    .post("/forms/:slug/v2/ai/clarify", async (c) => {
      if (!(await formsV2OnForSlug(c))) throw notFound("Form");
      const slug = c.req.param("slug").toLowerCase();
      const limited = await checkRateLimit(c, "app", `fv2aic:${c.var.ip}:${slug}`);
      if (limited) return limited;

      const body = await parseBody(c, AiClarifyBody);
      const form = await loadPublicFormBySlug(c.var.deps, slug);
      const { definition } = await getFormDefinitionV2(c.var.deps, form.orgId, form.id, "published");
      const block = definition.blocks.find((b) => b.id === body.blockId);
      if (!block) throw notFound("Block");

      return c.json(
        await runAiClarifyProbe(c.var.deps, {
          orgId: form.orgId,
          formId: form.id,
          block,
          answer: body.answer,
          priorProbes: body.priorProbes,
        }),
      );
    })
    .post("/forms/:slug/v2/ai/faq", async (c) => {
      if (!(await formsV2OnForSlug(c))) throw notFound("Form");
      const slug = c.req.param("slug").toLowerCase();
      const limited = await checkRateLimit(c, "app", `fv2aif:${c.var.ip}:${slug}`);
      if (limited) return limited;

      const body = await parseBody(c, AiFaqBody);
      const form = await loadPublicFormBySlug(c.var.deps, slug);
      const { definition } = await getFormDefinitionV2(c.var.deps, form.orgId, form.id, "published");
      const block = definition.blocks.find((b) => b.id === body.blockId);
      if (!block) throw notFound("Block");

      return c.json(
        await runAiFaqAnswer(c.var.deps, {
          orgId: form.orgId,
          formId: form.id,
          block,
          question: body.question,
        }),
      );
    })
    .get("/forms/pdf/:token", async (c) => {
      const claims = await verifySubmissionPdfToken(c.var.deps, c.req.param("token"));
      if (!claims) throw notFound("PDF");
      if (!(await flagOnForOwner(c, "formsV2", async () => claims.orgId))) throw notFound("PDF");

      const pdf = await generateSubmissionPdf(c.var.deps, claims.orgId, claims.formId, claims.submissionId);
      const filename = safeAttachmentName(pdf.filename, "submission.pdf");
      return new Response(pdf.bytes.slice(), {
        headers: {
          "content-type": "application/pdf",
          "content-disposition": `inline; filename="${filename}"`,
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'",
        },
      });
    })
    .post("/webhooks/stripe-connect", async (c) => {
      if (!featureOn(c.var.deps, "formsV2") && !featureVariesByWorkspace(c.var.deps, "formsV2")) {
        throw notFound("Webhook");
      }
      const rawBody = await c.req.text();
      const sig = c.req.header("stripe-signature");
      return c.json(await reconcileStripeConnectWebhook(c.var.deps, rawBody, sig));
    });
}
