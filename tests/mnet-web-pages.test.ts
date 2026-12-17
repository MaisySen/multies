/**
 * Mnet for Multies, the web pages rendered: the workspace Devices list (groups, order, remove buttons, unknown status,
 * search, empty state), the Add a device dialog through its countdown, the public /mnet/add page (no API calls, the
 * right links, registered as a public page), the Allow page for enroll launches (one workspace or several, the plain
 * words) next to the unchanged list only approval, the Return to Mnet fallback, and fresh reads after a remount.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import type { Me, MnetLaunchInfo, MnetOwnSharing, MnetSession, MnetWorkspaceDevice, MnetWorkspaceDevices } from "@/web/lib/types";
import { HistoryList, ManageDeviceDialog, SharePickerView, WorkspaceSettings } from "@/web/pages/app/devices-manage";
import { DevicesPage, DevicesRoute, DevicesView, removeWording } from "@/web/pages/app/devices";
import { AddDeviceBody, problemText } from "@/web/pages/app/devices-add";
import { MnetAddPage } from "@/web/pages/mnet-add";
import { EnrollApproval, EnrollFinished, initialDeviceName, isEnrollLaunch, ListApproval, MnetAuthorizePage } from "@/web/pages/mnet-authorize";
import { ApiError } from "@/web/lib/api";
import { qk } from "@/web/lib/queries";
import { isKnownPage } from "@/shared/known-routes";
import { signInDestination } from "@/web/lib/pending-invite";
import { metaFor } from "@/web/components/seo-meta";
import { SECTIONS_P1, SECTIONS_P2, visibleIn } from "@/shared/nav-menu";
import { panesFor, SETTINGS_GROUPS } from "@/web/pages/app/settings-nav";
import { PALETTE_PAGES } from "@/web/lib/palette-registry";

const NOW = Date.parse("2026-12-15T10:00:00Z");
const html = (el: ReactElement, url = "/", client: QueryClient | null = new QueryClient()) => {
  const routed = createElement(MemoryRouter, { initialEntries: [url] }, el);
  return renderToString(client ? createElement(QueryClientProvider, { client }, routed) : routed);
};
/** The words a person sees: tags, attributes and entities out. */
const text = (h: string) => h.replace(/<[^>]*>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, "\"").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const JARGON = /\b(server|key|keys|relay|peer|peers|address|addresses)\b/i;
const order = (h: string) => [...h.matchAll(/data-device-id="([^"]+)"/g)].map((m) => m[1]);

const dev = (over: Partial<MnetWorkspaceDevice>): MnetWorkspaceDevice => ({
  id: "e1", deviceName: "Device", platform: "android", userId: "u1", userName: "Person One", mine: false, online: false, lastSeen: null, shared: true, ...over,
});
const list = (devices: MnetWorkspaceDevice[], canRemoveAll = false): MnetWorkspaceDevices => ({ devices, canRemoveAll, truncated: false });
const nothing = () => {};
const view = (data: MnetWorkspaceDevices, query = "", role = "member") => html(createElement(DevicesView, { data, workspaceName: "Sample Team", role, query, onQuery: nothing, onAdd: nothing, onRemove: nothing, onManage: nothing, onConfirm: nothing }));

const team = [
  dev({ id: "amy-laptop", deviceName: "Amy laptop", platform: "windows", userId: "amy", userName: "Amy Example", online: false, lastSeen: new Date(NOW - 2 * 3_600_000).toISOString() }),
  dev({ id: "my-old", deviceName: "Old tablet", platform: "android", userId: "me", userName: "Me Example", mine: true, online: false, lastSeen: new Date(NOW - 86_400_000).toISOString() }),
  dev({ id: "zed-phone", deviceName: "Zed phone", platform: "android", userId: "zed", userName: "Zed Example", online: true }),
  dev({ id: "my-phone", deviceName: "My phone", platform: "android", userId: "me", userName: "Me Example", mine: true, online: true }),
  dev({ id: "bo-mac", deviceName: "Bo Mac", platform: "macos", userId: "bo", userName: "Bo Example", online: null }),
];

afterEach(() => vi.useRealTimers());

describe("Devices page list", () => {
  it("groups by person with your devices first and labelled as yours, online first", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const h = view(list(team));
    expect(order(h)).toEqual(["my-phone", "my-old", "zed-phone", "amy-laptop", "bo-mac"]);
    const words = text(h);
    expect(words.indexOf("Me Example You")).toBeGreaterThanOrEqual(0);
    expect(words.indexOf("Me Example You")).toBeLessThan(words.indexOf("Zed Example"));
    expect(words).toContain("Online");
    expect(words).toContain("Last seen 2h ago");
    expect(words).toContain("Last seen 1d ago");
  });

  it("shows Remove on your own devices only, and on everyone's for owners and admins", () => {
    const mine = view(list(team, false));
    expect([...mine.matchAll(/aria-label="Remove ([^"]+)"/g)].map((m) => m[1]).sort()).toEqual(["My phone", "Old tablet"]);
    const admin = view(list(team, true));
    expect([...admin.matchAll(/aria-label="Remove ([^"]+)"/g)].map((m) => m[1]).sort()).toEqual(["Amy laptop", "Bo Mac", "My phone", "Old tablet", "Zed phone"]);
  });

  it("names the exact device and what happens in the remove confirmation", () => {
    expect(removeWording(team[3], "Sample Team")).toBe("It stops reaching Sample Team right away. You can add it again at any time.");
    expect(removeWording(team[0], "Sample Team")).toBe("It stops reaching Sample Team right away. Amy Example can add it again if they still need it.");
  });

  it("says Status unavailable (not offline) when Mnet could not say, in words beside the dot", () => {
    const h = view(list([dev({ id: "x", deviceName: "Unknown laptop", platform: "linux", online: null, lastSeen: new Date(NOW - 60_000).toISOString() })]));
    const words = text(h);
    expect(words).toContain("Status unavailable");
    expect(words).not.toMatch(/Offline|Last seen/);
    expect(h).toContain('data-status="unknown"');
  });

  it("shows the search box only above 8 devices", () => {
    const eight = Array.from({ length: 8 }, (_, i) => dev({ id: `d${i}`, deviceName: `Device ${i}`, userId: `u${i}`, userName: `Person ${i}` }));
    expect(view(list(eight))).not.toContain('data-testid="mnet-devices-search"');
    expect(view(list([...eight, dev({ id: "d8", deviceName: "Device 8", userId: "u8", userName: "Person 8" })]))).toContain('data-testid="mnet-devices-search"');
  });

  it("filters by the search and says when nothing matches", () => {
    const many = Array.from({ length: 9 }, (_, i) => dev({ id: `d${i}`, deviceName: i === 4 ? "Front desk laptop" : `Phone ${i}`, userId: `u${i}`, userName: `Person ${i}` }));
    expect(order(view(list(many), "desk"))).toEqual(["d4"]);
    expect(text(view(list(many), "nothing like it"))).toContain('No devices match "nothing like it"');
  });

  it("ignores a typed search once the list is 8 or fewer, so no filter is left on with no box to clear it", () => {
    const eight = Array.from({ length: 8 }, (_, i) => dev({ id: `d${i}`, deviceName: `Phone ${i}`, userId: `u${i}`, userName: `Person ${i}` }));
    const h = view(list(eight), "Phone 3");
    expect(h).not.toContain('data-testid="mnet-devices-search"');
    expect(order(h)).toHaveLength(8);
    expect(text(h)).not.toContain("No devices match");
  });

  it("explains the page with a picture and Add a device when there are no devices", () => {
    const h = view(list([]));
    expect(h).toContain('data-testid="mnet-devices-empty"');
    expect(h).toContain('aria-label="A laptop and a phone joined together"');
    expect(text(h)).toContain("Add your first device");
    expect(text(h)).toContain("Add a device");
    expect(text(h)).not.toMatch(JARGON);
  });

  it("offers Add a device in Your devices when the person has none yet", () => {
    const h = view(list([team[0]]));
    expect(text(h)).toContain("Your devices You haven't added a device yet. Add a device");
  });

  it("uses no network words in the list", () => {
    expect(text(view(list(team, true)))).not.toMatch(JARGON);
  });
});

describe("who can use a device", () => {
  const sharing = (over: Partial<MnetOwnSharing> = {}): MnetOwnSharing => ({ rev: 1, grants: [{ kind: "mine", id: "", name: "", level: "control" }], always: [], paused: false, ...over });
  const mine = (over: Partial<MnetWorkspaceDevice> = {}) => dev({ id: "pc", deviceName: "Bidur's PC", platform: "windows", userId: "me", userName: "Bidur", mine: true, online: true, sharing: sharing(), ...over });
  const manage = (device: MnetWorkspaceDevice, policy?: { alwaysAllowed: boolean; fresh: "none" | "see" }, admin = false) => html(createElement(ManageDeviceDialog, {
    device, others: [dev({ id: "s23", deviceName: "Bidur's Galaxy S23", mine: true })], workspaceId: "w", workspaceName: "Fintex", policy, admin, onClose: nothing, onSharing: nothing, onRenamed: nothing,
  }));
  const pressed = (h: string) => [...h.matchAll(/<button type="button" aria-pressed="true"[^>]*>([^<]+)</g)].map((m) => m[1]);

  it("says on each own device who it is shared with, and offers Manage there only", () => {
    const h = view(list([mine(), dev({ id: "sam", deviceName: "Sam's PC", userId: "sam", userName: "Sam", access: "view" })]));
    expect(text(h)).toContain("Only you");
    expect(text(h)).toContain("Shared with you: View");
    expect([...h.matchAll(/aria-label="Manage ([^"]+)"/g)].map((m) => m[1])).toEqual(["Bidur&#x27;s PC"]);
    const grants = (...people: string[]) => [...sharing().grants, ...people.map((name, i) => ({ kind: "person" as const, id: `u${i}`, name, level: "view" as const }))];
    expect(text(view(list([mine({ sharing: sharing({ grants: grants("Sam", "Maya") }) })])))).toContain("Shared with Sam and Maya");
    expect(text(view(list([mine({ sharing: sharing({ grants: grants("Sam", "Maya", "Ana") }) })])))).toContain("Shared with Sam and 2 others");
    expect(text(view(list([mine({ platform: "ios" })])))).toContain("Can open your devices");
  });

  it("gives owners and admins a teammate's device by name and owner, with no state and no way in but Remove", () => {
    const hidden = dev({ id: "x", deviceName: "Maya's phone", userId: "maya", userName: "Maya", shared: false, online: null, access: "none" });
    const h = view(list([mine(), hidden], true), "", "admin");
    const row = h.slice(h.indexOf('data-device-id="x"'));
    expect(text(row)).toContain("Owner: Maya");
    expect(text(row)).not.toMatch(/Online|Offline|Status unavailable|Manage|Shared/);
    expect(row).toContain('aria-label="Remove Maya&#x27;s phone"');
    expect(text(h)).toContain("You · Admin");
    expect(text(h)).toContain("As an admin you can remove them, but only the person they belong to decides who can use them.");
  });

  it("asks about a device that joined, with both answers", () => {
    const h = view(list([mine(), mine({ id: "new", deviceName: "Pixel 7", platform: "android", unconfirmedSince: new Date(NOW).toISOString() })]));
    expect(text(h)).toContain("Pixel 7 joined your account");
    expect(text(h)).toContain("It can ask to use your devices. It can't open them by itself.");
    expect(text(h)).toMatch(/It was me It wasn't me/);
    expect(removeWording(mine({ unconfirmedSince: "x" }), "Fintex")).toContain("change your Multies password");
  });

  it("shows each grant with its level, and only lets Always allow be stopped", () => {
    const h = manage(mine({ sharing: sharing({
      grants: [...sharing().grants, { kind: "person", id: "sam", name: "Sam", level: "view" }, { kind: "everyone", id: "", name: "", level: "see" }],
      always: [{ kind: "person", id: "sam", name: "Sam", level: "view", until: Date.now() + 90 * 60_000 }],
    }) }));
    const words = text(h);
    expect(words).toContain("Who can use this PC");
    expect(pressed(h)).toEqual(["Control", "View", "See"]);
    expect(words).toContain("My devices Asks each time");
    expect(words).toContain("Sam No need to ask");
    expect(words).toContain("Everyone in Fintex Can't open it");
    expect(words).toMatch(/Always allow, until .+\. To give more, use the PC itself\. Stop/);
    expect(h).toContain('aria-label="Stop Always allow for Sam"');
    expect(words).toContain("Always allow: Turn this on at the device. Here you can only stop it.");
    // Giving more than Always allow was turned on for is done at the device.
    const sam = h.slice(h.indexOf('aria-label="What Sam can do"'), h.indexOf('aria-label="Stop sharing with Sam"'));
    expect(/<button[^>]*disabled=""[^>]*>Control</.test(sam)).toBe(true);
    expect(words).not.toMatch(JARGON);
    expect(words).not.toMatch(/Nobody was there|Share my screen/);
  });

  it("has one honest Stop when several are always allowed, and shows one that has no row of its own", () => {
    const h = manage(mine({ sharing: sharing({ paused: true, grants: [...sharing().grants, { kind: "person", id: "sam", name: "Sam", level: "view" }],
      always: [{ kind: "person", id: "sam", name: "Sam", level: "view", until: Date.now() + 1 }, { kind: "device", id: "s23", name: "Bidur's Galaxy S23", level: "control", until: null }] }) }));
    expect(text(h)).toContain("Stop Always allow for all 2");
    expect(h).not.toContain('aria-label="Stop Always allow for Sam"');
    expect(text(h)).toMatch(/Bidur's Galaxy S23: Always allow, paused ?\./);
  });

  it("says when the workspace does not allow Always allow, and what an iPhone can do", () => {
    expect(text(manage(mine(), { alwaysAllowed: false, fresh: "none" }))).toContain("Fintex doesn't allow this. Ask an admin.");
    expect(text(manage(mine(), { alwaysAllowed: false, fresh: "none" }, true))).toContain("You can change it in Workspace settings on this page.");
    const iphone = manage(mine({ platform: "ios", deviceName: "Bidur's iPhone", sharing: sharing({ grants: [...sharing().grants, { kind: "everyone", id: "", name: "", level: "see" }] }) }));
    expect(text(iphone)).toContain("Mnet can't show an iPhone's screen yet. You can still use it to open your other devices.");
    expect(text(iphone)).not.toContain("Share with someone");
    expect(iphone).not.toContain("aria-pressed");
    expect(iphone).toContain('aria-label="Stop sharing with Everyone in Fintex"');
  });

  it("lists history by day with who, how long and Opened without asking", () => {
    const at = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
    const s = (over: Partial<MnetSession>): MnetSession => ({ id: "s", viewer: "Sam", viewerDevice: "Sam's phone", own: false, level: "view", unattended: false, startedAt: at(1), endedAt: at(0.5), endedBy: "viewer", ...over });
    const h = html(createElement(HistoryList, { now: NOW, sessions: [s({ id: "1", unattended: true, level: "control", endedBy: "host" }), s({ id: "2", own: true, viewer: "Bidur", viewerDevice: "Bidur's iPhone", startedAt: at(26), endedAt: at(25.98) }), s({ id: "3", startedAt: at(0.1), endedAt: null, endedBy: null })] }));
    const words = text(h);
    expect(words).toMatch(/^Today Sam|^Today S Sam/);
    expect(words).toContain("Viewing now");
    expect(words).toContain("Controlled · 30 minutes, stopped here");
    expect(words).toContain("Opened without asking");
    expect(words).toMatch(/Yesterday.*Bidur's iPhone Viewed · 1 minute/);
    expect(text(html(createElement(HistoryList, { now: NOW, sessions: [] })))).toBe("Nobody has used it yet.");
  });

  it("shows the sharing picker in each state", () => {
    const base = { onRetry: nothing, onQuery: nothing, onPick: nothing, onLevel: nothing, onBack: nothing, onShare: nothing, level: "view" as const, query: null, saving: false, line: "Choose who, then what they can do." };
    const sam = { target: { kind: "person" as const, id: "sam", name: "Sam" }, label: "Sam" };
    const ready = html(createElement(SharePickerView, { ...base, state: "ready", list: [sam], picked: null }));
    expect(ready).toMatch(/<input type="radio"[^>]*value="person:sam"/);
    expect(/<button type="submit"[^>]*>/.exec(ready)![0]).toContain('disabled=""');
    const picked = html(createElement(SharePickerView, { ...base, state: "ready", list: [sam], picked: sam.target }));
    expect(/<button type="submit"[^>]*>/.exec(picked)![0]).not.toContain('disabled=""');
    expect(html(createElement(SharePickerView, { ...base, state: "loading", list: [], picked: null }))).toContain('aria-label="Loading people"');
    expect(text(html(createElement(SharePickerView, { ...base, state: "error", error: new ApiError(0, "network", "x"), list: [], picked: null })))).toContain("Can't reach Multies right now. People can't be shown. Try again");
    // More people than one list holds: the search box is there and says it finds the others.
    expect(ready).not.toContain("mnet-share-more");
    const more = html(createElement(SharePickerView, { ...base, state: "ready", list: [sam], picked: null, query: "", more: true }));
    expect(more).toContain('aria-label="Search people and devices"');
    expect(text(more)).toContain("Not everyone is listed here. Search by name to find someone.");
    expect(text(html(createElement(SharePickerView, { ...base, state: "ready", list: [sam], picked: null, query: "Sa", more: true })))).toContain("More people match. Type more of the name.");
  });

  it("has the workspace's two rules in Workspace settings", () => {
    const settings = (policy?: { alwaysAllowed: boolean; fresh: "none" | "see" }, error?: unknown) => html(createElement(WorkspaceSettings, { policy, error, workspaceName: "Fintex", onRetry: nothing, onSave: nothing, saving: false }));
    const on = settings({ alwaysAllowed: true, fresh: "none" });
    expect(on).toMatch(/role="switch" aria-checked="true"/);
    expect(text(on)).toContain("Each device's owner can let someone connect when nobody is there.");
    expect(text(on)).toContain("The team sees nothing until the owner shares it.");
    expect(text(settings({ alwaysAllowed: false, fresh: "see" }))).toContain("Off. Someone at the device taps Allow each time.");
    expect(settings()).toContain('aria-label="Loading workspace settings"');
    expect(text(settings(undefined, new ApiError(0, "network", "x")))).toContain("Try again");
  });
});

describe("Add a device dialog", () => {
  const code = { url: "https://multies.example/mnet/add?c=Code_123456", code: "Code_123456", expiresAt: NOW + 300_000 };
  const body = (now: number, status: "loading" | "ready" | "error" = "ready", error?: unknown) =>
    html(createElement(AddDeviceBody, { status, error, code: status === "ready" ? code : null, now, onNewCode: () => {} }));

  it("shows the QR code drawn here, a five minute countdown, one sentence and the Play link", () => {
    const h = body(NOW);
    expect(h).toContain('data-testid="mnet-add-qr"');
    expect(h).toMatch(/<svg role="img" aria-label="QR code to add a phone to Mnet\. It expires in 5 minutes\."/);
    expect(text(h)).toContain("Code expires in 5:00");
    expect(text(h)).toContain("Scan this code with the phone you want to add, then tap Open in Mnet.");
    expect(h).toContain('href="https://play.google.com/store/apps/details?id=au.fintex.mnet"');
    expect(h).toMatch(/rel="noopener noreferrer"/);
    expect(h).not.toContain('data-testid="mnet-add-new"');
    expect(text(body(NOW + 1_000))).toContain("Code expires in 4:59");
    expect(text(h)).not.toMatch(JARGON);
  });

  it("hides the QR once the code runs out and offers Get a new code", () => {
    const h = body(NOW + 300_000);
    expect(h).not.toContain('data-testid="mnet-add-qr"');
    expect(h).not.toContain("<svg role=\"img\" aria-label=\"QR code");
    expect(h).toContain('data-testid="mnet-add-expired"');
    expect(text(h)).toContain("This code has expired.");
    expect(text(h)).toContain("Get a new code");
  });

  it("says Can't reach Multies right now with Try again when the code could not be made", () => {
    const h = body(NOW, "error", new ApiError(0, "network", "Couldn't reach Multies. Trying again."));
    expect(text(h)).toContain("Can't reach Multies right now.");
    expect(text(h)).toContain("Try again");
    expect(problemText(new ApiError(403, "mnet_denied", "Mnet access is unavailable."))).toBe("Mnet access is unavailable.");
  });

  it("offers no Try again when adding devices is off or not allowed, since asking again cannot help", () => {
    const off = body(NOW, "error", new ApiError(404, "not_found", "Adding devices with Multies is not available right now."));
    expect(text(off)).toContain("Adding devices with Multies is not available right now.");
    expect(off).not.toContain('data-testid="mnet-add-new"');
    expect(body(NOW, "error", new ApiError(403, "mnet_denied", "Mnet access is unavailable."))).not.toContain('data-testid="mnet-add-new"');
    expect(body(NOW, "error", new ApiError(429, "rate_limited", "Too many requests."))).toContain('data-testid="mnet-add-new"');
  });
});

describe("public add page /mnet/add", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  it("works signed out with no API call: Open in Mnet, the Play link and the line for computers", () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    // No QueryClientProvider: any query hook on this page would throw.
    const h = html(createElement(MnetAddPage), "/mnet/add?c=Code_123456", null);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h).toContain('href="mnet://multies/add?c=Code_123456"');
    expect(text(h)).toContain("Open in Mnet");
    expect(h).toContain('href="https://play.google.com/store/apps/details?id=au.fintex.mnet"');
    expect(h).toMatch(/rel="noopener noreferrer"/);
    expect(text(h)).toContain("On a computer? Open this page on the phone you want to add.");
    expect(text(h)).not.toMatch(JARGON);
  });

  it("shows no Open in Mnet link for a missing, malformed or repeated code", () => {
    for (const url of ["/mnet/add", "/mnet/add?c=", "/mnet/add?c=has%20spaces%20in%20it", "/mnet/add?c=Code_123456&c=Other_123456", "/mnet/add?c=mnet%3A%2F%2Fevil"]) {
      const h = html(createElement(MnetAddPage), url, null);
      expect(h, url).not.toContain("mnet://");
      expect(text(h), url).toContain("This link has no code");
    }
  });

  it("is a known public page with no index, and never a sign in return destination", () => {
    expect(isKnownPage("/mnet/add")).toBe(true);
    expect(metaFor("/mnet/add").noindex).toBe(true);
    expect(signInDestination("/mnet/add?c=Code_123456", "/app")).toBe("/app");
    expect(signInDestination("/app/devices", "/app")).toBe("/app/devices");
  });
});

describe("Devices in the menu", () => {
  it("shows Devices under Settings only while Mnet is on", () => {
    const pages = (on: boolean) => visibleIn(SECTIONS_P1, { mnet: on }).flatMap((s) => s.pages.map((p) => p.to));
    expect(pages(false)).not.toContain("/app/devices");
    expect(pages(true)).toContain("/app/devices");
    expect(visibleIn(SECTIONS_P2, { mnet: true }).find((s) => s.id === "workspace")!.pages.map((p) => p.label)).toContain("Devices");
    expect(isKnownPage("/app/devices")).toBe(true);
  });
  it("lists Devices in the Settings sidebar only while adding devices is set up", () => {
    const panes = SETTINGS_GROUPS.flatMap((g) => g.items);
    const devices = panes.find((p) => p.to === "/app/devices")!;
    expect(devices.label).toBe("Devices");
    expect(panes.filter(panesFor({}))).not.toContain(devices);
    // The list-only bridge alone is not enough: production has it on before enrolling is configured.
    expect(panes.filter(panesFor({ mnetDeviceBridge: true } as Parameters<typeof panesFor>[0]))).not.toContain(devices);
    expect(panes.filter(panesFor({ mnetEnroll: true }))).toContain(devices);
    expect(PALETTE_PAGES.find((p) => p.to === "/app/devices")?.flag).toBe("mnetEnroll");
  });
});

const launch = (over: Partial<MnetLaunchInfo> = {}, request: Partial<MnetLaunchInfo["request"]> = {}): MnetLaunchInfo => ({
  email: "person@example.test",
  name: "",
  inputAuthorized: false,
  request: { deviceKey: "k".repeat(43), state: "s".repeat(43), challenge: "c".repeat(43), platform: "android", redirectUri: "mnet://multies/callback", capability: "enroll", deviceName: "Sample phone", ...request },
  workspaces: [{ id: "w1", name: "Sample Team" }],
  truncated: false,
  capabilities: ["enroll"],
  deviceName: "Sample phone",
  ...over,
});

describe("Allow page for enroll launches", () => {
  it("one workspace: who you are, the device name filled in, the workspace with no chooser, Allow and Decline", () => {
    const h = html(createElement(EnrollApproval, { info: launch() }));
    const words = text(h);
    expect(words).toContain("Signed in as person@example.test");
    expect(h).toMatch(/data-testid="mnet-device-name"[^>]*value="Sample phone"|value="Sample phone"[^>]*data-testid="mnet-device-name"/);
    expect(h).toContain('data-testid="mnet-workspace-name"');
    expect(h).not.toContain('type="radio"');
    expect(h).not.toContain("<select");
    expect(words).toContain("This device will join the Sample Team network in Mnet. Only you can use it, until you share it with someone.");
    expect(words).toMatch(/Decline Allow$/);
    expect(/<button[^>]*data-testid="mnet-allow"[^>]*>/.exec(h)![0]).not.toMatch(/\sdisabled=""/); // one workspace: ready, no pick needed
    expect(h).toContain('href="mnet://multies/callback?state=sssssssssssssssssssssssssssssssssssssssssss&amp;error=access_denied"');
    expect(h).not.toContain('data-testid="mnet-device-key"');
    expect(words).not.toMatch(JARGON);
  });

  it("shows the person's name with the email when the server sends it", () => {
    expect(text(html(createElement(EnrollApproval, { info: launch({ name: "Sample Person" }) })))).toContain("Signed in as Sample Person (person@example.test)");
  });

  const several = [{ id: "w2", name: "Last Used Team" }, { id: "w1", name: "Other Team" }, { id: "w3", name: "Third Team" }];
  const radiosOf = (h: string) => [...h.matchAll(/<input type="radio"[^>]*>/g)].map((m) => m[0]);
  const allowOf = (h: string) => /<button[^>]*data-testid="mnet-allow"[^>]*>/.exec(h)![0];

  it("several workspaces and no suggestion: the list in the order given (current first), none chosen, Allow waits", () => {
    const h = html(createElement(EnrollApproval, { info: launch({ workspaces: several, suggestedWorkspaceId: null }) }));
    const radios = radiosOf(h);
    expect(radios.map((r) => /value="([^"]+)"/.exec(r)![1])).toEqual(["w2", "w1", "w3"]);
    expect(radios.map((r) => r.includes("checked"))).toEqual([false, false, false]);
    expect(allowOf(h)).toMatch(/\sdisabled=""/);
    expect(allowOf(h)).toMatch(/aria-describedby="[^"]+-join"/);
    expect(text(h)).toContain("Choose the workspace this device joins.");
    expect(text(h)).not.toContain("This device will join");
  });

  it("several workspaces: the server's suggestion (where this device last joined) is chosen, even when it is not first", () => {
    const h = html(createElement(EnrollApproval, { info: launch({ workspaces: several, suggestedWorkspaceId: "w1" }) }));
    expect(radiosOf(h).map((r) => r.includes("checked"))).toEqual([false, true, false]);
    expect(allowOf(h)).not.toMatch(/\sdisabled=""/);
    expect(text(h)).toContain("This device will join the Other Team network in Mnet.");
    // A suggestion that is not in the list chooses nothing.
    const stale = html(createElement(EnrollApproval, { info: launch({ workspaces: several, suggestedWorkspaceId: "gone" }) }));
    expect(radiosOf(stale).some((r) => r.includes("checked"))).toBe(false);
    expect(allowOf(stale)).toMatch(/\sdisabled=""/);
  });

  it("several workspaces: a plain list with a legend and no network words", () => {
    const h = html(createElement(EnrollApproval, { info: launch({ workspaces: several, suggestedWorkspaceId: "w2" }) }));
    expect(radiosOf(h).map((r) => r.includes("checked"))).toEqual([true, false, false]);
    expect(text(h)).toContain("This device will join the Last Used Team network in Mnet.");
    expect(h).toContain("<legend");
    expect(text(h)).not.toMatch(JARGON);
  });

  it("fills a plain device name when Mnet sent none or an unusable one", () => {
    expect(initialDeviceName({ deviceName: null, request: launch().request })).toBe("Sample phone");
    expect(initialDeviceName({ deviceName: null, request: { ...launch().request, deviceName: undefined } })).toBe("Android phone");
    expect(initialDeviceName({ deviceName: "x".repeat(41), request: { ...launch().request, platform: "windows", deviceName: undefined } })).toBe("Windows PC");
  });

  it("tells enroll launches from list only ones by the server's answer", () => {
    expect(isEnrollLaunch(launch())).toBe(true);
    expect(isEnrollLaunch(launch({ capabilities: ["enroll"] }, { capability: undefined }))).toBe(true);
    expect(isEnrollLaunch(launch({ capabilities: ["list"] }, { capability: undefined }))).toBe(false);
    expect(isEnrollLaunch(launch({ capabilities: undefined }, { capability: undefined }))).toBe(false);
  });

  it("keeps the list only approval unchanged: key check, workspace select, Approve device and Cancel", () => {
    const info = launch({ capabilities: ["list"], deviceName: null, workspaces: [{ id: "w1", name: "Sample Team" }] }, { platform: "linux", redirectUri: "http://127.0.0.1:32145/mnet/callback", capability: "list", deviceName: undefined });
    const h = html(createElement(ListApproval, { info }));
    const words = text(h);
    expect(words).toContain("Connect Mnet to Multies");
    expect(words).toContain("Device list access · Linux");
    expect(h).toContain('data-testid="mnet-device-key"');
    expect(words).toContain("I started this request and the key matches.");
    expect(h).toContain("Choose a workspace");
    expect(words).toContain("Cancel");
    expect(words).toContain("Approve device");
    expect(words).not.toContain("Allow");
    expect(words).not.toContain("Decline");
  });
});

describe("Return to Mnet after Allow", () => {
  const href = "mnet://multies/callback?state=s&workspaceId=w1&code=c";
  it("shows Returning to Mnet, then a Return to Mnet link to the custom scheme if the browser stays", () => {
    const first = html(createElement(EnrollFinished, { finished: { kind: "allowed", href }, stayed: false }));
    expect(text(first)).toContain("Returning to Mnet");
    expect(first).not.toContain('data-testid="mnet-return"');
    const stayed = html(createElement(EnrollFinished, { finished: { kind: "allowed", href }, stayed: true }));
    expect(stayed).toContain(`href="${href.replace(/&/g, "&amp;")}"`);
    expect(text(stayed)).toContain("Return to Mnet");
  });
  it("never offers a link to anything but an Mnet callback", () => {
    const h = html(createElement(EnrollFinished, { finished: { kind: "allowed", href: "https://example.test/?code=c" }, stayed: true }));
    expect(h).not.toContain('data-testid="mnet-return"');
  });
});

describe("fresh reads after a remount", () => {
  const me = { user: { id: "me", email: "person@example.test", name: "Me Example", emailVerified: true, twoFactor: false, platformAdmin: false }, organization: { id: "ws1", name: "Sample Team", plan: "starter", isDemo: false, role: "member", timezone: "UTC", country: "AU" } } as unknown as Me;

  it("shows the Devices route only while adding devices is set up, not on the bridge switch alone", () => {
    const client = new QueryClient();
    client.setQueryData(qk.me, me);
    client.setQueryData(qk.config, { mnetDeviceBridge: true });
    expect(html(createElement(DevicesRoute), "/app/devices", client)).toContain('data-testid="mnet-not-found"');
    client.setQueryData(qk.config, { mnetDeviceBridge: true, mnetEnroll: true });
    const on = html(createElement(DevicesRoute), "/app/devices", client);
    expect(on).not.toContain('data-testid="mnet-not-found"');
    expect(text(on)).toContain("Devices");
    client.clear();
  });

  it("does not render another mount's cached device rows before a new read", () => {
    const client = new QueryClient();
    client.setQueryData(qk.me, me);
    const cached = list([dev({ id: "old", deviceName: "old-private-device", userName: "old-private-person" })]);
    client.setQueryData(["mnet-workspace-devices", "ws1"], cached);
    client.setQueryData(["mnet-workspace-devices"], cached);
    const h = html(createElement(DevicesPage), "/app/devices", client);
    expect(h).not.toContain("old-private-device");
    expect(h).not.toContain("old-private-person");
    expect(text(h)).toContain("Loading devices");
    client.clear();
  });

  it("does not render a cached enroll approval from a previous mount", () => {
    const client = new QueryClient();
    const qs = "capability=enroll&state=old";
    client.setQueryData(["mnet-authorize", qs], launch({ email: "old-person@example.test", workspaces: [{ id: "old", name: "old-private-workspace" }] }));
    const h = html(createElement(MnetAuthorizePage), `/mnet/authorize?${qs}`, client);
    expect(h).not.toContain("old-person@example.test");
    expect(h).not.toContain("old-private-workspace");
    expect(h).toContain("Checking Multies sign in");
    client.clear();
  });
});
