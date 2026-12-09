/**
 * Pure DST-safe free-slot calculator for "Copy availability".
 * Subtracts busy timed events from the user's workday window and formats concise text.
 */

export type AvailabilityRange = "today" | "this_week" | "next_7_days" | "next_14_days";

export interface BusyCalendarItem {
  start: string | Date;
  end: string | Date;
  allDay?: boolean;
  cancelled?: boolean;
  declined?: boolean;
  transparent?: boolean;
}

export interface AvailabilityOptions {
  range?: AvailabilityRange;
  timeZone?: string;
  workdayStartHour?: number; // clamped 6..12, default 9
  workdayEndHour?: number;   // clamped 12..22, default 18
  excludeWeekends?: boolean; // default true
  minSlotMinutes?: number;   // default 15
  now?: Date;
}

export interface AvailabilityDay {
  dateKey: string;
  label: string;
  slots: { startLabel: string; endLabel: string; startMs: number; endMs: number }[];
}

function clampHour(v: number | undefined, min: number, max: number, fallback: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(v)));
}

function zonedParts(d: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour) % 24,
    minute: Number(map.minute),
    second: Number(map.second),
  };
}

/** Converts a wall-clock Y/M/D H:M in `timeZone` into an exact UTC epoch ms (DST-safe). */
export function zonedWallClockMs(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): number {
  const guessUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const actual = zonedParts(new Date(guessUtc), timeZone);
  const actualUtc = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, actual.second, 0);
  const offset = actualUtc - guessUtc;
  const corrected = guessUtc - offset;
  // Second pass handles the rare DST fold boundary cleanly.
  const verify = zonedParts(new Date(corrected), timeZone);
  const verifyUtc = Date.UTC(verify.year, verify.month - 1, verify.day, verify.hour, verify.minute, verify.second, 0);
  return corrected - (verifyUtc - Date.UTC(year, month - 1, day, hour, minute, 0, 0));
}

function roundUp15Min(ms: number): number {
  const step = 15 * 60_000;
  return Math.ceil(ms / step) * step;
}

function formatTime(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(ms));
}

function formatDayHeading(midDayMs: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(new Date(midDayMs));
}

function tzLabel(ms: number, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" }).formatToParts(new Date(ms));
    return parts.find((p) => p.type === "timeZoneName")?.value ?? timeZone;
  } catch {
    return timeZone;
  }
}

export function computeAvailability(events: BusyCalendarItem[], opts: AvailabilityOptions = {}): {
  days: AvailabilityDay[];
  text: string;
  timeZone: string;
} {
  const timeZone = opts.timeZone || (typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : "UTC") || "UTC";
  const now = opts.now ?? new Date();
  let startHour = clampHour(opts.workdayStartHour, 6, 12, 9);
  let endHour = clampHour(opts.workdayEndHour, 12, 22, 18);
  if (endHour <= startHour) {
    startHour = 9;
    endHour = 18;
  }
  const excludeWeekends = opts.excludeWeekends !== false;
  const minSlotMs = Math.max(15, opts.minSlotMinutes ?? 15) * 60_000;
  const range = opts.range ?? "next_7_days";

  const todayWall = zonedParts(now, timeZone);
  const startUtcDay = new Date(Date.UTC(todayWall.year, todayWall.month - 1, todayWall.day));
  let numDays = 7;
  if (range === "today") numDays = 1;
  else if (range === "next_14_days") numDays = 14;
  else if (range === "this_week") {
    const dow = startUtcDay.getUTCDay(); // 0=Sun..6=Sat
    numDays = dow === 0 ? 6 : dow <= 5 ? 6 - dow : 1;
  }

  const busy = events
    .filter((e) => !e.allDay && !e.cancelled && !e.declined && !e.transparent)
    .map((e) => ({
      start: e.start instanceof Date ? e.start.getTime() : Date.parse(e.start),
      end: e.end instanceof Date ? e.end.getTime() : Date.parse(e.end),
    }))
    .filter((b) => Number.isFinite(b.start) && Number.isFinite(b.end) && b.end > b.start)
    .sort((a, b) => a.start - b.start);

  const days: AvailabilityDay[] = [];
  const minNowMs = roundUp15Min(now.getTime());

  for (let i = 0; i < numDays; i++) {
    const d = new Date(startUtcDay.getTime() + i * 86_400_000);
    const dow = d.getUTCDay();
    if (excludeWeekends && (dow === 0 || dow === 6)) continue;

    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + 1;
    const day = d.getUTCDate();
    const dateKey = `${y}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

    let winStart = zonedWallClockMs(y, m, day, startHour, 0, timeZone);
    const winEnd = zonedWallClockMs(y, m, day, endHour, 0, timeZone);
    if (i === 0 && minNowMs > winStart) winStart = minNowMs;
    if (winEnd - winStart < minSlotMs) continue;

    // Merge overlapping busy blocks inside this day's window.
    const free: [number, number][] = [];
    let cursor = winStart;
    for (const b of busy) {
      if (b.end <= cursor) continue;
      if (b.start >= winEnd) break;
      if (b.start > cursor) {
        const slotEnd = Math.min(b.start, winEnd);
        if (slotEnd - cursor >= minSlotMs) free.push([cursor, slotEnd]);
      }
      cursor = Math.max(cursor, b.end);
      if (cursor >= winEnd) break;
    }
    if (winEnd - cursor >= minSlotMs) free.push([cursor, winEnd]);
    if (!free.length) continue;

    const midMs = zonedWallClockMs(y, m, day, 12, 0, timeZone);
    days.push({
      dateKey,
      label: formatDayHeading(midMs, timeZone),
      slots: free.map(([s, e]) => ({
        startMs: s,
        endMs: e,
        startLabel: formatTime(s, timeZone),
        endLabel: formatTime(e, timeZone),
      })),
    });
  }

  if (!days.length) {
    return { days: [], text: "", timeZone };
  }

  const startTz = tzLabel(days[0].slots[0].startMs, timeZone);
  const endTz = tzLabel(days[days.length - 1].slots[0].startMs, timeZone);
  const zoneHeader = startTz === endTz ? startTz : timeZone;
  const lines = days.map((d) => `${d.label}: ${d.slots.map((s) => `${s.startLabel} - ${s.endLabel}`).join(", ")}`);
  const text = `Available times (${zoneHeader}):\n${lines.join("\n")}`;
  return { days, text, timeZone };
}
