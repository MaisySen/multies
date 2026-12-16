/**
 * Mnet for Multies: the browser side of the /api/mnet routes and the links the Mnet app opens. Plain functions only (no
 * React), so the pages stay thin and the rules here are unit tested on their own.
 */
import { api } from "./api";
import type { MnetAddCode, MnetAuthorizationBody, MnetDecision, MnetEnrollmentRemoved, MnetLaunchInfo, MnetPrepared, MnetWorkspaceDevices } from "./types";
import { MNET_ANDROID_REDIRECT, MNET_APP_ADD_URL, MNET_DEVICE_NAME_MAX, MNET_PLAY_URL, mnetDeviceNameOk } from "@/shared/mnet";

/** The Mnet app on Google Play (the same address the server and the app use). */
export { MNET_PLAY_URL };

/** Typed calls for the Mnet routes. Every read is new: callers keep their own per-mount query keys. */
export const mnetApi = {
  workspaceDevices: (workspaceId: string) => api.get<MnetWorkspaceDevices>(`/mnet/workspace-devices?workspaceId=${encodeURIComponent(workspaceId)}`),
  removeEnrollment: (id: string) => api.del<MnetEnrollmentRemoved>(`/mnet/enrollments/${encodeURIComponent(id)}`),
  createAddCode: (workspaceId: string) => api.post<MnetAddCode>("/mnet/add-codes", { workspaceId }),
  launchInfo: (query: string) => api.get<MnetLaunchInfo>(`/mnet/authorize?${query}`),
  prepare: (body: MnetAuthorizationBody) => api.post<MnetPrepared>("/mnet/authorizations", body),
  decide: (id: string, decision: "allow" | "decline") => api.post<MnetDecision>(`/mnet/authorizations/${encodeURIComponent(id)}/decision`, { decision }),
};

/** An add code as the public page accepts it from ?c=. Anything else shows the "missing its code" state. */
export const ADD_CODE = /^[A-Za-z0-9_-]{8,128}$/;

/** The link the Open in Mnet button follows on the public add page. */
export function mnetAddLink(code: string): string {
  return `${MNET_APP_ADD_URL}?c=${encodeURIComponent(code)}`;
}

/**
 * The only places an approval may send the browser back to: the Android app's callback, or the desktop app's loopback
 * listener (the same shape the server accepts). Anything else is refused, so a bad answer can never redirect elsewhere.
 */
export function isMnetReturn(url: string): boolean {
  if (url.startsWith(`${MNET_ANDROID_REDIRECT}?`) && !/[#\s]/.test(url)) return true;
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
export function returnToMnet(url: string, env: { assign: (url: string) => void; later: (fn: () => void, ms: number) => unknown }, onStay: () => void): boolean {
  if (!isMnetReturn(url)) return false;
  env.assign(url);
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
