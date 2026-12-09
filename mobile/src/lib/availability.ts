/**
 * Pure Hermes-safe free-slot availability formatter for mobile Calendar and Compose.
 */

export interface MobileBusyEvent {
  start: string;
  end: string;
  allDay?: boolean;
  cancelled?: boolean;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function fmtClock(ms: number): string {
  const d = new Date(ms);
  const h24 = d.getHours();
  const m = d.getMinutes();
  const ap = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 || 12;
  return `${h12}:${String(m).padStart(2, "0")} ${ap}`;
}

export function formatMobileAvailability(
  events: MobileBusyEvent[],
  opts: { days?: number; startHour?: number; endHour?: number; now?: Date } = {},
): string {
  const now = opts.now ?? new Date();
  const daysCount = Math.min(14, Math.max(1, opts.days ?? 7));
  const startHour = opts.startHour ?? 9;
  const endHour = opts.endHour ?? 18;
  const minSlotMs = 15 * 60_000;
  const minNow = Math.ceil(now.getTime() / minSlotMs) * minSlotMs;

  const busy = events
    .filter((e) => !e.allDay && !e.cancelled)
    .map((e) => ({ start: Date.parse(e.start), end: Date.parse(e.end) }))
    .filter((b) => Number.isFinite(b.start) && Number.isFinite(b.end) && b.end > b.start)
    .sort((a, b) => a.start - b.start);

  const lines: string[] = [];
  for (let i = 0; i < daysCount; i++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    const dow = day.getDay();
    if (dow === 0 || dow === 6) continue;
    let winStart = new Date(day.getFullYear(), day.getMonth(), day.getDate(), startHour, 0, 0, 0).getTime();
    const winEnd = new Date(day.getFullYear(), day.getMonth(), day.getDate(), endHour, 0, 0, 0).getTime();
    if (i === 0 && minNow > winStart) winStart = minNow;
    if (winEnd - winStart < minSlotMs) continue;

    const free: [number, number][] = [];
    let cur = winStart;
    for (const b of busy) {
      if (b.end <= cur) continue;
      if (b.start >= winEnd) break;
      if (b.start > cur) {
        const end = Math.min(b.start, winEnd);
        if (end - cur >= minSlotMs) free.push([cur, end]);
      }
      cur = Math.max(cur, b.end);
      if (cur >= winEnd) break;
    }
    if (winEnd - cur >= minSlotMs) free.push([cur, winEnd]);
    if (!free.length) continue;

    const slots = free.map(([s, e]) => `${fmtClock(s)} - ${fmtClock(e)}`).join(", ");
    lines.push(`${WEEKDAYS[dow]}, ${MONTHS[day.getMonth()]} ${day.getDate()}: ${slots}`);
  }
  return lines.length ? `Available times:\n${lines.join("\n")}` : "";
}
