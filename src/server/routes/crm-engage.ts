/**
 * CRM Engagement v2 routes (feature flag: crmLeadsV2).
 *   Authenticated, mounted at /api/crm/engage:
 *     GET    /sequences
 *     POST   /sequences
 *     POST   /sequences/:id/pause
 *     POST   /sequences/:id/resume
 *     POST   /sequences/:id/enroll
 *     POST   /enrollments/:id/pause
 *     POST   /enrollments/:id/resume
 *     POST   /enrollments/:id/complete
 *     POST   /contacts/:contactId/reply-stop
 *     GET    /actions
 *     GET    /folders
 *     POST   /folders
 *     GET    /templates
 *     POST   /templates
 *     DELETE /templates/:id
 *     GET    /assets
 *     POST   /assets
 *     DELETE /assets/:id
 *     POST   /tracked-links
 *     GET    /contacts/:contactId/tracked-views
 *     POST   /outreach/send
 *     POST   /outreach/call-log
 *     POST   /dialer/sessions
 *     GET    /dialer/sessions/:id
 *     POST   /dialer/sessions/:id/advance
 *     POST   /ai-drafts/generate
 *     GET    /ai-drafts
 *     POST   /ai-drafts/:id/approve
 *     POST   /ai-drafts/:id/dismiss
 *
 *   Public tracked content viewer & dwell beacon, mounted at /api/public/t:
 *     GET    /:token
 *     HEAD   /:token
 *     POST   /:token/beacon
 */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../context";
import { notFound } from "../lib/errors";
import { parseBody, requireAuth } from "../middleware";
import { flagOnNow } from "../services/console/flag-gate";
import {
  approveAndSendAiDraft,
  dismissAiDraft,
  generateLeadAiDraft,
  listPendingAiDrafts,
} from "../services/crm/ai-copilot";
import {
  advanceDialerSession,
  createDialerSession,
  getDialerSession,
  logCallOutcome,
  sendOmnichannelOutreach,
} from "../services/crm/outreach";
import {
  completeEnrollmentStep,
  createSequence,
  enrollContactInSequence,
  listDueActions,
  listSequences,
  pauseEnrollment,
  pauseSequence,
  resumeEnrollment,
  resumeSequence,
  stopSequencesOnReply,
} from "../services/crm/sequences";
import {
  createContentFolder,
  createMessageTemplate,
  createTrackedAsset,
  createTrackedLink,
  deleteMessageTemplate,
  deleteTrackedAsset,
  getContactTrackedViewsSummary,
  listContentFolders,
  listMessageTemplates,
  listTrackedAssets,
  openTrackedLink,
  recordPageDwellBeacon,
  type MessageTemplateChannel,
  type TrackedAssetKind,
} from "../services/crm/tracked-content";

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

const CreateSequenceBody = z.object({
  name: z.string().trim().min(1).max(160),
  description: z.string().max(1000).optional(),
  stopOnReply: z.boolean().optional(),
  timezone: z.string().trim().min(1).max(80).optional(),
  businessHours: WorkingHoursSchema.nullable().optional(),
  steps: z.array(SequenceStepSchema).max(50).default([]),
});

const EnrollBody = z.object({
  contactId: z.string().trim().min(1).max(80),
});

const ReplyStopBody = z.object({
  channel: z.string().trim().min(1).max(40).default("whatsapp"),
});

const FolderBody = z.object({
  name: z.string().trim().min(1).max(100),
  kind: z.string().trim().max(40).optional(),
});

const TemplateBody = z.object({
  folderId: z.string().max(80).nullable().optional(),
  title: z.string().trim().min(1).max(160),
  channel: z.enum(["whatsapp", "email", "sms", "call"]).optional(),
  subject: z.string().max(300).optional(),
  body: z.string().max(20_000).default(""),
});

const AssetBody = z.object({
  folderId: z.string().max(80).nullable().optional(),
  kind: z.enum(["pdf", "page", "link"]),
  title: z.string().trim().min(1).max(200),
  description: z.string().max(2000).optional(),
  fileKey: z.string().max(500).nullable().optional(),
  fileName: z.string().max(260).nullable().optional(),
  mimeType: z.string().max(120).nullable().optional(),
  pageCount: z.number().int().min(1).max(5000).nullable().optional(),
  pageBlocks: z.array(z.record(z.string(), z.unknown())).max(200).nullable().optional(),
  externalUrl: z.string().max(2000).nullable().optional(),
});

const TrackedLinkBody = z.object({
  assetId: z.string().trim().min(1).max(80),
  contactId: z.string().trim().min(1).max(80),
});

const OutreachSendBody = z.object({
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
});

const CallLogBody = z.object({
  contactId: z.string().trim().min(1).max(80),
  outcome: z.enum(["connected", "no_answer", "voicemail", "busy", "wrong_number"]),
  durationSec: z.number().int().min(0).max(86_400).optional(),
  notes: z.string().max(10_000).optional(),
  followUpAt: z.string().datetime().nullable().optional(),
});

const CreateDialerBody = z.object({
  name: z.string().trim().max(160).optional(),
  channel: z.enum(["call", "whatsapp", "sms", "email"]).default("call"),
  templateId: z.string().max(80).optional(),
  contactIds: z.array(z.string().trim().min(1).max(80)).min(1).max(100),
});

const AdvanceDialerBody = z.object({
  contactId: z.string().trim().min(1).max(80),
  outcome: z.string().trim().min(1).max(80),
  notes: z.string().max(5000).optional(),
});

const GenerateAiDraftBody = z.object({
  contactId: z.string().trim().min(1).max(80),
  channel: z.enum(["whatsapp", "email", "sms"]).optional(),
  context: z.string().max(2000).optional(),
  suggestedAssetId: z.string().max(80).nullable().optional(),
  suggestedSlots: z.array(z.string().trim().min(1).max(120)).max(6).optional(),
});

const ApproveAiDraftBody = z.object({
  editedBody: z.string().max(20_000).optional(),
  approverName: z.string().max(120).optional(),
});

const BeaconBody = z.object({
  sessionId: z.string().trim().min(1).max(120),
  page: z.coerce.number().int().min(1).max(5000).default(1),
  deltaMs: z.coerce.number().min(0).max(3_600_000),
});

const TEMPLATE_CHANNELS = new Set<MessageTemplateChannel>([
  "whatsapp",
  "email",
  "sms",
  "call",
]);

const ASSET_KINDS = new Set<TrackedAssetKind>(["pdf", "page", "link"]);

export function crmEngageRoutes() {
  return new Hono<AppEnv>()
    .use("*", requireAuth)
    .use("*", async (c, next) => {
      if (!flagOnNow(c, "crmLeadsV2")) throw notFound("Page");
      await next();
    })
    // Sequences
    .get("/sequences", async (c) => {
      const sequences = await listSequences(c.var.deps, c.var.auth.orgId);
      return c.json({ sequences });
    })
    .post("/sequences", async (c) => {
      const body = await parseBody(c, CreateSequenceBody);
      const created = await createSequence(c.var.deps, {
        orgId: c.var.auth.orgId,
        createdBy: c.var.auth.userId,
        ...body,
      });
      return c.json(created, 201);
    })
    .post("/sequences/:id/pause", async (c) => {
      const res = await pauseSequence(
        c.var.deps,
        c.var.auth.orgId,
        c.req.param("id"),
      );
      return c.json(res);
    })
    .post("/sequences/:id/resume", async (c) => {
      const res = await resumeSequence(
        c.var.deps,
        c.var.auth.orgId,
        c.req.param("id"),
      );
      return c.json(res);
    })
    .post("/sequences/:id/enroll", async (c) => {
      const body = await parseBody(c, EnrollBody);
      const res = await enrollContactInSequence(c.var.deps, {
        orgId: c.var.auth.orgId,
        sequenceId: c.req.param("id"),
        contactId: body.contactId,
        enrolledBy: c.var.auth.userId,
      });
      return c.json(res, 201);
    })
    .post("/enrollments/:id/pause", async (c) => {
      const res = await pauseEnrollment(
        c.var.deps,
        c.var.auth.orgId,
        c.req.param("id"),
      );
      return c.json(res);
    })
    .post("/enrollments/:id/resume", async (c) => {
      const res = await resumeEnrollment(
        c.var.deps,
        c.var.auth.orgId,
        c.req.param("id"),
      );
      return c.json(res);
    })
    .post("/enrollments/:id/complete", async (c) => {
      const res = await completeEnrollmentStep(
        c.var.deps,
        c.var.auth.orgId,
        c.req.param("id"),
        c.var.auth.userId,
      );
      return c.json(res);
    })
    .post("/contacts/:contactId/reply-stop", async (c) => {
      const body = await parseBody(c, ReplyStopBody);
      const res = await stopSequencesOnReply(
        c.var.deps,
        c.var.auth.orgId,
        c.req.param("contactId"),
        body.channel,
      );
      return c.json(res);
    })
    .get("/actions", async (c) => {
      const mine = c.req.query("mine") === "1" || c.req.query("mine") === "true";
      const explicitUserId = c.req.query("userId")?.trim() || undefined;
      const userId = mine ? c.var.auth.userId : explicitUserId;
      const actions = await listDueActions(c.var.deps, c.var.auth.orgId, {
        userId,
      });
      return c.json(actions);
    })
    // Content Library
    .get("/folders", async (c) => {
      const folders = await listContentFolders(c.var.deps, c.var.auth.orgId);
      return c.json({ folders });
    })
    .post("/folders", async (c) => {
      const body = await parseBody(c, FolderBody);
      const created = await createContentFolder(c.var.deps, {
        orgId: c.var.auth.orgId,
        ...body,
      });
      return c.json(created, 201);
    })
    .get("/templates", async (c) => {
      const rawChannel = c.req.query("channel");
      const channel =
        rawChannel && TEMPLATE_CHANNELS.has(rawChannel as MessageTemplateChannel)
          ? (rawChannel as MessageTemplateChannel)
          : undefined;
      const folderId = c.req.query("folderId")?.trim() || undefined;
      const templates = await listMessageTemplates(c.var.deps, c.var.auth.orgId, {
        channel,
        folderId,
      });
      return c.json({ templates });
    })
    .post("/templates", async (c) => {
      const body = await parseBody(c, TemplateBody);
      const created = await createMessageTemplate(c.var.deps, {
        orgId: c.var.auth.orgId,
        createdBy: c.var.auth.userId,
        ...body,
      });
      return c.json(created, 201);
    })
    .delete("/templates/:id", async (c) => {
      const res = await deleteMessageTemplate(
        c.var.deps,
        c.var.auth.orgId,
        c.req.param("id"),
      );
      return c.json(res);
    })
    .get("/assets", async (c) => {
      const rawKind = c.req.query("kind");
      const kind =
        rawKind && ASSET_KINDS.has(rawKind as TrackedAssetKind)
          ? (rawKind as TrackedAssetKind)
          : undefined;
      const assets = await listTrackedAssets(c.var.deps, c.var.auth.orgId, kind);
      return c.json({ assets });
    })
    .post("/assets", async (c) => {
      const body = await parseBody(c, AssetBody);
      const created = await createTrackedAsset(c.var.deps, {
        orgId: c.var.auth.orgId,
        createdBy: c.var.auth.userId,
        ...body,
      });
      return c.json(created, 201);
    })
    .delete("/assets/:id", async (c) => {
      const res = await deleteTrackedAsset(
        c.var.deps,
        c.var.auth.orgId,
        c.req.param("id"),
      );
      return c.json(res);
    })
    .post("/tracked-links", async (c) => {
      const body = await parseBody(c, TrackedLinkBody);
      const link = await createTrackedLink(c.var.deps, {
        orgId: c.var.auth.orgId,
        assetId: body.assetId,
        contactId: body.contactId,
        createdBy: c.var.auth.userId,
      });
      const baseUrl = (c.var.deps.config.appUrl || "http://localhost").replace(
        /\/$/,
        "",
      );
      return c.json({ ...link, url: `${baseUrl}${link.path}` }, 201);
    })
    .get("/contacts/:contactId/tracked-views", async (c) => {
      const views = await getContactTrackedViewsSummary(
        c.var.deps,
        c.var.auth.orgId,
        c.req.param("contactId"),
      );
      return c.json({ views });
    })
    // Outreach & Dialer
    .post("/outreach/send", async (c) => {
      const body = await parseBody(c, OutreachSendBody);
      const result = await sendOmnichannelOutreach(c.var.deps, {
        orgId: c.var.auth.orgId,
        requestId: body.requestId,
        contactId: body.contactId,
        channel: body.channel,
        body: body.body,
        subject: body.subject,
        senderUserId: c.var.auth.userId,
        senderName: body.senderName ?? c.var.auth.name,
        assetId: body.assetId,
        humanInitiated: body.humanInitiated,
      });
      return c.json(result, result.duplicate ? 200 : 201);
    })
    .post("/outreach/call-log", async (c) => {
      const body = await parseBody(c, CallLogBody);
      const followUpAt =
        body.followUpAt === undefined
          ? undefined
          : body.followUpAt === null
            ? null
            : new Date(body.followUpAt);
      const result = await logCallOutcome(c.var.deps, {
        orgId: c.var.auth.orgId,
        contactId: body.contactId,
        userId: c.var.auth.userId,
        outcome: body.outcome,
        durationSec: body.durationSec,
        notes: body.notes,
        followUpAt,
      });
      return c.json(result, 201);
    })
    .post("/dialer/sessions", async (c) => {
      const body = await parseBody(c, CreateDialerBody);
      const view = await createDialerSession(c.var.deps, {
        orgId: c.var.auth.orgId,
        userId: c.var.auth.userId,
        name: body.name,
        channel: body.channel,
        templateId: body.templateId,
        contactIds: body.contactIds,
      });
      return c.json(view, 201);
    })
    .get("/dialer/sessions/:id", async (c) => {
      const view = await getDialerSession(
        c.var.deps,
        c.var.auth.orgId,
        c.req.param("id"),
      );
      return c.json(view);
    })
    .post("/dialer/sessions/:id/advance", async (c) => {
      const body = await parseBody(c, AdvanceDialerBody);
      const view = await advanceDialerSession(c.var.deps, {
        orgId: c.var.auth.orgId,
        sessionId: c.req.param("id"),
        userId: c.var.auth.userId,
        contactId: body.contactId,
        outcome: body.outcome,
        notes: body.notes,
      });
      return c.json(view);
    })
    // AI SDR Co-Pilot
    .post("/ai-drafts/generate", async (c) => {
      const body = await parseBody(c, GenerateAiDraftBody);
      const draft = await generateLeadAiDraft(c.var.deps, {
        orgId: c.var.auth.orgId,
        contactId: body.contactId,
        channel: body.channel,
        context: body.context,
        suggestedAssetId: body.suggestedAssetId,
        suggestedSlots: body.suggestedSlots,
      });
      return c.json({ draft }, 201);
    })
    .get("/ai-drafts", async (c) => {
      const contactId = c.req.query("contactId")?.trim() || undefined;
      const drafts = await listPendingAiDrafts(
        c.var.deps,
        c.var.auth.orgId,
        contactId,
      );
      return c.json({ drafts });
    })
    .post("/ai-drafts/:id/approve", async (c) => {
      const body = await parseBody(c, ApproveAiDraftBody);
      const res = await approveAndSendAiDraft(c.var.deps, {
        orgId: c.var.auth.orgId,
        draftId: c.req.param("id"),
        approverUserId: c.var.auth.userId,
        approverName: body.approverName ?? c.var.auth.name,
        editedBody: body.editedBody,
      });
      return c.json(res);
    })
    .post("/ai-drafts/:id/dismiss", async (c) => {
      const res = await dismissAiDraft(
        c.var.deps,
        c.var.auth.orgId,
        c.req.param("id"),
      );
      return c.json(res);
    });
}

export function crmTrackedPublicRoutes() {
  return new Hono<AppEnv>()
    .on(["GET", "HEAD"], "/:token", async (c) => {
      const token = c.req.param("token");
      const userAgent = c.req.header("user-agent") ?? undefined;
      const sessionId = c.req.query("sessionId")?.trim() || undefined;
      const result = await openTrackedLink(c.var.deps, {
        token,
        userAgent,
        method: c.req.method,
        sessionId,
      });
      if (c.req.method === "HEAD") {
        return c.body(null, 200);
      }
      return c.json(result);
    })
    .post("/:token/beacon", async (c) => {
      const token = c.req.param("token");
      const body = await parseBody(c, BeaconBody);
      const userAgent = c.req.header("user-agent") ?? undefined;
      const result = await recordPageDwellBeacon(c.var.deps, {
        token,
        sessionId: body.sessionId,
        page: body.page,
        deltaMs: body.deltaMs,
        userAgent,
      });
      return c.json(result);
    });
}
