/**
 * MPAR4: Shared types and pure helpers for mobile parity round 4:
 * Ask Workspace AI, Contracts, Booking Plus (resources, time polls, events),
 * Tables, Sites, Helpdesk, and Help Center.
 */

// ---------------------------------------------------------------- Ask Workspace AI

export type AskMode = "workspace" | "local" | "message" | "selected";
export type AskRecord = { type: string; id: string; title: string; subtitle?: string };

export interface AskPrompt {
  id: string;
  title: string;
  text: string;
}

export interface AskSource {
  n: number;
  type: string;
  id: string;
  title: string;
  url: string;
  snippet?: string;
  cited?: boolean;
}

export interface AskCard {
  id: string;
  label?: string;
  kind: "task_create" | "task_status" | "deal_stage" | string;
  status: "pending" | "applied" | "dismissed";
  title: string;
  detail?: string | null;
  actionLabel?: string;
  targetUrl?: string | null;
  resultId?: string | null;
}

export interface AskProposal {
  id: string;
  kind: string;
  title: string;
  summary: string;
  status: "pending" | "applied" | "dismissed" | "failed" | "expired";
  impactTier?: "standard" | "high";
  toolName?: string;
  warning?: string | null;
  highImpact?: boolean;
  receipt?: string | { summary: string; resultUrl?: string | null; appliedAt?: string; auditLogId?: string | null } | null;
  resultUrl?: string | null;
}

export interface AskMessage {
  mode?: AskMode;
  id: string;
  question: string;
  answer: string;
  status: "answered" | "partial" | "no_sources" | "restricted" | "limit";
  sources: AskSource[];
  cards: AskCard[];
  proposals?: AskProposal[];
  routing?: {
    source?: string;
    provider?: string | null;
    model?: string | null;
    fallbackReason?: string | null;
  } | null;
  createdAt: string;
}

export interface AskThreadSummary {
  id: string;
  title: string;
  skillId?: string | null;
  memoryConsent?: boolean;
  lastProvider?: string | null;
  lastModel?: string | null;
  updatedAt: string;
}

export interface AskState {
  available: boolean;
  lookupOnly?: boolean;
  selectionMax?: number;
  reason?: string;
  aiOff?: boolean;
  canEnable?: boolean;
  routing?: {
    allowed?: boolean;
    source?: string | null;
    provider?: string | null;
    model?: string | null;
  };
  usage?: {
    used: number;
    cap?: number;
    left?: number;
    reached?: boolean;
    limit?: number;
    remaining?: number;
  };
  prompts?: {
    builtIn: AskPrompt[];
    mine: AskPrompt[];
  };
}

export function cleanQuestion(raw: string): { ok: true; text: string } | { ok: false; error: string } {
  const text = raw.replace(/\s+/g, " ").trim();
  if (text.length < 3) return { ok: false, error: "Type a question of at least 3 characters." };
  if (text.length > 1000) return { ok: false, error: "Keep the question under 1000 characters." };
  return { ok: true, text };
}

export function askSourceNativeRoute(url: string): string | null {
  if (!url) return null;
  const taskMatch = /[?&]task=([^&]+)/.exec(url) || /^\/app\/tasks\/([^/?#]+)/.exec(url);
  if (taskMatch) return `/task/${encodeURIComponent(taskMatch[1])}`;
  const mailMatch = /[?&]m=([^&]+)/.exec(url);
  if (mailMatch) return `/thread/${encodeURIComponent(mailMatch[1])}`;
  const docMatch = /^\/app\/docs\/([^/?#]+)/.exec(url) || /[?&]doc=([^&]+)/.exec(url);
  if (docMatch && !["links", "help-center", "sites"].includes(docMatch[1])) {
    return `/doc/${encodeURIComponent(docMatch[1])}`;
  }
  const dealMatch = /^\/app\/deals\/([^/?#]+)/.exec(url);
  if (dealMatch) return `/deal/${encodeURIComponent(dealMatch[1])}`;
  const contactMatch = /^\/app\/contacts\/([^/?#]+)/.exec(url);
  if (contactMatch && contactMatch[1] !== "invoices") return `/contact/${encodeURIComponent(contactMatch[1])}`;
  return null;
}

export function proposalStatusLabel(status: AskProposal["status"] | AskCard["status"]): string {
  if (status === "applied") return "Applied";
  if (status === "dismissed") return "Dismissed";
  if (status === "failed") return "Failed";
  if (status === "expired") return "Expired";
  return "Waiting for approval";
}

// ---------------------------------------------------------------- Contracts

export type ContractQuestionType =
  | "text"
  | "textarea"
  | "date"
  | "money"
  | "number"
  | "email"
  | "choice"
  | "yesno"
  | "abn";

export interface ContractQuestion {
  key: string;
  label: string;
  type: ContractQuestionType;
  section: string;
  help?: string;
  required?: boolean;
  options?: { value: string; label: string }[];
  when?: string;
  placeholder?: string;
  defaultValue?: string;
}

export interface ContractTemplateSummary {
  id: string;
  name: string;
  description: string;
  category: string;
  jurisdiction: string;
  questionCount: number;
  clauseCount: number;
  builtIn: boolean;
  retired: boolean;
  baseId: string;
}

export interface ContractClause {
  key: string;
  title: string;
  body: string;
  version: number;
  when?: string | null;
}

export interface ContractTemplateDetail {
  template: {
    id: string;
    name: string;
    description: string;
    category: string;
    jurisdiction: string;
    titlePattern: string;
    partiesLine: string;
    questions: ContractQuestion[];
  };
  clauses: ContractClause[];
  canManage: boolean;
}

export interface ContractRunSummary {
  id: string;
  title: string;
  docId: string;
  templateId: string;
  reminders: number;
  createdAt: string;
}

export function evalWhen(expr: string | undefined, answers: Record<string, string>): boolean {
  if (!expr) return true;
  const trimmed = expr.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith("!")) {
    const k = trimmed.slice(1).trim();
    const v = (answers[k] ?? "").trim().toLowerCase();
    return !v || v === "no" || v === "false" || v === "0";
  }
  const eq = /^([^\s!=]+)\s*(!?=)\s*(.+)$/.exec(trimmed);
  if (eq) {
    const [, k, op, raw] = eq;
    const actual = (answers[k] ?? "").trim();
    return op === "=" ? actual === raw.trim() : actual !== raw.trim();
  }
  const val = (answers[trimmed] ?? "").trim().toLowerCase();
  return !!val && val !== "no" && val !== "false" && val !== "0";
}

export function visibleQuestions(questions: ContractQuestion[], answers: Record<string, string>): ContractQuestion[] {
  return questions.filter((q) => evalWhen(q.when, answers));
}

export function validateContractAnswers(questions: ContractQuestion[], answers: Record<string, string>): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const q of visibleQuestions(questions, answers)) {
    const v = (answers[q.key] ?? "").trim();
    if (q.required && !v) {
      errors[q.key] = `Enter ${q.label.toLowerCase()}.`;
      continue;
    }
    if (!v) continue;
    if (q.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
      errors[q.key] = "Enter a valid email address.";
    } else if (q.type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(v)) {
      errors[q.key] = "Use YYYY-MM-DD format.";
    } else if (q.type === "abn" && v.replace(/\s+/g, "").length !== 11) {
      errors[q.key] = "ABN must have 11 digits.";
    }
  }
  return errors;
}

// ---------------------------------------------------------------- Booking Plus

export interface BookingResource {
  id: string;
  name: string;
  kind: "room" | "desk" | "equipment" | string;
  location: string;
  description: string;
  capacity: number | null;
  needsApproval: boolean;
  checkinRequired: boolean;
}

export interface ResourceBooking {
  id: string;
  resourceId: string;
  resourceName?: string;
  title: string;
  startsAt: string;
  endsAt: string;
  status: "pending" | "confirmed" | "checked_in" | "cancelled" | "released" | string;
  userId?: string;
  userName?: string;
  mine?: boolean;
}

export interface ResourceInbox {
  mine: ResourceBooking[];
  pending: ResourceBooking[];
}

export interface TimePollSummary {
  id: string;
  title: string;
  status: "open" | "closed" | string;
  votes: number;
  options: number;
  createdAt: string;
  mine: boolean;
  url: string;
}

export interface TimePollOption {
  id: string;
  startsAt: string;
  endsAt?: string;
  yes?: number;
  ifNeeded?: number;
  maybe?: number;
  winner?: boolean;
}

export interface TimePollTotal {
  optionId: string;
  yes: number;
  maybe: number;
  no?: number;
  score?: number;
}

export interface TimePollDetail {
  id: string;
  title: string;
  description?: string | null;
  location?: string | null;
  durationMin: number;
  status: "open" | "closed" | string;
  winnerOptionId?: string | null;
  best?: string | null;
  totals?: TimePollTotal[] | Record<string, { yes?: number; maybe?: number; ifNeeded?: number }>;
  url: string;
  options: TimePollOption[];
}

export interface BookingEventSummary {
  id: string;
  title: string;
  slug: string;
  status: "draft" | "published" | "cancelled" | string;
  startsAt: string;
  endsAt: string;
  location?: string | null;
  capacity?: number | null;
  goingCount?: number;
  waitlistCount?: number;
  url: string;
}

export interface EventTicket {
  id: string;
  name: string;
  email: string;
  code: string;
  status: "going" | "waitlist" | "cancelled" | string;
  checkedInAt: string | null;
}

export interface BookingEventDetail {
  event: BookingEventSummary;
  tickets: EventTicket[];
}

export function pollOptionCounts(poll: TimePollDetail, option: TimePollOption): { yes: number; ifNeeded: number } {
  if (Array.isArray(poll.totals)) {
    const entry = poll.totals.find((t) => t.optionId === option.id);
    if (entry) return { yes: entry.yes ?? 0, ifNeeded: entry.maybe ?? 0 };
  } else if (poll.totals && typeof poll.totals === "object") {
    const entry = poll.totals[option.id];
    if (entry) return { yes: entry.yes ?? 0, ifNeeded: entry.ifNeeded ?? entry.maybe ?? 0 };
  }
  return { yes: option.yes ?? 0, ifNeeded: option.ifNeeded ?? option.maybe ?? 0 };
}

export function isPollWinner(poll: TimePollDetail, option: TimePollOption): boolean {
  if (poll.winnerOptionId !== undefined && poll.winnerOptionId !== null) {
    return option.id === poll.winnerOptionId;
  }
  return !!option.winner;
}

export function pollTopOptionId(poll: TimePollDetail): string | null {
  if (poll.best !== undefined) return poll.best;
  if (!poll.options.length) return null;
  let bestOpt: TimePollOption | null = null;
  let bestYes = -1;
  for (const o of poll.options) {
    const { yes, ifNeeded } = pollOptionCounts(poll, o);
    if (yes + ifNeeded === 0) continue;
    if (yes > bestYes) {
      bestYes = yes;
      bestOpt = o;
    }
  }
  return bestOpt?.id ?? null;
}

export function eventTicketStats(tickets: EventTicket[]) {
  let going = 0;
  let waitlist = 0;
  let checkedIn = 0;
  let cancelled = 0;
  for (const t of tickets) {
    if (t.status === "going") going++;
    else if (t.status === "waitlist") waitlist++;
    else if (t.status === "cancelled") cancelled++;
    if (t.checkedInAt) checkedIn++;
  }
  return { going, waitlist, checkedIn, cancelled };
}

// ---------------------------------------------------------------- Tables

export interface TableSummary {
  id: string;
  title: string;
}

export interface TableFieldOption {
  id: string;
  label: string;
  color?: string;
}

export interface TableField {
  id: string;
  name: string;
  type: "text" | "longtext" | "number" | "currency" | "date" | "checkbox" | "select" | "multiselect" | "link" | "attachment" | "lookup" | "rollup" | "formula" | string;
  config: {
    options?: TableFieldOption[];
    currency?: string;
    formula?: string;
    tableId?: string;
    rollupOp?: string;
  };
  position: number;
  width?: number | null;
}

export interface TableView {
  id: string;
  name: string;
  type: "grid" | "kanban" | "calendar" | "form" | string;
  position: number;
}

export interface TableDetail {
  table: {
    id: string;
    title: string;
    editAccess: "everyone" | "admins" | string;
    rowCount: number;
    canEdit: boolean;
    canManage: boolean;
  };
  fields: TableField[];
  views: TableView[];
}

export interface TableRow {
  id: string;
  seq: number;
  version: number;
  values: Record<string, unknown>;
  labels?: Record<string, { id: string; label: string }[]>;
  errors?: Record<string, string>;
  updatedAt: string | null;
}

export function editableFields(fields: TableField[]): TableField[] {
  return fields.filter((f) => f.type !== "formula" && f.type !== "lookup" && f.type !== "rollup" && f.type !== "link" && f.type !== "attachment");
}

export function formatCellValue(field: TableField, value: unknown, labels?: { id: string; label: string }[]): string {
  if (labels && labels.length) return labels.map((l) => l.label).join(", ");
  if (value === null || value === undefined || value === "") return "";
  if (field.type === "checkbox") return value ? "Yes" : "No";
  if (field.type === "rollup" && field.config?.rollupOp === "percent_checked" && typeof value === "number") {
    return `${Math.round(value)}%`;
  }
  if (field.type === "currency" && typeof value === "number") {
    const code = field.config?.currency ?? "AUD";
    return `${code} ${(value / 100).toFixed(2)}`;
  }
  if ((field.type === "select" || field.type === "multiselect") && field.config?.options?.length) {
    const byId = new Map(field.config.options.map((o) => [o.id, o.label]));
    if (Array.isArray(value)) return value.map((v) => byId.get(String(v)) ?? String(v)).join(", ");
    return byId.get(String(value)) ?? String(value);
  }
  if (Array.isArray(value)) return value.map(String).join(", ");
  return String(value);
}

export function rowTitle(fields: TableField[], row: TableRow): string {
  const first = fields[0];
  if (!first) return `Row ${row.seq}`;
  const formatted = formatCellValue(first, row.values[first.id], row.labels?.[first.id]);
  return formatted || `Row ${row.seq}`;
}

// ---------------------------------------------------------------- Sites

export interface SiteInfo {
  id: string;
  slug: string;
  name: string;
  description: string;
  commentsOn: boolean;
  url: string;
  canEdit: boolean;
}

export interface SiteState {
  site: SiteInfo | null;
  canStart: boolean;
  suggestedSlug: string;
  orgName: string;
}

export interface SiteBlock {
  id: string;
  type: string;
  data?: Record<string, unknown>;
}

export interface SitePageSummary {
  id: string;
  slug: string;
  title: string;
  status: "draft" | "scheduled" | "published" | string;
  publishAt: number | null;
  publishedAt: number | null;
  hasUnpublished: boolean;
  views: number;
  membersCanView: boolean;
  commentsOn?: boolean;
  isHome: boolean;
  url: string | null;
  waitingComments: number;
}

export interface SitePageDetail extends SitePageSummary {
  blocks: SiteBlock[];
  seoTitle: string;
  description: string;
  commentsOn: boolean;
}

export interface SiteComment {
  id: string;
  pageId: string;
  pageTitle?: string;
  name: string;
  body: string;
  status: "pending" | "approved" | "rejected" | string;
  createdAt: number;
}

export interface SiteStats {
  totalViews: number;
  pages: { id: string; title: string; views: number }[];
}

export function sitePageStatus(p: Pick<SitePageSummary, "status" | "publishAt">): "published" | "scheduled" | "draft" {
  if (p.status === "published") return "published";
  if (p.publishAt) return "scheduled";
  return "draft";
}

export function siteBlockSummary(b: SiteBlock): string {
  const txt = typeof b.data?.text === "string"
    ? b.data.text
    : typeof b.data?.title === "string"
      ? b.data.title
      : typeof b.data?.label === "string"
        ? b.data.label
        : "";
  const clean = txt.replace(/\s+/g, " ").trim();
  return clean ? `${b.type}: ${clean.slice(0, 80)}` : b.type;
}

// ---------------------------------------------------------------- Helpdesk & Help Center

export type TicketView = "open" | "mine" | "unassigned" | "breaching" | "solved" | "all";
export type TicketStatus = "open" | "pending" | "on_hold" | "solved";
export type TicketPriority = "low" | "normal" | "high" | "urgent";

export const TICKET_VIEWS: readonly TicketView[] = ["open", "mine", "unassigned", "breaching", "solved", "all"];
export const TICKET_STATUSES: readonly TicketStatus[] = ["open", "pending", "on_hold", "solved"];
export const TICKET_PRIORITIES: readonly TicketPriority[] = ["low", "normal", "high", "urgent"];

export interface SlaSideView {
  level: "ok" | "warn" | "breached" | "off" | "met" | string;
  dueAt?: string | null;
}

export interface TicketSummary {
  id: string;
  number: number;
  kind: "mail" | "chat" | "web" | string;
  refId: string;
  subject: string;
  snippet: string;
  requester: { name: string; email: string | null };
  status: TicketStatus;
  priority: TicketPriority;
  assignee: { id: string; name: string } | null;
  createdAt: string;
  lastMessageAt: string;
  unread: number;
  sla: {
    first: SlaSideView;
    resolve: SlaSideView;
  };
}

export interface TicketListResponse {
  on: boolean;
  tickets: TicketSummary[];
  counts: {
    open: number;
    mine: number;
    unassigned: number;
    breaching: number;
  };
}

export interface TicketDetailResponse {
  ticket: TicketSummary;
  contact: { id: string; name: string; email: string | null } | null;
  history: { id: string; number: number; subject: string; status: string; createdAt: string }[];
  csatOn: boolean;
}

export interface WebChatMessage {
  id: string;
  sender: "visitor" | "agent" | "note" | string;
  authorName?: string | null;
  text: string;
  createdAt: string | number;
}

export interface HelpdeskMacro {
  id: string;
  name: string;
  replyText?: string | null;
  status?: TicketStatus | null;
  priority?: TicketPriority | null;
}

export interface HelpCenterInfo {
  on: boolean;
  name: string;
  slug: string;
  url: string | null;
  canManage: boolean;
}

export interface HelpCenterArticle {
  id: string;
  title: string;
  summary: string;
  slug: string;
  status: "draft" | "published" | string;
  views?: number;
}

export interface HelpCenterQuestion {
  id: string;
  title: string;
  body: string;
  status: "pending" | "published" | "hidden" | string;
  answerCount?: number;
  acceptedAnswerId?: string | null;
  createdAt: string | number;
}

export function slaBadge(sla: TicketSummary["sla"]): { label: string; tone: "ok" | "warn" | "bad" | "neutral" } {
  if (sla.first.level === "breached" || sla.resolve.level === "breached") {
    return { label: "SLA breached", tone: "bad" };
  }
  if (sla.first.level === "warn" || sla.resolve.level === "warn") {
    return { label: "SLA due soon", tone: "warn" };
  }
  if (sla.first.level === "met" || sla.resolve.level === "met") {
    return { label: "SLA met", tone: "ok" };
  }
  return { label: "On track", tone: "neutral" };
}
