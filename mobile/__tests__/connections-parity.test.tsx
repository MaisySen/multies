/**
 * Wave 6: Mobile Connections & Social parity tests.
 */
import { fireEvent, render, screen } from "@testing-library/react-native";
import { router } from "expo-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { SessionProvider } from "@/lib/session";
import { SampleTransport } from "@/sample/transport";
import { SOCIAL_NETWORKS } from "@/lib/social";
import { APPS_RETURN, SOCIAL_RETURN } from "@/lib/social-queries";
import { WEB_PAGES } from "@/config";

let mockParams: Record<string, string> = {};
jest.mock("expo-router", () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => false },
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (cb: () => void) => { require("react").useEffect(cb, [cb]); },
  Stack: { Screen: () => null },
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaView: ({ children }: { children: ReactNode }) => children,
}));

async function wrap(node: ReactNode, transport = new SampleTransport()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  const view = await render(
    <QueryClientProvider client={qc}>
      <SessionProvider initialMode="sample" transportOverride={transport}>{node}</SessionProvider>
    </QueryClientProvider>,
  );
  return { ...view, transport };
}

describe("Wave 6 mobile connections & social parity", () => {
  it("uses matching server contracts for LinkedIn images, social web URLs, and OAuth return URLs", () => {
    expect(SOCIAL_NETWORKS.linkedin.image).toBe("optional");
    expect(WEB_PAGES.socialAccounts).toMatch(/\/app\/social\/accounts$/);
    expect(APPS_RETURN).toMatch(/\/app\/settings\/apps$/);
    expect(SOCIAL_RETURN).toMatch(/\/app\/social\/accounts$/);
  });

  it("SampleTransport handles server-shaped Social Library (kind/name/body) and numeric Analytics range", async () => {
    const t = new SampleTransport();
    const created = await t.request<{ item: { id: string; kind: string; name: string; body: string } }>("POST", "/social/library", {
      kind: "caption",
      name: "Holiday launch",
      body: "Shipping today",
    });
    expect(created.item.kind).toBe("caption");
    expect(created.item.name).toBe("Holiday launch");
    expect(created.item.body).toBe("Shipping today");

    const analytics = await t.request<{ range: number; rows: unknown[]; sent: number }>("GET", "/social/analytics?range=7");
    expect(analytics.range).toBe(7);
    expect(Array.isArray(analytics.rows)).toBe(true);
    expect(typeof analytics.sent).toBe("number");
  });

  it("renders Connections screen with Sample workspace accounts", async () => {
    mockParams = {};
    const Connections = require("@/app/connections").default;
    await wrap(<Connections />);
    expect(await screen.findByTestId("connections-screen")).toBeTruthy();
    expect(await screen.findByTestId("conn-whatsapp-section")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("conn-connect-whatsapp"));
    expect(router.push).toHaveBeenCalledWith("/channels");
  });

  it("renders ConnectMailbox 6-digit verification step when verify param is present", async () => {
    mockParams = { verify: "mc_test_1", email: "team@example.com" };
    const ConnectMailbox = require("@/app/connect-mailbox").default;
    await wrap(<ConnectMailbox />);
    expect(await screen.findByTestId("connect-verify")).toBeTruthy();
    expect(screen.getByTestId("connect-verify-code")).toBeTruthy();
    expect(screen.getByTestId("connect-verify-submit")).toBeTruthy();
  });
});
