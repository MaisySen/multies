/**
 * Mnet for Multies: the rules of the workspace Devices page, without React. Grouping by person (you first), online
 * first, the search threshold, who may remove what, how a device's status reads, the add code countdown, and the words
 * for who can use a device and who used it.
 */
import type { MnetGrantKind, MnetLevel, MnetOwnSharing, MnetPlatform, MnetSession, MnetWorkspaceDevice } from "@/web/lib/types";
import { MNET_PEOPLE_QUERY_MAX, mnetRank } from "@/shared/mnet";
import { timeAgo, tz } from "@/web/lib/format";

/** The search box appears once the list is longer than this. */
export const SEARCH_AFTER = 8;
export const showSearch = (count: number) => count > SEARCH_AFTER;

/**
 * What the Share picker asks Multies for: what was typed, only when Multies said there are more people than it listed (a
 * shorter list is searched where it is). Cut to the longest search Multies takes, never inside a character.
 */
export function peopleSearch(typed: string, more: boolean): string {
  if (!more) return "";
  let out = "";
  for (const ch of typed.trim()) {
    if (out.length + ch.length > MNET_PEOPLE_QUERY_MAX) break;
    out += ch;
  }
  return out.trim();
}

export interface DeviceGroup { userId: string; name: string; mine: boolean; devices: MnetWorkspaceDevice[] }

/** Milliseconds since the epoch, or 0 when the device was never seen (or the value is unreadable). Epoch milliseconds are read too. */
export function seenAt(lastSeen: string | number | null | undefined): number {
  if (lastSeen === null || lastSeen === undefined || lastSeen === "") return 0;
  const t = typeof lastSeen === "number" ? lastSeen : Date.parse(lastSeen);
  return Number.isFinite(t) && t > 0 ? t : 0;
}

/** Online first; unknown and offline after it, most recently seen first, then by name. */
export function sortDevices(list: MnetWorkspaceDevice[]): MnetWorkspaceDevice[] {
  const on = (d: MnetWorkspaceDevice) => (d.online === true ? 0 : 1);
  return [...list].sort((a, b) => on(a) - on(b) || seenAt(b.lastSeen) - seenAt(a.lastSeen) || a.deviceName.localeCompare(b.deviceName));
}

/** Devices grouped by person: your own first, then people with a device online, then everyone else, each by name. */
export function groupDevices(devices: MnetWorkspaceDevice[]): DeviceGroup[] {
  const byUser = new Map<string, DeviceGroup>();
  for (const d of devices) {
    let g = byUser.get(d.userId);
    if (!g) byUser.set(d.userId, (g = { userId: d.userId, name: d.userName, mine: false, devices: [] }));
    g.devices.push(d);
    if (d.mine) g.mine = true;
  }
  const anyOnline = (g: DeviceGroup) => (g.devices.some((d) => d.online === true) ? 0 : 1);
  return [...byUser.values()]
    .map((g) => ({ ...g, devices: sortDevices(g.devices) }))
    .sort((a, b) => Number(b.mine) - Number(a.mine) || anyOnline(a) - anyOnline(b) || a.name.localeCompare(b.name));
}

export const PLATFORM_LABEL: Record<MnetPlatform, string> = { android: "Android", ios: "iPhone", windows: "Windows", macos: "Mac", linux: "Linux" };
export const platformLabel = (p: string) => PLATFORM_LABEL[p as MnetPlatform] ?? "Device";

/** Matches a device by its name, its owner or its kind, ignoring case. An empty search matches everything. */
export function filterDevices(devices: MnetWorkspaceDevice[], query: string): MnetWorkspaceDevice[] {
  const q = query.trim().toLowerCase();
  if (!q) return devices;
  return devices.filter((d) => `${d.deviceName}\n${d.userName}\n${platformLabel(d.platform)}`.toLowerCase().includes(q));
}

/** Your own devices always; anyone's when the server says you may (owners and admins). */
export const canRemove = (d: MnetWorkspaceDevice, canRemoveAll: boolean) => d.mine || canRemoveAll;

export type DeviceStatus = { kind: "online" | "unknown" | "offline"; text: string };

/** The words beside the dot, so status never rests on colour alone. */
export function deviceStatus(d: MnetWorkspaceDevice): DeviceStatus {
  if (d.online === true) return { kind: "online", text: "Online" };
  if (d.online === null || d.online === undefined) return { kind: "unknown", text: "Status unavailable" };
  const at = seenAt(d.lastSeen);
  return { kind: "offline", text: at ? `Last seen ${timeAgo(new Date(at))}` : "Offline" };
}

/** The add code countdown: whole seconds left, "4:59" for the screen, and whether the code has run out. */
export function codeClock(expiresAt: number, now: number): { left: number; label: string; expired: boolean } {
  const left = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  return { left, label: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`, expired: left === 0 };
}

/** Spoken form of the countdown for screen readers ("4 minutes 59 seconds"). */
export function clockWords(left: number): string {
  const m = Math.floor(left / 60);
  const s = left % 60;
  const part = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  return m && s ? `${part(m, "minute")} ${part(s, "second")}` : m ? part(m, "minute") : part(s, "second");
}

// --- Who can use a device -----------------------------------------------------------------------------------------

export const LEVEL_LABEL: Record<Exclude<MnetLevel, "none">, string> = { see: "See", view: "View", control: "Control" };
/** Highest last, as the buttons show them. */
export const LEVELS = ["see", "view", "control"] as const;
/** Mnet can't show an iPhone's screen yet. */
export const canBeOpened = (platform: string) => platform !== "ios";
/** "this phone", "this PC": the words for a kind of device inside a sentence. */
export const nounOf = (platform: string) => ({ android: "phone", ios: "iPhone", windows: "PC", macos: "Mac", linux: "computer" })[platform] ?? "device";
export const targetKey = (kind: MnetGrantKind, id: string) => `${kind}:${id}`;

export function targetName(t: { kind: MnetGrantKind; name: string }, workspaceName: string): string {
  if (t.kind === "mine") return "My devices";
  return t.kind === "everyone" ? `Everyone in ${workspaceName}` : t.name || (t.kind === "person" ? "Someone" : "A device");
}

const names = (list: string[]) => (list.length < 3 ? list.join(" and ") : `${list[0]} and ${list.length - 1} others`);

/** One short line on an own device's row. */
export function sharedSummary(d: MnetWorkspaceDevice): string {
  if (!d.sharing) return "";
  const others = d.sharing.grants.filter((g) => g.kind === "person" || g.kind === "everyone");
  const always = d.sharing.always.length ? (d.sharing.paused ? " Always allow is paused." : " Always allow is on.") : "";
  if (!others.length) return (canBeOpened(d.platform) ? "Only you" : "Can open your devices") + (always && `.${always}`);
  const everyone = others.some((g) => g.kind === "everyone");
  return `Shared with ${everyone ? "everyone" : names(others.map((g) => g.name || "someone"))}${always && `.${always}`}`;
}

/** What a level lets someone do, said about them. */
export function levelLine(t: { kind: MnetGrantKind; name: string }, level: Exclude<MnetLevel, "none">, platform: string, workspaceName: string): string {
  const it = `this ${nounOf(platform)}`;
  const who = t.kind === "mine" ? "Your devices" : targetName(t, workspaceName);
  if (level === "see") {
    if (t.kind === "mine") return `Your devices show ${it} in their list. They can't open it.`;
    return t.kind === "device" ? `${who} shows ${it} in its list. It can't open it.` : `${who} can see that ${it} is there. They can't open it.`;
  }
  const what = level === "view" ? `can watch ${it}'s screen.` : `can watch, ${platform === "android" ? "tap" : "click"} and type on ${it}.`;
  return `${who} ${what} Someone there taps Allow each time.`;
}

/** The Always allow entry for exactly this person or device, if the device reported one. */
export const alwaysFor = (s: MnetOwnSharing, kind: MnetGrantKind, id: string) => s.always.find((a) => a.kind === kind && a.id === id) ?? null;
/** Entries with no row of their own (the person or device is covered by everyone or by My devices), so none stays hidden. */
export const alwaysElsewhere = (s: MnetOwnSharing) => s.always.filter((a) => !s.grants.some((g) => g.kind === a.kind && g.id === a.id));
/** A level above the one given cannot be picked here while Always allow is on: giving more is for the device itself. */
export const levelOff = (always: unknown, given: MnetLevel, level: MnetLevel) => !!always && mnetRank(level) > mnetRank(given);

const inZone = (at: number, o: Intl.DateTimeFormatOptions) => new Date(at).toLocaleString("en", { timeZone: tz(), ...o });
const dayKey = (at: number) => inZone(at, { year: "numeric", month: "numeric", day: "numeric" });
export const clockText = (at: number) => inZone(at, { hour: "numeric", minute: "2-digit" }).replace(/\u202f/g, " ").toLowerCase();
/** "Today", "Yesterday", "Tomorrow" or "3 January", in the person's own zone. */
export function dayText(at: number, now: number): string {
  for (const [shift, word] of [[0, "Today"], [-1, "Yesterday"], [1, "Tomorrow"]] as const) if (dayKey(at) === dayKey(now + shift * 86_400_000)) return word;
  return `${inZone(at, { day: "numeric" })} ${inZone(at, { month: "long" })}`;
}
/** When an Always allow ends: "until you turn it off", "until midnight", "until the end of 3 January", "until 4:15 pm tomorrow". */
export function untilText(until: number | null, now: number): string {
  if (until === null) return "until you turn it off";
  if (clockText(until) === "12:00 am") {
    const last = dayText(until - 1, now);
    return last === "Today" ? "until midnight" : `until the end of ${last === "Tomorrow" ? "tomorrow" : last}`;
  }
  const day = dayText(until, now);
  return `until ${clockText(until)}${day === "Today" ? "" : day === "Tomorrow" ? " tomorrow" : ` on ${day}`}`;
}

// --- History ------------------------------------------------------------------------------------------------------

/** A session with no end after this long was cut off without a report, not still going. */
const STILL_GOING_MS = 86_400_000;
export function durationText(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "less than a minute";
  if (min < 60) return min === 1 ? "1 minute" : `${min} minutes`;
  return `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`;
}
export function sessionLine(s: MnetSession, now: number): string {
  const started = Date.parse(s.startedAt);
  if (!s.endedAt) {
    if (now - started < STILL_GOING_MS) return s.level === "control" ? "Controlling now" : "Viewing now";
    return s.level === "control" ? "Controlled" : "Viewed";
  }
  const how = { viewer: "", host: ", stopped here", lost: ", connection lost", permission: ", access ended" }[s.endedBy ?? "viewer"];
  return `${s.level === "control" ? "Controlled" : "Viewed"} · ${durationText(Date.parse(s.endedAt) - started)}${how}`;
}
/** Newest first, under one heading for each day. */
export function historyDays(sessions: MnetSession[], now: number): { day: string; sessions: MnetSession[] }[] {
  const days: { day: string; sessions: MnetSession[] }[] = [];
  for (const s of [...sessions].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))) {
    const day = dayText(Date.parse(s.startedAt), now);
    if (days[days.length - 1]?.day !== day) days.push({ day, sessions: [] });
    days[days.length - 1].sessions.push(s);
  }
  return days;
}
