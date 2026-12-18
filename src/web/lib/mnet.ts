/**
 * Mnet for Multies: the browser side of the /api/mnet routes and the links the Mnet app opens. Plain functions only (no
 * React), so the pages stay thin and the rules here are unit tested on their own.
 */
import { api } from "./api";
import type {
  MnetAddCode, MnetAuthorizationBody, MnetDecision, MnetEnrollmentRemoved, MnetGrantKind, MnetLaunchInfo, MnetLevel, MnetOwnSharing, MnetPeople,
  MnetPolicy, MnetPrepared, MnetSession, MnetWorkspaceDevices,
} from "./types";
import { MNET_ANDROID_PACKAGE, MNET_PHONE_REDIRECT, MNET_APP_ADD_URL, MNET_DEVICE_NAME_MAX, MNET_PLAY_URL, mnetDeviceNameOk } from "@/shared/mnet";

/** The Mnet app on Google Play (the same address the server and the app use). */
export { MNET_PLAY_URL };

/** Typed calls for the Mnet routes. Every read is new: callers keep their own per-mount query keys. */
export const mnetApi = {
  workspaceDevices: (workspaceId: string) => api.get<MnetWorkspaceDevices>(`/mnet/workspace-devices?workspaceId=${encodeURIComponent(workspaceId)}`),
  removeEnrollment: (id: string) => api.del<MnetEnrollmentRemoved>(`/mnet/enrollments/${encodeURIComponent(id)}`),
  /** `none` takes the access away. Answers who can use the device now. */
  setGrant: (id: string, g: { kind: MnetGrantKind; targetId: string; level: MnetLevel }) => api.put<MnetOwnSharing>(`/mnet/enrollments/${encodeURIComponent(id)}/grants`, g),
  rename: (id: string, deviceName: string) => api.patch<{ deviceName: string }>(`/mnet/enrollments/${encodeURIComponent(id)}`, { deviceName }),
  stopAlways: (id: string) => api.post<MnetOwnSharing>(`/mnet/enrollments/${encodeURIComponent(id)}/stop-always`),
  confirmDevice: (id: string) => api.post<{ confirmed: true }>(`/mnet/enrollments/${encodeURIComponent(id)}/confirm`),
  sessions: (id: string) => api.get<{ sessions: MnetSession[] }>(`/mnet/enrollments/${encodeURIComponent(id)}/sessions`),
  /** The first 500 by name; `q`, part of a name, finds the others when `more` says there are. */
  people: (workspaceId: string, q = "") => api.get<MnetPeople>(`/mnet/people?workspaceId=${encodeURIComponent(workspaceId)}${q ? `&q=${encodeURIComponent(q)}` : ""}`),
  policy: (workspaceId: string) => api.get<MnetPolicy>(`/mnet/policy?workspaceId=${encodeURIComponent(workspaceId)}`),
  setPolicy: (workspaceId: string, p: MnetPolicy) => api.put<MnetPolicy>(`/mnet/policy?workspaceId=${encodeURIComponent(workspaceId)}`, p),
  createAddCode: (workspaceId: string) => api.post<MnetAddCode>("/mnet/add-codes", { workspaceId }),
  launchInfo: (query: string) => api.get<MnetLaunchInfo>(`/mnet/authorize?${query}`),
  prepare: (body: MnetAuthorizationBody) => api.post<MnetPrepared>("/mnet/authorizations", body),
  decide: (id: string, decision: "allow" | "decline") => api.post<MnetDecision>(`/mnet/authorizations/${encodeURIComponent(id)}/decision`, { decision }),
};

/** An add code as the public page accepts it from ?c=. Anything else shows the "missing its code" state. */
export const ADD_CODE = /^[A-Za-z0-9_-]{8,128}$/;

/** The app link for an add code (mnet://). Pages show it through mnetAddHref, which keeps it to Mnet on Android. */
export function mnetAddLink(code: string): string {
  return `${MNET_APP_ADD_URL}?c=${encodeURIComponent(code)}`;
}

/** This browser's user agent, or "" where there is none (server rendering, tests). */
export function browserAgent(): string {
  return typeof navigator !== "undefined" && typeof navigator.userAgent === "string" ? navigator.userAgent : "";
}

/** Android browsers (Chrome, Samsung Internet and the rest) all name Android in the user agent. */
export function isAndroidBrowser(userAgent: string): boolean {
  return /\bAndroid\b/i.test(userAgent);
}

/** iPhones name themselves in the user agent. There is no Mnet in Google Play for them. */
export function isIPhoneBrowser(userAgent = browserAgent()): boolean {
  return /\biPhone\b/.test(userAgent);
}

/**
 * How a page opens Mnet. On Android any app may register the mnet scheme, so an mnet:// link becomes an intent:// link
 * that names Mnet's package: only Mnet can receive it, and the query (state, workspace, code) is carried over exactly.
 * `fallback` is where the browser goes when Mnet is not installed. Other browsers, and any link that is not an mnet://
 * link (the desktop loopback), are unchanged. The server's return address binding is not affected.
 */
export function mnetHref(url: string, userAgent = browserAgent(), fallback?: string): string {
  if (!isAndroidBrowser(userAgent) || !url.startsWith("mnet://") || /[#\s]/.test(url)) return url;
  const extras = ["scheme=mnet", `package=${MNET_ANDROID_PACKAGE}`];
  if (fallback) extras.push(`S.browser_fallback_url=${encodeURIComponent(fallback)}`);
  return `intent://${url.slice("mnet://".length)}#Intent;${extras.join(";")};end`;
}

/** The Open in Mnet link for an add code: Mnet only on Android, with Google Play when Mnet is not installed. */
export function mnetAddHref(code: string, userAgent = browserAgent()): string {
  return mnetHref(mnetAddLink(code), userAgent, MNET_PLAY_URL);
}

/**
 * The only places an approval may send the browser back to: the phone app's callback, or the desktop app's loopback
 * listener (the same shape the server accepts). Anything else is refused, so a bad answer can never redirect elsewhere.
 */
export function isMnetReturn(url: string): boolean {
  if (url.startsWith(`${MNET_PHONE_REDIRECT}?`) && !/[#\s]/.test(url)) return true;
  const m = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})\/mnet\/callback\?[^#\s]*$/.exec(url);
  return !!m && Number(m[1]) >= 1024 && Number(m[1]) <= 65535;
}

/** The decline link for a launch: its own callback with the state and access_denied, as Mnet expects. */
export function declineLink(redirectUri: string, state: string): string {
  const target = new URL(redirectUri);
  target.searchParams.set("state", state);
  target.searchParams.set("error", "access_denied");
  return target.href;
}

/** How long the page waits after sending the browser to Mnet before offering the Return to Mnet button. */
export const RETURN_FALLBACK_MS = 1500;

/**
 * Sends the browser back to the Mnet app. A custom scheme (mnet://) can be ignored by the browser, for example when
 * the app took longer than the tap's grace period, so the page offers a Return to Mnet link after a short wait.
 * Returns false (and goes nowhere) for an address that is not an Mnet callback.
 */
export function returnToMnet(url: string, env: { assign: (url: string) => void; later: (fn: () => void, ms: number) => unknown; userAgent?: string }, onStay: () => void): boolean {
  if (!isMnetReturn(url)) return false;
  env.assign(mnetHref(url, env.userAgent));
  env.later(onStay, RETURN_FALLBACK_MS);
  return true;
}

/** Remove then read again, whatever the removal answered: the list always comes from the server, never a guess. */
export async function removeAndRefresh(id: string, deps: { remove: (id: string) => Promise<unknown>; refresh: () => Promise<unknown> }): Promise<void> {
  try {
    await deps.remove(id);
  } finally {
    await deps.refresh().catch(() => undefined);
  }
}

/**
 * A device name as the launch and the approval accept it: 1 to 40 characters once trimmed, with no control characters,
 * line separators or direction overrides (which could make a name read differently from what it is).
 */
export function deviceNameProblem(name: string): string | null {
  const t = name.normalize("NFC").trim();
  if (!t) return "Enter a name for this device.";
  if ([...t].length > MNET_DEVICE_NAME_MAX) return `Use ${MNET_DEVICE_NAME_MAX} characters or fewer.`;
  // The same rule the server applies (src/shared/mnet.ts).
  if (!mnetDeviceNameOk(t)) return "Use letters, numbers and spaces.";
  return null;
}
