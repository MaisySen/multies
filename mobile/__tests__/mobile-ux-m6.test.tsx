/**
 * Wave M6 regression tests: navigation deduplication, route registration,
 * Connections/Settings/Account fixes, Helpdesk/Admin Console/Tasks/Chat overhauls,
 * and typography/dash compliance across modified files.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Alert } from "react-native";
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { SessionProvider } from "@/lib/session";
import { SampleTransport } from "@/sample/transport";
import type { Transport } from "@/api/transport";
import { LINKS } from "@/config";
import { setKV, memoryKV } from "@/lib/kv";
import { canonicalNativeTarget, dedupeSectionPages, nativeRoute, parseMenu } from "@/lib/nav-menu";
import { phoneTarget } from "@/lib/global-search";
import { resetWebLink } from "@/lib/web-open";
import { SAMPLE_NAV_MENU } from "@/sample/nav-menu";
import More from "@/app/(tabs)/more";
import MoreSection from "@/app/more/[section]";
import Settings from "@/app/settings";
import ConnectionsScreen from "@/app/connections";
import AccountScreen from "@/app/account";
import HelpdeskScreen from "@/app/helpdesk";
import AdminConsoleScreen from "@/app/admin-console";
import Chat from "@/app/(tabs)/chat";
import Tasks from "@/app/(tabs)/tasks";

let mockParams: Record<string, string> = {};
const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  router: {
    push: (...a: unknown[]) => mockPush(...a),
    back: jest.fn(),
    replace: jest.fn(),
    navigate: jest.fn(),
    canGoBack: () => true,
  },
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (cb: () => void) => {
    require("react").useEffect(cb, [cb]);
  },
  useIsFocused: () => true,
  Stack: { Screen: () => null, Protected: () => null },
}));

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
  SafeAreaView: ({ children }: { children: ReactNode }) => children,
}));

const mockOpenBrowser = jest.fn(async (_u: string) => ({ type: "dismiss" }));
const mockOpenAuthSession = jest.fn(async (_u: string) => ({ type: "success", url: "multies://connected" }));
jest.mock("expo-web-browser", () => ({
  openBrowserAsync: (u: string) => mockOpenBrowser(u),
  openAuthSessionAsync: (u: string) => mockOpenAuthSession(u),
}));

configure({ asyncUtilTimeout: 10_000 });
jest.setTimeout(180_000);

const clients: QueryClient[] = [];
async function wrap(ui: ReactNode, transport: Transport = new SampleTransport()) {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { retry: false, gcTime: Infinity },
    },
  });
  clients.push(qc);
  const r = await render(
    <QueryClientProvider client={qc}>
      <SessionProvider initialMode="sample" transportOverride={transport}>
        {ui}
      </SessionProvider>
    </QueryClientProvider>,
  );
  return { ...r, transport };
}

beforeEach(() => {
  mockPush.mockClear();
  mockParams = {};
  mockOpenBrowser.mockClear();
  mockOpenAuthSession.mockClear();
  setKV(memoryKV());
  resetWebLink();
});

afterEach(async () => {
  await cleanup();
  while (clients.length) clients.pop()!.clear();
  onlineManager.setOnline(true);
  jest.restoreAllMocks();
});

describe("Wave M6: Mobile navigation, dedupe, and UI/UX polish", () => {
  it("maps native routes accurately without hijacking PDF templates or search routes", () => {
    expect(nativeRoute("/app/mailboxes")).toBe("/email-setup");
    expect(nativeRoute("/app/settings/billing")).toBe("/billing");
    expect(nativeRoute("/app/settings/notifications")).toBe("/notification-settings");
    expect(nativeRoute("/app/settings/appearance")).toBe("/appearance");
    expect(nativeRoute("/app/settings/mail-archive")).toBe("/mail-archive");
    expect(nativeRoute("/app/settings/delegations")).toBe("/admin-console?tab=delegations");
    expect(nativeRoute("/app/settings/sso")).toBe("/admin-console?tab=sso");
    expect(nativeRoute("/app/tools/templates")).toBeNull();
    expect(canonicalNativeTarget("/app/settings/connections", { tasks: true })).toBe("/connections");
    expect(canonicalNativeTarget("/app/settings/apps", { tasks: true })).toBe("/connections");
    expect(phoneTarget({ type: "docs", id: "links", url: "/app/docs/links" })).toEqual({
      kind: "screen",
      pathname: "/link-library",
      params: {},
    });
    expect(phoneTarget({ type: "docs", id: "help", url: "/app/docs/help-center" })).toEqual({
      kind: "screen",
      pathname: "/help-center",
      params: {},
    });
    expect(phoneTarget({ type: "docs", id: "shortlinks", url: "/app/tools/links" })).toEqual({
      kind: "screen",
      pathname: "/links",
      params: {},
    });
  });

  it("deduplicates More sections so no section renders duplicate routes", async () => {
    const menu = parseMenu(SAMPLE_NAV_MENU)!;
    const socialSection = menu.sections.find((s) => s.id === "social")!;
    const dedupedSocial = dedupeSectionPages(socialSection.pages, { tasks: true });
    expect(dedupedSocial.some((p) => p.to === "/app/social/posts")).toBe(true);
    expect(dedupedSocial.some((p) => p.to === "/app/social")).toBe(false);

    mockParams = { section: "workspace" };
    await wrap(<MoreSection />);
    expect(await screen.findByTestId("more-section-workspace")).toBeTruthy();
    const connectionsRows = screen.queryAllByText("Connections");
    expect(connectionsRows.length).toBeLessThanOrEqual(1);
  });

  it("opens single-page More tiles directly (e.g. Workspace Settings -> /settings)", async () => {
    await wrap(<More />);
    const wsTile = await screen.findByTestId("more-tile-workspace");
    await fireEvent.press(wsTile);
    expect(mockPush).toHaveBeenCalledWith("/settings");
  });

  it("opens Acceptable Use for Community Rules on Settings", async () => {
    await wrap(<Settings />);
    const rulesRow = await screen.findByTestId("community-rules");
    await fireEvent.press(rulesRow);
    await waitFor(() => {
      expect(mockOpenBrowser).toHaveBeenCalledWith(expect.stringContaining(LINKS.acceptableUse.replace(/^https?:\/\//, "")));
    });
  });

  it("supports OAuth reconnect and confirms before disconnecting on Connections", async () => {
    const alertSpy = jest.spyOn(Alert, "alert");
    let confirmed = false;
    const sample = new SampleTransport();
    const transport: Transport = {
      kind: "sample",
      request: async <T,>(method: Parameters<Transport["request"]>[0], path: string, body?: unknown) => {
        if (method === "POST" && /^\/apps\/accounts\/[^/]+\/reconnect$/.test(path)) {
          return { redirectUrl: "https://auth.example.com/oauth" } as T;
        }
        if (method === "POST" && /^\/apps\/accounts\/[^/]+\/confirm$/.test(path)) {
          confirmed = true;
          return { account: { id: "ca_fb", app: "facebook", handle: "Harbour", status: "active" } } as T;
        }
        return sample.request<T>(method, path, body);
      },
    };
    await wrap(<ConnectionsScreen />, transport);
    expect(await screen.findByTestId("conn-social-accounts")).toBeTruthy();
    expect(screen.getByTestId("conn-email-setup")).toBeTruthy();

    const reconnectButtons = await screen.findAllByTestId(/^conn-reconnect-/);
    expect(reconnectButtons.length).toBeGreaterThan(0);
    await fireEvent.press(reconnectButtons[0]);
    await waitFor(() => {
      expect(mockOpenAuthSession).toHaveBeenCalled();
      expect(confirmed).toBe(true);
    });
    await waitFor(() => {
      expect(screen.getAllByTestId(/^conn-reconnect-/)[0].props.accessibilityState?.disabled).toBeFalsy();
    });

    const disconnectButtons = await screen.findAllByTestId(/^conn-disconnect-/);
    await fireEvent.press(disconnectButtons[0]);
    expect(alertSpy).toHaveBeenCalled();
  });

  it("never shows both account-idp and account-web for security-devices on Account", async () => {
    await wrap(<AccountScreen />);
    await waitFor(() => {
      const hasIdp = !!screen.queryByTestId("account-idp");
      const hasWeb = !!screen.queryByTestId("account-web");
      expect(hasIdp || hasWeb).toBe(true);
      expect(hasIdp && hasWeb).toBe(false);
    });
  });

  it("removes duplicate Help Center button from Helpdesk body", async () => {
    await wrap(<HelpdeskScreen />);
    expect(await screen.findByTestId("hd-help-center-btn")).toBeTruthy();
    expect(screen.queryByTestId("hd-goto-help-center")).toBeNull();
  });

  it("honors ?tab=delegations param on Admin Console", async () => {
    mockParams = { tab: "delegations" };
    await wrap(<AdminConsoleScreen />);
    expect(await screen.findByText(/Shared Mailbox Delegations/i)).toBeTruthy();
  });

  it("honors ?tab=sso param on Admin Console", async () => {
    mockParams = { tab: "sso" };
    await wrap(<AdminConsoleScreen />);
    expect(await screen.findByText(/SSO Providers/i)).toBeTruthy();
  });

  it("renders Chat header action without duplicate bottom DM button when channels exist", async () => {
    await wrap(<Chat />);
    expect(await screen.findByText("Channels")).toBeTruthy();
    expect(screen.getByTestId("new-dm")).toBeTruthy();
    expect(screen.queryByTestId("new-dm-button")).toBeNull();
  });

  it("renders Tasks LargeTitle, NotificationBell, and avoids duplicate Mine/My tasks filters", async () => {
    await wrap(<Tasks />);
    expect(await screen.findByText("To do (2)")).toBeTruthy();
    expect(screen.getByTestId("tasks-options-btn")).toBeTruthy();
    expect(screen.getByTestId("open-notifications")).toBeTruthy();
    expect(screen.queryByText("My tasks")).toBeNull();
  });

  it("registers all signed-in routes cleanly with headerShown: false on ScreenHeader routes", () => {
    const layoutSrc = readFileSync(join(__dirname, "../src/app/_layout.tsx"), "utf8");
    const newlyRegistered = [
      "account",
      "billing",
      "get-started",
      "language",
      "appearance",
      "calendar",
      "calendar-settings",
      "one-inbox",
      "meeting-notes/[id]",
    ];
    for (const route of newlyRegistered) {
      expect(layoutSrc).toContain(`name="${route}"`);
    }
    const screenHeaderRoutes = [
      "account",
      "billing",
      "get-started",
      "language",
      "appearance",
      "calendar",
      "calendar-settings",
      "one-inbox",
      "meeting-notes/[id]",
      "more/[section]",
      "settings",
      "review",
      "goals",
      "security",
      "invoices",
      "invoice/[id]",
      "scheduling",
      "links",
      "forms",
      "form/[id]",
      "time",
      "automations",
      "ask",
      "contracts",
      "contract/[id]",
      "booking-poll/[id]",
      "booking-event/[id]",
      "tables",
      "table/[id]",
      "sites",
      "site-page/[id]",
      "helpdesk",
      "ticket/[id]",
      "help-center",
    ];
    for (const route of screenHeaderRoutes) {
      const rx = new RegExp(`name="${route.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*headerShown:\\s*false`);
      expect(layoutSrc).toMatch(rx);
    }
  });

  it("contains zero em-dashes or en-dashes across modified mobile source files", () => {
    const files = [
      "src/lib/nav-menu.ts",
      "src/app/_layout.tsx",
      "src/app/(tabs)/more.tsx",
      "src/app/more/[section].tsx",
      "src/app/(tabs)/tasks.tsx",
      "src/app/(tabs)/chat.tsx",
      "src/app/connections.tsx",
      "src/app/settings.tsx",
      "src/app/account.tsx",
      "src/app/workspaces.tsx",
      "src/app/social.tsx",
      "src/app/helpdesk.tsx",
      "src/app/help-center.tsx",
      "src/app/ask.tsx",
      "src/app/tools.tsx",
      "src/app/spaces.tsx",
      "src/app/space/[id].tsx",
      "src/app/lobby.tsx",
      "src/app/dashboards.tsx",
      "src/app/reports.tsx",
      "src/app/agents.tsx",
      "src/app/ai-control.tsx",
      "src/app/templates.tsx",
      "src/app/link-library.tsx",
      "src/app/links.tsx",
      "src/app/team-manage.tsx",
      "src/app/domains.tsx",
      "src/app/admin-console.tsx",
      "src/app/security-devices.tsx",
    ];
    for (const rel of files) {
      const content = readFileSync(join(__dirname, "..", rel), "utf8");
      expect(content).not.toMatch(/[\u2013\u2014]/);
    }
  });
});
