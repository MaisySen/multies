import fs from "node:fs";
import path from "node:path";
import type { ReactNode } from "react";
import { Platform, Text, View } from "react-native";
import { cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SessionProvider } from "@/lib/session";
import { SampleTransport } from "@/sample/transport";
import { memoryKV, setKV } from "@/lib/kv";
import { LaunchCurtain } from "@/components/launch-curtain";
import {
  AnimatedCheck,
  AnimatedHeader,
  MotionSheet,
  SpringPressable,
} from "@/components/motion";
import { FloatingTabBar } from "@/app/(tabs)/_layout";
import { TabNavContext, TabSwipeHost } from "@/components/tab-swipe";
import { SwipeHint, SwipeRow } from "@/components/swipe-row";
import { CommandSheet } from "@/components/command-sheet";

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

const SRC_ROOT = path.resolve(__dirname, "..", "src");

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listSourceFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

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

describe("iOS TestFlight crash-hardening static invariants", () => {
  it("never imports react-native-reanimated, react-native-worklets, or react-native-gesture-handler in mobile/src runtime", () => {
    const offenders: string[] = [];
    for (const file of listSourceFiles(SRC_ROOT)) {
      const rel = path.relative(SRC_ROOT, file).replace(/\\/g, "/");
      const src = fs.readFileSync(file, "utf8");
      if (/from\s+["'](react-native-reanimated|react-native-worklets|react-native-gesture-handler)["']|require\(\s*["'](react-native-reanimated|react-native-worklets|react-native-gesture-handler)["']\s*\)/.test(src)) {
        offenders.push(rel);
      }
    }
    expect(offenders).toEqual([]);

    const rootLayout = fs.readFileSync(path.join(SRC_ROOT, "app", "_layout.tsx"), "utf8");
    expect(rootLayout).not.toMatch(/\bnativeGestureHandler\b/);
    expect(rootLayout).not.toMatch(/from\s+["']@\/components\/motion["']/);
    expect(rootLayout).toMatch(/from\s+["']@\/components\/launch-curtain["']/);
  });

  it("bans unsafe Fabric Animated.createAnimatedComponent wrappers and SVG useAnimatedProps across mobile/src", () => {
    const offenders: string[] = [];
    for (const file of listSourceFiles(SRC_ROOT)) {
      const src = fs.readFileSync(file, "utf8");
      if (/createAnimatedComponent\s*\(\s*(Pressable|Polyline|Path|SectionList)\s*\)/.test(src)) {
        offenders.push(`${path.relative(SRC_ROOT, file)}: unsafe createAnimatedComponent`);
      }
      if (/\buseAnimatedProps\b/.test(src)) {
        offenders.push(`${path.relative(SRC_ROOT, file)}: useAnimatedProps`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("never mounts BlurView or BarBlur inside AnimatedHeader, FloatingTabBar, MotionSheet, or CommandSheet", () => {
    const files = [
      path.join(SRC_ROOT, "components", "motion.tsx"),
      path.join(SRC_ROOT, "app", "(tabs)", "_layout.tsx"),
      path.join(SRC_ROOT, "components", "command-sheet.tsx"),
    ];
    for (const file of files) {
      const src = fs.readFileSync(file, "utf8");
      expect({ file: path.basename(file), hasBlurView: /<B\.BlurView|<BlurView|<BarBlur/.test(src) }).toEqual({
        file: path.basename(file),
        hasBlurView: false,
      });
    }
  });

  it("never uses LinearTransition layout animations inside virtualized task rows", () => {
    const tasksSrc = fs.readFileSync(path.join(SRC_ROOT, "app", "(tabs)", "tasks.tsx"), "utf8");
    expect(tasksSrc).not.toMatch(/\bLinearTransition\b/);
  });
});

describe("iOS runtime mount, interact, and unmount resilience", () => {
  const originalOs = Platform.OS;

  beforeEach(() => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "ios" });
    mockPush.mockClear();
    setKV(memoryKV());
  });

  afterEach(async () => {
    await cleanup();
    Object.defineProperty(Platform, "OS", { configurable: true, value: originalOs });
  });

  it("mounts and unmounts all hardened iOS primitives cleanly", async () => {
    const onPress = jest.fn();
    const onCheck = jest.fn();
    const onClose = jest.fn();
    const onNav = jest.fn();

    const r = await wrap(
      <TabNavContext.Provider
        value={{
          routes: [
            { key: "today", name: "today", title: "Today" },
            { key: "inbox", name: "inbox", title: "Inbox" },
          ],
          activeIndex: 0,
          goToIndex: jest.fn(),
        }}
      >
        <View>
          <LaunchCurtain ready={false} />
          <AnimatedHeader title="Today" subtitle="Monday" top={44} />
          <TabSwipeHost tabName="today">
            <View>
              <SpringPressable testID="ios-spring-btn" onPress={onPress} scaleTo={0.96} haptic="tick">
                <Text>Press me</Text>
              </SpringPressable>
              <AnimatedCheck checked onPress={onCheck} testID="ios-check" accessibilityLabel="Complete task" />
              <SwipeHint testID="ios-swipe-hint" />
              <SwipeRow
                testID="ios-swipe-row"
                right={{ label: "Done", icon: "check", color: "#157F3B", onAction: jest.fn() }}
              >
                <Text>Row body</Text>
              </SwipeRow>
            </View>
          </TabSwipeHost>
          <FloatingTabBar
            state={{ routes: [{ key: "today", name: "today" }, { key: "inbox", name: "inbox" }], index: 0 }}
            descriptors={{
              today: { options: { title: "Today", tabBarIcon: () => null } },
              inbox: { options: { title: "Inbox", tabBarIcon: () => null, tabBarBadge: 3 } },
            }}
            navigation={{ navigate: onNav, emit: () => ({ defaultPrevented: false }) }}
          />
          <MotionSheet visible title="Sheet" onClose={onClose} testID="ios-sheet">
            <Text>Sheet content</Text>
          </MotionSheet>
          <CommandSheet />
        </View>
      </TabNavContext.Provider>,
    );

    await fireEvent.press(screen.getByTestId("ios-spring-btn"));
    expect(onPress).toHaveBeenCalledTimes(1);

    await fireEvent.press(screen.getByTestId("ios-check"));
    expect(onCheck).toHaveBeenCalledTimes(1);

    await fireEvent.press(screen.getByTestId("ios-swipe-hint"));
    await fireEvent.press(screen.getByTestId("tab-inbox"));
    expect(onNav).toHaveBeenCalledWith("inbox");

    await r.unmount();
  });

  it("mounts and unmounts SignIn, Today, Inbox, and Tasks under Platform.OS === ios", async () => {
    const SignIn = require("@/app/sign-in").default;
    const Today = require("@/app/(tabs)/today").default;
    const Inbox = require("@/app/(tabs)/inbox").default;
    const Tasks = require("@/app/(tabs)/tasks").default;

    for (const [Comp, id] of [
      [SignIn, "sign-in-google"],
      [Today, "today-hero"],
      [Inbox, "mail-scope-tabs"],
      [Tasks, "tasks-screen"],
    ] as const) {
      const rendered = await wrap(<Comp />);
      expect(await screen.findByTestId(id)).toBeTruthy();
      await rendered.unmount();
    }
  });
});
