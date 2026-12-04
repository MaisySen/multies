import type { ReactNode } from "react";
import { StyleSheet } from "react-native";
import { render, screen } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SessionProvider } from "@/lib/session";
import { SampleTransport } from "@/sample/transport";
import { readFileSync } from "fs";
import { join } from "path";
import { g } from "@/components/grouped";
import SpacesScreen from "@/app/spaces";

jest.mock("expo-router", () => ({
  router: { push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: jest.fn() },
  Stack: { Screen: () => null },
}));

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 48, left: 0, right: 0 }),
  SafeAreaView: ({ children }: { children: ReactNode }) => children,
}));

const clients: QueryClient[] = [];
afterEach(() => {
  while (clients.length) clients.pop()!.clear();
});

describe("Galaxy A12s QA regressions", () => {
  it("formats Team Spaces counts with accurate singular and plural words", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    clients.push(qc);
    await render(
      <QueryClientProvider client={qc}>
        <SessionProvider initialMode="sample" transportOverride={new SampleTransport()}>
          <SpacesScreen />
        </SessionProvider>
      </QueryClientProvider>,
    );

    const singular = await screen.findByText(/1 project · 1 channel · 3 people · 1 goal/);
    expect(singular).toBeTruthy();
    expect(screen.getByText(/1 project · 2 channels · 4 people · 2 goals/)).toBeTruthy();
    expect(screen.queryByText(/1 projects|1 channels|1 people|1 goals/)).toBeNull();
  });

  it("gives GroupRow value enough width and keeps compose/settings bottom safe-area clearance", () => {
    const valueStyle = StyleSheet.flatten(g.value);
    expect(valueStyle).toBeTruthy();
    expect(valueStyle!.maxWidth).toBe("56%");
    expect(valueStyle!.textAlign).toBe("right");

    const composeSrc = readFileSync(join(__dirname, "../src/app/compose.tsx"), "utf8");
    const settingsSrc = readFileSync(join(__dirname, "../src/app/settings.tsx"), "utf8");
    expect(composeSrc).toContain("paddingBottom: insets.bottom + space.xxl + space.xl");
    expect(settingsSrc).toContain("paddingBottom: insets.bottom + space.xxl + space.xl");
  });
});
