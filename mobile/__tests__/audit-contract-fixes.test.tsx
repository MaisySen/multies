/**
 * Regression suite verifying P0/P1 mobile contract, routing, error handling, and account security fixes.
 */
import { Alert } from "react-native";
import { fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ApiError } from "@/api/errors";
import { SessionProvider } from "@/lib/session";
import { createHandlers } from "@/lib/commands";
import { useWebConfig } from "@/lib/web-config";
import type { Transport } from "@/api/transport";

jest.mock("expo-router", () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), navigate: jest.fn() },
  useLocalSearchParams: () => ({}),
  Stack: { Screen: () => null },
}));

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
  SafeAreaView: ({ children }: { children: ReactNode }) => children,
}));

function makeTransport(
  handler: (method: string, path: string, body?: unknown) => Promise<unknown>,
  kind: "live" | "sample" = "sample",
): Transport {
  return {
    kind,
    async request<T>(method: string, path: string, body?: unknown): Promise<T> {
      return (await handler(method, path, body)) as T;
    },
  };
}

function wrapWithTransport(node: ReactNode, transport: Transport, mode: "live" | "sample" = "sample") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <SessionProvider initialMode={mode} transportOverride={transport}>{node}</SessionProvider>
    </QueryClientProvider>,
  );
}

describe("Mobile Audit Contract Fixes", () => {
  it("Domains: creates with { name }, displays d.name, Verified badge, and MX/SPF/DKIM checks", async () => {
    const calls: { method: string; path: string; body: unknown }[] = [];
    const mockTransport = makeTransport(async (method, path, body) => {
      calls.push({ method, path, body });
      if (path === "/account/me") return { user: { id: "u1", email: "a@b.com", name: "Ada", emailVerified: true, twoFactor: false, platformAdmin: false }, organization: { id: "o1", name: "Acme", slug: "acme", role: "owner", isDemo: false } };
      if (path === "/domains" && method === "GET") {
        return {
          domains: [{
            id: "dom_9",
            name: "acme.au",
            status: "verified",
            records: [{ type: "MX", host: "@", value: "mx.multies.si" }],
            lastCheck: {
              checkedAt: "2026-12-05T00:00:00Z",
              verified: true,
              records: [
                { id: "mx", status: "pass" },
                { id: "spf", status: "pass" },
                { id: "dkim", status: "warn" },
              ],
            },
          }],
        };
      }
      if (path === "/domains" && method === "POST") return { domain: { id: "dom_10" } };
      return {};
    });

    const DomainsScreen = require("@/app/domains").default;
    await wrapWithTransport(<DomainsScreen />, mockTransport);

    expect(await screen.findByText("acme.au")).toBeTruthy();
    expect(screen.getByText("Verified")).toBeTruthy();
    expect(screen.getByText("MX OK")).toBeTruthy();
    expect(screen.getByText("SPF OK")).toBeTruthy();
    expect(screen.getByText("DKIM pending")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("domains-add-open"));
    await fireEvent.changeText(screen.getByTestId("domains-new-input"), "example.com");
    await fireEvent.press(screen.getByTestId("domains-new-submit"));

    await waitFor(() => {
      const post = calls.find((c) => c.method === "POST" && c.path === "/domains");
      expect(post?.body).toEqual({ name: "example.com" });
    });
  });

  it("Admin Console: reads counts.*, renders delegateName, and revokes via delegateUserId", async () => {
    const calls: { method: string; path: string }[] = [];
    const mockTransport = makeTransport(async (method, path) => {
      calls.push({ method, path });
      if (path === "/account/me") return { user: { id: "u1", email: "a@b.com", name: "Ada", emailVerified: true, twoFactor: false, platformAdmin: false }, organization: { id: "o1", name: "Acme", slug: "acme", role: "owner", isDemo: false } };
      if (path === "/org/admin/overview") {
        return { counts: { members: 7, teamMailboxes: 2, personalMailboxes: 3, domains: 4, activeDelegations: 1 } };
      }
      if (path === "/org") return { organization: { id: "o1", name: "Acme" }, plan: { name: "Business" }, usage: { seats: 7 } };
      if (path === "/org/policies") return { policy: { mfaScope: "off", requirePasskey: false, mfaGraceDays: 7, sessionMaxHours: 24, allowGuestInvites: "admins", allowPublicShares: true, allowPersonalMailConnect: true } };
      if (path === "/org/delegations") {
        return {
          delegations: [{
            mailboxId: "mbx_sales",
            mailboxAddress: "sales@acme.au",
            delegateUserId: "usr_42",
            delegateName: "Grace Hopper",
            delegateEmail: "grace@acme.au",
            level: "send_and_read",
          }],
        };
      }
      if (path === "/org/sso/providers") return { providers: [] };
      if (path === "/org/scim/tokens") return { tokens: [] };
      if (method === "DELETE" && path.startsWith("/org/delegations/")) return { ok: true };
      return {};
    });

    const AdminConsoleScreen = require("@/app/admin-console").default;
    await wrapWithTransport(<AdminConsoleScreen />, mockTransport);

    expect(await screen.findByText("Acme")).toBeTruthy();
    expect(screen.getByText("7")).toBeTruthy();
    expect(screen.getByText("5")).toBeTruthy();
    expect(screen.getByText("4")).toBeTruthy();
    expect(screen.getByText("1")).toBeTruthy();

    await fireEvent.press(screen.getAllByText("Delegations")[0]!);
    expect(await screen.findByText("Grace Hopper")).toBeTruthy();

    const alertSpy = jest.spyOn(Alert, "alert").mockImplementation((_t, _m, btns) => {
      (btns as { onPress?: () => void }[])?.[1]?.onPress?.();
    });
    await fireEvent.press(screen.getByText("Grace Hopper"));
    alertSpy.mockRestore();

    await waitFor(() => {
      expect(calls.some((c) => c.method === "DELETE" && c.path === "/org/delegations/mbx_sales/usr_42")).toBe(true);
    });
  });

  it("Agents: displays inbox.address, disabled state, and PATCHes { disabled }", async () => {
    const calls: { method: string; path: string; body: unknown }[] = [];
    const mockTransport = makeTransport(async (method, path, body) => {
      calls.push({ method, path, body });
      if (path === "/account/me") return { user: { id: "u1", email: "a@b.com", name: "Ada", emailVerified: true, twoFactor: false, platformAdmin: false }, organization: { id: "o1", name: "Acme", slug: "acme", role: "owner", isDemo: false } };
      if (path === "/agents") return { agents: [] };
      if (path === "/team/agents") {
        return {
          agents: [{
            userId: "agt_1",
            name: "Triage Bot",
            title: "Support",
            disabled: true,
            inbox: { id: "mbx_1", address: "bot@acme.au" },
          }],
        };
      }
      if (method === "PATCH") return { agent: { userId: "agt_1", disabled: false } };
      return {};
    });

    const AgentsScreen = require("@/app/agents").default;
    await wrapWithTransport(<AgentsScreen />, mockTransport);

    expect(await screen.findByText("bot@acme.au")).toBeTruthy();
    expect(screen.getByText("Paused")).toBeTruthy();
    await fireEvent(screen.getByTestId("team-agent-agt_1-switch"), "valueChange", true);
    await waitFor(() => {
      expect(calls.some((c) => c.method === "PATCH" && c.path === "/team/agents/agt_1" && JSON.stringify(c.body) === JSON.stringify({ disabled: false }))).toBe(true);
    });
  });

  it("Command Sheet go-d routes natively to /docs", () => {
    const navigate = jest.fn();
    const openWeb = jest.fn();
    const h = createHandlers({ navigate, openWeb });
    h["go-d"]({});
    expect(navigate).toHaveBeenCalledWith("/docs");
    expect(openWeb).not.toHaveBeenCalled();
  });

  it("useWebConfig re-throws GET /config failures instead of caching empty object", async () => {
    const failTransport = makeTransport(async (_m, path) => {
      if (path === "/account/me") return { user: { id: "u1", email: "a@b.com", name: "Ada", emailVerified: true, twoFactor: false, platformAdmin: false }, organization: null };
      if (path === "/config") throw new ApiError(503, "unavailable", "Down");
      return {};
    }, "live");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>
        <SessionProvider initialMode="live" transportOverride={failTransport}>{children}</SessionProvider>
      </QueryClientProvider>
    );
    const { result } = await renderHook(() => useWebConfig(), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true), { timeout: 3000 });
    expect(result.current.data).toBeUndefined();
  });

  it("Security & Devices displays pk.device and suppresses 404 passkeys warning", async () => {
    const mockTransport = makeTransport(async (_m, path) => {
      if (path === "/account/me") return { user: { id: "u1", email: "a@b.com", name: "Ada", emailVerified: true, twoFactor: false, platformAdmin: false }, organization: null };
      if (path === "/account/auth0-mfa") return { enrolled: true, methods: [], sessionMfaVerified: true, stepUpFresh: true };
      if (path === "/account/sessions") return { sessions: [] };
      if (path === "/passkeys") throw new ApiError(404, "not_found", "Passkeys off");
      return {};
    });
    const SecurityDevices = require("@/app/security-devices").default;
    await wrapWithTransport(<SecurityDevices />, mockTransport);
    expect(await screen.findByText("Two-step sign-in")).toBeTruthy();
    expect(screen.queryByText("Couldn't load passkeys.")).toBeNull();
  });

  it("Delete Account handles reauth_required with Sign in again button and hides password when hasPassword === false", async () => {
    const store = require("expo-secure-store");
    await store.setItemAsync("mymail.cookies", JSON.stringify({ "__Secure-mymail.session_token": "sess.sig" }));
    await store.setItemAsync("mymail.mode", "live");
    const jsonRes = (status: number, body: unknown) => ({
      ok: status < 400,
      status,
      text: async () => JSON.stringify(body),
      headers: { get: () => null },
    });
    global.fetch = jest.fn(async (url: string, init: { method: string }) => {
      if (url.endsWith("/account/me")) {
        return jsonRes(200, { user: { id: "u1", email: "ada@acme.au", name: "Ada", hasPassword: false, emailVerified: true, twoFactor: false, platformAdmin: false }, organization: null });
      }
      if (url.endsWith("/api/account") && init.method === "DELETE") {
        return jsonRes(403, { error: "reauth_required", message: "Sign in again" });
      }
      return jsonRes(404, {});
    }) as unknown as typeof fetch;
    const DeleteAccount = require("@/app/delete-account").default;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await render(
      <QueryClientProvider client={qc}>
        <SessionProvider><DeleteAccount /></SessionProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText(/Signed in with an external provider/)).toBeTruthy();
    expect(screen.queryByTestId("delete-password")).toBeNull();
    await fireEvent.changeText(screen.getByTestId("delete-confirm-word"), "DELETE");
    const spy = jest.spyOn(Alert, "alert").mockImplementation((_t, _m, btns) => { (btns as { onPress?: () => void }[])?.[1]?.onPress?.(); });
    await fireEvent.press(screen.getByTestId("confirm-delete"));
    spy.mockRestore();
    expect(await screen.findByTestId("reauth-delete")).toBeTruthy();
  });
});
