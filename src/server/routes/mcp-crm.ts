/**
 * Forms Engine v2 and CRM Leads / Engage v2 MCP Super-Surface (28 tools).
 *
 * Guarantees:
 * - Tally publish asymmetry: forms_v2_update_blocks saves draft ONLY and never auto-publishes;
 *   forms_v2_update_settings and forms_v2_update_webhook apply live immediately (HMAC ON by default).
 * - Mandatory 2-step deterministic HMAC confirmation on all 4 destructive tools:
 *   forms_v2_delete_form, forms_v2_delete_submission, forms_v2_delete_webhook, crm_remove_lead.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { Deps } from "../context";
import { contacts, formSubmissions, forms } from "../db/schema";
import { hmacSha256Hex, safeEqual } from "../lib/crypto";
import { BUSY_MESSAGE, isD1BusyError } from "../lib/d1-busy";
import { forbidden, HttpError, notFound } from "../lib/errors";
import {
  createAssignmentRule,
  setMemberDutyStatus,
} from "../services/crm/assignment";
import { listContactConsents, recordConsent } from "../services/crm/consent";
import {
  listDedupeReviewQueue,
  resolveDedupeReview,
} from "../services/crm/dedupe";
import { ingestLead } from "../services/crm/intake";
import {
  generateLeadAiDraft,
  sendOmnichannelOutreach,
} from "../services/crm/outreach";
import {
  createSequence,
  enrollContactInSequence,
  pauseSequence,
  resumeSequence,
} from "../services/crm/sequences";
import { listContactTimelineEvents } from "../services/crm/timeline";
import { createTrackedLink } from "../services/crm/tracked-content";
import { canManageForm } from "../services/forms/common";
import { detectAndImportForm } from "../services/forms/importer";
import {
  getFormDefinitionV2,
  listFormVersions,
  publishFormV2,
  restoreFormVersion,
  saveFormDraftV2,
  trashFormV2,
} from "../services/forms/versions";
import {
  listFormWebhookEvents,
  updateFormWebhookConfig,
} from "../services/forms/webhooks";
import { deleteSubmissionUploads } from "../services/forms-td2/uploads";
import {
  assertWritable,
  recordWrite,
  type SuiteActor,
} from "../services/suite/common";
import { createForm } from "../services/suite/forms";
import {
  definitionV2ToLegacyFields,
  type FormBlockV2,
  type FormDefinitionV2,
} from "@/shared/form-engine-v2";
import type { Scoped } from "./mcp-server";
import { mergeFormBlocks } from "./v1-forms-crm";

export const FORMS_CRM_V2_MCP_TOOL_NAMES = [
  // Forms Engine v2 (12)
  "forms_v2_get_definition",
  "forms_v2_update_blocks",
  "forms_v2_publish",
  "forms_v2_list_versions",
  "forms_v2_restore_version",
  "forms_v2_update_settings",
  "forms_v2_update_webhook",
  "forms_v2_list_webhook_events",
  "forms_v2_import_competitor",
  "forms_v2_delete_form",
  "forms_v2_delete_submission",
  "forms_v2_delete_webhook",
  // CRM Leads, Sequences, Tracked Content, Consent, AI Co-Pilot & Analytics (16)
  "crm_ingest_lead",
  "crm_list_dedupe_review",
  "crm_resolve_dedupe_review",
  "crm_set_member_duty",
  "crm_create_assignment_rule",
  "crm_record_consent",
  "crm_list_consents",
  "crm_list_timeline",
  "crm_create_sequence",
  "crm_enroll_sequence",
  "crm_pause_sequence",
  "crm_resume_sequence",
  "crm_create_tracked_link",
  "crm_send_outreach",
  "crm_generate_ai_draft",
  "crm_remove_lead",
] as const;

export type FormsCrmV2McpToolName = (typeof FORMS_CRM_V2_MCP_TOOL_NAMES)[number];

export type McpToolWrapper = <A>(
  fn: (args: A) => Promise<unknown>,
) => (args: A) => Promise<unknown>;

const HOSTNAME_RE =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

const ConsentChannelSchema = z.enum(["whatsapp", "sms", "email", "call", "all"]);
const ConsentStatusSchema = z.enum(["GRANTED", "DENIED"]);
const ConsentMethodSchema = z.enum([
  "web_form",
  "sms",
  "phone_ivr",
  "in_person",
  "paper",
  "inbound_opt_out",
  "other",
]);

const WorkingHoursSchema = z.object({
  days: z.array(z.number().int().min(0).max(6)).max(7),
  startHour: z.number().int().min(0).max(23),
  endHour: z.number().int().min(1).max(24),
});

const SequenceStepSchema = z.object({
  id: z.string().trim().max(80).default(""),
  kind: z.enum([
    "whatsapp",
    "email",
    "sms",
    "call",
    "tracked_file",
    "tracked_page",
    "booking_invite",
    "task",
    "wait",
  ]),
  delayMs: z.number().min(0).max(365 * 86_400_000).default(0),
  title: z.string().trim().min(1).max(200),
  templateBody: z.string().max(10_000).optional(),
  subject: z.string().max(300).optional(),
  assetId: z.string().max(80).optional(),
});

const BlockPatchSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
  })
  .passthrough();

const okResult = (data: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
});

const failResult = (message: string) => ({
  content: [{ type: "text" as const, text: message }],
  isError: true,
});

function defaultToolWrapper<A>(fn: (args: A) => Promise<unknown>) {
  return async (args: A) => {
    try {
      return okResult(await fn(args));
    } catch (err) {
      if (err instanceof HttpError) return failResult(`${err.code}: ${err.message}`);
      if (isD1BusyError(err)) return failResult(`busy: ${BUSY_MESSAGE}`);
      throw err;
    }
  };
}

/**
 * Deterministic HMAC-SHA256 confirmation token for destructive MCP actions.
 * Bound to (orgId, toolName, targetId) so a token issued for one target cannot
 * be replayed against another target, tool, or workspace.
 */
export async function signConfirmToken(
  deps: Deps,
  orgId: string,
  toolName: string,
  targetId: string,
): Promise<string> {
  const secret = deps.config.appSecret || "multies-mcp-confirm-v1";
  const digest = await hmacSha256Hex(
    secret,
    `mcp-confirm:v1:${orgId}:${toolName}:${targetId}`,
  );
  return `cfm_${digest.slice(0, 32)}`;
}

async function requireDestructiveConfirm(
  deps: Deps,
  orgId: string,
  toolName: string,
  targetId: string,
  confirmToken: string | undefined,
  warning: string,
): Promise<{ requiresConfirmation: true; confirmToken: string; warning: string } | null> {
  const expected = await signConfirmToken(deps, orgId, toolName, targetId);
  if (!confirmToken) {
    return {
      requiresConfirmation: true,
      confirmToken: expected,
      warning,
    };
  }
  if (!safeEqual(confirmToken.trim(), expected)) {
    throw new HttpError(
      403,
      "invalid_confirm_token",
      "Confirmation token is invalid or does not match this target. Call without confirmToken first to receive a valid token.",
    );
  }
  return null;
}

export function registerFormsCrmV2McpTools(
  server: McpServer,
  deps: Deps,
  actor: SuiteActor | Scoped,
  writable?: () => void,
  tool?: McpToolWrapper,
) {
  const a = actor as unknown as SuiteActor;
  const checkWritable =
    writable ??
    (() => {
      if ((actor as { scope?: string }).scope === "read") {
        throw new HttpError(403, "read_only_key", "This API key can only read.");
      }
    });
  const wrap: McpToolWrapper = tool ?? defaultToolWrapper;

  const ro = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  };
  const rw = {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  };
  const rwIdempotent = {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  };
  const destructive = {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  };

  // =========================================================================
  // Forms Engine v2 (12 tools)
  // =========================================================================

  server.registerTool(
    "forms_v2_get_definition",
    {
      title: "Get Forms v2 definition",
      annotations: ro,
      description:
        "Loads a Forms Engine v2 definition (draft or published), along with draftVersion, publishedVersion, and live settings.",
      inputSchema: {
        formId: z.string().min(1),
        which: z.enum(["draft", "published"]).optional(),
      },
    },
    wrap(async (x: { formId: string; which?: "draft" | "published" }) => {
      const res = await getFormDefinitionV2(
        deps,
        a.orgId,
        x.formId,
        x.which ?? "draft",
      );
      return {
        formId: res.form.id,
        slug: res.form.slug,
        name: res.form.name,
        definition: res.definition,
        draftVersion: res.draftVersion,
        publishedVersion: res.publishedVersion,
        settings: {
          retentionDays: res.form.retentionDays,
          customDomain: res.form.customDomain,
          locale: res.form.locale,
          translationsJson: res.form.translationsJson,
          webmcpEnabled: res.form.webmcpEnabled,
          webhookUrl: res.form.webhookUrl,
          webhookSigningEnabled: res.form.webhookSigningEnabled,
        },
      };
    }) as never,
  );

  server.registerTool(
    "forms_v2_update_blocks",
    {
      title: "Update Forms v2 draft blocks",
      annotations: rw,
      description:
        "Merges block updates onto the form draft non-destructively (omitted blocks and fields are preserved). Saves a new draft version ONLY and never auto-publishes; call forms_v2_publish to make changes live.",
      inputSchema: {
        formId: z.string().min(1),
        expectedDraftVersion: z.number().int().min(0).optional(),
        blocks: z.array(BlockPatchSchema).max(300),
        removeBlockIds: z.array(z.string().trim().min(1).max(64)).max(200).optional(),
      },
    },
    wrap(
      async (x: {
        formId: string;
        expectedDraftVersion?: number;
        blocks: Array<Partial<FormBlockV2> & { id: string }>;
        removeBlockIds?: string[];
      }) => {
        checkWritable();
        const current = await getFormDefinitionV2(deps, a.orgId, x.formId, "draft");
        const merged = mergeFormBlocks(
          current.definition.blocks,
          x.blocks,
          x.removeBlockIds,
        );
        const nextDefinition: FormDefinitionV2 = {
          ...current.definition,
          blocks: merged,
        };
        const saved = await saveFormDraftV2(
          deps,
          a,
          x.formId,
          nextDefinition,
          x.expectedDraftVersion,
        );
        return {
          formId: x.formId,
          draftVersion: saved.draftVersion,
          publishedVersion: current.publishedVersion,
          published: false,
          blocks: saved.definition.blocks,
          issues: saved.issues,
        };
      },
    ) as never,
  );

  server.registerTool(
    "forms_v2_publish",
    {
      title: "Publish Forms v2 draft",
      annotations: rwIdempotent,
      description:
        "Publishes the current draft version of a Forms v2 form so respondents see the updated blocks and logic.",
      inputSchema: {
        formId: z.string().min(1),
      },
    },
    wrap(async (x: { formId: string }) => {
      checkWritable();
      return publishFormV2(deps, a, x.formId);
    }) as never,
  );

  server.registerTool(
    "forms_v2_list_versions",
    {
      title: "List Forms v2 versions",
      annotations: ro,
      description: "Lists saved draft, published, and archived version snapshots for a form.",
      inputSchema: {
        formId: z.string().min(1),
      },
    },
    wrap(async (x: { formId: string }) => {
      const versions = await listFormVersions(deps, a.orgId, x.formId);
      return { versions };
    }) as never,
  );

  server.registerTool(
    "forms_v2_restore_version",
    {
      title: "Restore a Forms v2 version to draft",
      annotations: rw,
      description:
        "Copies a historical snapshot into a new draft version. Does not auto-publish; call forms_v2_publish to push live.",
      inputSchema: {
        formId: z.string().min(1),
        version: z.number().int().min(1),
      },
    },
    wrap(async (x: { formId: string; version: number }) => {
      checkWritable();
      return restoreFormVersion(deps, a, x.formId, x.version);
    }) as never,
  );

  server.registerTool(
    "forms_v2_update_settings",
    {
      title: "Update Forms v2 live settings",
      annotations: rwIdempotent,
      description:
        "Updates live form settings (retentionDays, customDomain, locale, translationsJson, webmcpEnabled). Settings apply live immediately without requiring a republish.",
      inputSchema: {
        formId: z.string().min(1),
        retentionDays: z.number().int().min(1).max(3650).nullable().optional(),
        customDomain: z.string().max(253).nullable().optional(),
        locale: z.string().min(2).max(20).optional(),
        translationsJson: z.string().max(200_000).nullable().optional(),
        webmcpEnabled: z.boolean().optional(),
      },
    },
    wrap(
      async (x: {
        formId: string;
        retentionDays?: number | null;
        customDomain?: string | null;
        locale?: string;
        translationsJson?: string | null;
        webmcpEnabled?: boolean;
      }) => {
        checkWritable();
        assertWritable(a);
        const form = await deps.db
          .select()
          .from(forms)
          .where(and(eq(forms.id, x.formId), eq(forms.orgId, a.orgId), isNull(forms.deletedAt)))
          .get();
        if (!form) throw notFound("Form");
        if (!canManageForm(a, form.createdById)) {
          throw forbidden("Only workspace admins and the form creator can update v2 settings.");
        }

        const patch: Partial<typeof forms.$inferInsert> = {
          updatedAt: deps.now(),
          version: form.version + 1,
        };

        if (x.retentionDays !== undefined) {
          patch.retentionDays = x.retentionDays;
        }
        if (x.customDomain !== undefined) {
          if (x.customDomain === null || x.customDomain.trim() === "") {
            patch.customDomain = null;
          } else {
            const host = x.customDomain.trim().toLowerCase();
            if (!HOSTNAME_RE.test(host)) {
              throw new HttpError(422, "validation_failed", "Enter a valid custom domain hostname.");
            }
            patch.customDomain = host;
          }
        }
        if (x.locale !== undefined) {
          patch.locale = x.locale.trim();
        }
        if (x.translationsJson !== undefined) {
          if (x.translationsJson === null || x.translationsJson.trim() === "") {
            patch.translationsJson = null;
          } else {
            try {
              const parsed: unknown = JSON.parse(x.translationsJson);
              if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                throw new Error("not_object");
              }
            } catch {
              throw new HttpError(
                422,
                "validation_failed",
                "translationsJson must be a valid JSON object.",
              );
            }
            patch.translationsJson = x.translationsJson;
          }
        }
        if (x.webmcpEnabled !== undefined) {
          patch.webmcpEnabled = x.webmcpEnabled;
        }

        await deps.db.update(forms).set(patch).where(eq(forms.id, form.id));
        await recordWrite(deps, a, {
          entityType: "form",
          entityId: form.id,
          op: "update",
          version: form.version + 1,
          verb: "form.v2_settings_updated",
        });

        return {
          formId: form.id,
          appliedLive: true,
          draftVersion: form.draftVersion ?? 1,
          publishedVersion: form.publishedVersion ?? 0,
          retentionDays:
            patch.retentionDays !== undefined ? patch.retentionDays : form.retentionDays,
          customDomain:
            patch.customDomain !== undefined ? patch.customDomain : form.customDomain,
          locale: patch.locale ?? form.locale,
          translationsJson:
            patch.translationsJson !== undefined
              ? patch.translationsJson
              : form.translationsJson,
          webmcpEnabled:
            patch.webmcpEnabled !== undefined ? patch.webmcpEnabled : form.webmcpEnabled,
        };
      },
    ) as never,
  );

  server.registerTool(
    "forms_v2_update_webhook",
    {
      title: "Configure Forms v2 webhook",
      annotations: rwIdempotent,
      description:
        "Configures the form webhook endpoint and custom headers. Applies live immediately with HMAC-SHA256 signing ON by default.",
      inputSchema: {
        formId: z.string().min(1),
        url: z.string().max(1000).nullable(),
        headers: z.record(z.string().max(80), z.string().max(1000)).optional(),
        signingEnabled: z.boolean().optional(),
        rotateSecret: z.boolean().optional(),
      },
    },
    wrap(
      async (x: {
        formId: string;
        url: string | null;
        headers?: Record<string, string>;
        signingEnabled?: boolean;
        rotateSecret?: boolean;
      }) => {
        checkWritable();
        return updateFormWebhookConfig(deps, a, x.formId, {
          url: x.url,
          headers: x.headers,
          signingEnabled: x.signingEnabled ?? true,
          rotateSecret: x.rotateSecret,
        });
      },
    ) as never,
  );

  server.registerTool(
    "forms_v2_list_webhook_events",
    {
      title: "List Forms v2 webhook events",
      annotations: ro,
      description: "Lists recent webhook delivery attempts and statuses for a form.",
      inputSchema: {
        formId: z.string().min(1),
        limit: z.number().int().min(1).max(200).optional(),
      },
    },
    wrap(async (x: { formId: string; limit?: number }) => {
      const events = await listFormWebhookEvents(deps, a.orgId, x.formId, x.limit ?? 50);
      return { events };
    }) as never,
  );

  server.registerTool(
    "forms_v2_import_competitor",
    {
      title: "Import competitor form into Forms v2",
      annotations: rw,
      description:
        "Parses a Typeform JSON, Tally JSON, Markdown, CSV, or PDF/image OCR draft into a Forms v2 definition and optionally creates the draft form.",
      inputSchema: {
        format: z.string().max(40).optional(),
        payload: z.unknown(),
        title: z.string().max(120).optional(),
        create: z.boolean().optional(),
        target: z.enum(["task", "contact", "review"]).optional(),
      },
    },
    wrap(
      async (x: {
        format?: string;
        payload: unknown;
        title?: string;
        create?: boolean;
        target?: "task" | "contact" | "review";
      }) => {
        checkWritable();
        let imported;
        try {
          imported = detectAndImportForm({
            format: x.format,
            payload: x.payload,
            title: x.title,
          });
        } catch (err) {
          throw new HttpError(
            400,
            "invalid_import",
            err instanceof Error ? err.message : "Could not parse imported form.",
          );
        }
        if (!x.create) {
          return imported;
        }
        const legacyFields = definitionV2ToLegacyFields(imported.definition);
        const created = await createForm(deps, a, {
          name: imported.definition.title || "Imported Form",
          description: imported.definition.description ?? "",
          target: x.target ?? "task",
          fields: legacyFields.length
            ? legacyFields
            : [{ id: "q1", label: "Response", type: "text", required: false }],
        });
        const saved = await saveFormDraftV2(deps, a, created.id, imported.definition);
        return {
          ...imported,
          form: created,
          draftVersion: saved.draftVersion,
          issues: saved.issues,
        };
      },
    ) as never,
  );

  server.registerTool(
    "forms_v2_delete_form",
    {
      title: "Delete a Forms v2 form (2-step confirm)",
      annotations: destructive,
      description:
        "Destructive action: moves a form to trash and disables public submissions. First call without confirmToken returns a confirmToken; second call with confirmToken executes deletion.",
      inputSchema: {
        formId: z.string().min(1),
        confirmToken: z.string().optional(),
      },
    },
    wrap(async (x: { formId: string; confirmToken?: string }) => {
      checkWritable();
      assertWritable(a);
      const form = await deps.db
        .select()
        .from(forms)
        .where(and(eq(forms.id, x.formId), eq(forms.orgId, a.orgId), isNull(forms.deletedAt)))
        .get();
      if (!form) throw notFound("Form");
      if (!canManageForm(a, form.createdById)) {
        throw forbidden("Only workspace admins and the form creator can delete this form.");
      }

      const gate = await requireDestructiveConfirm(
        deps,
        a.orgId,
        "forms_v2_delete_form",
        form.id,
        x.confirmToken,
        `Deleting form "${form.name}" (${form.id}) will disable public submissions and move it to trash for 90 days. Re-call with confirmToken to proceed.`,
      );
      if (gate) return gate;

      const res = await trashFormV2(deps, a, form.id);
      return { deleted: true, formId: form.id, ...res };
    }) as never,
  );

  server.registerTool(
    "forms_v2_delete_submission",
    {
      title: "Delete a Forms v2 submission (2-step confirm)",
      annotations: destructive,
      description:
        "Destructive action: soft-deletes a form submission and removes attached uploads. First call without confirmToken returns a confirmToken; second call with confirmToken executes deletion.",
      inputSchema: {
        formId: z.string().min(1),
        submissionId: z.string().min(1),
        confirmToken: z.string().optional(),
      },
    },
    wrap(async (x: { formId: string; submissionId: string; confirmToken?: string }) => {
      checkWritable();
      assertWritable(a);
      const form = await deps.db
        .select()
        .from(forms)
        .where(and(eq(forms.id, x.formId), eq(forms.orgId, a.orgId), isNull(forms.deletedAt)))
        .get();
      if (!form) throw notFound("Form");
      if (!canManageForm(a, form.createdById)) {
        throw forbidden("Only workspace admins and the form creator can delete submissions.");
      }

      const submission = await deps.db
        .select()
        .from(formSubmissions)
        .where(
          and(
            eq(formSubmissions.id, x.submissionId),
            eq(formSubmissions.formId, form.id),
            eq(formSubmissions.orgId, a.orgId),
            isNull(formSubmissions.deletedAt),
          ),
        )
        .get();
      if (!submission) throw notFound("Submission");

      const targetId = `${form.id}:${submission.id}`;
      const gate = await requireDestructiveConfirm(
        deps,
        a.orgId,
        "forms_v2_delete_submission",
        targetId,
        x.confirmToken,
        `Deleting submission ${submission.id} on form "${form.name}" will remove its answers and uploaded files. Re-call with confirmToken to proceed.`,
      );
      if (gate) return gate;

      const now = deps.now();
      await deps.db
        .update(formSubmissions)
        .set({ deletedAt: now })
        .where(
          and(
            eq(formSubmissions.id, submission.id),
            eq(formSubmissions.orgId, a.orgId),
          ),
        );
      await deleteSubmissionUploads(deps, a.orgId, [submission.id]);
      await recordWrite(deps, a, {
        entityType: "form",
        entityId: form.id,
        op: "update",
        verb: "form.submission_deleted",
        data: { submissionId: submission.id },
      });

      return { deleted: true, formId: form.id, submissionId: submission.id };
    }) as never,
  );

  server.registerTool(
    "forms_v2_delete_webhook",
    {
      title: "Delete a Forms v2 webhook (2-step confirm)",
      annotations: destructive,
      description:
        "Destructive action: clears the configured webhook URL and signing secret for a form. First call without confirmToken returns a confirmToken; second call with confirmToken executes deletion.",
      inputSchema: {
        formId: z.string().min(1),
        confirmToken: z.string().optional(),
      },
    },
    wrap(async (x: { formId: string; confirmToken?: string }) => {
      checkWritable();
      assertWritable(a);
      const form = await deps.db
        .select()
        .from(forms)
        .where(and(eq(forms.id, x.formId), eq(forms.orgId, a.orgId), isNull(forms.deletedAt)))
        .get();
      if (!form) throw notFound("Form");
      if (!canManageForm(a, form.createdById)) {
        throw forbidden("Only workspace admins and the form creator can delete webhook settings.");
      }

      const gate = await requireDestructiveConfirm(
        deps,
        a.orgId,
        "forms_v2_delete_webhook",
        form.id,
        x.confirmToken,
        `Deleting the webhook on form "${form.name}" (${form.id}) will stop all outbound deliveries and clear its signing secret. Re-call with confirmToken to proceed.`,
      );
      if (gate) return gate;

      const res = await updateFormWebhookConfig(deps, a, form.id, { url: null });
      return { deleted: true, formId: form.id, ...res };
    }) as never,
  );

  // =========================================================================
  // CRM Leads, Sequences, Tracked Content, Consent, AI Co-Pilot & Analytics (16 tools)
  // =========================================================================

  server.registerTool(
    "crm_ingest_lead",
    {
      title: "Ingest a CRM lead",
      annotations: rw,
      description:
        "Idempotently ingests a phone-first lead by (source, externalEventId), runs deterministic deduplication, records optional consent, and runs on-duty assignment.",
      inputSchema: {
        source: z.string().trim().min(1).max(64).default("manual"),
        externalEventId: z.string().trim().min(1).max(200),
        name: z.string().max(200).optional(),
        email: z.string().max(320).nullable().optional(),
        phone: z.string().max(40).nullable().optional(),
        defaultCountryCode: z.string().max(6).optional(),
        whatsappId: z.string().max(64).nullable().optional(),
        notes: z.string().max(20_000).optional(),
        sourceRef: z.string().max(200).nullable().optional(),
        subteamId: z.string().max(80).nullable().optional(),
        payload: z.record(z.string(), z.unknown()).optional(),
        consent: z
          .object({
            channel: ConsentChannelSchema,
            method: ConsentMethodSchema,
            sourceRef: z.string().max(200).optional(),
          })
          .optional(),
      },
    },
    wrap(async (x: Parameters<typeof ingestLead>[2]) => {
      checkWritable();
      return ingestLead(deps, a.orgId, x);
    }) as never,
  );

  server.registerTool(
    "crm_list_dedupe_review",
    {
      title: "List CRM dedupe review queue",
      annotations: ro,
      description: "Lists pending lead deduplication review items waiting for human merge or split.",
      inputSchema: {},
    },
    wrap(async () => {
      const items = await listDedupeReviewQueue(deps, a.orgId);
      return { items };
    }) as never,
  );

  server.registerTool(
    "crm_resolve_dedupe_review",
    {
      title: "Resolve a CRM dedupe review item",
      annotations: rw,
      description: "Resolves a pending dedupe review item as either merge or keep_separate.",
      inputSchema: {
        outcomeId: z.string().min(1),
        resolution: z.enum(["merge", "keep_separate"]),
      },
    },
    wrap(async (x: { outcomeId: string; resolution: "merge" | "keep_separate" }) => {
      checkWritable();
      return resolveDedupeReview(deps, {
        orgId: a.orgId,
        outcomeId: x.outcomeId,
        resolution: x.resolution,
        resolvedBy: a.userId,
      });
    }) as never,
  );

  server.registerTool(
    "crm_set_member_duty",
    {
      title: "Set CRM member on-duty status",
      annotations: rwIdempotent,
      description:
        "Sets whether a workspace member is on duty for lead assignment, along with optional subteam, timezone, and working hours.",
      inputSchema: {
        userId: z.string().min(1).max(80).optional(),
        onDuty: z.boolean(),
        subteamId: z.string().max(80).nullable().optional(),
        timezone: z.string().min(1).max(80).optional(),
        workingHours: WorkingHoursSchema.nullable().optional(),
      },
    },
    wrap(
      async (x: {
        userId?: string;
        onDuty: boolean;
        subteamId?: string | null;
        timezone?: string;
        workingHours?: { days: number[]; startHour: number; endHour: number } | null;
      }) => {
        checkWritable();
        return setMemberDutyStatus(deps, {
          orgId: a.orgId,
          userId: x.userId ?? a.userId,
          onDuty: x.onDuty,
          subteamId: x.subteamId,
          timezone: x.timezone,
          workingHours: x.workingHours,
        });
      },
    ) as never,
  );

  server.registerTool(
    "crm_create_assignment_rule",
    {
      title: "Create a CRM lead assignment rule",
      annotations: rw,
      description:
        "Creates a lead routing rule with round_robin, weighted, or specific strategy and optional SLA escalation.",
      inputSchema: {
        name: z.string().trim().min(1).max(120),
        priority: z.number().int().min(0).max(10_000).optional(),
        enabled: z.boolean().optional(),
        conditions: z.record(z.string(), z.unknown()).optional(),
        strategy: z.enum(["round_robin", "weighted", "specific"]).optional(),
        memberIds: z.array(z.string().min(1).max(80)).max(200).default([]),
        weights: z.record(z.string(), z.number().positive().max(100)).optional(),
        subteamId: z.string().max(80).nullable().optional(),
        escalationMinutes: z.number().int().min(1).max(43_200).nullable().optional(),
        escalationUserId: z.string().max(80).nullable().optional(),
      },
    },
    wrap(
      async (x: {
        name: string;
        priority?: number;
        enabled?: boolean;
        conditions?: Record<string, unknown>;
        strategy?: "round_robin" | "weighted" | "specific";
        memberIds: string[];
        weights?: Record<string, number>;
        subteamId?: string | null;
        escalationMinutes?: number | null;
        escalationUserId?: string | null;
      }) => {
        checkWritable();
        return createAssignmentRule(deps, {
          orgId: a.orgId,
          ...x,
        });
      },
    ) as never,
  );

  server.registerTool(
    "crm_record_consent",
    {
      title: "Record append-only CRM consent",
      annotations: rw,
      description:
        "Appends a GRANTED or DENIED consent record for a contact channel. Re-granting after a denial requires supersedesConsentId.",
      inputSchema: {
        contactId: z.string().min(1),
        channel: ConsentChannelSchema,
        status: ConsentStatusSchema,
        method: ConsentMethodSchema,
        sourceRef: z.string().max(200).nullable().optional(),
        supersedesConsentId: z.string().max(80).nullable().optional(),
      },
    },
    wrap(
      async (x: {
        contactId: string;
        channel: "whatsapp" | "sms" | "email" | "call" | "all";
        status: "GRANTED" | "DENIED";
        method:
          | "web_form"
          | "sms"
          | "phone_ivr"
          | "in_person"
          | "paper"
          | "inbound_opt_out"
          | "other";
        sourceRef?: string | null;
        supersedesConsentId?: string | null;
      }) => {
        checkWritable();
        return recordConsent(deps, {
          orgId: a.orgId,
          contactId: x.contactId,
          channel: x.channel,
          status: x.status,
          method: x.method,
          sourceRef: x.sourceRef ?? null,
          supersedesConsentId: x.supersedesConsentId ?? null,
          recordedBy: a.userId,
        });
      },
    ) as never,
  );

  server.registerTool(
    "crm_list_consents",
    {
      title: "List CRM contact consents",
      annotations: ro,
      description: "Lists the append-only consent ledger for a contact.",
      inputSchema: {
        contactId: z.string().min(1),
      },
    },
    wrap(async (x: { contactId: string }) => {
      const consents = await listContactConsents(deps, a.orgId, x.contactId);
      return { consents };
    }) as never,
  );

  server.registerTool(
    "crm_list_timeline",
    {
      title: "List CRM contact timeline events",
      annotations: ro,
      description: "Lists unified lead intake, consent, sequence, outreach, and tracked view events for a contact.",
      inputSchema: {
        contactId: z.string().min(1),
        limit: z.number().int().min(1).max(200).optional(),
      },
    },
    wrap(async (x: { contactId: string; limit?: number }) => {
      const events = await listContactTimelineEvents(
        deps,
        a.orgId,
        x.contactId,
        x.limit ?? 100,
      );
      return { events };
    }) as never,
  );

  server.registerTool(
    "crm_create_sequence",
    {
      title: "Create a CRM follow-up sequence",
      annotations: rw,
      description: "Creates a multi-step follow-up sequence with optional business hours and stop-on-reply.",
      inputSchema: {
        name: z.string().trim().min(1).max(160),
        description: z.string().max(1000).optional(),
        stopOnReply: z.boolean().optional(),
        timezone: z.string().trim().min(1).max(80).optional(),
        businessHours: WorkingHoursSchema.nullable().optional(),
        steps: z.array(SequenceStepSchema).max(50).default([]),
      },
    },
    wrap(
      async (x: {
        name: string;
        description?: string;
        stopOnReply?: boolean;
        timezone?: string;
        businessHours?: { days: number[]; startHour: number; endHour: number } | null;
        steps: Array<{
          id: string;
          kind:
            | "whatsapp"
            | "email"
            | "sms"
            | "call"
            | "tracked_file"
            | "tracked_page"
            | "booking_invite"
            | "task"
            | "wait";
          delayMs: number;
          title: string;
          templateBody?: string;
          subject?: string;
          assetId?: string;
        }>;
      }) => {
        checkWritable();
        return createSequence(deps, {
          orgId: a.orgId,
          createdBy: a.userId,
          ...x,
        });
      },
    ) as never,
  );

  server.registerTool(
    "crm_enroll_sequence",
    {
      title: "Enroll a contact in a CRM sequence",
      annotations: rw,
      description: "Enrolls a contact into an active follow-up sequence.",
      inputSchema: {
        sequenceId: z.string().min(1),
        contactId: z.string().min(1),
      },
    },
    wrap(async (x: { sequenceId: string; contactId: string }) => {
      checkWritable();
      return enrollContactInSequence(deps, {
        orgId: a.orgId,
        sequenceId: x.sequenceId,
        contactId: x.contactId,
        enrolledBy: a.userId,
      });
    }) as never,
  );

  server.registerTool(
    "crm_pause_sequence",
    {
      title: "Pause a CRM sequence",
      annotations: rwIdempotent,
      description: "Pauses a CRM follow-up sequence and halts scheduled deliveries.",
      inputSchema: {
        sequenceId: z.string().min(1),
      },
    },
    wrap(async (x: { sequenceId: string }) => {
      checkWritable();
      return pauseSequence(deps, a.orgId, x.sequenceId);
    }) as never,
  );

  server.registerTool(
    "crm_resume_sequence",
    {
      title: "Resume a CRM sequence",
      annotations: rwIdempotent,
      description: "Resumes a paused CRM follow-up sequence.",
      inputSchema: {
        sequenceId: z.string().min(1),
      },
    },
    wrap(async (x: { sequenceId: string }) => {
      checkWritable();
      return resumeSequence(deps, a.orgId, x.sequenceId);
    }) as never,
  );

  server.registerTool(
    "crm_create_tracked_link",
    {
      title: "Create a CRM tracked content link",
      annotations: rw,
      description:
        "Creates a per-contact tracked link for a PDF, page, or external asset to capture opens and dwell time.",
      inputSchema: {
        assetId: z.string().min(1),
        contactId: z.string().min(1),
      },
    },
    wrap(async (x: { assetId: string; contactId: string }) => {
      checkWritable();
      const link = await createTrackedLink(deps, {
        orgId: a.orgId,
        assetId: x.assetId,
        contactId: x.contactId,
        createdBy: a.userId,
      });
      const baseUrl = (deps.config.appUrl || "http://localhost").replace(/\/$/, "");
      return { ...link, url: `${baseUrl}${link.path}` };
    }) as never,
  );

  server.registerTool(
    "crm_send_outreach",
    {
      title: "Send omnichannel CRM outreach",
      annotations: rw,
      description:
        "Sends an idempotent outreach message (keyed by requestId) enforcing channel consent and WA-2 bridge human-initiation guards.",
      inputSchema: {
        requestId: z.string().trim().min(1).max(160),
        contactId: z.string().trim().min(1).max(80),
        channel: z.enum([
          "whatsapp",
          "whatsapp_bridge",
          "whatsapp_link",
          "email",
          "sms",
          "call",
        ]),
        body: z.string().max(20_000),
        subject: z.string().max(300).optional(),
        senderName: z.string().max(120).optional(),
        assetId: z.string().max(80).optional(),
        humanInitiated: z.boolean().optional(),
      },
    },
    wrap(
      async (x: {
        requestId: string;
        contactId: string;
        channel:
          | "whatsapp"
          | "whatsapp_bridge"
          | "whatsapp_link"
          | "email"
          | "sms"
          | "call";
        body: string;
        subject?: string;
        senderName?: string;
        assetId?: string;
        humanInitiated?: boolean;
      }) => {
        checkWritable();
        return sendOmnichannelOutreach(deps, {
          orgId: a.orgId,
          requestId: x.requestId,
          contactId: x.contactId,
          channel: x.channel,
          body: x.body,
          subject: x.subject,
          senderUserId: a.userId,
          senderName: x.senderName ?? a.name,
          assetId: x.assetId,
          humanInitiated: x.humanInitiated,
        });
      },
    ) as never,
  );

  server.registerTool(
    "crm_generate_ai_draft",
    {
      title: "Generate a CRM AI outreach draft",
      annotations: rw,
      description:
        "Generates a first-touch outreach draft for human approval. Never auto-sends without explicit approval.",
      inputSchema: {
        contactId: z.string().trim().min(1).max(80),
        channel: z.enum(["whatsapp", "email", "sms"]).optional(),
        context: z.string().max(2000).optional(),
        suggestedAssetId: z.string().max(80).nullable().optional(),
        suggestedSlots: z.array(z.string().trim().min(1).max(120)).max(6).optional(),
      },
    },
    wrap(
      async (x: {
        contactId: string;
        channel?: "whatsapp" | "email" | "sms";
        context?: string;
        suggestedAssetId?: string | null;
        suggestedSlots?: string[];
      }) => {
        checkWritable();
        return generateLeadAiDraft(deps, {
          orgId: a.orgId,
          contactId: x.contactId,
          channel: x.channel,
          context: x.context,
          suggestedAssetId: x.suggestedAssetId,
          suggestedSlots: x.suggestedSlots,
        });
      },
    ) as never,
  );

  server.registerTool(
    "crm_remove_lead",
    {
      title: "Remove a CRM lead (2-step confirm)",
      annotations: destructive,
      description:
        "Destructive action: soft-deletes a lead/contact from the active CRM list. First call without confirmToken returns a confirmToken; second call with confirmToken executes deletion.",
      inputSchema: {
        contactId: z.string().min(1),
        confirmToken: z.string().optional(),
      },
    },
    wrap(async (x: { contactId: string; confirmToken?: string }) => {
      checkWritable();
      assertWritable(a);
      const contact = await deps.db
        .select()
        .from(contacts)
        .where(
          and(
            eq(contacts.id, x.contactId),
            eq(contacts.orgId, a.orgId),
            isNull(contacts.deletedAt),
          ),
        )
        .get();
      if (!contact) throw notFound("Lead");

      const gate = await requireDestructiveConfirm(
        deps,
        a.orgId,
        "crm_remove_lead",
        contact.id,
        x.confirmToken,
        `Removing lead "${contact.name || contact.email || contact.phone || contact.id}" (${contact.id}) will soft-delete the contact from active views. Re-call with confirmToken to proceed.`,
      );
      if (gate) return gate;

      const now = deps.now();
      await deps.db
        .update(contacts)
        .set({
          deletedAt: now,
          updatedAt: now,
          version: contact.version + 1,
        })
        .where(and(eq(contacts.id, contact.id), eq(contacts.orgId, a.orgId)));

      await recordWrite(deps, a, {
        entityType: "contact",
        entityId: contact.id,
        op: "delete",
        version: contact.version + 1,
        verb: "contact.removed",
      });

      return { deleted: true, contactId: contact.id };
    }) as never,
  );
}
