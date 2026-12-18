/**
 * Forms Engine v2 post-submit action graph executor.
 * Runs enabled ActionGraphNode steps after a submission is recorded:
 * lead_upsert, booking_confirm, quote_invoice, esign_contract, client_portal, and table_sync.
 * Each node executes inside an isolated try/catch so one optional integration failure
 * never loses the submission or blocks sibling nodes.
 */
import { and, eq, isNull } from "drizzle-orm";
import type { AuthContext, Deps } from "../../context";
import { bookingEvents, forms, mailboxes, members, tableFields, users } from "../../db/schema";
import {
  fillRecall,
  type ActionGraphNode,
  type ActionNodeType,
  type EvaluatedFormGraph,
  type FormBlockV2,
  type FormDefinitionV2,
  type LogicCondition,
} from "@/shared/form-engine-v2";
import type { SuiteActor } from "../suite/common";
import { contactIdFor, upsertContact } from "../suite/contacts";
import { bookSlot } from "../suite/scheduling";
import { rsvp } from "../booking/events";
import { createDoc, issueDoc, type LineIn } from "../invoices/invoices";
import { generateContract } from "../tools/contracts-r108";
import { sendFromTemplate } from "../tools/esign-v2";
import { addPerson, createPortal } from "../portal/client-portal";
import { createRows } from "../tables-r125";
import { featureOn } from "../console/flags";
import { ingestFromFormSubmission } from "../crm/adapters/index";
import { mappedLeadName } from "./lead-name";
import { enqueueFormWebhookV2 } from "./webhooks";
import { dispatchFormIntegrations } from "./integrations";
import type { ConsentChannel } from "@/shared/lead-contracts";

export interface ActionExecutionResult {
  nodeId: string;
  type: ActionNodeType;
  status: "ok" | "skipped" | "error";
  entityId?: string;
  url?: string;
  error?: string;
}

export interface PostSubmitActionInput {
  deferWebhook?: (work: Promise<unknown>) => void;
  orgId: string;
  formId: string;
  submissionId: string;
  definition: FormDefinitionV2;
  answers: Record<string, unknown>;
  hidden?: Record<string, string>;
  evaluated: EvaluatedFormGraph;
}

interface ActionState {
  contactId?: string;
  contactEmail?: string;
  contactName?: string;
}

const TIME_RE = /^\d{2}:\d{2}(:\d{2})?$/;

function toNum(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.trim());
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function isEmptyVal(v: unknown): boolean {
  if (v === undefined || v === null) return true;
  if (typeof v === "string") return v.trim() === "";
  if (Array.isArray(v)) return v.length === 0;
  return false;
}

function matchesCondition(
  cond: LogicCondition,
  answers: Record<string, unknown>,
  hidden: Record<string, string>,
  variables: Record<string, number>,
  blocks: FormBlockV2[],
): boolean {
  let actual: unknown;
  if (cond.source.startsWith("hidden:")) {
    actual = hidden[cond.source.slice(7)];
  } else if (cond.source.startsWith("var:")) {
    actual = variables[cond.source.slice(4)];
  } else {
    const block = blocks.find((b) => b.id === cond.source || b.ref === cond.source);
    actual = answers[block?.id ?? cond.source];
  }

  const expected = cond.value;
  switch (cond.op) {
    case "is_empty":
      return isEmptyVal(actual);
    case "is_not_empty":
      return !isEmptyVal(actual);
    case "equals":
      if (typeof actual === "boolean") return String(actual) === String(expected);
      return String(actual ?? "").trim().toLowerCase() === String(expected ?? "").trim().toLowerCase();
    case "not_equals":
      return String(actual ?? "").trim().toLowerCase() !== String(expected ?? "").trim().toLowerCase();
    case "contains":
      if (Array.isArray(actual)) return actual.map((x) => String(x).toLowerCase()).includes(String(expected ?? "").toLowerCase());
      return String(actual ?? "").toLowerCase().includes(String(expected ?? "").toLowerCase());
    case "not_contains":
      if (Array.isArray(actual)) return !actual.map((x) => String(x).toLowerCase()).includes(String(expected ?? "").toLowerCase());
      return !String(actual ?? "").toLowerCase().includes(String(expected ?? "").toLowerCase());
    case "in": {
      const list = Array.isArray(expected) ? expected.map((x) => String(x).toLowerCase()) : [String(expected ?? "").toLowerCase()];
      if (Array.isArray(actual)) return actual.some((a) => list.includes(String(a).toLowerCase()));
      return list.includes(String(actual ?? "").toLowerCase());
    }
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const aNum = toNum(actual);
      const bNum = toNum(expected);
      if (aNum !== null && bNum !== null) {
        if (cond.op === "gt") return aNum > bNum;
        if (cond.op === "gte") return aNum >= bNum;
        if (cond.op === "lt") return aNum < bNum;
        return aNum <= bNum;
      }
      const aStr = String(actual ?? "").trim();
      const bStr = String(expected ?? "").trim();
      if (TIME_RE.test(aStr) && TIME_RE.test(bStr)) {
        const aNorm = aStr.length === 5 ? `${aStr}:00` : aStr;
        const bNorm = bStr.length === 5 ? `${bStr}:00` : bStr;
        if (cond.op === "gt") return aNorm > bNorm;
        if (cond.op === "gte") return aNorm >= bNorm;
        if (cond.op === "lt") return aNorm < bNorm;
        return aNorm <= bNorm;
      }
      return false;
    }
  }
}

function answerToString(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (Array.isArray(v)) return v.map((x) => String(x)).join(", ").trim();
  if (typeof v === "object") return JSON.stringify(v);
  return String(v).trim();
}

function buildResolver(input: PostSubmitActionInput) {
  const hidden = input.hidden ?? {};
  const recallCtx = {
    answers: input.answers,
    hidden,
    variables: input.evaluated.variables,
    blocks: input.definition.blocks,
  };
  const blockByKey = new Map<string, FormBlockV2>();
  for (const b of input.definition.blocks) {
    blockByKey.set(b.id, b);
    if (b.ref) blockByKey.set(b.ref, b);
  }

  const text = (raw: unknown): string => {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim();
    if (!trimmed) return "";
    if (trimmed.includes("{{")) return fillRecall(trimmed, recallCtx).trim();
    return trimmed;
  };

  const valueFromConfig = (raw: unknown): string => {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim();
    if (!trimmed) return "";
    if (trimmed.includes("{{")) return fillRecall(trimmed, recallCtx).trim();
    const matchedBlock = blockByKey.get(trimmed);
    if (matchedBlock) return answerToString(input.answers[matchedBlock.id]);
    return trimmed;
  };

  const firstAnswerByType = (type: FormBlockV2["type"]): string => {
    for (const b of input.definition.blocks) {
      if (b.type !== type) continue;
      const val = answerToString(input.answers[b.id]);
      if (val) return val;
    }
    return "";
  };

  const guessName = (): string => {
    for (const b of input.definition.blocks) {
      if (b.type !== "text") continue;
      const hint = `${b.id} ${b.ref ?? ""} ${b.label}`.toLowerCase();
      if (hint.includes("name")) {
        const val = answerToString(input.answers[b.id]);
        if (val) return val;
      }
    }
    return firstAnswerByType("text");
  };

  return { text, valueFromConfig, firstAnswerByType, guessName, recallCtx, blockByKey };
}

async function resolveActors(deps: Deps, orgId: string, formId: string): Promise<{ suiteActor: SuiteActor; authCtx: AuthContext }> {
  const form = await deps.db
    .select({ createdById: forms.createdById })
    .from(forms)
    .where(and(eq(forms.id, formId), eq(forms.orgId, orgId)))
    .get();

  let chosenUserId = form?.createdById ?? "";
  let chosenRole: AuthContext["role"] = "admin";
  let chosenEmail = "forms@multies.si";
  let chosenName = "Forms";

  if (chosenUserId) {
    const u = await deps.db
      .select({ id: users.id, email: users.email, name: users.name })
      .from(users)
      .where(eq(users.id, chosenUserId))
      .get();
    if (u) {
      chosenEmail = u.email;
      chosenName = u.name || u.email;
    } else {
      chosenUserId = "";
    }
  }

  if (!chosenUserId) {
    const mem = await deps.db
      .select({ userId: members.userId, role: members.role, email: users.email, name: users.name })
      .from(members)
      .innerJoin(users, eq(users.id, members.userId))
      .where(eq(members.organizationId, orgId))
      .limit(10);
    const preferred = mem.find((m) => m.role === "owner" || m.role === "admin") ?? mem[0];
    if (preferred) {
      chosenUserId = preferred.userId;
      chosenRole = preferred.role === "owner" ? "owner" : "admin";
      chosenEmail = preferred.email;
      chosenName = preferred.name || preferred.email;
    }
  }

  const suiteActor: SuiteActor = {
    orgId,
    userId: chosenUserId,
    email: chosenEmail,
    name: chosenName,
    role: chosenRole,
    system: !chosenUserId,
  };
  const authCtx: AuthContext = {
    orgId,
    userId: chosenUserId || "system",
    email: chosenEmail,
    name: chosenName,
    role: chosenRole,
    sessionId: "",
  };
  return { suiteActor, authCtx };
}

function detectConsentChannel(def: FormDefinitionV2, answers: Record<string, unknown>): ConsentChannel | undefined {
  for (const b of def.blocks) {
    if (b.type !== "checkbox" || !b.consentChannel) continue;
    const v = answers[b.id];
    const truthy = v === true || v === "true" || v === "yes" || v === "on" || v === "1" || v === 1;
    if (truthy) return b.consentChannel;
  }
  return undefined;
}

async function runLeadUpsert(
  deps: Deps,
  suiteActor: SuiteActor,
  node: ActionGraphNode,
  input: PostSubmitActionInput,
  resolver: ReturnType<typeof buildResolver>,
  state: ActionState,
  appBase: string,
): Promise<ActionExecutionResult> {
  const cfg = node.config ?? {};
  const email = (
    resolver.valueFromConfig(cfg.email ?? cfg.emailField) ||
    resolver.firstAnswerByType("email")
  ).toLowerCase();
  const name = resolver.valueFromConfig(cfg.name ?? cfg.nameField) || resolver.guessName();
  const phone = resolver.valueFromConfig(cfg.phone ?? cfg.phoneField) || resolver.firstAnswerByType("phone");
  const title = resolver.valueFromConfig(cfg.title ?? cfg.titleField);
  const notes = resolver.text(cfg.notes ?? cfg.notesTemplate);

  if (featureOn(deps, "crmLeadsV2", input.orgId)) {
    const validEmail = email && email.includes("@") ? email : null;
    const cleanPhone = phone || null;
    const nameOnly = !email && !cleanPhone ? mappedLeadName(input.definition, input.answers, node) : "";
    if (!validEmail && !cleanPhone && !nameOnly) {
      return { nodeId: node.id, type: node.type, status: "skipped" };
    }
    const consentChannel = detectConsentChannel(input.definition, input.answers);
    const ingested = await ingestFromFormSubmission(deps, {
      orgId: input.orgId,
      formId: input.formId,
      submissionId: `form:${input.submissionId}`,
      answers: {
        ...input.answers,
        ...(notes ? { notes } : {}),
      },
      ...(nameOnly ? { name: nameOnly, allowNameOnly: true } : name ? { name } : {}),
      email: validEmail,
      phone: cleanPhone,
      ...(consentChannel ? { consentChannel } : {}),
    });
    const contactId = ingested.canonicalContactId || ingested.contactId;
    state.contactId = contactId;
    state.contactEmail = validEmail ?? undefined;
    state.contactName = name || undefined;
    return {
      nodeId: node.id,
      type: node.type,
      status: "ok",
      entityId: contactId,
      url: `${appBase}/app/contacts/${contactId}`,
    };
  }

  if (!email || !email.includes("@")) {
    return { nodeId: node.id, type: node.type, status: "skipped" };
  }

  const contact = await upsertContact(deps, suiteActor, {
    email,
    ...(name ? { name } : {}),
    ...(phone ? { phone } : {}),
    ...(title ? { title } : {}),
    ...(notes ? { notes } : {}),
  });

  state.contactId = contact.id;
  state.contactEmail = contact.email ?? undefined;
  state.contactName = contact.name || name;

  return {
    nodeId: node.id,
    type: node.type,
    status: "ok",
    entityId: contact.id,
    url: `${appBase}/app/contacts/${contact.id}`,
  };
}

async function runWebhookAction(
  deps: Deps,
  node: ActionGraphNode,
  input: PostSubmitActionInput,
  resolver: ReturnType<typeof buildResolver>,
): Promise<ActionExecutionResult> {
  const cfg = node.config ?? {};
  const url = resolver.text(cfg.url);
  if (!url) {
    return { nodeId: node.id, type: node.type, status: "skipped" };
  }

  let headers: Record<string, string> | undefined;
  if (cfg.headers && typeof cfg.headers === "object" && !Array.isArray(cfg.headers)) {
    headers = {};
    for (const [k, v] of Object.entries(cfg.headers as Record<string, unknown>)) {
      if (typeof v === "string") headers[k] = resolver.text(v);
    }
  }

  const queued = await enqueueFormWebhookV2(deps, {
    defer: input.deferWebhook,
    orgId: input.orgId,
    formId: input.formId,
    submissionId: input.submissionId,
    url,
    ...(headers ? { headers } : {}),
    payload: {
      event: "form.submitted",
      actionNodeId: node.id,
      formId: input.formId,
      submissionId: input.submissionId,
      answers: input.answers,
      hidden: input.hidden ?? {},
      variables: input.evaluated.variables,
      outcomeId: input.evaluated.outcome?.id ?? null,
    },
  });

  if (!queued) {
    return { nodeId: node.id, type: node.type, status: "skipped" };
  }

  return {
    nodeId: node.id,
    type: node.type,
    status: "ok",
    entityId: queued.eventId,
    url,
  };
}

async function runBookingConfirm(
  deps: Deps,
  node: ActionGraphNode,
  input: PostSubmitActionInput,
  resolver: ReturnType<typeof buildResolver>,
  state: ActionState,
): Promise<ActionExecutionResult> {
  const cfg = node.config ?? {};
  const schedulerBlock =
    (typeof cfg.blockId === "string"
      ? input.definition.blocks.find((b) => b.id === cfg.blockId || b.ref === cfg.blockId)
      : undefined) ?? input.definition.blocks.find((b) => b.type === "scheduler");

  const rawAnswer = schedulerBlock ? input.answers[schedulerBlock.id] : undefined;
  const objAnswer =
    rawAnswer && typeof rawAnswer === "object" && !Array.isArray(rawAnswer)
      ? (rawAnswer as Record<string, unknown>)
      : null;

  const slug = (
    resolver.text(cfg.bookingSlug ?? cfg.slug) ||
    (typeof objAnswer?.slug === "string" ? objAnswer.slug.trim() : "") ||
    (schedulerBlock?.bookingSlug ?? "").trim()
  ).toLowerCase();

  const startsAt =
    resolver.valueFromConfig(cfg.startsAt ?? cfg.slotField) ||
    (typeof objAnswer?.startsAt === "string" ? objAnswer.startsAt.trim() : "") ||
    (typeof objAnswer?.slot === "string" ? objAnswer.slot.trim() : "") ||
    (typeof rawAnswer === "string" ? rawAnswer.trim() : "");

  const email = (
    resolver.valueFromConfig(cfg.email ?? cfg.emailField) ||
    state.contactEmail ||
    resolver.firstAnswerByType("email")
  ).toLowerCase();

  const name =
    resolver.valueFromConfig(cfg.name ?? cfg.nameField) ||
    state.contactName ||
    resolver.guessName() ||
    (email ? email.split("@")[0] : "");

  if (!slug || !email) {
    return { nodeId: node.id, type: node.type, status: "skipped" };
  }

  if (startsAt && !Number.isNaN(Date.parse(startsAt))) {
    const note = resolver.text(cfg.note ?? cfg.notes);
    const timezone = typeof objAnswer?.timezone === "string" ? objAnswer.timezone : undefined;
    const booked = await bookSlot(deps, slug, {
      startsAt,
      name: name || "Guest",
      email,
      ...(note ? { note } : {}),
      ...(timezone ? { timezone } : {}),
    });
    return {
      nodeId: node.id,
      type: node.type,
      status: "ok",
      entityId: booked.booking.id,
      url: booked.booking.guestUrl ?? booked.booking.meetingUrl ?? booked.cancelUrl,
    };
  }

  // Fallback for event RSVP slugs when no slot timestamp is supplied
  const eventRow = await deps.db
    .select({ id: bookingEvents.id })
    .from(bookingEvents)
    .where(and(eq(bookingEvents.orgId, input.orgId), eq(bookingEvents.slug, slug)))
    .get();
  if (!eventRow) {
    return { nodeId: node.id, type: node.type, status: "skipped" };
  }
  const ticket = await rsvp(deps, slug, { name: name || "Guest", email });
  return {
    nodeId: node.id,
    type: node.type,
    status: "ok",
    entityId: "ticketId" in ticket ? ticket.ticketId : eventRow.id,
    url: "url" in ticket ? ticket.url : undefined,
  };
}

async function runQuoteInvoice(
  deps: Deps,
  suiteActor: SuiteActor,
  node: ActionGraphNode,
  input: PostSubmitActionInput,
  resolver: ReturnType<typeof buildResolver>,
  state: ActionState,
  appBase: string,
): Promise<ActionExecutionResult> {
  const cfg = node.config ?? {};
  const kind = cfg.kind === "invoice" ? "invoice" : "quote";

  const buyerEmail = (
    resolver.valueFromConfig(cfg.email ?? cfg.emailField) ||
    state.contactEmail ||
    resolver.firstAnswerByType("email")
  ).toLowerCase();
  const buyerName =
    resolver.valueFromConfig(cfg.name ?? cfg.nameField) ||
    state.contactName ||
    resolver.guessName() ||
    buyerEmail ||
    "Client";

  let contactId: string | null = state.contactId ?? null;
  if (!contactId && buyerEmail) {
    contactId = await contactIdFor(deps, input.orgId, buyerEmail);
  }

  const lines: LineIn[] = [];
  if (Array.isArray(cfg.lines) && cfg.lines.length > 0) {
    for (const rawLine of cfg.lines) {
      if (!rawLine || typeof rawLine !== "object") continue;
      const l = rawLine as Record<string, unknown>;
      const description = resolver.text(l.description) || input.definition.title || "Item";
      const quantityMilli =
        typeof l.quantityMilli === "number" && Number.isFinite(l.quantityMilli)
          ? Math.max(1, Math.round(l.quantityMilli))
          : Math.max(1, Math.round((Number(l.quantity ?? 1) || 1) * 1000));
      const unitCents =
        typeof l.unitCents === "number" && Number.isFinite(l.unitCents)
          ? Math.round(l.unitCents)
          : input.evaluated.priceCents;
      lines.push({
        description,
        quantityMilli,
        unitCents,
        gstFree: Boolean(l.gstFree),
      });
    }
  } else {
    const unitCents =
      input.evaluated.priceCents > 0
        ? input.evaluated.priceCents
        : typeof cfg.unitCents === "number" && Number.isFinite(cfg.unitCents)
          ? Math.round(cfg.unitCents)
          : 0;
    if (unitCents <= 0 && !cfg.allowZero) {
      return { nodeId: node.id, type: node.type, status: "skipped" };
    }
    lines.push({
      description: resolver.text(cfg.description) || input.definition.title || "Form submission",
      quantityMilli: 1000,
      unitCents,
      gstFree: Boolean(cfg.gstFree),
    });
  }

  const currency =
    typeof cfg.currency === "string" && /^[A-Za-z]{3}$/.test(cfg.currency.trim())
      ? cfg.currency.trim().toUpperCase()
      : (input.definition.settings.defaultCurrency || "AUD").toUpperCase();

  let doc = await createDoc(deps, suiteActor, kind, {
    contactId,
    buyerName,
    buyerEmail: buyerEmail || null,
    currency,
    reference: resolver.text(cfg.reference) || `form:${input.submissionId}`,
    notes: resolver.text(cfg.notes) || null,
    lines,
  });

  if (cfg.autoIssue === true && doc.problems.length === 0) {
    doc = await issueDoc(deps, suiteActor, doc.id);
  }

  return {
    nodeId: node.id,
    type: node.type,
    status: "ok",
    entityId: doc.id,
    url: doc.viewUrl ?? `${appBase}/app/invoices/${doc.id}`,
  };
}

async function runEsignContract(
  deps: Deps,
  authCtx: AuthContext,
  node: ActionGraphNode,
  input: PostSubmitActionInput,
  resolver: ReturnType<typeof buildResolver>,
  state: ActionState,
  appBase: string,
): Promise<ActionExecutionResult> {
  const cfg = node.config ?? {};
  const esignTemplateId = typeof cfg.esignTemplateId === "string"
    ? cfg.esignTemplateId.trim()
    : typeof cfg.signTemplateId === "string"
      ? cfg.signTemplateId.trim()
      : "";
  const contractTemplateId = typeof cfg.contractTemplateId === "string"
    ? cfg.contractTemplateId.trim()
    : typeof cfg.templateId === "string"
      ? cfg.templateId.trim()
      : "";

  const email = (
    resolver.valueFromConfig(cfg.email ?? cfg.emailField) ||
    state.contactEmail ||
    resolver.firstAnswerByType("email")
  ).toLowerCase();
  const name =
    resolver.valueFromConfig(cfg.name ?? cfg.nameField) ||
    state.contactName ||
    resolver.guessName() ||
    (email ? email.split("@")[0] : "");

  if (esignTemplateId) {
    if (!email || !name) {
      return { nodeId: node.id, type: node.type, status: "skipped" };
    }
    let mailboxId = typeof cfg.mailboxId === "string" ? cfg.mailboxId.trim() : "";
    if (!mailboxId) {
      const mb = await deps.db
        .select({ id: mailboxes.id })
        .from(mailboxes)
        .where(eq(mailboxes.orgId, input.orgId))
        .limit(1);
      mailboxId = mb[0]?.id ?? "";
    }
    if (!mailboxId) {
      return { nodeId: node.id, type: node.type, status: "skipped" };
    }
    const detail = await sendFromTemplate(deps, authCtx, esignTemplateId, {
      signers: [{ name, email }],
      mailboxId,
      subject: resolver.text(cfg.subject) || undefined,
      message: resolver.text(cfg.message) || undefined,
    });
    const reqId = (detail as { id?: string; request?: { id?: string } }).id
      ?? (detail as { request?: { id?: string } }).request?.id;
    return {
      nodeId: node.id,
      type: node.type,
      status: "ok",
      entityId: reqId,
      url: reqId ? `${appBase}/app/tools/sign/${reqId}` : `${appBase}/app/tools/sign`,
    };
  }

  if (contractTemplateId) {
    const mappedAnswers: Record<string, unknown> = {};
    if (cfg.answers && typeof cfg.answers === "object" && !Array.isArray(cfg.answers)) {
      for (const [k, v] of Object.entries(cfg.answers as Record<string, unknown>)) {
        mappedAnswers[k] = typeof v === "string" ? resolver.valueFromConfig(v) : v;
      }
    }
    if (name && !mappedAnswers.client_name) mappedAnswers.client_name = name;
    if (name && !mappedAnswers.other_party) mappedAnswers.other_party = name;
    if (email && !mappedAnswers.client_email) mappedAnswers.client_email = email;

    const generated = await generateContract(deps, authCtx, {
      templateId: contractTemplateId,
      answers: mappedAnswers,
      reminders: Boolean(cfg.reminders),
    });
    return {
      nodeId: node.id,
      type: node.type,
      status: "ok",
      entityId: generated.id,
      url: `${appBase}/app/docs/${generated.doc.id}`,
    };
  }

  return { nodeId: node.id, type: node.type, status: "skipped" };
}

async function runClientPortal(
  deps: Deps,
  suiteActor: SuiteActor,
  authCtx: AuthContext,
  node: ActionGraphNode,
  input: PostSubmitActionInput,
  resolver: ReturnType<typeof buildResolver>,
  state: ActionState,
): Promise<ActionExecutionResult> {
  const cfg = node.config ?? {};
  const email = (
    resolver.valueFromConfig(cfg.email ?? cfg.emailField) ||
    state.contactEmail ||
    resolver.firstAnswerByType("email")
  ).toLowerCase();
  const name =
    resolver.valueFromConfig(cfg.name ?? cfg.nameField) ||
    state.contactName ||
    resolver.guessName();

  let contactId: string | null = state.contactId ?? null;
  if (!contactId && email && email.includes("@")) {
    contactId = await contactIdFor(deps, input.orgId, email);
    if (!contactId) {
      const created = await upsertContact(deps, suiteActor, {
        email,
        ...(name ? { name } : {}),
      });
      contactId = created.id;
      state.contactId = created.id;
      state.contactEmail = created.email ?? undefined;
      state.contactName = created.name || name;
    }
  }

  const companyId = typeof cfg.companyId === "string" && cfg.companyId.trim() ? cfg.companyId.trim() : null;
  if (!contactId && !companyId) {
    return { nodeId: node.id, type: node.type, status: "skipped" };
  }

  const res = await createPortal(deps, authCtx, {
    ...(contactId ? { contactId } : { companyId }),
    name: resolver.text(cfg.portalName ?? cfg.title) || undefined,
    welcome: resolver.text(cfg.welcome) || undefined,
  });

  if (email && email.includes("@") && res.existing) {
    try {
      await addPerson(deps, authCtx, res.portal.id, { email, name: name || null });
    } catch {
      // Person already on the portal; keep action successful.
    }
  }

  return {
    nodeId: node.id,
    type: node.type,
    status: "ok",
    entityId: res.portal.id,
    url: res.portal.url,
  };
}

async function runTableSync(
  deps: Deps,
  suiteActor: SuiteActor,
  node: ActionGraphNode,
  input: PostSubmitActionInput,
  resolver: ReturnType<typeof buildResolver>,
  appBase: string,
): Promise<ActionExecutionResult> {
  const cfg = node.config ?? {};
  const tableDocId = String(cfg.tableDocId ?? cfg.tableId ?? cfg.docId ?? "").trim();
  if (!tableDocId) {
    return { nodeId: node.id, type: node.type, status: "skipped" };
  }

  const fields = await deps.db
    .select({ id: tableFields.id, name: tableFields.name, type: tableFields.type })
    .from(tableFields)
    .where(and(eq(tableFields.orgId, input.orgId), eq(tableFields.docId, tableDocId), isNull(tableFields.deletedAt)));

  if (!fields.length) {
    throw new Error(`Table "${tableDocId}" was not found or has no fields.`);
  }

  const byId = new Map(fields.map((f) => [f.id, f]));
  const byName = new Map(fields.map((f) => [f.name.toLowerCase(), f]));

  const cells: Record<string, unknown> = {};
  const rawMap = (cfg.fieldMap ?? cfg.mapping ?? cfg.columns) as Record<string, unknown> | undefined;

  if (rawMap && typeof rawMap === "object" && !Array.isArray(rawMap)) {
    for (const [targetKey, sourceExpr] of Object.entries(rawMap)) {
      const targetField = byId.get(targetKey) ?? byName.get(targetKey.toLowerCase());
      if (!targetField) continue;
      if (typeof sourceExpr === "string") {
        const trimmed = sourceExpr.trim();
        if (trimmed.includes("{{")) {
          cells[targetField.id] = fillRecall(trimmed, resolver.recallCtx).trim();
        } else {
          const matchedBlock = resolver.blockByKey.get(trimmed);
          if (matchedBlock) {
            const val = input.answers[matchedBlock.id];
            if (val !== undefined) cells[targetField.id] = val;
          } else {
            cells[targetField.id] = trimmed;
          }
        }
      } else if (sourceExpr !== undefined) {
        cells[targetField.id] = sourceExpr;
      }
    }
  } else {
    // Auto-map by matching block label/ref/id against table field name/id
    for (const b of input.definition.blocks) {
      const val = input.answers[b.id];
      if (val === undefined || val === null || val === "") continue;
      const targetField =
        byId.get(b.id) ??
        (b.ref ? byName.get(b.ref.toLowerCase()) : undefined) ??
        byName.get(b.label.toLowerCase()) ??
        byName.get(b.id.toLowerCase());
      if (targetField) {
        cells[targetField.id] = val;
      }
    }
  }

  if (Object.keys(cells).length === 0) {
    return { nodeId: node.id, type: node.type, status: "skipped" };
  }

  const created = await createRows(deps, suiteActor, tableDocId, [cells], {
    intentIds: [`formsub:${input.submissionId}:${node.id}`],
  });

  return {
    nodeId: node.id,
    type: node.type,
    status: "ok",
    entityId: created[0]?.id,
    url: `${appBase}/app/docs/${tableDocId}`,
  };
}

export async function executePostSubmitActions(
  deps: Deps,
  input: PostSubmitActionInput,
): Promise<ActionExecutionResult[]> {
  const nodes = input.definition.actions ?? [];
  const results: ActionExecutionResult[] = [];

  if (nodes.length > 0) {
    const hidden = input.hidden ?? {};
    const resolver = buildResolver(input);
    const { suiteActor, authCtx } = await resolveActors(deps, input.orgId, input.formId);
    const appBase = deps.config.appUrl.replace(/\/$/, "");
    const state: ActionState = {};

    for (const node of nodes) {
      if (!node.enabled) {
        results.push({ nodeId: node.id, type: node.type, status: "skipped" });
        continue;
      }

      if (
        node.when &&
        !matchesCondition(node.when, input.answers, hidden, input.evaluated.variables, input.definition.blocks)
      ) {
        results.push({ nodeId: node.id, type: node.type, status: "skipped" });
        continue;
      }

      try {
        let res: ActionExecutionResult;
        switch (node.type) {
          case "lead_upsert":
            res = await runLeadUpsert(deps, suiteActor, node, input, resolver, state, appBase);
            break;
          case "booking_confirm":
            res = await runBookingConfirm(deps, node, input, resolver, state);
            break;
          case "quote_invoice":
            res = await runQuoteInvoice(deps, suiteActor, node, input, resolver, state, appBase);
            break;
          case "esign_contract":
            res = await runEsignContract(deps, authCtx, node, input, resolver, state, appBase);
            break;
          case "client_portal":
            res = await runClientPortal(deps, suiteActor, authCtx, node, input, resolver, state);
            break;
          case "table_sync":
            res = await runTableSync(deps, suiteActor, node, input, resolver, appBase);
            break;
          case "webhook":
            res = await runWebhookAction(deps, node, input, resolver);
            break;
          case "notify_owner":
          case "notify_respondent":
            res = { nodeId: node.id, type: node.type, status: "skipped" };
            break;
        }
        results.push(res);
      } catch (err) {
        results.push({
          nodeId: node.id,
          type: node.type,
          status: "error",
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  // Dispatch 1-click external form integrations without failing the submission.
  await dispatchFormIntegrations(deps, {
    orgId: input.orgId,
    formId: input.formId,
    submissionId: input.submissionId,
    definition: input.definition,
    answers: input.answers,
  }).catch((err) => deps.reportError?.(err, { where: "form_v3_integrations" }));

  return results;
}
