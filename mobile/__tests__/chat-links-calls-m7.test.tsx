import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { Linking } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { ChatMessageRow } from "@/components/chat";
import { parseCallMessage, segments } from "@/lib/chat";
import { describePush, fallbackText, routeForPush } from "@/lib/push-events";
import { opensInSystemBrowser } from "@/lib/web-link";
import type { ChatMessage } from "@/api/types";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  router: { push: (...a: unknown[]) => mockPush(...a), back: jest.fn(), replace: jest.fn(), navigate: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({ id: "mtg_1" }),
}));
jest.mock("@/lib/meetings", () => ({ openMeeting: jest.fn(async () => {}) }));
jest.mock("@/lib/web-open", () => ({
  openInApp: jest.fn(async () => {}),
  openAppPath: jest.fn(async () => {}),
  openWeb: jest.fn(async () => {}),
}));

const mockOpenMeeting = require("@/lib/meetings").openMeeting as jest.Mock;
const mockOpenInApp = require("@/lib/web-open").openInApp as jest.Mock;

afterEach(async () => {
  await cleanup();
  jest.clearAllMocks();
});

const baseMsg = (over: Partial<ChatMessage>): ChatMessage => ({
  id: "m1",
  channelId: "c1",
  parentId: null,
  author: { type: "member", id: "u1", name: "Olive Owner" },
  body: "",
  mentions: [],
  links: [],
  attachments: [],
  replyCount: 0,
  lastReplyAt: null,
  editedAt: null,
  deleted: false,
  createdAt: "2026-12-01T01:00:00.000Z",
  updatedAt: "2026-12-01T01:00:00.000Z",
  ...over,
});

const TEST_METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function withQuery(ui: ReactNode) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false, gcTime: Infinity } },
  });
  return render(
    <SafeAreaProvider initialMetrics={TEST_METRICS}>
      <QueryClientProvider client={qc}>{ui}</QueryClientProvider>
    </SafeAreaProvider>,
  );
}

describe("Wave M7 mobile chat links, call cards, pushes, and notes parity", () => {
  it("parses URLs, Web task refs by ref, <!here>, and call card messages", () => {
    const m = baseMsg({
      body: "See https://example.com/a(1), <!here>, and <#task:OPS-12>.",
      links: [{ type: "task", id: "tsk_99", ref: "OPS-12", title: "Ship fix" }],
    });
    const segs = segments(m, "member:u1");
    expect(segs.some((s) => s.kind === "url" && s.href === "https://example.com/a(1)")).toBe(true);
    expect(segs.some((s) => s.kind === "mention" && s.text === "@channel")).toBe(true);
    expect(segs.some((s) => s.kind === "link" && s.text === "OPS-12" && s.link?.id === "tsk_99")).toBe(true);

    const parsedCall = parseCallMessage("Started a call. Join: https://multies.si/app/meetings/mtg_a1-2\nGuests join here: https://multies.si/m/tok1");
    expect(parsedCall).toEqual({
      path: "/app/meetings/mtg_a1-2",
      joinUrl: "https://multies.si/app/meetings/mtg_a1-2",
      guestUrl: "https://multies.si/m/tok1",
    });
  });

  it("renders native call card and opens chat URLs safely", async () => {
    const callMsg = baseMsg({
      body: "Started a call. Join: https://multies.si/app/meetings/mtg_1\nGuests join here: https://multies.si/m/abc",
    });
    await withQuery(<ChatMessageRow m={callMsg} meId="member:u2" sample={false} />);
    await fireEvent.press(screen.getByTestId("chat-call-join"));
    expect(mockOpenMeeting).toHaveBeenCalledWith("https://multies.si/app/meetings/mtg_1");

    const urlMsg = baseMsg({ id: "m2", body: "Docs at https://example.com/guide please" });
    await withQuery(<ChatMessageRow m={urlMsg} meId="member:u2" sample={false} />);
    await fireEvent.press(screen.getByText("https://example.com/guide"));
    expect(mockOpenInApp).toHaveBeenCalledWith("https://example.com/guide");

    const httpSpy = jest.spyOn(Linking, "openURL").mockResolvedValueOnce();
    const httpMsg = baseMsg({ id: "m3", body: "Local http://192.168.1.2:8080/test" });
    await withQuery(<ChatMessageRow m={httpMsg} meId="member:u2" sample={false} />);
    await fireEvent.press(screen.getByText("http://192.168.1.2:8080/test"));
    expect(httpSpy).toHaveBeenCalledWith("http://192.168.1.2:8080/test");
  });

  it("routes fixed rooms and public call links to the system browser", () => {
    expect(opensInSystemBrowser("/app/rooms/mtr_1")).toBe(true);
    expect(opensInSystemBrowser("/m/tok_123")).toBe(true);
    expect(opensInSystemBrowser("/r/acme/standup")).toBe(true);
  });

  it("routes and describes call.started and meeting.booked push events", async () => {
    expect(routeForPush({ type: "call.started", id: "msg_1" })).toBe("/chat/message/msg_1");
    expect(routeForPush({ type: "meeting.booked", id: "mtg_1" })).toBe("/meetings");
    expect(fallbackText("call.started")).toMatchObject({ title: "Incoming call", channel: "chat" });

    const fakeApi = {
      chatMessage: async () => ({
        message: baseMsg({ id: "msg_1", author: { type: "member", id: "u2", name: "Sam" } }),
        channel: { id: "dm_1", kind: "dm", name: "Sam" },
      }),
    } as never;
    const text = await describePush(fakeApi, { type: "call.started", id: "msg_1" });
    expect(text).toMatchObject({ title: "Sam is calling you", body: "Tap to join.", channel: "chat" });
  });

  it("renders object assignees in MeetingNotesScreen cleanly without [object Object]", async () => {
    jest.doMock("@/lib/mpar3-queries", () => ({
      isOff: () => false,
      useMeetingNotes: () => ({
        isLoading: false,
        isRefetching: false,
        error: null,
        refetch: jest.fn(),
        data: {
          meeting: { id: "mtg_1", title: "Weekly Sync", startsAt: "2026-12-01T02:00:00Z", endsAt: "2026-12-01T02:30:00Z", status: "scheduled", invitees: [], joinUrl: "/app/meetings/mtg_1", recurrence: null },
          timeZone: "UTC",
          doc: null,
          agenda: [],
          notes: [],
          actionItems: [{ key: "k1", text: "Send notes", title: "Send notes", assignee: { type: "member", id: "u1", name: "Maya" }, due: "2026-12-05", task: null }],
          pending: 1,
          summary: null,
          summaryActionItems: [],
        },
      }),
      useMeetingRecordings: () => ({ isLoading: false, error: null, refetch: jest.fn(), data: [] }),
    }));
    const MeetingNotesScreen = require("@/app/meeting-notes/[id]").default;
    await withQuery(<MeetingNotesScreen />);
    expect(screen.getByText("Maya, 2026-12-05")).toBeTruthy();
    expect(screen.queryByText(/\[object Object\]/)).toBeNull();
  });
});
