/**
 * Mnet for Multies: the rules of the workspace Devices page, without React. Grouping by person (you first), online
 * first, the search threshold, who may remove what, how a device's status reads and the add code countdown.
 */
import type { MnetPlatform, MnetWorkspaceDevice } from "@/web/lib/types";
import { timeAgo } from "@/web/lib/format";

/** The search box appears once the list is longer than this. */
export const SEARCH_AFTER = 8;
export const showSearch = (count: number) => count > SEARCH_AFTER;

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
