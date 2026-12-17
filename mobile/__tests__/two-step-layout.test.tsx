/**
 * Login fix, part 5: what covers what in the real root layout (src/app/_layout.tsx), rendered. The two step check sits
 * over the app; App Lock and the privacy cover sit over the check; the lock offer waits until two step is done; and
 * while the check is up the screens underneath are hidden from TalkBack and VoiceOver.
 *
 * The navigator, splash screen, updates and the bars that float over the app are stubbed; the session, the check and
 * the lock screen are the real ones, against a fake server.
 */
import type { ReactNode } from "react";
import { render, screen, waitFor } from "@testing-library/react-native";

const mockLock = { locked: false, covered: false, settings: { on: true, biometric: false, hasPin: true, after: "0", hide: false }, unlock: jest.fn(), refresh: jest.fn() };

jest.mock("expo-router", () => {
  // The navigator draws nothing here: these tests are about what sits over it.
  const Stack = Object.assign(function Stack() { return null; }, {
    Screen: function Screen() { return null; },
    Protected: function Protected() { return null; },
  });
  return { Stack, router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() }, usePathname: () => "/" };
});
jest.mock("expo-splash-screen", () => ({ preventAutoHideAsync: jest.fn(async () => {}), hideAsync: jest.fn(async () => {}) }));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: { children: ReactNode }) => children,
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));
jest.mock("@/lib/ota/provider", () => ({ OtaProvider: ({ children }: { children: ReactNode }) => children, recordOtaScreen: () => {} }));
jest.mock("@/components/error-boundary", () => ({ AppErrorBoundary: ({ children }: { children: ReactNode }) => children }));
jest.mock("@/components/launch-curtain", () => ({ LaunchCurtain: () => null }));
jest.mock("@/components/held-send-bar", () => ({ HeldSendBar: () => null }));
jest.mock("@/components/quick-actions", () => ({ QuickActionsHost: () => null, QuickToastHost: () => null }));
jest.mock("@/lib/push-task", () => ({}));
jest.mock("@/components/lock-offer", () => {
  const { Text: T } = require("react-native");
  return { LockOffer: () => <T testID="lock-offer">Lock Multies?</T> };
});
jest.mock("@/lib/app-lock", () => ({ ...jest.requireActual("@/lib/app-lock"), useAppLock: () => mockLock }));

function res(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body), headers: { get: () => null } };
}

function serve(blocked: boolean) {
  global.fetch = jest.fn(async (url: string) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, "");
    if (path === "/api/account/me") {
      return res(200, {
        user: { id: "u1", email: "owner@harbour.coffee", name: "Owner", emailVerified: true, twoFactor: false, platformAdmin: false },
        organization: { id: "o1", name: "Harbour Coffee", plan: "pro", isDemo: false, role: "owner", timezone: "Australia/Sydney", country: "AU" },
        mfa: { blocked, graceEndsAt: null, daysLeft: null, auth0Managed: true, localPasswordEnabled: false, sessionMfaVerified: false },
      });
    }
    if (path === "/api/auth/get-session") return res(200, { session: { id: "s1" } });
    return blocked ? res(403, { error: { code: "mfa_required", message: "x" } }) : res(200, {});
  }) as unknown as typeof fetch;
}

type Node = { type: string; props: Record<string, unknown>; children: (Node | string)[] | null };

/** testIDs in the order React Native draws them: a later sibling is drawn over an earlier one. */
function drawOrder(): string[] {
  const out: string[] = [];
  const walk = (n: Node | string | null) => {
    if (!n || typeof n === "string") return;
    if (typeof n.props.testID === "string") out.push(n.props.testID);
    for (const c of n.children ?? []) walk(c);
  };
  const tree = screen.toJSON() as Node | Node[] | null;
  for (const n of Array.isArray(tree) ? tree : [tree]) walk(n);
  return out;
}

function subtreeIds(id: string): string[] {
  const el = screen.getByTestId(id, { includeHiddenElements: true });
  const out: string[] = [];
  const walk = (n: { props: Record<string, unknown>; children: unknown[] }) => {
    for (const c of n.children) {
      if (c && typeof c === "object" && "props" in c) {
        const e = c as { props: Record<string, unknown>; children: unknown[] };
        if (typeof e.props.testID === "string") out.push(e.props.testID);
        walk(e);
      }
    }
  };
  walk(el as unknown as { props: Record<string, unknown>; children: unknown[] });
  return out;
}

async function renderLayout(blocked: boolean, locked: boolean) {
  const store = require("expo-secure-store");
  await store.setItemAsync("mymail.cookies", JSON.stringify({ "__Secure-mymail.session_token": "sess.sig" }));
  await store.deleteItemAsync("mymail.mode");
  mockLock.locked = locked;
  serve(blocked);
  const RootLayout = require("@/app/_layout").default;
  return render(<RootLayout />);
}

describe("the root layout with the two step check", () => {
  it("App Lock is drawn over the check screen, and the check over the app", async () => {
    await renderLayout(true, true);
    await waitFor(() => expect(screen.getByTestId("two-step-gate", { includeHiddenElements: true })).toBeTruthy());
    expect(screen.getByTestId("lock-screen", { includeHiddenElements: true })).toBeTruthy();
    const order = drawOrder();
    expect(order.indexOf("app-content")).toBeGreaterThan(-1);
    expect(order.indexOf("app-content")).toBeLessThan(order.indexOf("two-step-gate"));
    expect(order.indexOf("two-step-gate")).toBeLessThan(order.indexOf("lock-screen"));
    // Siblings, not nested: the lock screen is not part of the check screen, nor the check part of the app.
    expect(subtreeIds("two-step-gate")).not.toContain("lock-screen");
    expect(subtreeIds("app-content")).not.toContain("two-step-gate");
    expect(subtreeIds("app-content")).not.toContain("lock-screen");
  });

  it("while the check is up, the app underneath is hidden from screen readers and the lock offer waits", async () => {
    await renderLayout(true, false);
    await waitFor(() => expect(screen.getByTestId("two-step-gate")).toBeTruthy());
    const app = screen.getByTestId("app-content", { includeHiddenElements: true });
    expect(app.props.importantForAccessibility).toBe("no-hide-descendants");
    expect(app.props.accessibilityElementsHidden).toBe(true);
    expect(screen.queryByTestId("lock-offer", { includeHiddenElements: true })).toBeNull();
  });

  it("without the check, the app is readable and the lock offer can show", async () => {
    await renderLayout(false, false);
    await waitFor(() => expect(screen.getByTestId("lock-offer", { includeHiddenElements: true })).toBeTruthy());
    const app = screen.getByTestId("app-content", { includeHiddenElements: true });
    expect(app.props.importantForAccessibility).toBe("auto");
    expect(app.props.accessibilityElementsHidden).toBe(false);
    expect(screen.queryByTestId("two-step-gate", { includeHiddenElements: true })).toBeNull();
  });
});
