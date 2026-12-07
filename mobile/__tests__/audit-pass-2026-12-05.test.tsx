/**
 * Full-product audit pass (Wave 4) mobile regression lock:
 * Covers web-alert fallback, mpar4 poll tally & helpdesk filters, and settings admin gating.
 */
import { Alert, Platform } from "react-native";
import { render, screen } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { SessionProvider } from "@/lib/session";
import { showAlert, confirmAction } from "@/lib/web-alert";
import { sampleMpar4, mpar4Route } from "@/sample/mpar4";
import { resolveNativeIntentPath } from "@/lib/native-intent";
import type { Transport } from "@/api/transport";

jest.mock("expo-router", () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), navigate: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({}),
  Stack: { Screen: () => null },
}));

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
  SafeAreaView: ({ children }: { children: ReactNode }) => children,
}));

function makeTransport(handler: (method: string, path: string, body?: unknown) => Promise<unknown>): Transport {
  return {
    kind: "sample",
    async request<T>(method: string, path: string, body?: unknown): Promise<T> {
      return (await handler(method, path, body)) as T;
    },
  };
}

const activeQcs: QueryClient[] = [];

function wrapWithTransport(node: ReactNode, transport: Transport) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  activeQcs.push(qc);
  return render(
    <QueryClientProvider client={qc}>
      <SessionProvider initialMode="sample" transportOverride={transport}>{node}</SessionProvider>
    </QueryClientProvider>,
  );
}

describe("Audit Pass Wave 4 Mobile Regressions", () => {
  const origOs = Platform.OS;

  afterEach(() => {
    Platform.OS = origOs;
    jest.restoreAllMocks();
    for (const qc of activeQcs.splice(0)) qc.clear();
  });

  it("web-alert uses browser alert/confirm on web and native Alert.alert elsewhere", () => {
    const nativeSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    Platform.OS = "ios";
    showAlert("Saved", "Changes updated");
    expect(nativeSpy).toHaveBeenCalledWith("Saved", "Changes updated");

    const onConfirm = jest.fn();
    confirmAction("Delete item", "Cannot undo", "Delete", onConfirm, true);
    expect(nativeSpy).toHaveBeenCalledTimes(2);

    Platform.OS = "web";
    const origAlert = globalThis.alert;
    const origConfirm = globalThis.confirm;
    const webAlert = jest.fn();
    const webConfirm = jest.fn(() => true);
    globalThis.alert = webAlert;
    globalThis.confirm = webConfirm;
    try {
      showAlert("Web title", "Web detail");
      expect(webAlert).toHaveBeenCalledWith("Web title\nWeb detail");

      const confirmed = jest.fn();
      confirmAction("Confirm title", "Proceed?", "Yes", confirmed);
      expect(webConfirm).toHaveBeenCalledWith("Confirm title\n\nProceed?");
      expect(confirmed).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.alert = origAlert;
      globalThis.confirm = origConfirm;
    }
  });

  it("mpar4 sample polls tally handles missing yes counts without NaN and Helpdesk supports All view", async () => {
    const state = sampleMpar4(Date.now());
    if (state.polls[0]?.options[0]) {
      delete (state.polls[0].options[0] as { yes?: number }).yes;
    }
    const out = mpar4Route(state, "GET", "/booking/polls") as { polls: { votes: number }[] };
    expect(Array.isArray(out.polls)).toBe(true);
    for (const p of out.polls) {
      expect(Number.isFinite(p.votes)).toBe(true);
    }

    const calls: string[] = [];
    const mockTransport = makeTransport(async (_m, path) => {
      calls.push(path);
      if (path === "/account/me") {
        return { user: { id: "u1", email: "a@b.com", name: "Ada", emailVerified: true, twoFactor: false, platformAdmin: false }, organization: { id: "o1", name: "Acme", slug: "acme", role: "owner", isDemo: false } };
      }
      if (path.startsWith("/helpdesk/tickets")) {
        return { on: true, tickets: [], counts: { open: 0, mine: 0, unassigned: 0, breaching: 0 } };
      }
      return {};
    });
    const HelpdeskScreen = require("@/app/helpdesk").default;
    await wrapWithTransport(<HelpdeskScreen />, mockTransport);
    expect(await screen.findByText("All")).toBeTruthy();
    expect(calls.some((p) => p.startsWith("/helpdesk/tickets?view="))).toBe(true);
  });

  it("Settings hides Admin Console row from ordinary members", async () => {
    const mockTransport = makeTransport(async (_m, path) => {
      if (path === "/account/me") {
        return { user: { id: "u2", email: "member@b.com", name: "Grace", emailVerified: true, twoFactor: false, platformAdmin: false }, organization: { id: "o1", name: "Acme", slug: "acme", role: "member", isDemo: false } };
      }
      if (path === "/mailboxes") return { mailboxes: [] };
      if (path === "/domains") return { domains: [] };
      if (path === "/blocks") return { blocks: [] };
      if (path === "/account/tours") return { checklist: null };
      if (path === "/web/config") return {};
      return {};
    });
    const SettingsScreen = require("@/app/settings").default;
    await wrapWithTransport(<SettingsScreen />, mockTransport);
    expect(await screen.findByText("Grace")).toBeTruthy();
    expect(screen.queryByTestId("admin-console-link")).toBeNull();
  });

  it("native-intent resolves multies:// deep links identically to mymail://", () => {
    expect(resolveNativeIntentPath("multies:///app/mail")).toEqual({ route: "/inbox" });
    expect(resolveNativeIntentPath("multies://app/mail")).toEqual({ route: "/inbox" });
    expect(resolveNativeIntentPath("multies://settings")).toEqual({ route: "/settings" });
    expect(resolveNativeIntentPath("multies://auth/callback?code=abc")).toEqual({ route: "multies://auth/callback?code=abc" });
  });
});
