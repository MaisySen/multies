/**
 * Login fix, part 5 (phone app, passkey route). When a workspace needs two step sign in, the server answers 403
 * mfa_required on almost every route and GET /account/me says mfa.blocked (/account, /passkeys and /auth stay open).
 * The app shows one check screen over everything, opens the signed in web account page to add a passkey, asks
 * /account/me again only when there is a reason, never signs anyone out for it, and lets App Lock sit on top.
 *
 * Driven through the real HttpTransport against a fake server (global.fetch), as session.test.tsx does.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useState, type ReactNode } from "react";
import { AccessibilityInfo, Alert, AppState, Keyboard, Platform, Text, TextInput } from "react-native";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider, useQueries } from "@tanstack/react-query";
import * as WebBrowser from "expo-web-browser";
import { router } from "expo-router";
import { ApiError, toApiError } from "@/api/errors";
import { HttpTransport } from "@/api/transport";
import { isMfaRequired, refreshOutcome, verdictFor } from "@/lib/auth-keep";
import { CommandQueue, isRejection, setCommandQueue } from "@/lib/command-queue";
import { cached } from "@/lib/offline";
import { memoryKV } from "@/lib/kv";
import { SessionProvider, useSession } from "@/lib/session";
import { SIGNAL_COOLDOWN_MS, TWO_STEP_WEB_PATH, createRecheck, mfaBlocked, onMfaRequired, reportMfaRequired } from "@/lib/two-step";
import { opensInSystemBrowser, safeAppPath } from "@/lib/web-link";
import { SampleTransport } from "@/sample/transport";
import { TwoStepHost, TwoStepProvider, withTwoStepCover } from "@/components/two-step-gate";

jest.mock("expo-router", () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), navigate: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({}),
  useFocusEffect: (cb: () => void) => { require("react").useEffect(cb, [cb]); },
  Stack: { Screen: () => null },
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
  SafeAreaView: ({ children }: { children: ReactNode }) => children,
}));

// ---------------------------------------------------------------- a fake Multies server

const MFA_403 = { error: { code: "mfa_required", message: "This workspace requires two-step verification or a passkey. Open Settings, Account and security to finish setup." } };
const WEB_LINK_CODE = "abcdefghijklmnopqrstuvwxyz012345";

/** stale403: how many more requests a server instance with an old cached sign in check refuses after /me cleared. */
interface Server { me: boolean[]; routes403: boolean; stale403: number; pushFails: boolean; calls: string[] }
let server: Server;

function res(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body), headers: { get: () => null } };
}

function meBody(blocked: boolean) {
  return {
    user: { id: "u1", email: "owner@harbour.coffee", name: "Owner", emailVerified: true, twoFactor: false, platformAdmin: false },
    organization: { id: "o1", name: "Harbour Coffee", plan: "pro", isDemo: false, role: "owner", timezone: "Australia/Sydney", country: "AU" },
    mfa: { blocked, graceEndsAt: blocked ? "2026-12-01T00:00:00.000Z" : null, daysLeft: blocked ? 0 : null, auth0Managed: true, localPasswordEnabled: false, sessionMfaVerified: false },
  };
}

/** `me` lists what /account/me answers for blocked, in order; the last answer repeats. */
function install(s: Partial<Server>) {
  server = { me: [false], routes403: false, stale403: 0, pushFails: false, calls: [], ...s };
  global.fetch = jest.fn(async (url: string, init?: { method?: string }) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, "");
    server.calls.push(`${init?.method ?? "GET"} ${path}`);
    if (path === "/api/account/me") return res(200, meBody(server.me.length > 1 ? server.me.shift()! : server.me[0]));
    if (path === "/api/auth/get-session") return res(200, { session: { id: "s1" }, user: { id: "u1" } });
    if (path === "/api/auth/mobile/web-link") return res(200, { code: WEB_LINK_CODE });
    if (path === "/api/auth/sign-out") return res(200, { success: true });
    // The server agent lets this phone remove its own push token while blocked.
    if (path.startsWith("/api/push/devices/") && init?.method === "DELETE") return server.pushFails ? res(403, MFA_403) : res(200, { ok: true });
    if (server.routes403) return res(403, MFA_403);
    if (server.stale403 > 0) { server.stale403 -= 1; return res(403, MFA_403); }
    return res(200, { ok: true });
  }) as unknown as typeof fetch;
}

const meCalls = () => server.calls.filter((c) => c === "GET /api/account/me").length;
const callsTo = (path: string) => server.calls.filter((c) => c.endsWith(` ${path}`)).length;

// ---------------------------------------------------------------- the app around the check screen

/** n requests the screens under the check screen make, optionally polling. */
function Probe({ n, every }: { n: number; every?: number }) {
  const { transport, status } = useSession();
  const qs = useQueries({
    queries: Array.from({ length: n }, (_, i) => ({
      queryKey: ["probe", i],
      queryFn: () => transport.request<unknown>("GET", `/probe/${i}`),
      enabled: status === "signedIn",
      retry: false,
      refetchInterval: every,
    })),
  });
  return <Text testID="probe">{qs.map((q) => q.status).join(",")}</Text>;
}

function Status() {
  const { status } = useSession();
  return <Text testID="status">{status}</Text>;
}

/** The check screen is accessibilityViewIsModal, so screen readers (and these queries) skip what's under it on purpose. */
const textOf = (id: string) => String(screen.getByTestId(id, { includeHiddenElements: true }).props.children);
const settle = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

async function mount(n = 1, every?: number, staleRetryMs?: number) {
  const qc = client();
  await render(
    <QueryClientProvider client={qc}>
      <SessionProvider>
        <Status />
        <Probe n={n} every={every} />
        <TwoStepHost staleRetryMs={staleRetryMs} />
      </SessionProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(textOf("status")).toBe("signedIn"));
  return qc;
}

function appStateHandlers(): ((s: string) => void)[] {
  return (AppState.addEventListener as unknown as jest.Mock).mock.calls.filter(([ev]) => ev === "change").map(([, fn]) => fn);
}
async function appGoes(...states: string[]) {
  for (const s of states) await act(async () => { for (const fn of appStateHandlers()) fn(s); });
}

/** Test clients keep no garbage collection timers and are emptied after each test, so nothing polls on. */
const clients: QueryClient[] = [];
function client() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  clients.push(qc);
  return qc;
}

const origOs = Platform.OS;
beforeEach(async () => {
  const store = require("expo-secure-store");
  await store.setItemAsync("mymail.cookies", JSON.stringify({ "__Secure-mymail.session_token": "sess.sig" }));
  await store.deleteItemAsync("mymail.mode");
  (WebBrowser.openBrowserAsync as jest.Mock).mockClear();
  (AppState.addEventListener as unknown as jest.Mock).mockClear();
  (router.push as jest.Mock).mockClear();
  Platform.OS = "ios";
});
afterEach(() => {
  Platform.OS = origOs;
  for (const qc of clients.splice(0)) qc.clear();
});

// ---------------------------------------------------------------- the rules

describe("a 403 never signs anyone out", () => {
  const e = new ApiError(403, "mfa_required", MFA_403.error.message);

  it("auth-keep keeps the session for mfa_required", () => {
    expect(isMfaRequired(e)).toBe(true);
    expect(isMfaRequired(new ApiError(403, "forbidden", "No"))).toBe(false);
    expect(isMfaRequired(new ApiError(401, "mfa_required", "No"))).toBe(false);
    expect(isMfaRequired(new TypeError("Network request failed"))).toBe(false);
    expect(verdictFor(e)).toBe("keep");
    expect(verdictFor(e, true)).toBe("keep");
    expect(refreshOutcome({ error: e })).toBe("unknown");
  });

  it("the transport reports mfa_required once and never calls its sign out hook", async () => {
    const onUnauthorised = jest.fn();
    const heard = jest.fn();
    const off = onMfaRequired(heard);
    const fetchImpl = jest.fn(async () => res(403, MFA_403));
    const t = new HttpTransport({ get: () => ({ "__Secure-mymail.session_token": "s" }), set: () => {} }, onUnauthorised, "https://example.test", fetchImpl as unknown as typeof fetch, 0);
    await expect(t.request("GET", "/tasks")).rejects.toMatchObject({ status: 403, code: "mfa_required" });
    off();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(onUnauthorised).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(1); // no session refresh, no retry
  });

  it("keeps changes made offline: mfa_required stops the sync and keeps them for after two step", async () => {
    expect(isRejection(new ApiError(403, "mfa_required", "x"))).toBe(false);
    expect(isRejection(new ApiError(403, "forbidden", "x"))).toBe(true); // any other refusal still drops as before
    let blocked = true;
    const sent: string[] = [];
    const q = new CommandQueue(memoryKV(), async (c) => {
      if (blocked) throw new ApiError(403, "mfa_required", "x");
      sent.push(c.kind);
    });
    await q.enqueue({ kind: "mail.action", messageId: "m1", action: "archive" });
    await q.enqueue({ kind: "task.update", taskId: "t1", patch: { status: "done" } });
    const first = await q.flush();
    expect(first).toMatchObject({ sent: 0, stopped: true, rejected: [] });
    expect(q.size).toBe(2);
    blocked = false;
    expect(await q.flush()).toMatchObject({ sent: 2, stopped: false, rejected: [] });
    expect(sent).toEqual(["mail.action", "task.update"]);
  });

  it("being blocked keeps saved offline copies, and doesn't show them in place of the check", async () => {
    const store = memoryKV();
    await store.set("thread:t1", JSON.stringify({ at: 1, v: { id: "t1", subject: "Invoice" } }));
    await expect(cached(store, "thread:t1", async () => { throw new ApiError(403, "mfa_required", "x"); })).rejects.toMatchObject({ code: "mfa_required" });
    expect(await store.get("thread:t1")).toContain("Invoice");
    // Any other 403 still means "no longer shared with you", and the copy goes, as before.
    await expect(cached(store, "thread:t1", async () => { throw new ApiError(403, "forbidden", "x"); })).rejects.toMatchObject({ code: "forbidden" });
    expect(await store.get("thread:t1")).toBeNull();
  });

  it("an mfa_required error reads plainly wherever a screen shows it, not as the server's web wording", () => {
    const e = toApiError(403, MFA_403);
    expect(e.code).toBe("mfa_required");
    expect(e.message).toBe("Your workspace asks for two step sign in first. Add a passkey, then try again.");
  });

  it("keeps the person signed in with their session while the screen is up", async () => {
    install({ me: [true], routes403: true });
    await mount(3);
    await screen.findByTestId("two-step-gate");
    await waitFor(() => expect(textOf("probe")).toBe("error,error,error"));
    await settle(100);
    expect(textOf("status")).toBe("signedIn");
    expect(callsTo("/api/auth/sign-out")).toBe(0);
    expect(await require("expo-secure-store").getItemAsync("mymail.cookies")).toContain("session_token");
  });
});

describe("when to ask /account/me again", () => {
  it("one check at a time; a 403 asks only while the screen is down, once per cooldown", async () => {
    let clock = 1_000;
    let resolve: (v: string) => void = () => {};
    const run = jest.fn(() => new Promise<string>((r) => { resolve = r; }));
    const recheck = createRecheck<string>(() => clock);

    const first = recheck("signal", false, run);
    expect(first).not.toBeNull();
    expect(recheck("signal", false, run)).toBeNull(); // a burst of 403s: still one
    expect(recheck("manual", true, run)).toBe(first); // a tap joins the check already running
    resolve("done");
    await first;
    expect(run).toHaveBeenCalledTimes(1);

    clock += 1_000;
    expect(recheck("signal", false, run)).toBeNull(); // inside the cooldown
    expect(recheck("signal", true, run)).toBeNull(); // the screen is up: already known
    clock += SIGNAL_COOLDOWN_MS;
    expect(recheck("signal", true, run)).toBeNull();
    const second = recheck("signal", false, run);
    expect(second).not.toBeNull();
    resolve("again");
    await second;
    const manual = recheck("manual", true, run); // a tap is never throttled
    expect(manual).not.toBeNull();
    resolve("tap");
    await manual;
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("reads blocked only from /account/me's mfa", () => {
    expect(mfaBlocked(null)).toBe(false);
    expect(mfaBlocked(meBody(false) as never)).toBe(false);
    expect(mfaBlocked(meBody(true) as never)).toBe(true);
    expect(mfaBlocked({ user: meBody(true).user, organization: null } as never)).toBe(false); // an older server: no mfa
  });
});

describe("the two step check screen", () => {
  it("shows over the app when /account/me says blocked", async () => {
    install({ me: [true], routes403: true });
    await mount();
    expect(await screen.findByTestId("two-step-gate")).toBeTruthy();
    expect(screen.getByText("Use Face ID, fingerprint or device PIN")).toBeTruthy();
    expect(screen.getByText("Check again")).toBeTruthy();
    expect(screen.getByText("Sign out")).toBeTruthy();
    expect(screen.getByText(/Harbour Coffee/)).toBeTruthy();
    expect(screen.queryByText(/code/i)).toBeNull(); // emailed codes come later, with their server change
    expect(screen.getByText(/you may be asked to sign in again first/)).toBeTruthy(); // adding a passkey needs a recent sign in
    expect(screen.queryByTestId("probe")).toBeNull(); // what's underneath is hidden from screen readers
    expect(screen.getByTestId("probe", { includeHiddenElements: true })).toBeTruthy();
  });

  it("stays away when /account/me says not blocked", async () => {
    install({ me: [false] });
    await mount();
    await waitFor(() => expect(textOf("probe")).toBe("success"));
    expect(screen.queryByTestId("two-step-gate")).toBeNull();
    expect(meCalls()).toBe(1);
  });

  it("a 403 mfa_required asks /account/me again exactly once, even when many requests fail together", async () => {
    install({ me: [false, true], routes403: true }); // launch says fine, then the server starts asking
    await mount(4);
    expect(await screen.findByTestId("two-step-gate")).toBeTruthy();
    await settle(200);
    expect(callsTo("/api/probe/3")).toBe(1);
    expect(meCalls()).toBe(2);
    expect(textOf("status")).toBe("signedIn");
  });

  it("opens the signed in web account page, then closes when /account/me clears and refreshes what failed", async () => {
    install({ me: [true, false], routes403: true });
    await mount();
    await screen.findByTestId("two-step-gate");
    await waitFor(() => expect(textOf("probe")).toBe("error"));
    server.routes403 = false; // the person added a passkey on the page

    await fireEvent.press(screen.getByTestId("two-step-passkey"));
    await waitFor(() => expect(screen.queryByTestId("two-step-gate")).toBeNull());

    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledTimes(1);
    const url = (WebBrowser.openBrowserAsync as jest.Mock).mock.calls[0][0] as string;
    expect(url).toMatch(new RegExp(`/auth/mobile/web\\?code=${WEB_LINK_CODE}&next=%2Fapp%2Fsettings%2Faccount%23passkeys$`));
    expect(router.push).not.toHaveBeenCalled(); // never the native screen nav-menu maps /app/settings/account to
    expect(meCalls()).toBe(2);
    await waitFor(() => expect(textOf("probe")).toBe("success"));
    expect(callsTo("/api/probe/0")).toBe(2);
  });

  it("stays put with one calm line when still blocked, never loops and never reopens the page", async () => {
    install({ me: [true], routes403: true });
    await mount(2, 25); // two requests keep polling under the screen
    await screen.findByTestId("two-step-gate");

    await fireEvent.press(screen.getByTestId("two-step-passkey")); // iOS: the promise resolves when the sheet closes
    expect(await screen.findByText("Not done yet. Add the passkey to owner@harbour.coffee on the page, then check again.")).toBeTruthy();
    expect(meCalls()).toBe(2);

    await fireEvent.press(screen.getByTestId("two-step-check"));
    await waitFor(() => expect(meCalls()).toBe(3));
    expect(screen.getAllByText("Not done yet. Add the passkey to owner@harbour.coffee on the page, then check again.")).toHaveLength(1);

    await settle(300);
    expect(callsTo("/api/probe/0")).toBeGreaterThan(3); // polling kept getting mfa_required
    expect(meCalls()).toBe(3);
    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("two-step-gate")).toBeTruthy();
  });

  it("a stale 403 right after clearing asks once more at most, then waits", async () => {
    install({ me: [true, false], routes403: true }); // routes still answer 403 for a moment after /me clears
    await mount(2, 25);
    await screen.findByTestId("two-step-gate");
    await fireEvent.press(screen.getByTestId("two-step-check"));
    await waitFor(() => expect(screen.queryByTestId("two-step-gate")).toBeNull());
    await settle(300);
    expect(meCalls()).toBe(3);
    expect(screen.queryByTestId("two-step-gate")).toBeNull();
  });

  it("a request that still meets an old cached check after clearing is reloaded once that cache has passed", async () => {
    install({ me: [true, false], routes403: true });
    await mount(1, undefined, 120); // no polling: only the clear and the follow up reload the request
    await screen.findByTestId("two-step-gate");
    await waitFor(() => expect(textOf("probe")).toBe("error"));
    server.routes403 = false;
    server.stale403 = 1; // one server instance still has the blocked check cached

    await fireEvent.press(screen.getByTestId("two-step-check"));
    await waitFor(() => expect(screen.queryByTestId("two-step-gate")).toBeNull());
    await waitFor(() => expect(textOf("probe")).toBe("success"));
    expect(callsTo("/api/probe/0")).toBe(3); // first load, reload on clearing (stale 403), the one follow up
    expect(meCalls()).toBe(3); // launch, Check again, the stale 403's one recheck
    await settle(300);
    expect(callsTo("/api/probe/0")).toBe(3);
    expect(meCalls()).toBe(3);
  });

  it("closing the page part way through the extra sign in is like any other return: one recheck, no loop", async () => {
    for (const os of ["ios", "android"] as const) {
      Platform.OS = os;
      install({ me: [true], routes403: true });
      const r = await render(
        <QueryClientProvider client={client()}><SessionProvider><Status /><TwoStepHost /></SessionProvider></QueryClientProvider>,
      );
      await screen.findByTestId("two-step-gate");
      (WebBrowser.openBrowserAsync as jest.Mock).mockClear();
      await fireEvent.press(screen.getByTestId("two-step-passkey")); // the page asks to sign in; the person closes it
      if (os === "android") await appGoes("background", "active");
      await waitFor(() => expect([os, meCalls()]).toEqual([os, 2]));
      await settle(200);
      expect([os, meCalls()]).toEqual([os, 2]);
      expect(WebBrowser.openBrowserAsync).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("two-step-notice")).toBeTruthy();
      await r.unmount();
      (AppState.addEventListener as unknown as jest.Mock).mockClear();
    }
  });

  it("iOS: leaving for another app while the page is still open (a code, a password manager) waits for the page to close", async () => {
    let close: () => void = () => {};
    (WebBrowser.openBrowserAsync as jest.Mock).mockImplementationOnce(() => new Promise((r) => { close = () => r({ type: "cancel" }); }));
    const announce = jest.spyOn(AccessibilityInfo, "announceForAccessibility");
    announce.mockClear();
    install({ me: [true], routes403: true });
    await mount();
    await screen.findByTestId("two-step-gate");
    await fireEvent.press(screen.getByTestId("two-step-passkey"));
    await waitFor(() => expect(WebBrowser.openBrowserAsync).toHaveBeenCalledTimes(1));
    await appGoes("background", "active"); // back from the other app, the sheet still up
    await settle(100);
    expect(meCalls()).toBe(1);
    expect(screen.queryByTestId("two-step-notice")).toBeNull();
    expect(announce).not.toHaveBeenCalled();
    await act(async () => { close(); }); // now the sheet closes
    await waitFor(() => expect(meCalls()).toBe(2));
    expect(await screen.findByTestId("two-step-notice")).toBeTruthy();
  });

  it("says so calmly when the check can't reach Multies, and keeps the session", async () => {
    install({ me: [true], routes403: true });
    await mount();
    await screen.findByTestId("two-step-gate");
    const ok = global.fetch;
    global.fetch = jest.fn(async () => { throw new TypeError("Network request failed"); }) as unknown as typeof fetch;
    await fireEvent.press(screen.getByTestId("two-step-check"));
    expect(await screen.findByText("Couldn't check just now. Try again in a moment.")).toBeTruthy();
    global.fetch = ok;
    expect(textOf("status")).toBe("signedIn");
    expect(screen.getByTestId("two-step-gate")).toBeTruthy();
  });

  it("rechecks once when the app comes back from the background, not after a Face ID prompt", async () => {
    install({ me: [true, true, false], routes403: true });
    await mount();
    await screen.findByTestId("two-step-gate");
    await appGoes("inactive", "active"); // Face ID or the app switcher
    await settle(50);
    expect(meCalls()).toBe(1);
    await appGoes("background", "active");
    await waitFor(() => expect(meCalls()).toBe(2));
    expect(screen.getByTestId("two-step-gate")).toBeTruthy();
    expect(screen.queryByText(/Not done yet/)).toBeNull(); // a plain return says nothing
    server.routes403 = false; // a passkey was added meanwhile
    await appGoes("background", "active");
    await waitFor(() => expect(screen.queryByTestId("two-step-gate")).toBeNull());
    expect(meCalls()).toBe(3);
  });

  it("on Android, rechecks when the person comes back from the page, not when it opens", async () => {
    Platform.OS = "android";
    install({ me: [true, false], routes403: true });
    await mount();
    await screen.findByTestId("two-step-gate");
    await fireEvent.press(screen.getByTestId("two-step-passkey")); // resolves as soon as the custom tab opens
    await settle(50);
    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledTimes(1);
    expect(meCalls()).toBe(1);
    server.routes403 = false; // the passkey was added in the custom tab
    await appGoes("background", "active");
    await waitFor(() => expect(screen.queryByTestId("two-step-gate")).toBeNull());
    expect(meCalls()).toBe(2);
  });

  it("Sign out ends the session from the check screen", async () => {
    install({ me: [true], routes403: true });
    const alert = jest.spyOn(Alert, "alert").mockImplementation((_t, _m, buttons) => { buttons?.find((b) => b.style === "destructive")?.onPress?.(); });
    await mount();
    await screen.findByTestId("two-step-gate");
    await fireEvent.press(screen.getByTestId("two-step-sign-out"));
    await waitFor(() => expect(textOf("status")).toBe("signedOut"));
    expect(alert).toHaveBeenCalledTimes(1);
    alert.mockRestore();
    expect(callsTo("/api/auth/sign-out")).toBe(1);
    expect(screen.queryByTestId("two-step-gate")).toBeNull();
    expect(await require("expo-secure-store").getItemAsync("mymail.cookies")).toBeNull();
  });

  it("Sign out says how many changes waiting to send will be lost", async () => {
    install({ me: [true], routes403: true });
    const q = new CommandQueue(memoryKV(), async () => { throw new ApiError(403, "mfa_required", "x"); });
    await q.enqueue({ kind: "mail.action", messageId: "m1", action: "archive" });
    await q.enqueue({ kind: "task.update", taskId: "t1", patch: { status: "done" } });
    setCommandQueue(q);
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    try {
      await mount();
      await screen.findByTestId("two-step-gate");
      await fireEvent.press(screen.getByTestId("two-step-sign-out"));
      await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
      expect(String(alert.mock.calls[0][1])).toContain("2 changes waiting to send from this phone will be lost.");
      expect(callsTo("/api/auth/sign-out")).toBe(0); // only asked so far
    } finally {
      alert.mockRestore();
      setCommandQueue(null);
    }
  });

  it("Sign out while blocked removes this phone's push token before the session ends, and still signs out if that fails", async () => {
    const store = require("expo-secure-store");
    for (const pushFails of [false, true]) {
      await store.setItemAsync("mymail.cookies", JSON.stringify({ "__Secure-mymail.session_token": "sess.sig" }));
      await store.setItemAsync("mymail.pushToken", "ExponentPushToken[abc]");
      install({ me: [true], routes403: true, pushFails });
      const alert = jest.spyOn(Alert, "alert").mockImplementation((_t, _m, buttons) => { buttons?.find((b) => b.style === "destructive")?.onPress?.(); });
      const r = await render(
        <QueryClientProvider client={client()}><SessionProvider><Status /><TwoStepHost /></SessionProvider></QueryClientProvider>,
      );
      await screen.findByTestId("two-step-gate");
      await fireEvent.press(screen.getByTestId("two-step-sign-out"));
      await waitFor(() => expect(textOf("status")).toBe("signedOut"));
      alert.mockRestore();
      const del = server.calls.indexOf("DELETE /api/push/devices/ExponentPushToken%5Babc%5D");
      expect([pushFails, del]).not.toEqual([pushFails, -1]);
      expect(del).toBeLessThan(server.calls.indexOf("POST /api/auth/sign-out"));
      expect(await store.getItemAsync("mymail.pushToken")).toBeNull();
      expect(await store.getItemAsync("mymail.cookies")).toBeNull();
      await r.unmount();
    }
  });

  it("announces the status line to VoiceOver on iOS", async () => {
    const announce = jest.spyOn(AccessibilityInfo, "announceForAccessibility");
    announce.mockClear();
    install({ me: [true], routes403: true });
    await mount();
    await screen.findByTestId("two-step-gate");
    await fireEvent.press(screen.getByTestId("two-step-check"));
    await screen.findByTestId("two-step-notice");
    await waitFor(() => expect(announce).toHaveBeenCalledWith("Not done yet. Add the passkey to owner@harbour.coffee on the page, then check again."));
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it("never shows in the sample workspace", async () => {
    const qc = client();
    await render(
      <QueryClientProvider client={qc}>
        <SessionProvider initialMode="sample" transportOverride={new SampleTransport()}><Status /><TwoStepHost /></SessionProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(textOf("status")).toBe("signedIn"));
    expect(screen.queryByTestId("two-step-gate")).toBeNull();
  });
});

describe("where the passkey page opens", () => {
  it("is the web account page inside the app, not the phone's browser", () => {
    expect(TWO_STEP_WEB_PATH).toBe("/app/settings/account#passkeys");
    expect(safeAppPath(TWO_STEP_WEB_PATH)).toBe(TWO_STEP_WEB_PATH); // the hash survives signedInUrl
    expect(opensInSystemBrowser(TWO_STEP_WEB_PATH)).toBe(false);
  });
});

describe("Security screens", () => {
  it("App Lock says plainly it protects this phone only and isn't two step sign in", async () => {
    const Security = require("@/app/security").default;
    await render(<Security />);
    expect(await screen.findByText(/App Lock protects this phone only\. It doesn't count as two step sign in/)).toBeTruthy();
  });

  async function mountDevices() {
    const t = new SampleTransport();
    const spy = jest.spyOn(t, "request");
    const gets = (path: string) => spy.mock.calls.filter(([m, p]) => m === "GET" && p === path).length;
    const qc = client();
    const SecurityDevices = require("@/app/security-devices").default;
    await render(
      <QueryClientProvider client={qc}>
        <SessionProvider initialMode="sample" transportOverride={t}><SecurityDevices /></SessionProvider>
      </QueryClientProvider>,
    );
    await screen.findByTestId("sec-passkey-add", {}, { timeout: 4000 });
    await waitFor(() => expect(gets("/passkeys")).toBe(1));
    return gets;
  }

  it("Security and devices: Add a passkey opens the same web page, then two step status and passkeys reload", async () => {
    const gets = await mountDevices();
    expect(gets("/account/auth0-mfa")).toBe(1);
    await fireEvent.press(screen.getByTestId("sec-passkey-add"));
    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith(expect.stringMatching(/\/app\/settings\/account#passkeys$/), expect.anything());
    await waitFor(() => expect(gets("/passkeys")).toBe(2));
    expect(gets("/account/auth0-mfa")).toBe(2);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("Security and devices: coming back to the app reloads two step status and passkeys", async () => {
    const gets = await mountDevices();
    await appGoes("background", "active");
    await waitFor(() => expect(gets("/passkeys")).toBe(2));
    expect(gets("/account/auth0-mfa")).toBe(2);
  });
});

describe("inside a native modal screen (compose, new task, new chat, tool, doc share, comments, file preview)", () => {
  /** A modal screen with something typed in it. */
  function Draft() {
    const [text, setText] = useState("");
    return <TextInput testID="draft" value={text} onChangeText={setText} />;
  }
  const CoveredDraft = withTwoStepCover(Draft);

  async function mountModal() {
    await render(
      <QueryClientProvider client={client()}>
        <SessionProvider><Status /><TwoStepProvider><CoveredDraft /></TwoStepProvider></SessionProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(textOf("status")).toBe("signedIn"));
  }

  it("iOS: the check shows inside the modal, which the root screen can't cover, and what was typed survives", async () => {
    install({ me: [false, true, false] });
    const dismiss = jest.spyOn(Keyboard, "dismiss");
    await mountModal();
    await fireEvent.changeText(screen.getByTestId("draft"), "Hello team, the invoice is attached");
    await act(async () => { reportMfaRequired(); }); // a request from the modal answered 403 mfa_required
    expect(await screen.findByTestId("two-step-gate")).toBeTruthy();
    expect(dismiss).toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId("two-step-check"));
    await waitFor(() => expect(screen.queryByTestId("two-step-gate")).toBeNull());
    expect(screen.getByTestId("draft").props.value).toBe("Hello team, the invoice is attached");
    dismiss.mockRestore();
  });

  it("Android: modals sit inside the app's own view there, so the root screen covers them and the modal adds nothing", async () => {
    Platform.OS = "android";
    install({ me: [false, true] });
    await mountModal();
    await act(async () => { reportMfaRequired(); });
    await waitFor(() => expect(meCalls()).toBe(2));
    await settle(50);
    expect(screen.queryByTestId("two-step-gate")).toBeNull();
  });

  it("every modal screen in the root layout carries the cover", () => {
    const layout = readFileSync(join(__dirname, "..", "src/app/_layout.tsx"), "utf8");
    const modals = [...layout.matchAll(/name="([^"]+)" options=\{\{ presentation: "(?:modal|fullScreenModal|formSheet|pageSheet|transparentModal|containedModal|containedTransparentModal)"/g)].map((m) => m[1]);
    expect(modals.sort()).toEqual(["chat/new", "compose", "doc/comments/[id]", "doc/share/[id]", "files-preview/[id]", "task/new", "tool/[op]"]);
    for (const name of modals) expect([name, (require(`@/app/${name}`).default as { twoStepCovered?: boolean }).twoStepCovered]).toEqual([name, true]);
  });
});

describe("Security and devices: a sign in from the last 15 minutes", () => {
  it("enroll answering reauth_required gets a plain message and a way on, not the server's text", async () => {
    const t = new SampleTransport();
    const raw = "For your safety, sign out and sign in again, then add the passkey.";
    const orig = t.request.bind(t);
    jest.spyOn(t, "request").mockImplementation(((m: string, p: string, b?: unknown) =>
      m === "POST" && p === "/account/auth0-mfa/enroll" ? Promise.reject(new ApiError(403, "reauth_required", raw)) : orig(m as never, p, b)) as never);
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    try {
      const SecurityDevices = require("@/app/security-devices").default;
      await render(
        <QueryClientProvider client={client()}>
          <SessionProvider initialMode="sample" transportOverride={t}><SecurityDevices /></SessionProvider>
        </QueryClientProvider>,
      );
      await fireEvent.press(await screen.findByTestId("sec-mfa-enroll", {}, { timeout: 4000 }));
      await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
      const [title, body, buttons] = alert.mock.calls[0];
      expect(title).toBe("Sign in again first");
      expect(body).toBe("For your safety, Multies asks for a fresh sign in before adding a sign in method. Open your account page, sign in there, and carry on.");
      expect(JSON.stringify(alert.mock.calls[0])).not.toContain(raw);
      const open = buttons?.find((b) => b.text === "Open account page");
      expect(buttons?.map((b) => b.text)).toEqual(["Not now", "Open account page"]);
      (WebBrowser.openBrowserAsync as jest.Mock).mockClear();
      await act(async () => { open?.onPress?.(); });
      expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith(expect.stringMatching(/\/app\/settings\/account$/), expect.anything());
    } finally {
      alert.mockRestore();
    }
  });
});
