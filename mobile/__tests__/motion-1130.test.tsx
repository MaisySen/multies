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
