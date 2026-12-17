/**
 * Mnet for Multies: shapes shared by the server (src/server/services/mnet*.ts) and the web pages. The server's
 * answers are typed against these, so a change here that the server does not follow fails the typecheck.
 */

/** The only return address the Mnet phone apps (Android and iPhone) may use. */
export const MNET_PHONE_REDIRECT = "mnet://multies/callback";
/** The Mnet Android app's package. On Android, links into the app name it so no other app can catch them. */
export const MNET_ANDROID_PACKAGE = "au.fintex.mnet";
/** Where the "Add a device" page sends someone who does not have Mnet yet. */
export const MNET_PLAY_URL = `https://play.google.com/store/apps/details?id=${MNET_ANDROID_PACKAGE}`;
/** The app link an add code opens: `mnet://multies/add?c=<code>`. */
export const MNET_APP_ADD_URL = "mnet://multies/add";
/** How long an add code lasts, in seconds. */
export const MNET_ADD_CODE_SECONDS = 300;
/** Device names: 1 to 40 characters after trimming. */
export const MNET_DEVICE_NAME_MAX = 40;

export type MnetPlatform = "linux" | "windows" | "macos" | "android" | "ios";
export type MnetCapability = "list" | "enroll";

// --- Who can use a device ------------------------------------------------------------------------------------------

/** What someone may do with a device, lowest first. `see`: it is in their list. `view`: watch. `control`: watch, tap and type. */
export const MNET_LEVELS = ["none", "see", "view", "control"] as const;
export type MnetLevel = (typeof MNET_LEVELS)[number];
export type MnetGrantKind = "mine" | "device" | "person" | "everyone";
export const mnetRank = (level: MnetLevel) => MNET_LEVELS.indexOf(level);
/** People and devices one device may be shared with. */
export const MNET_MAX_GRANTS = 50;
/** History and notices are kept this long. */
export const MNET_HISTORY_DAYS = 90;
/** Shown in history and notices in place of a person whose account is gone. */
export const MNET_FORMER_MEMBER = "Former member";
/** Mnet can't show an iPhone's screen yet, whatever its grants say. */
export const mnetCap = (platform: string, level: MnetLevel): MnetLevel => (platform === "ios" && mnetRank(level) > 1 ? "see" : level);

/** `id` is empty for `mine` and `everyone`. */
export interface MnetGrant { kind: MnetGrantKind; id: string; level: Exclude<MnetLevel, "none"> }
/** A device's own copy of an Always allow entry. `until` is Unix milliseconds, null until turned off. Display only. */
export interface MnetAlways { kind: "device" | "person"; id: string; level: "view" | "control"; until: number | null }
/** What Mnet control gets for a device: in service/check, and at POST /api/multies/sharing after a change. */
export interface MnetSharing {
  rev: number;
  deviceName: string;
  grants: MnetGrant[];
  alwaysAllowed: boolean;
  alwaysStop: number;
  always: MnetAlways[];
  paused: boolean;
}
/** The same for the Devices page, on the person's own devices only. `name` is empty for `mine` and `everyone`. */
export interface MnetOwnSharing {
  rev: number;
  grants: (MnetGrant & { name: string })[];
  always: (MnetAlways & { name: string })[];
  paused: boolean;
}
/** GET and PUT /api/mnet/policy?workspaceId=. Both only ever make things stricter than the defaults (true, "none"), or show that a device exists. */
export interface MnetPolicy { alwaysAllowed: boolean; fresh: "none" | "see" }
/**
 * GET /api/mnet/people?workspaceId=&q= : the first 500 by name, never the caller. `more` when there are others: `q` (part
 * of a name, at most 100 characters) finds them.
 */
export interface MnetPeople { people: { id: string; name: string }[]; more?: true }
/** The longest search for a person, in UTF-16 code units (what the server counts). */
export const MNET_PEOPLE_QUERY_MAX = 100;
export type MnetEndedBy = "viewer" | "host" | "lost" | "permission";
/** GET /api/mnet/enrollments/:id/sessions (own devices, newest 100). Times are ISO 8601. */
export interface MnetSession {
  id: string;
  /** The person, or "Former member" once their account is gone. */
  viewer: string;
  viewerDevice: string;
  /** The viewer used one of the owner's own devices. */
  own: boolean;
  /** `control` when they controlled at any time. */
  level: "view" | "control";
  /** Opened without asking. */
  unattended: boolean;
  startedAt: string;
  endedAt: string | null;
  endedBy: MnetEndedBy | null;
}

/** C0 and C1 controls, the Arabic letter mark, LRM/RLM, line and paragraph separators, embeddings, overrides and isolates. */
const UNSAFE_NAME_POINTS: readonly (readonly [number, number])[] = [[0x00, 0x1f], [0x7f, 0x9f], [0x61c, 0x61c], [0x200e, 0x200f], [0x2028, 0x202e], [0x2066, 0x2069]];

/**
 * True when a device name is acceptable after trimming: 1 to 40 characters, no control characters, no line or
 * paragraph separators and no bidirectional overrides (which could make a name read differently from what it is).
 */
export function mnetDeviceNameOk(name: string): boolean {
  const points = [...name].map((ch) => ch.codePointAt(0) ?? 0);
  return points.length >= 1 && points.length <= MNET_DEVICE_NAME_MAX && !points.some((p) => UNSAFE_NAME_POINTS.some(([a, b]) => p >= a && p <= b));
}

/** A name for a device that did not send one. */
export function mnetDefaultDeviceName(platform: MnetPlatform): string {
  return { android: "Android phone", ios: "iPhone", windows: "Windows PC", macos: "Mac", linux: "Linux computer" }[platform];
}

// --- GET /api/mnet/authorize?... (the Allow page) ---------------------------------------------------------------

/** The launch request echoed back as parsed. POST it to /api/mnet/authorizations with `workspaceId` (and an edited `deviceName`). */
export interface MnetLaunchRequest {
  redirectUri: string;
  deviceKey: string;
  challenge: string;
  state: string;
  platform: MnetPlatform;
  capability: MnetCapability;
  deviceName?: string;
}

export interface MnetLaunchInfo {
  request: MnetLaunchRequest;
  /** The signed-in person. */
  email: string;
  name: string;
  /** Eligible workspaces, the session's current workspace first. */
  workspaces: { id: string; name: string }[];
  truncated: boolean;
  /** `["enroll"]` joins the workspace's network; `["list"]` is the older desktop device list. */
  capabilities: MnetCapability[];
  /** The trimmed name the device suggested, or null. */
  deviceName: string | null;
  /**
   * Enroll launches: the workspace to preselect. The only one offered when there is one; with several, the one where
   * this person last enrolled this same device, if it is still offered; otherwise null and nothing is preselected (the
   * person picks one before Allow). Never derived from anyone else's devices.
   */
  suggestedWorkspaceId?: string | null;
  inputAuthorized: false;
}

/** POST /api/mnet/authorizations (201). */
export interface MnetPrepared {
  id: string;
  audience: "mnet";
  request: MnetLaunchRequest;
  capabilities: MnetCapability[];
  deviceName: string | null;
  inputAuthorized: false;
  expiresIn: number;
}

/** POST /api/mnet/authorizations/:id/decision. Navigate to `redirectTo` in both cases. */
export type MnetDecision =
  | { code: string; redirectTo: string; expiresIn: number; state: string; audience: "mnet" }
  | { declined: true; redirectTo: string };

// --- Devices page -------------------------------------------------------------------------------------------------

export interface MnetWorkspaceDevice {
  /** The enrollment id. DELETE /api/mnet/enrollments/:id removes it. */
  id: string;
  deviceName: string;
  platform: MnetPlatform;
  userId: string;
  userName: string;
  /** This device belongs to the signed-in person. */
  mine: boolean;
  /** null when Mnet could not be asked (show no dot, not "offline"). */
  online: boolean | null;
  /** ISO 8601 time Mnet last heard from the device, or null when unknown. */
  lastSeen: string | null;
  /** The signed-in person may see it: it is theirs, or its owner shared it. False only for owners and admins, who can remove it. */
  shared: boolean;
  /** Someone else's device: what it lets the signed-in person do. */
  access?: MnetLevel;
  /** The signed-in person's own device: who can use it. */
  sharing?: MnetOwnSharing;
  /** Own device that nobody has confirmed yet: when it joined (ISO 8601). */
  unconfirmedSince?: string;
}

/** GET /api/mnet/workspace-devices?workspaceId=... */
export interface MnetWorkspaceDevices {
  devices: MnetWorkspaceDevice[];
  /** The signed-in person is an owner or admin of this workspace and may remove anyone's device. */
  canRemoveAll: boolean;
  /** More than 100 devices; only the first 100 are listed. */
  truncated: boolean;
}

/** DELETE /api/mnet/enrollments/:id */
export interface MnetEnrollmentRemoved { removed: true }

/** POST /api/mnet/add-codes {workspaceId} (201). `url` is the page the QR code opens. */
export interface MnetAddCode { code: string; expiresIn: number; url: string }

// --- Server to server (Mnet control only, never the browser) -------------------------------------------------------

/** POST /api/mnet/service/exchange and /service/redeem. */
export interface MnetEnrollmentResult {
  enrollmentId: string;
  userId: string;
  userName: string;
  workspaceId: string;
  workspaceName: string;
  deviceKey: string;
  deviceName: string;
  platform: MnetPlatform;
  role: string;
}

/** POST /api/mnet/service/check. Unknown ids come back with allowed false and null fields. */
export interface MnetCheckResult {
  id: string;
  allowed: boolean;
  userId: string | null;
  userName: string | null;
  workspaceId: string | null;
  role: string | null;
  /** Only when allowed is true. */
  sharing?: MnetSharing;
}

/** One session in a device view. Times are Unix milliseconds, 0 while it has not ended. */
export interface MnetViewSession {
  id: string; viewer: string; viewerDevice: string; level: "view" | "control"; unattended: boolean;
  startedMs: number; endedMs: number; endedBy: MnetEndedBy | "";
}
export type MnetNotice =
  | { kind: "opened"; session: MnetViewSession; device: string }
  | { kind: "joined"; id: string; name: string; atMs: number };
/**
 * POST /api/mnet/service/device, every op. Mnet control turns the names into snake_case and each `deviceKey` (the
 * SHA-256 of the device's public key, all Multies knows) into that device's `pubkey`. While the device itself is new
 * and not confirmed, `history`, `notices` and every `deviceKey` are left out.
 */
export interface MnetDeviceView {
  device: { id: string; name: string; platform: MnetPlatform };
  grants: (MnetGrant & { name: string })[];
  people: { id: string; name: string }[];
  devices: { id: string; name: string; platform: MnetPlatform; deviceKey?: string }[];
  policy: { alwaysAllowed: boolean };
  alwaysStop: number;
  history?: MnetViewSession[];
  notices?: MnetNotice[];
}
