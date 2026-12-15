/**
 * Regression tests for the Android Contacts infinite loading shimmer,
 * deep-link back-button escape hatch, and HttpTransport request timeout.
 */
import { useEffect, useRef, type ReactNode } from "react";
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { SessionProvider, useSession } from "@/lib/session";
import { MODE_KEY } from "@/lib/session-keys";
import { SampleTransport } from "@/sample/transport";
import { HttpTransport } from "@/api/transport";
import { ApiError } from "@/api/errors";
import { shouldClearQueryCache, type SessionCacheSnapshot } from "@/lib/session-cache";
import Contacts from "@/app/contacts";
import LeadsScreen from "@/app/leads";

let mockCanGoBack = true;
const mockReplace = jest.fn();
const mockPush = jest.fn();
const mockStorageGet = jest.fn<Promise<string | null>, [string]>(async () => null);
const mockStorageSet = jest.fn<Promise<void>, [string, string]>(async () => {});
const mockStorageRemove = jest.fn<Promise<void>, [string]>(async () => {});

jest.mock("expo-router", () => ({
  router: {
    push: (...a: unknown[]) => mockPush(...a),
    back: jest.fn(),
    replace: (...a: unknown[]) => mockReplace(...a),
    navigate: jest.fn(),
    canGoBack: () => mockCanGoBack,
  },
  useLocalSearchParams: () => ({}),
  usePathname: () => "/contacts",
  useFocusEffect: (cb: () => void) => {
    require("react").useEffect(cb, [cb]);
  },
  Stack: Object.assign(
    ({ children }: { children?: ReactNode }) => children ?? null,
    {
      Screen: ({ options }: { options?: { headerLeft?: () => ReactNode; headerRight?: () => ReactNode } }) => {
        const left = typeof options?.headerLeft === "function" ? options.headerLeft() : null;
        const right = typeof options?.headerRight === "function" ? options.headerRight() : null;
        return (
          <>
            {left}
            {right}
          </>
        );
      },
      Protected: ({ children }: { children?: ReactNode }) => children ?? null,
    },
  ),
}));

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
  SafeAreaView: ({ children }: { children: ReactNode }) => children,
  SafeAreaProvider: ({ children }: { children: ReactNode }) => children,
}));

jest.mock("@/lib/storage", () => ({
  secureStorage: {
    get: (key: string) => mockStorageGet(key),
    set: (key: string, value: string) => mockStorageSet(key, value),
    remove: (key: string) => mockStorageRemove(key),
  },
}));

configure({ asyncUtilTimeout: 30_000 });
jest.setTimeout(120_000);

function NavigatorCacheHarness({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const { status, mode, me } = useSession();
  const orgId = me?.organization?.id ?? null;
  const prevCacheRef = useRef<SessionCacheSnapshot>({ status, mode, orgId });

  useEffect(() => {
    const prev = prevCacheRef.current;
    const next: SessionCacheSnapshot = { status, mode, orgId };
    prevCacheRef.current = next;
    const action = shouldClearQueryCache(prev, next);
    if (action === "clear") client.clear();
    else if (action === "reset") void client.resetQueries();
  }, [status, mode, orgId, client]);

  if (status !== "signedIn") return null;
  return <>{children}</>;
}

beforeEach(() => {
  mockCanGoBack = true;
  mockReplace.mockClear();
  mockPush.mockClear();
  mockStorageGet.mockReset();
  mockStorageGet.mockResolvedValue(null);
});

afterEach(async () => {
  await cleanup();
});

describe("shouldClearQueryCache session transitions", () => {
  it("never clears cache on initial hydration or sign-in, clears on sign-out, and resets on live/sample or workspace switch", () => {
    expect(
      shouldClearQueryCache(
        { status: "loading", mode: "live", orgId: null },
        { status: "signedIn", mode: "sample", orgId: "org_sample" },
      ),
    ).toBe("none");

    expect(
      shouldClearQueryCache(
        { status: "signedOut", mode: "live", orgId: null },
        { status: "signedIn", mode: "sample", orgId: "org_sample" },
      ),
    ).toBe("none");

    expect(
      shouldClearQueryCache(
        { status: "signedIn", mode: "live", orgId: "org_1" },
        { status: "signedOut", mode: "live", orgId: null },
      ),
    ).toBe("clear");

    expect(
      shouldClearQueryCache(
        { status: "signedIn", mode: "live", orgId: "org_1" },
        { status: "signedIn", mode: "live", orgId: "org_2" },
      ),
    ).toBe("reset");

    expect(
      shouldClearQueryCache(
        { status: "signedIn", mode: "live", orgId: "org_1" },
        { status: "signedIn", mode: "sample", orgId: "org_sample" },
      ),
    ).toBe("reset");
  });
});

describe("Contacts cold-start hydration in sample mode", () => {
  it("resolves contacts without getting stuck on the loading shimmer when mode hydrates from live to sample", async () => {
    mockStorageGet.mockImplementation(async (key: string) => (key === MODE_KEY ? "sample" : null));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });

    await render(
      <QueryClientProvider client={qc}>
        <SessionProvider>
          <NavigatorCacheHarness>
            <Contacts />
          </NavigatorCacheHarness>
        </SessionProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Priya Raman")).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByLabelText("Loading contacts")).toBeNull();
    });
  });
});

describe("Deep-link root back-button fallback", () => {
  it("renders a Back to Today button on Contacts and Leads when router.canGoBack() is false", async () => {
    mockCanGoBack = false;
    const qc1 = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });

    await render(
      <QueryClientProvider client={qc1}>
        <SessionProvider initialMode="sample" transportOverride={new SampleTransport()}>
          <Contacts />
        </SessionProvider>
      </QueryClientProvider>,
    );

    const contactsBack = await screen.findByTestId("contacts-home-back");
    fireEvent.press(contactsBack);
    expect(mockReplace).toHaveBeenCalledWith("/(tabs)");

    await cleanup();
    mockReplace.mockClear();

    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    await render(
      <QueryClientProvider client={qc2}>
        <SessionProvider initialMode="sample" transportOverride={new SampleTransport()}>
          <LeadsScreen />
        </SessionProvider>
      </QueryClientProvider>,
    );

    const leadsBack = await screen.findByTestId("leads-home-back");
    fireEvent.press(leadsBack);
    expect(mockReplace).toHaveBeenCalledWith("/(tabs)");
  });
});

describe("HttpTransport request timeout", () => {
  it("aborts a stalled request after timeoutMs and throws a network ApiError", async () => {
    const hangingFetch = jest.fn((_url: string | URL | Request, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
          return;
        }
        signal?.addEventListener("abort", () => {
          reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
        });
      });
    });

    const transport = new HttpTransport(
      { get: () => ({}), set: () => {} },
      () => {},
      "https://api.test",
      hangingFetch as unknown as typeof fetch,
      40,
    );

    const started = Date.now();
    await expect(transport.request("GET", "/contacts")).rejects.toMatchObject({
      code: "network",
    });
    expect(Date.now() - started).toBeLessThan(3000);
    expect(hangingFetch).toHaveBeenCalledTimes(2);
    await expect(transport.request("POST", "/contacts", { name: "A" })).rejects.toBeInstanceOf(ApiError);
  });
});
