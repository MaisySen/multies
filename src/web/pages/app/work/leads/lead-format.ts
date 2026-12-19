export interface HumanLeadStateInfo {
  label: "Uncontacted" | "Needs Review" | "Contacted" | "Engaged" | "Archived";
  isUncontacted: boolean;
  tone: "neutral" | "ok" | "warn" | "bad" | "brand";
}

export interface FollowUpPreset {
  id: string;
  label: string;
  sublabel: string;
  iso: string;
}

const SOURCE_LABELS: Record<string, string> = {
  website_form: "Website Form",
  web_form: "Website Form",
  multies_form: "Multies Form",
  meta_lead_ads: "Meta Lead Ads",
  linkedin_lead_gen: "LinkedIn Lead Gen",
  facebook_lead_ads: "Meta Lead Ads",
  instagram_lead_ads: "Meta Lead Ads",
  google_ads: "Google Ads",
  tiktok_leads: "TikTok Lead Gen",
  whatsapp_inbound: "WhatsApp Chat",
  whatsapp: "WhatsApp Chat",
  phone_call: "Inbound Call",
  manual: "Manual Entry",
  csv_import: "CSV Import",
  vcard_import: "vCard Import",
  smart_hook: "Webhook",
  webhook: "Webhook",
  email_forward: "Forwarded Email",
  referral: "Referral",
  walk_in: "Walk-in / Event",
};

const TIMELINE_KIND_LABELS: Record<string, string> = {
  "lead.received": "Lead captured",
  "lead.ingested": "Lead captured",
  "lead.assigned": "Lead assigned",
  "lead.reassigned": "Lead reassigned",
  "lead.merged": "Lead merged",
  "lead.status_changed": "Stage updated",
  "lead.stage_changed": "Stage updated",
  "lead.content_viewed": "Content viewed",
  "tracked.viewed": "Content viewed",
  "follow_up_set": "Follow-up set",
  "lead.follow_up_set": "Follow-up set",
  "follow_up_cleared": "Follow-up cleared",
  "activity_note": "Note",
  "activity_call": "Call",
  "activity_whatsapp": "WhatsApp",
  "activity_meeting": "Meeting",
  "activity_email": "Email",
  "outreach.sent": "Message sent",
  "outreach.handoff": "Handoff prepared",
  "outreach.queued": "Message queued",
  "outreach.failed": "Message not sent",
  "outreach.call_logged": "Call logged",
  "call.logged": "Call logged",
  "consent.recorded": "Consent logged",
  "sequence.enrolled": "Sequence started",
  "sequence.step_completed": "Sequence step done",
  "sequence.stopped": "Sequence stopped",
  "ai_draft.generated": "AI draft ready",
  "ai_draft.approved": "AI draft sent",
};

function titleCaseFallback(raw: string): string {
  return raw
    .trim()
    .replace(/[._-]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function humanLeadSource(raw?: string | null): string {
  if (!raw || !raw.trim()) return "Manual Entry";
  const key = raw.trim().toLowerCase();
  if (SOURCE_LABELS[key]) return SOURCE_LABELS[key];
  return titleCaseFallback(key);
}

export function humanLeadState(
  state?: string | null,
  firstResponseAt?: string | null,
  stage?: string | null,
): HumanLeadStateInfo {
  const normalized = (state ?? "").trim().toUpperCase();
  if (normalized === "ARCHIVED" || normalized === "DEDUPED_MERGED") {
    return { label: "Archived", isUncontacted: false, tone: "neutral" };
  }
  if (normalized === "DEDUPE_REVIEW") {
    return { label: "Needs Review", isUncontacted: !firstResponseAt, tone: "warn" };
  }
  if (normalized === "ENGAGED") {
    return { label: "Engaged", isUncontacted: false, tone: "ok" };
  }
  if (normalized === "CONTACTED" || Boolean(firstResponseAt) || stage?.trim().toLowerCase() === "contacted") {
    return { label: "Contacted", isUncontacted: false, tone: "brand" };
  }
  return { label: "Uncontacted", isUncontacted: true, tone: "brand" };
}

export function humanLeadStage(
  raw?: string | null,
  stages?: ReadonlyArray<{ key: string; label: string }>,
): string {
  if (!raw || !raw.trim()) return "New";
  const match = stages?.find((s) => s.key.toLowerCase() === raw.trim().toLowerCase());
  if (match) return match.label;
  return titleCaseFallback(raw);
}

export function humanTimelineKind(kind: string): string {
  if (!kind || !kind.trim()) return "Update";
  const key = kind.trim().toLowerCase();
  if (TIMELINE_KIND_LABELS[key]) return TIMELINE_KIND_LABELS[key];
  return titleCaseFallback(key);
}

const TOKEN_REPLACEMENTS: ReadonlyArray<[RegExp, string]> = [
  [/\bwebsite_form\b/gi, "Website Form"],
  [/\bweb_form\b/gi, "Web Form"],
  [/\bmulties_form\b/gi, "Multies Form"],
  [/\bmeta_lead_ads\b/gi, "Meta Lead Ads"],
  [/\blinkedin_lead_gen\b/gi, "LinkedIn Lead Gen"],
  [/\bgoogle_ads\b/gi, "Google Ads"],
  [/\btiktok_leads\b/gi, "TikTok Lead Gen"],
  [/\bwhatsapp_inbound\b/gi, "WhatsApp Chat"],
  [/\bwhatsapp_link\b/gi, "WhatsApp"],
  [/\bcsv_import\b/gi, "CSV Import"],
  [/\bvcard_import\b/gi, "vCard Import"],
  [/\bsmart_hook\b/gi, "Webhook"],
  [/\bemail_forward\b/gi, "Forwarded Email"],
  [/\bin_person\b/gi, "In Person"],
  [/\bphone_ivr\b/gi, "Phone IVR"],
];

const ISO_TIMESTAMP_RE = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;

export function humanizeTimelineText(raw?: string | null): string {
  if (!raw) return "";
  let text = raw.replace(ISO_TIMESTAMP_RE, (iso) => {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return iso;
    return dt.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  });
  for (const [rx, replacement] of TOKEN_REPLACEMENTS) {
    text = text.replace(rx, replacement);
  }
  return text;
}

export function formatDwellDuration(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `${m}m ${rem}s` : `${m}m`;
}

export function digitsOnly(raw: string | null | undefined): string {
  return (raw ?? "").replace(/\D/g, "");
}

/** Display spacing is independent of the canonical number copied or dialed. */
export function formatLeadPhone(value?: string | null): string {
  const phone = value?.trim() ?? "";
  if (/^\+614\d{8}$/.test(phone)) return `+61 ${phone.slice(3, 6)} ${phone.slice(6, 9)} ${phone.slice(9)}`;
  if (/^\+61[2378]\d{8}$/.test(phone)) return `+61 ${phone.slice(3, 4)} ${phone.slice(4, 8)} ${phone.slice(8)}`;
  if (/^\+9779[678]\d{8}$/.test(phone)) return `+977 ${phone.slice(4, 7)} ${phone.slice(7, 10)} ${phone.slice(10)}`;
  return phone;
}

export function buildWhatsAppUrl(
  phone: string | null | undefined,
  text?: string,
): string | null {
  const digits = digitsOnly(phone);
  if (!digits) return null;
  if (text && text.trim()) {
    return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
  }
  return `https://wa.me/${digits}`;
}

function setHourOnDate(base: Date, addDays: number, hour: number, minute = 0): Date {
  const d = new Date(base.getTime());
  d.setDate(d.getDate() + addDays);
  d.setHours(hour, minute, 0, 0);
  return d;
}

function formatPresetSublabel(d: Date): string {
  return d.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function followUpPresets(now: Date = new Date(), hour = 9): FollowUpPreset[] {
  const in1Hour = new Date(now.getTime() + 60 * 60 * 1000);
  const today5pm = setHourOnDate(now, 0, 17, 0);
  const todayTarget = today5pm.getTime() > now.getTime() ? today5pm : new Date(now.getTime() + 2 * 60 * 60 * 1000);
  const tomorrow = setHourOnDate(now, 1, hour, 0);
  const in3Days = setHourOnDate(now, 3, hour, 0);
  const in1Week = setHourOnDate(now, 7, hour, 0);
  const in1Month = new Date(now.getTime());
  // Clamp the 29th to 31st to the last day of the target month.
  in1Month.setMonth(now.getMonth() + 2, 0);
  in1Month.setDate(Math.min(now.getDate(), in1Month.getDate()));
  in1Month.setHours(hour, 0, 0, 0);
  const someday = setHourOnDate(now, 14, hour, 0);

  return [
    {
      id: "in_1_hour",
      label: "In 1 hour",
      sublabel: formatPresetSublabel(in1Hour),
      iso: in1Hour.toISOString(),
    },
    {
      id: "today_5pm",
      label: today5pm > now ? "Today 5:00 PM" : "In 2 hours",
      sublabel: formatPresetSublabel(todayTarget),
      iso: todayTarget.toISOString(),
    },
    {
      id: "tomorrow",
      label: "Tomorrow",
      sublabel: formatPresetSublabel(tomorrow),
      iso: tomorrow.toISOString(),
    },
    {
      id: "three_days",
      label: "3 days from now",
      sublabel: formatPresetSublabel(in3Days),
      iso: in3Days.toISOString(),
    },
    {
      id: "one_week",
      label: "1 week from now",
      sublabel: formatPresetSublabel(in1Week),
      iso: in1Week.toISOString(),
    },
    {
      id: "one_month",
      label: "1 month from now",
      sublabel: formatPresetSublabel(in1Month),
      iso: in1Month.toISOString(),
    },
    {
      id: "someday",
      label: "In 2 weeks",
      sublabel: formatPresetSublabel(someday),
      iso: someday.toISOString(),
    },
  ];
}

export function formatFollowUpLabel(iso: string | null | undefined): {
  text: string;
  overdue: boolean;
  today: boolean;
} | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const now = new Date();
  const overdue = date.getTime() < now.getTime();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const tomorrow = new Date(now.getTime());
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isTomorrow =
    date.getFullYear() === tomorrow.getFullYear() &&
    date.getMonth() === tomorrow.getMonth() &&
    date.getDate() === tomorrow.getDate();

  const timeText = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (sameDay) {
    return { text: `Today, ${timeText}`, overdue, today: true };
  }
  if (isTomorrow) {
    return { text: `Tomorrow, ${timeText}`, overdue: false, today: false };
  }
  const dateText = date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return { text: `${dateText}, ${timeText}`, overdue, today: false };
}
