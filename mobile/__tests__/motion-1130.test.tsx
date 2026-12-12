import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Text, View } from "react-native";
import type { ReactNode } from "react";
import { SessionProvider } from "@/lib/session";
import { SampleTransport } from "@/sample/transport";
import { memoryKV, setKV } from "@/lib/kv";
import {
  AnimatedCheck,
  AnimatedSegmented,
  IconFrame,
  LaunchCurtain,
  MotionSheet,
  ScrollMorphFab,
  TypingWave,
} from "@/components/motion";
import { FloatingTabBar } from "@/app/(tabs)/_layout";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  router: { push: (...a: unknown[]) => mockPush(...a), replace: jest.fn(), back: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({}),
  useSegments: () => [],
  usePathname: () => "/today",
  Stack: { Screen: () => null },
  Tabs: Object.assign(({ children }: { children: ReactNode }) => children, { Screen: () => null }),
}));

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
  SafeAreaView: ({ children }: { children: ReactNode }) => children,
  SafeAreaProvider: ({ children }: { children: ReactNode }) => children,
}));

async function wrap(ui: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return await render(
    <QueryClientProvider client={qc}>
      <SessionProvider initialMode="sample" transportOverride={new SampleTransport()}>
        {ui}
      </SessionProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockPush.mockClear();
  setKV(memoryKV());
});

afterEach(async () => {
  await cleanup();
});

describe("Multies 1.13.0 motion primitives", () => {
  it("renders AnimatedSegmented, AnimatedCheck, IconFrame, MotionSheet, TypingWave, ScrollMorphFab, and FloatingTabBar cleanly", async () => {
    const onSeg = jest.fn();
    const onCheck = jest.fn();
    const onClose = jest.fn();
    const onFab = jest.fn();
    const onNav = jest.fn();

    const r = await render(
      <View>
        <LaunchCurtain ready />
        <AnimatedSegmented
          label="View"
          value="list"
          options={[{ id: "list", label: "List" }, { id: "board", label: "Board" }]}
          onChange={onSeg}
        />
        <AnimatedCheck checked={false} onPress={onCheck} testID="test-check" accessibilityLabel="Toggle check" />
        <IconFrame icon="sparkle" tone="brand" testID="test-frame" />
        <TypingWave />
        <ScrollMorphFab icon="edit-3" label="Compose" onPress={onFab} testID="test-fab" />
        <FloatingTabBar
          state={{ routes: [{ key: "today", name: "today" }, { key: "inbox", name: "inbox" }], index: 0 }}
          descriptors={{
            today: { options: { title: "Today", tabBarIcon: () => null } },
            inbox: { options: { title: "Inbox", tabBarIcon: () => null, tabBarBadge: 4 } },
          }}
          navigation={{ navigate: onNav, emit: () => ({ defaultPrevented: false }) }}
        />
      </View>,
    );

    expect(screen.getByTestId("test-frame")).toBeTruthy();
    expect(screen.getByTestId("typing-wave")).toBeTruthy();
    expect(screen.getByTestId("floating-tab-bar")).toBeTruthy();

    await fireEvent.press(screen.getByText("Board"));
    expect(onSeg).toHaveBeenCalledWith("board");

    await fireEvent.press(screen.getByTestId("test-check"));
    expect(onCheck).toHaveBeenCalledTimes(1);

    await fireEvent.press(screen.getByTestId("test-fab"));
    expect(onFab).toHaveBeenCalledTimes(1);

    await fireEvent.press(screen.getByTestId("tab-inbox"));
    expect(onNav).toHaveBeenCalledWith("inbox");
    await r.unmount();

    // Verify React Navigation 8 / expo-router ~58 tabBar contract (emitter + navigateToTab without navigation)
    const onTabKey = jest.fn();
    const onEmit = jest.fn(() => ({ defaultPrevented: false }));
    const rn8 = await render(
      <FloatingTabBar
        state={{
          index: 0,
          routes: [
            { key: "today-k", name: "today" },
            { key: "inbox-k", name: "inbox" },
          ],
        }}
        descriptors={{
          "today-k": { options: { title: "Today", tabBarIcon: () => null } },
          "inbox-k": { options: { title: "Inbox", tabBarIcon: () => null, tabBarBadge: 4 } },
        }}
        emitter={{ emit: onEmit }}
        navigateToTab={onTabKey}
      />,
    );
    await fireEvent.press(screen.getByTestId("tab-inbox"));
    expect(onEmit).toHaveBeenCalledWith({ type: "tabPress", target: "inbox-k", canPreventDefault: true });
    expect(onTabKey).toHaveBeenCalledWith("inbox-k");
    await rn8.unmount();

    const s = await render(
      <MotionSheet visible title="Picker" onClose={onClose} testID="test-sheet">
        <Text>Sheet body</Text>
      </MotionSheet>,
    );
    expect(screen.getByTestId("test-sheet")).toBeTruthy();
    await s.unmount();
  });
});

describe("Sign-In 1.13.0 direct Google OAuth & Apple 1.2 compliance", () => {
  it("renders Google and Email/Passkey buttons alongside Terms link and passes connection=google-oauth2", async () => {
    const WebBrowser = require("expo-web-browser");
    WebBrowser.openAuthSessionAsync.mockClear();
    const SignIn = require("@/app/sign-in").default;
    await wrap(<SignIn />);

    expect(await screen.findByTestId("agree-line")).toBeTruthy();
    expect(screen.getByTestId("sign-in-google")).toBeTruthy();
    expect(screen.getByTestId("sign-in")).toBeTruthy();
    expect(screen.getByTestId("sign-up")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("sign-in-google"));
    await waitFor(() => expect(WebBrowser.openAuthSessionAsync).toHaveBeenCalledTimes(1));
    expect(WebBrowser.openAuthSessionAsync.mock.calls[0]?.[0]).toContain("connection=google-oauth2");
  });
});

describe("Scope & Folder Drawers replace overflowing pill bars", () => {
  it("opens Tasks Scope Sheet and Inbox Folder Sheet cleanly", async () => {
    const Tasks = require("@/app/(tabs)/tasks").default;
    const t = await wrap(<Tasks />);
    await fireEvent.press(await screen.findByTestId("tasks-scope-btn"));
    expect(await screen.findByTestId("tasks-scope-sheet")).toBeTruthy();
    await t.unmount();

    const Inbox = require("@/app/(tabs)/inbox").default;
    const i = await wrap(<Inbox />);
    await fireEvent.press(await screen.findByTestId("inbox-folder-btn"));
    expect(await screen.findByTestId("inbox-folder-sheet")).toBeTruthy();
    await i.unmount();
  });
});

describe("Liquid Glass surfaces, swipe hosts, and flagship feature richness", () => {
  it("renders AmbientAurora, GlassSurface, LuminousBadge, and TabSwipeHost cleanly", async () => {
    const { AmbientAurora, GlassSurface, LuminousBadge } = require("@/components/aurora");
    const { TabNavContext, TabSwipeHost } = require("@/components/tab-swipe");
    const goToIndex = jest.fn();

    const r = await render(
      <TabNavContext.Provider
        value={{
          routes: [
            { key: "today", name: "today", title: "Today" },
            { key: "inbox", name: "inbox", title: "Inbox" },
          ],
          activeIndex: 0,
          goToIndex,
        }}
      >
        <TabSwipeHost tabName="today">
          <View>
            <AmbientAurora preset="brandBlue" height={160} testID="test-aurora" />
            <GlassSurface testID="test-glass">
              <LuminousBadge label="Live" tone="emerald" testID="test-luminous" />
            </GlassSurface>
          </View>
        </TabSwipeHost>
      </TabNavContext.Provider>,
    );

    expect(screen.getByTestId("test-aurora")).toBeTruthy();
    expect(screen.getByTestId("test-glass")).toBeTruthy();
    expect(screen.getByTestId("test-luminous")).toBeTruthy();
    expect(screen.getByTestId("tab-swipe-today")).toBeTruthy();
    await r.unmount();
  });

  it("cycles SignIn interactive capability showcase cleanly with zero banned eyebrow", async () => {
    const SignIn = require("@/app/sign-in").default;
    const s = await wrap(<SignIn />);

    expect(screen.queryByText(/SIGN IN TO MULTIES/i)).toBeNull();
    expect(await screen.findByText("Zero clutter triage")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("sign-in-showcase"));
    expect(await screen.findByText("Spaces, lists & Kanban")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("showcase-dot-2"));
    expect(await screen.findByText("Team chat & channels")).toBeTruthy();
    await s.unmount();
  });

  it("renders Today Focus Timer + AI Brief and toggles focus & brief cleanly", async () => {
    const Today = require("@/app/(tabs)/today").default;
    const t = await wrap(<Today />);

    expect(await screen.findByTestId("today-focus-card")).toBeTruthy();
    expect(screen.getByText("25:00")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("today-focus-toggle"));
    expect(await screen.findByText("Pause")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("today-focus-toggle"));

    await fireEvent.press(screen.getByTestId("today-brief-toggle"));
    expect(await screen.findByTestId("today-brief-body")).toBeTruthy();
    await t.unmount();
  });

  it("renders Inbox quick filters + Ask AI + Personal/Shared scope and toggles filter state", async () => {
    const Inbox = require("@/app/(tabs)/inbox").default;
    const i = await wrap(<Inbox />);

    expect(await screen.findByTestId("mail-scope-tabs")).toBeTruthy();
    expect(await screen.findByTestId("inbox-filter-all")).toBeTruthy();
    expect(screen.getByTestId("inbox-ask-ai")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("inbox-filter-unread"));
    expect(screen.getByTestId("inbox-filter-unread").props.accessibilityState?.selected).toBe(true);
    await fireEvent.press(screen.getByTestId("inbox-ask-ai"));
    expect(mockPush).toHaveBeenCalledWith("/ask");
    await i.unmount();
  });

  it("renders Tasks Progress Ribbon, Chat Team/Customers segmented switcher, and More Studio Hub", async () => {
    const Tasks = require("@/app/(tabs)/tasks").default;
    const tk = await wrap(<Tasks />);
    expect(await screen.findByTestId("tasks-progress-ribbon")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("tasks-ribbon-open"));
    expect(screen.getByTestId("tasks-ribbon-open").props.accessibilityState?.selected).toBe(true);
    await tk.unmount();

    const Chat = require("@/app/(tabs)/chat").default;
    const ch = await wrap(<Chat />);
    expect(await screen.findByTestId("chat-segment-tabs")).toBeTruthy();
    expect(screen.getByTestId("chat-filter-input")).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId("chat-filter-input"), "general");
    await fireEvent.press(screen.getByText(/^Customers/));
    expect(await screen.findByTestId("chat-provider-whatsapp")).toBeTruthy();
    expect(screen.getByTestId("chat-provider-instagram")).toBeTruthy();
    expect(screen.getByTestId("chat-provider-facebook")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("chat-customers-connect"));
    expect(mockPush).toHaveBeenCalledWith("/channels");
    await ch.unmount();

    const More = require("@/app/(tabs)/more").default;
    const mr = await wrap(<More />);
    expect(await screen.findByTestId("more-inbox-link")).toBeTruthy();
    expect(screen.getByTestId("more-ask-link")).toBeTruthy();
    expect(screen.getByTestId("more-meetings-link")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("more-meetings-link"));
    expect(mockPush).toHaveBeenCalledWith("/meetings");
    await mr.unmount();
  });
});
