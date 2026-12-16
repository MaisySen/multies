/**
 * Shared Phone-First CRM & Lead Core contracts (Privyr C1-C9 / I1-I11).
 * Pure helpers with zero server-only imports so both API and web UI can use them.
 */

export type LeadState =
  | "RECEIVED"
  | "DEDUPED_NEW"
  | "DEDUPED_MERGED"
  | "DEDUPE_REVIEW"
  | "ASSIGNED"
  | "CONTACTED"
  | "ENGAGED"
  | "ARCHIVED";

export type DedupeOutcome = "NEW" | "MERGED" | "REVIEW";

export type ConsentChannel = "whatsapp" | "sms" | "email" | "call" | "all";

export type ConsentStatus = "GRANTED" | "DENIED";

export type ConsentMethod =
  | "web_form"
  | "sms"
  | "phone_ivr"
  | "in_person"
  | "paper"
  | "inbound_opt_out"
  | "other";

export interface WorkingHoursWindow {
  /** Day of week numbers: 0 = Sun through 6 = Sat. */
  days: number[];
  /** Start hour in 24h local time (0..23). */
  startHour: number;
  /** End hour in 24h local time (1..24). */
  endHour: number;
}

export interface LeadIntakeInput {
  source: string;
  externalEventId: string;
  name?: string;
  email?: string | null;
  phone?: string | null;
  defaultCountryCode?: string;
  whatsappId?: string | null;
  notes?: string;
  sourceRef?: string | null;
  subteamId?: string | null;
  payload?: Record<string, unknown>;
  consent?: {
    channel: ConsentChannel;
    method: ConsentMethod;
    sourceRef?: string;
  };
  receivedAt?: Date;
}

export const OPT_OUT_RE = /^\s*(stop|unsubscribe|opt\s*out|cancel|end|quit)\b/i;

/**
 * Normalizes a phone string into E.164 (`+<digits>`, 7..15 digits) or returns null.
 * Strips spaces, dashes, parentheses, and dots; preserves leading `+`; handles `00`
 * international prefix; strips leading `0` and prepends `+<defaultCountryCode>` for
 * national numbers.
 */
export function normalizePhoneE164(
  raw: string | null | undefined,
  defaultCountryCode = "61",
): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const cleaned = trimmed.replace(/[\s\-().]+/g, "");
  if (!cleaned) return null;

  const cc = defaultCountryCode.replace(/\D/g, "");
  let digits: string;

  if (cleaned.startsWith("+")) {
    digits = cleaned.slice(1);
    if (!/^\d+$/.test(digits)) return null;
  } else if (cleaned.startsWith("00")) {
    digits = cleaned.slice(2);
    if (!/^\d+$/.test(digits)) return null;
  } else {
    if (!/^\d+$/.test(cleaned)) return null;
    if (cleaned.startsWith("0")) {
      const national = cleaned.replace(/^0+/, "");
      if (national.length < 6) return null;
      digits = cc + national;
    } else {
      if (cleaned.length < 6) return null;
      if (cc && cleaned.startsWith(cc) && cleaned.length >= cc.length + 7) {
        digits = cleaned;
      } else {
        digits = cc + cleaned;
      }
    }
  }

  if (!/^[1-9]\d{6,14}$/.test(digits)) return null;
  return `+${digits}`;
}

const WEEKDAY_TO_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/**
 * Checks whether `now` falls within a member's configured working hours window in `timezone`.
 * Returns `true` when `hours` is null, undefined, or has no days configured.
 */
export function isWithinWorkingHours(
  now: Date,
  timezone: string,
  hours: WorkingHoursWindow | null | undefined,
): boolean {
  if (!hours || !Array.isArray(hours.days) || hours.days.length === 0) {
    return true;
  }

  const formatParts = (tz: string) =>
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      weekday: "short",
      hour: "numeric",
      minute: "numeric",
      hourCycle: "h23",
    }).formatToParts(now);

  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = formatParts(timezone || "UTC");
  } catch {
    parts = formatParts("UTC");
  }

  const weekdayText = parts.find((p) => p.type === "weekday")?.value ?? "";
  const hourRaw = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const minuteRaw = Number(parts.find((p) => p.type === "minute")?.value ?? "0");

  const day = WEEKDAY_TO_INDEX[weekdayText];
  if (day === undefined) return true;
  if (!hours.days.includes(day)) return false;

  const hour = Number.isFinite(hourRaw) ? hourRaw % 24 : 0;
  const minute = Number.isFinite(minuteRaw) ? minuteRaw : 0;
  const currentMinutes = hour * 60 + minute;
  const startMinutes = hours.startHour * 60;
  const endMinutes = hours.endHour * 60;

  if (hours.startHour <= hours.endHour) {
    return currentMinutes >= startMinutes && currentMinutes < endMinutes;
  }
  // Overnight shift (e.g. 22:00 to 06:00).
  return currentMinutes >= startMinutes || currentMinutes < endMinutes;
}
