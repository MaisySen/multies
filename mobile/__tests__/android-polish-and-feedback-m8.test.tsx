import type { ReactNode } from "react";
import { Alert, StyleSheet } from "react-native";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SessionProvider } from "@/lib/session";
import { SampleTransport } from "@/sample/transport";
import type { Method, RequestOptions } from "@/api/transport";
import { ScreenHeader } from "@/components/m3-ui";
import { Composer, MessageMenu } from "@/components/chat";
import { MeetingCard } from "@/components/meetings";
import { ChecklistSection } from "@/components/checklist";
import { FeedbackSheet } from "@/components/feedback-sheet";

const mockReplace = jest.fn();
const mockBack = jest.fn();
let mockCanGoBack = false;

jest.mock("expo-router", () => ({
  router: {
    replace: (...args: unknown[]) => mockReplace(...args),
    back: (...args: unknown[]) => mockBack(...args),
    canGoBack: () => mockCanGoBack,
  },
  Stack: { Screen: () => null },
}));

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 48, left: 0, right: 0 }),
  SafeAreaView: ({ children }: { children: ReactNode }) => children,
}));

class SpySampleTransport extends SampleTransport {
  calls: { method: Method; path: string; body: unknown }[] = [];
  async request<T>(method: Method, path: string, body?: unknown, opts?: RequestOptions): Promise<T> {
    this.calls.push({ method, path, body });
    return super.request<T>(method, path, body, opts);
  }
}

const clients: QueryClient[] = [];
async function wrap(ui: ReactNode, transport = new SpySampleTransport()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } });
  clients.push(qc);
  const rendered = await render(
    <QueryClientProvider client={qc}>
      <SessionProvider initialMode="sample" transportOverride={transport}>
        {ui}
      </SessionProvider>
    </QueryClientProvider>,
  );
  return { transport, ...rendered };
}

afterEach(() => {
  while (clients.length) clients.pop()!.clear();
  jest.restoreAllMocks();
});

beforeEach(() => {
  mockReplace.mockClear();
  mockBack.mockClear();
  mockCanGoBack = false;
});

describe("Wave M8 Android safe-area, layout polish, and feedback sheet", () => {
  it("ScreenHeader uses fallbackRoute when navigation history is empty", async () => {
    const first = await render(<ScreenHeader title="Section" back="More" fallbackRoute="/more" />);
    await fireEvent.press(first.getByTestId("screen-back"));
    expect(mockReplace).toHaveBeenCalledWith("/more");
    await first.unmount();

    mockReplace.mockClear();
    const second = await render(<ScreenHeader title="Default" />);
    await fireEvent.press(second.getByTestId("screen-back"));
    expect(mockReplace).toHaveBeenCalledWith("/today");
    await second.unmount();
  });

  it("Composer and MessageMenu apply Android bottom inset padding", async () => {
    const composer = await render(<Composer people={[]} placeholder="Message" onSend={async () => {}} />);
    const rootStyle = StyleSheet.flatten(composer.toJSON()!.props.style);
    expect(rootStyle.paddingBottom).toBe(48);
    await composer.unmount();

    const menu = await render(
      <MessageMenu
        m={{
          id: "m1",
          channelId: "ch1",
          author: { id: "u1", name: "Dana", type: "member" },
          body: "Hello",
          createdAt: new Date().toISOString(),
          parentId: null,
          replyCount: 0,
          deleted: false,
          attachments: [],
          links: [],
        } as never}
        onClose={() => {}}
        onMakeTask={() => {}}
      />,
    );
    const modalText = menu.getByTestId("menu-cancel").parent;
    expect(StyleSheet.flatten(modalText?.props.style).paddingBottom).toBe(48);
    await menu.unmount();
  });

  it("MeetingCard allocates 90pt width and single-line time text", async () => {
    const cardRender = await render(
      <MeetingCard
        now={Date.now()}
        m={{
          id: "mtg_1",
          title: "Weekly Ops Sync",
          startsAt: new Date().toISOString(),
          durationMin: 30,
          status: "scheduled",
          joinUrl: "https://multies.app/meet/mtg_1",
          guestUrl: "https://multies.app/meet/guest/mtg_1",
          invitees: ["Dana"],
        } as never}
      />,
    );
    const card = cardRender.getByTestId("meeting-mtg_1");
    const children = (card.props.children as unknown[]) ?? [];
    const timeCol = children[1] as { props?: { style?: unknown; children?: { props?: { numberOfLines?: number } }[] } };
    expect(StyleSheet.flatten(timeCol?.props?.style as never).width).toBe(90);
    expect(timeCol?.props?.children?.[0]?.props?.numberOfLines).toBe(1);
    await cardRender.unmount();
  });

  it("ChecklistSection renders helpful placeholder for Add an item input", async () => {
    const { unmount } = await wrap(<ChecklistSection taskId="tsk_1" />);
    const input = await screen.findByTestId("checklist-input", {}, { timeout: 4000 });
    expect(input.props.placeholder).toBe("Add a checklist item");
    await unmount();
  });

  it("FeedbackSheet validates, submits via POST /feedback, and closes", async () => {
    const alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const onClose = jest.fn();
    const { transport, unmount } = await wrap(<FeedbackSheet visible onClose={onClose} pagePath="/settings" />);

    await fireEvent.press(await screen.findByTestId("feedback-kind-wish", {}, { timeout: 4000 }));
    await fireEvent.press(screen.getByTestId("feedback-rating-5"));
    await fireEvent.changeText(screen.getByTestId("feedback-input"), "Add offline reminders on Android");
    await fireEvent.press(screen.getByTestId("feedback-submit"));

    const posted = transport.calls.find((c) => c.method === "POST" && c.path === "/feedback");
    expect(posted).toBeTruthy();
    expect(posted?.body).toMatchObject({
      kind: "wish",
      rating: 5,
      message: "Add offline reminders on Android",
      pagePath: "/settings",
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(alertSpy).toHaveBeenCalledWith("Sent to the founder", expect.any(String));
    await unmount();
  });
});
