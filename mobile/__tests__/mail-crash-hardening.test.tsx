import { fireEvent, render } from "@testing-library/react-native";
import { Text } from "react-native";
import { ApiError } from "@/api/errors";
import { ScreenErrorBoundary } from "@/components/error-boundary";
import { displayName, initials, longDate, shortDate } from "@/lib/format";
import { kv, memoryKV } from "@/lib/kv";
import { calFmt } from "@/lib/mpar3";
import { cached, offlinePage } from "@/lib/offline";
import { armLaunch, launchReports, recordActiveScreen } from "@/lib/ota/lifecycle";
import { reportCapturedError } from "@/lib/ota/provider";

jest.mock("expo-router", () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) },
  useLocalSearchParams: () => ({ id: "m1" }),
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
}));
jest.mock("@/lib/session", () => ({
  useSession: () => ({ mode: "live", status: "signedIn", me: { organization: { name: "Test" } } }),
}));
jest.mock("@/lib/ota/provider", () => ({
  reportCapturedError: jest.fn(),
  recordOtaScreen: jest.fn(),
}));
jest.mock("@/components/thread-team", () => ({ ThreadTeam: () => null }));
jest.mock("@/components/meetings", () => ({ StartMeetingButton: () => null }));
jest.mock("@/components/mail-actions", () => ({ useMailRowActions: () => ({ openMenu: jest.fn(), openQuick: jest.fn(), swipeFor: () => undefined, sheets: null }) }));
jest.mock("@/components/mail-bulk", () => ({ BulkBar: () => null, FolderSheet: () => null, SelectableRow: ({ children }: { children: React.ReactNode }) => children }));
jest.mock("@/lib/mail-queries", () => ({
  useInboxTabs: () => ({ data: { tabs: null, style: "categories" }, isPending: false }),
  useMessageList: () => ({
    data: {
      pages: [{ messages: [{ id: "m1", mailboxId: "mb1", threadId: "t1", folder: "inbox", from: null, to: "user@example.com", subject: null, snippet: null, date: "invalid", isRead: false, isStarred: false, hasAttachments: false, sentByAgentId: null, labels: null }] }],
    },
    isPending: false,
    isRefetching: false,
    isFetchingNextPage: false,
    hasNextPage: false,
    error: null,
    refetch: jest.fn(),
  }),
  useSnoozed: () => ({ data: [], isPending: false, isRefetching: false, error: null, refetch: jest.fn() }),
  useMailMutations: () => ({ unsnooze: { mutate: jest.fn() } }),
}));
jest.mock("@/lib/queries", () => ({
  useOverview: () => ({ data: [{ id: "mb1", address: "team@example.com", kind: "team", folders: null, connectionId: null }] }),
  useAgents: () => ({ data: [] }),
  useSharedThreads: () => ({ data: [], isPending: false }),
  useNotificationCount: () => ({ data: 0 }),
  useThread: () => ({ data: { message: { id: "m1", threadId: "t1", subject: "Hello", from: "a@b.au", to: ["c@d.au"], text: "Body" }, thread: [] }, isPending: false, error: null, refetch: jest.fn() }),
  useMessageAction: () => ({ mutate: jest.fn(), isPending: false }),
  useTaskMutations: () => ({ fromEmail: { mutateAsync: jest.fn(), isPending: false } }),
}));

describe("mobile mail crash hardening", () => {
  it("format helpers and calFmt survive null, string, and invalid dates", () => {
    expect(displayName(null)).toBe("");
    expect(displayName(undefined)).toBe("");
    expect(displayName("a@example.com")).toBe("a@example.com");
    expect(initials(null)).toBe("?");
    expect(shortDate("")).toBe("");
    expect(shortDate("not-a-date")).toBe("");
    expect(longDate("not-a-date")).toBe("");
    expect(calFmt(new Date("bad"), { weekday: "short" })).toBe("");
  });

  it("cached() drops corrupted offline JSON cleanly instead of throwing SyntaxError", async () => {
    const store = memoryKV();
    await store.set("list:live:inbox:all:", "{corrupt-json");
    await expect(cached(store, "list:live:inbox:all:", async () => {
      throw new ApiError(0, "network", "offline");
    })).rejects.toMatchObject({ isNetwork: true });
    expect(await store.get("list:live:inbox:all:")).toBeNull();
    expect(await offlinePage(store, { messages: undefined as unknown as never[], nextCursor: null })).toEqual({ messages: [], nextCursor: null });
    expect(kv()).toBeTruthy();
  });

  it("Inbox tolerates malformed/partial row, overview, and tab payloads without crashing", async () => {
    const Inbox = require("@/app/(tabs)/inbox").default;
    const s = await render(<Inbox />);
    expect(s.getByText("(no subject)")).toBeTruthy();
  });

  it("Thread uses in-screen header actions (thread-back, archive, star, trash, thread-more) cleanly", async () => {
    const Thread = require("@/app/thread/[id]").default;
    const s = await render(<Thread />);
    expect(s.getByTestId("thread-back")).toBeTruthy();
    expect(s.getByTestId("archive")).toBeTruthy();
    expect(s.getByTestId("star")).toBeTruthy();
    expect(s.getByTestId("trash")).toBeTruthy();
    expect(s.getByTestId("thread-more")).toBeTruthy();
    expect(s.getByText("Hello")).toBeTruthy();
    await fireEvent.press(s.getByTestId("thread-back"));
    expect(require("expo-router").router.back).toHaveBeenCalled();
  });

  it("ScreenErrorBoundary catches child render errors, reports to Sentry telemetry, and recovers", async () => {
    const errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      let crash = true;
      function Boom() {
        if (crash) throw new Error("Simulated mail crash");
        return <Text testID="recovered">Recovered</Text>;
      }
      const s = await render(<ScreenErrorBoundary screen="thread"><Boom /></ScreenErrorBoundary>);
      expect(s.getByTestId("error-boundary-thread")).toBeTruthy();
      expect(reportCapturedError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ screen: "thread" }));
      crash = false;
      await fireEvent.press(s.getByTestId("error-boundary-retry"));
      expect(s.getByTestId("recovered")).toBeTruthy();
    } finally {
      errSpy.mockRestore();
    }
  });

  it("lifecycle launch_crash records the active screen template", async () => {
    const store = memoryKV();
    await launchReports(store, { updateId: "u1", embedded: false, emergency: false, emergencyReason: null }, [], 1000);
    await armLaunch(store, 2000);
    await recordActiveScreen(store, "/thread/[id]");
    const next = await launchReports(store, { updateId: "u1", embedded: false, emergency: false, emergencyReason: null }, [], 3000);
    const crashReport = next.find((r) => r.event === "launch_crash");
    expect(crashReport?.extra).toMatchObject({ last_screen: "/thread/[id]" });
  });
});
