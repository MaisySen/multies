/**
 * Shared human-readable labels, follow-up presets, template merge, and outreach URL helpers
 * for Lead CRM screens. Ensures zero raw backend enums ever appear in mobile UI copy.
 */

export type LeadBadgeTone = "brand" | "ok" | "warn" | "bad" | "neutral";

const SOURCE_LABELS: Record<string, string> = {
  meta_lead_ads: "Meta Lead Ads",
  facebook_lead_ads: "Meta Lead Ads",
  facebook: "Meta Lead Ads",
  meta: "Meta Lead Ads",
  google_ads: "Google Ads",
  google_lead_form: "Google Ads",
  tiktok_lead_ads: "TikTok Lead Ads",
  tiktok: "TikTok Lead Ads",
  website_form: "Website Form",
  web_form: "Website Form",
  form: "Website Form",
  whatsapp: "WhatsApp",
  whatsapp_inbound: "WhatsApp",
  phone_call: "Phone Call",
  call: "Phone Call",
  walk_in: "Walk-In",
  referral: "Referral",
  manual: "Manual",
  email: "Email",
  email_forward: "Forwarded Email",
  forwarded_email: "Forwarded Email",
  csv_import: "CSV Import",
  vcard_import: "vCard Import",
  import: "Import",
  webhook: "Webhook",
  smart_hook: "Webhook",
  zapier: "Zapier",
  linkedin: "LinkedIn",
  instagram: "Instagram",
  booking: "Booking",
};

const STATE_LABELS: Record<string, string> = {
  RECEIVED: "New Lead",
  DEDUPED_NEW: "New Lead",
  DEDUPED_MERGED: "Merged",
  DEDUPED_REVIEW: "Needs Review",
  ASSIGNED: "Uncontacted",
  UNCONTACTED: "Uncontacted",
  CONTACTED: "Contacted",
  ENGAGED: "Engaged",
  QUALIFIED: "Qualified",
  PROPOSAL: "Proposal",
  NEGOTIATION: "Negotiation",
  WON: "Won",
  LOST: "Lost",
  CLOSED_WON: "Won",
  CLOSED_LOST: "Lost",
  UNQUALIFIED: "Unqualified",
  FOLLOW_UP: "Follow-Up",
  NURTURING: "Nurturing",
};

const TIMELINE_LABELS: Record<string, string> = {
  "lead.received": "Lead received",
  "lead.ingested": "Lead received",
  "lead.assigned": "Lead assigned",
  "lead.reassigned": "Lead reassigned",
  "lead.status_changed": "Stage updated",
  "lead.stage_changed": "Stage updated",
  "lead.follow_up_set": "Follow-up scheduled",
  "lead.follow_up_cleared": "Follow-up cleared",
  "lead.merged": "Lead merged",
  "outreach.whatsapp": "WhatsApp sent",
  "outreach.whatsapp_link": "WhatsApp opened",
  "outreach.whatsapp_bridge": "WhatsApp sent",
  "outreach.email": "Email sent",
  "outreach.sms": "SMS sent",
  "outreach.call": "Call logged",
  "call.logged": "Call logged",
  "content.viewed": "Viewed content",
  "content.shared": "Content shared",
  "tracked_link.created": "Content link created",
  "tracked_link.viewed": "Viewed content",
  "consent.recorded": "Consent updated",
  "activity.note": "Note added",
  "activity.call": "Call logged",
  "activity.whatsapp": "WhatsApp logged",
  "activity.email": "Email logged",
  "activity.meeting": "Meeting logged",
  "email.thread": "Email conversation",
  "sequence.enrolled": "Added to sequence",
  "sequence.step_completed": "Sequence step completed",
  "sequence.stopped": "Sequence stopped",
  note: "Note added",
  call: "Call logged",
  whatsapp: "WhatsApp logged",
  email: "Email logged",
  meeting: "Meeting logged",
};

function titleizeFallback(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[._-]+/g, " ")
    .replace(/\s+/g, " ");
  if (!cleaned) return "";
  return cleaned
    .split(" ")
    .map((word) => {
      const lower = word.toLowerCase();
      if (lower === "sms") return "SMS";
      if (lower === "pdf") return "PDF";
      if (lower === "ai") return "AI";
      if (lower === "crm") return "CRM";
      if (lower === "sla") return "SLA";
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(" ");
}

export function humanLeadSource(source?: string | null): string {
  if (!source || !source.trim()) return "Direct";
  const key = source.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return SOURCE_LABELS[key] ?? titleizeFallback(source);
}

export function humanLeadState(state?: string | null): string {
  if (!state || !state.trim()) return "New Lead";
  const upper = state.trim().toUpperCase().replace(/[\s-]+/g, "_");
  return STATE_LABELS[upper] ?? titleizeFallback(state);
}

export function leadStateTone(state?: string | null): LeadBadgeTone {
  if (!state) return "warn";
  const upper = state.trim().toUpperCase().replace(/[\s-]+/g, "_");
  if (upper === "ENGAGED" || upper === "WON" || upper === "CLOSED_WON" || upper === "QUALIFIED") return "ok";
  if (upper === "CONTACTED" || upper === "PROPOSAL" || upper === "NURTURING") return "brand";
  if (upper === "LOST" || upper === "CLOSED_LOST" || upper === "UNQUALIFIED") return "bad";
  if (upper === "RECEIVED" || upper === "DEDUPED_NEW" || upper === "ASSIGNED" || upper === "UNCONTACTED" || upper === "FOLLOW_UP") {
    return "warn";
  }
  return "neutral";
}

export function humanTimelineKind(kind?: string | null): string {
  if (!kind || !kind.trim()) return "Activity";
  const normalized = kind.trim().toLowerCase();
  return TIMELINE_LABELS[normalized] ?? titleizeFallback(normalized);
}

export interface FollowUpPreset {
  id: string;
  label: string;
  iso: string | null;
}

export function followUpPresets(now = new Date()): FollowUpPreset[] {
  const in1h = new Date(now.getTime() + 60 * 60 * 1000);

  const tomorrow9 = new Date(now);
  tomorrow9.setDate(tomorrow9.getDate() + 1);
  tomorrow9.setHours(9, 0, 0, 0);

  const in3d = new Date(now);
  in3d.setDate(in3d.getDate() + 3);
  in3d.setHours(9, 0, 0, 0);

  const nextWeek = new Date(now);
  nextWeek.setDate(nextWeek.getDate() + 7);
  nextWeek.setHours(9, 0, 0, 0);

  const someday = new Date(now);
  someday.setDate(someday.getDate() + 30);
  someday.setHours(9, 0, 0, 0);

  return [
    { id: "in_1h", label: "In 1h", iso: in1h.toISOString() },
    { id: "tomorrow_9am", label: "Tomorrow 9 AM", iso: tomorrow9.toISOString() },
    { id: "in_3d", label: "In 3d", iso: in3d.toISOString() },
    { id: "next_week", label: "Next week", iso: nextWeek.toISOString() },
    { id: "someday", label: "In 30 days", iso: someday.toISOString() },
    { id: "clear", label: "Clear", iso: null },
  ];
}

export function followUpFields(date: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    day: pad(date.getDate()) + "/" + pad(date.getMonth() + 1) + "/" + date.getFullYear(),
    time: pad(date.getHours()) + ":" + pad(date.getMinutes()),
  };
}

// Reject impossible dates and skipped local times instead of silently rolling them forward.
export function parseFollowUp(day: string, time: string, now = new Date()) {
  const dateParts = /^(\d{2})\/?(\d{2})\/?(\d{4})$/.exec(day.trim());
  const timeParts = /^(\d{1,2}):?(\d{2})$/.exec(time.trim());
  if (!dateParts || !timeParts) return null;
  const [, d, m, y] = dateParts.map(Number);
  const [, h, min] = timeParts.map(Number);
  const when = new Date(y, m - 1, d, h, min);
  if (when.getFullYear() !== y || when.getMonth() !== m - 1 || when.getDate() !== d ||
      when.getHours() !== h || when.getMinutes() !== min || when <= now) return null;
  return when.toISOString();
}

export function formatFollowUpLabel(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return "No follow-up set";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "No follow-up set";
  const diffMs = d.getTime() - now.getTime();
  const timeStr = d.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" });
  const sameDay = d.toDateString() === now.toDateString();
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isTomorrow = d.toDateString() === tomorrow.toDateString();

  if (diffMs < 0) {
    const mins = Math.max(1, Math.round(Math.abs(diffMs) / 60_000));
    if (mins < 60) return `Overdue by ${mins}m`;
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return `Overdue by ${hrs}h`;
    const days = Math.round(hrs / 24);
    return `Overdue by ${days}d`;
  }
  if (sameDay) return `Today at ${timeStr}`;
  if (isTomorrow) return `Tomorrow at ${timeStr}`;
  const dateStr = d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" });
  return `${dateStr}, ${timeStr}`;
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "No data";
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const remS = sec % 60;
  if (m < 60) return remS > 0 ? `${m}m ${remS}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  if (h < 24) return remM > 0 ? `${h}h ${remM}m` : `${h}h`;
  const d = Math.floor(h / 24);
  const remH = h % 24;
  return remH > 0 ? `${d}d ${remH}h` : `${d}d`;
}

export function renderClientMerge(
  template: string,
  name: string,
  email?: string | null,
  phone?: string | null,
): string {
  const who = name.trim() || "there";
  return template
    .replace(/(?<![A-Za-z0-9._%+-])@clientName\b/gi, who)
    .replace(/\{\{\s*clientName\s*\}\}/gi, who)
    .replace(/\{\{\s*contact\.name\s*\}\}/gi, who)
    .replace(/\{\{\s*contact\.email\s*\}\}/gi, (email ?? "").trim())
    .replace(/\{\{\s*contact\.phone\s*\}\}/gi, (phone ?? "").trim());
}

export function phoneDigits(raw: string | null | undefined): string {
  return (raw ?? "").replace(/\D/g, "");
}

export function buildWhatsAppUrl(phone: string | null | undefined, message?: string): string | null {
  const digits = phoneDigits(phone);
  if (digits.length < 5) return null;
  if (message && message.trim()) {
    return `https://wa.me/${digits}?text=${encodeURIComponent(message.trim())}`;
  }
  return `https://wa.me/${digits}`;
}

export function buildSmsUrl(phone: string | null | undefined, message?: string): string | null {
  const cleaned = (phone ?? "").trim();
  if (phoneDigits(cleaned).length < 3) return null;
  if (message && message.trim()) {
    return `sms:${cleaned}?body=${encodeURIComponent(message.trim())}`;
  }
  return `sms:${cleaned}`;
}

export function isLeadUncontacted(c: {
  firstResponseAt?: string | null;
  leadState?: string | null;
  lastContactAt?: string | null;
}): boolean {
  if (c.firstResponseAt) return false;
  const upper = (c.leadState ?? "").trim().toUpperCase();
  if (upper === "CONTACTED" || upper === "ENGAGED") return false;
  if (upper === "RECEIVED" || upper === "DEDUPED_NEW" || upper === "ASSIGNED" || upper === "UNCONTACTED") return true;
  return !c.lastContactAt;
}
