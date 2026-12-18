/**
 * MPAR4: Tests for Ask Workspace AI, Contracts, Booking Plus, Tables, Sites, Helpdesk, and Help Center.
 */
import { configure, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Alert, Share } from "react-native";
import { SessionProvider } from "@/lib/session";
import { SampleTransport } from "@/sample/transport";
import type { Transport } from "@/api/transport";
import { setKV, memoryKV } from "@/lib/kv";
import { setOffline } from "@/lib/offline";
import { nativeRoute, sectionExtras } from "@/lib/nav-menu";
import {
  askSourceNativeRoute,
  cleanQuestion,
  evalWhen,
  eventTicketStats,
  formatCellValue,
  pollTopOptionId,
  sitePageStatus,
  slaBadge,
  validateContractAnswers,
  visibleQuestions,
} from "@/lib/mpar4";
import AskScreen from "@/app/ask";
import ContractsScreen from "@/app/contracts";
import ContractInterviewScreen from "@/app/contract/[id]";
import SchedulingScreen from "@/app/scheduling";
import BookingPollDetailScreen from "@/app/booking-poll/[id]";
import BookingEventDetailScreen from "@/app/booking-event/[id]";
import TablesScreen from "@/app/tables";
import TableDetailScreen from "@/app/table/[id]";
import SitesScreen from "@/app/sites";
import SitePageDetailScreen from "@/app/site-page/[id]";
import HelpdeskScreen from "@/app/helpdesk";
import TicketDetailScreen from "@/app/ticket/[id]";
import HelpCenterScreen from "@/app/help-center";

let mockParams: Record<string, string> = {};
const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  router: { push: (...a: unknown[]) => mockPush(...a), back: jest.fn(), replace: jest.fn(), navigate: jest.fn() },
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (cb: () => void) => {
    require("react").useEffect(cb, [cb]);
  },
  Stack: { Screen: () => null },
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
  SafeAreaView: ({ children }: { children: ReactNode }) => children,
}));
const mockOpenWeb = jest.fn(async (_u: string) => ({ type: "dismiss" }));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: (u: string) => mockOpenWeb(u) }));

configure({ asyncUtilTimeout: 10_000 });
jest.setTimeout(180_000);

const clients: QueryClient[] = [];

async function wrap(ui: ReactNode, transport: Transport = new SampleTransport()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  clients.push(qc);
  return await render(
    <QueryClientProvider client={qc}>
      <SessionProvider initialMode="sample" transportOverride={transport}>
        {ui}
      </SessionProvider>
    </QueryClientProvider>,
  );
}

type Hook = (m: Parameters<Transport["request"]>[0], p: string, b: unknown, s: SampleTransport) => Promise<unknown> | undefined;
function wrapped(hook: Hook): Transport & { calls: { method: string; path: string; body: unknown }[] } {
  const s = new SampleTransport();
  const calls: { method: string; path: string; body: unknown }[] = [];
  return {
    kind: "sample",
    calls,
    request: async <T,>(m: Parameters<Transport["request"]>[0], p: string, b?: unknown) => {
      calls.push({ method: m, path: p, body: b });
      const r = hook(m, p, b, s);
      if (r !== undefined) return (await r) as T;
      return s.request<T>(m, p, b);
    },
  };
}

beforeEach(() => {
  mockPush.mockClear();
  mockParams = {};
  mockOpenWeb.mockClear();
  setKV(memoryKV());
  jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction" } as never);
});

afterEach(() => {
  for (const qc of clients.splice(0)) {
    qc.getQueryCache().clear();
    qc.getMutationCache().clear();
    qc.clear();
  }
  jest.restoreAllMocks();
  onlineManager.setOnline(true);
  setOffline(false);
});

describe("MPAR4 pure helpers & routes", () => {
  test("cleanQuestion & askSourceNativeRoute", () => {
    expect(cleanQuestion("  ")).toEqual({ ok: false, error: expect.any(String) });
    expect(cleanQuestion("What   is  due?")).toEqual({ ok: true, text: "What is due?" });
    expect(cleanQuestion("x".repeat(1001)).ok).toBe(false);

    expect(askSourceNativeRoute("/app/tasks?task=t1")).toBe("/task/t1");
    expect(askSourceNativeRoute("/app/mail?m=m1")).toBe("/thread/m1");
    expect(askSourceNativeRoute("/app/docs/d1")).toBe("/doc/d1");
    expect(askSourceNativeRoute("/app/deals/dl1")).toBe("/deal/dl1");
  });

  test("contracts condition evaluator & validation", () => {
    expect(evalWhen(undefined, {})).toBe(true);
    expect(evalWhen("gst = plus", { gst: "plus" })).toBe(true);
    expect(evalWhen("gst != none", { gst: "plus" })).toBe(true);
    expect(evalWhen("!skip", { skip: "false" })).toBe(true);
    expect(evalWhen("include_ip", { include_ip: "yes" })).toBe(true);

    const qs = [
      { key: "client_name", label: "Client name", type: "text" as const, section: "Parties", required: true },
      { key: "client_email", label: "Client email", type: "email" as const, section: "Parties", required: false },
      { key: "start_date", label: "Start date", type: "date" as const, section: "Timing", required: false },
      { key: "abn", label: "ABN", type: "abn" as const, section: "Parties", required: false },
      { key: "hidden", label: "Hidden", type: "text" as const, section: "Other", required: true, when: "mode = custom" },
    ];
    expect(visibleQuestions(qs, { mode: "basic" }).map((q) => q.key)).not.toContain("hidden");
    const errs = validateContractAnswers(qs, {
      client_name: "",
      client_email: "bad-email",
      start_date: "12/01/2026",
      abn: "123",
    });
    expect(Object.keys(errs).sort()).toEqual(["abn", "client_email", "client_name", "start_date"]);
  });

  test("booking plus, tables, sites & helpdesk helpers", () => {
    expect(
      pollTopOptionId({
        id: "pol_t",
        title: "Test poll",
        durationMin: 30,
        status: "open",
        url: "https://multies.si/book/poll/test",
        options: [
          { id: "o1", startsAt: "2026-12-02T09:00:00Z", yes: 2, ifNeeded: 1 },
          { id: "o2", startsAt: "2026-12-03T09:00:00Z", yes: 4, ifNeeded: 0 },
        ],
      }),
    ).toBe("o2");
    expect(
      eventTicketStats([
        { id: "1", name: "A", email: "a@example.com", code: "C1", status: "going", checkedInAt: "2026-12-01T00:00:00Z" },
        { id: "2", name: "B", email: "b@example.com", code: "C2", status: "going", checkedInAt: null },
        { id: "3", name: "C", email: "c@example.com", code: "C3", status: "waitlist", checkedInAt: null },
      ]),
    ).toEqual({ going: 2, checkedIn: 1, waitlist: 1, cancelled: 0 });

    expect(
      formatCellValue(
        { id: "f1", name: "Spend", type: "currency", config: { currency: "AUD" }, position: 1 },
        185000,
      ),
    ).toBe("AUD 1850.00");
    expect(
      formatCellValue(
        { id: "f2", name: "Active", type: "checkbox", config: {}, position: 2 },
        true,
      ),
    ).toBe("Yes");

    expect(sitePageStatus({ status: "published", publishAt: null })).toBe("published");
    expect(sitePageStatus({ status: "draft", publishAt: 12345 })).toBe("scheduled");
    expect(sitePageStatus({ status: "draft", publishAt: null })).toBe("draft");

    expect(slaBadge({ first: { level: "breached" }, resolve: { level: "ok" } }).tone).toBe("bad");
    expect(slaBadge({ first: { level: "warn" }, resolve: { level: "ok" } }).tone).toBe("warn");
    expect(slaBadge({ first: { level: "met" }, resolve: { level: "ok" } }).tone).toBe("ok");
  });

  test("nav-menu MPAR4 routes & sectionExtras flags", () => {
    expect(nativeRoute("/app/ai")).toBe("/ask");
    expect(nativeRoute("/app/tools/ask")).toBe("/ask");
    expect(nativeRoute("/app/tools/contracts")).toBe("/contracts");
    expect(nativeRoute("/app/tables")).toBe("/tables");
    expect(nativeRoute("/app/tables/tbl_1")).toBe("/table/tbl_1");
    expect(nativeRoute("/app/docs/sites")).toBe("/sites");
    expect(nativeRoute("/app/docs/sites/spg_1")).toBe("/site-page/spg_1");
    expect(nativeRoute("/app/inbox/helpdesk")).toBe("/helpdesk");
    expect(nativeRoute("/app/docs/help-center")).toBe("/help-center");

    const flags = { askR110: true, contractsR108: true, tablesR125: true, helpdesk: true };
    expect(sectionExtras("agents", flags, []).map((p) => p.to)).toContain("/app/ai");
    expect(sectionExtras("tools", flags, []).map((p) => p.to)).toContain("/app/tools/contracts");
    expect(sectionExtras("docs", flags, []).map((p) => p.to)).toContain("/app/tables");
    expect(sectionExtras("mail", flags, []).map((p) => p.to)).toContain("/app/inbox/helpdesk");
  });
});

describe("MPAR4 screens", () => {
  test("AskScreen asks question, approves proposal, and saves to Doc", async () => {
    const t = wrapped(() => undefined);
    await wrap(<AskScreen />, t);

    await screen.findByTestId("ask-proposal-apply-prop_1");
    await fireEvent.press(screen.getByTestId("ask-proposal-apply-prop_1"));
    await screen.findByText("Applied");
    expect(t.calls.some((c) => c.method === "POST" && c.path === "/ask/proposals/prop_1/apply")).toBe(true);

    const approval = jest.spyOn(Alert, "alert").mockImplementation((_title, _message, buttons) => {
      buttons?.find(b => b.text === "Save shared doc")?.onPress?.();
    });
    await fireEvent.press(screen.getByTestId("ask-save-doc-amsg_1"));
    expect(approval.mock.calls[0][0]).toBe("Save as a shared doc?");
    approval.mockRestore();
    await screen.findByText(/Saved to Docs/);
    expect(t.calls.some((c) => c.method === "POST" && c.path === "/ask/messages/amsg_1/doc")).toBe(true);

    await fireEvent.changeText(screen.getByTestId("ask-input"), "What needs attention tomorrow?");
    await fireEvent.press(screen.getByTestId("ask-send"));
    await screen.findByText(/latest status for "What needs attention tomorrow\?"/);
    expect(t.calls.some((c) => c.method === "POST" && c.path === "/ask")).toBe(true);
  });

  test("ContractsScreen lists templates and navigates to interview", async () => {
    const t = wrapped(() => undefined);
    await wrap(<ContractsScreen />, t);
    await screen.findByText("Service Agreement (Australia)");
    await fireEvent.press(screen.getByTestId("contract-tpl-au_service_agreement"));
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/contract/[id]", params: { id: "au_service_agreement" } });
  });

  test("ContractInterviewScreen fills fields and generates contract doc", async () => {
    const t = wrapped(() => undefined);
    mockParams = { id: "au_service_agreement" };
    await wrap(<ContractInterviewScreen />, t);
    await screen.findByTestId("contract-input-client_name");
    await fireEvent.changeText(screen.getByTestId("contract-input-client_name"), "Northside Dental Pty Ltd");
    await fireEvent.changeText(screen.getByTestId("contract-input-services"), "Weekly wholesale coffee beans");
    await fireEvent.press(screen.getByTestId("contract-generate-btn"));
    await waitFor(() => expect(t.calls.some((c) => c.method === "POST" && c.path === "/contracts/generate")).toBe(true));
  });

  test("SchedulingScreen renders Booking Plus Resources, Polls & Events tabs", async () => {
    const t = wrapped(() => undefined);
    await wrap(<SchedulingScreen />, t);
    await screen.findByTestId("booking-tab-resources");
    await fireEvent.press(screen.getByTestId("booking-tab-resources"));
    await screen.findByTestId("resource-book-res_1");
    await fireEvent.press(screen.getByTestId("booking-tab-polls"));
    await screen.findByText("Q4 Wholesale Cupping Session");
    await fireEvent.press(screen.getByTestId("booking-tab-events"));
    await screen.findByText("Latte Art Throwdown");
  });

  test("BookingPollDetailScreen picks winning time", async () => {
    const t = wrapped(() => undefined);
    mockParams = { id: "pol_1" };
    await wrap(<BookingPollDetailScreen />, t);
    await screen.findByText("Q4 Wholesale Cupping Session");
    await fireEvent.press(screen.getByTestId("poll-pick-opt_1"));
    await fireEvent.press(await screen.findByTestId("poll-pick-confirm-btn"));
    await waitFor(() => expect(t.calls.some((c) => c.method === "POST" && c.path === "/booking/polls/pol_1/pick")).toBe(true));
  });

  test("BookingEventDetailScreen checks in attendee", async () => {
    const t = wrapped(() => undefined);
    mockParams = { id: "evt_1" };
    await wrap(<BookingEventDetailScreen />, t);
    await screen.findByText("Latte Art Throwdown");
    await fireEvent.press(screen.getByTestId("ticket-checkin-tkt_1"));
    await waitFor(() => expect(t.calls.some((c) => c.method === "POST" && c.path === "/booking/events/evt_1/check-in")).toBe(true));
  });

  test("TablesScreen lists tables and navigates to detail", async () => {
    const t = wrapped(() => undefined);
    await wrap(<TablesScreen />, t);
    await screen.findByText("Wholesale Accounts");
    await fireEvent.press(screen.getByTestId("table-row-tbl_1"));
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/table/[id]", params: { id: "tbl_1" } });
  });

  test("TableDetailScreen adds a new row", async () => {
    const t = wrapped(() => undefined);
    mockParams = { id: "tbl_1" };
    await wrap(<TableDetailScreen />, t);
    await screen.findByTestId("table-row-row_1");
    await fireEvent.press(screen.getByTestId("table-add-row-open"));
    await fireEvent.changeText(screen.getByTestId("table-field-input-fld_name"), "Ocean Roasters");
    await fireEvent.press(screen.getByTestId("table-save-row-btn"));
    await waitFor(() => expect(t.calls.some((c) => c.method === "POST" && c.path === "/tables/tbl_1/rows")).toBe(true));
  });

  test("SitesScreen shows site and moderates pending comment", async () => {
    const t = wrapped(() => undefined);
    await wrap(<SitesScreen />, t);
    await screen.findByText("Harbour Coffee");
    await fireEvent.press(screen.getByTestId("sites-tab-comments"));
    await screen.findByText("Liam Brooks");
    await fireEvent.press(screen.getByTestId("site-cmt-approve-sc_1"));
    await waitFor(() => expect(t.calls.some((c) => c.method === "PATCH" && c.path === "/sites/comments/sc_1")).toBe(true));
  });

  test("SitePageDetailScreen publishes draft page", async () => {
    const t = wrapped(() => undefined);
    mockParams = { id: "spg_2" };
    await wrap(<SitePageDetailScreen />, t);
    await screen.findByText("Wholesale guide");
    await fireEvent.press(screen.getByTestId("site-publish-btn"));
    await waitFor(() => expect(t.calls.some((c) => c.method === "POST" && c.path === "/sites/pages/spg_2/publish")).toBe(true));
  });

  test("HelpdeskScreen lists tickets and navigates to detail", async () => {
    const t = wrapped(() => undefined);
    await wrap(<HelpdeskScreen />, t);
    await screen.findByTestId("hd-ticket-tkt_s1");
    await fireEvent.press(screen.getByTestId("hd-ticket-tkt_s1"));
    expect(mockPush).toHaveBeenCalledWith("/ticket/tkt_s1");
  });

  test("TicketDetailScreen sends reply, changes status, and runs macro", async () => {
    const t = wrapped(() => undefined);
    mockParams = { id: "tkt_s1" };
    await wrap(<TicketDetailScreen />, t);
    await screen.findByTestId("ticket-subject");
    await fireEvent.changeText(screen.getByTestId("ticket-reply-input"), "Replacement burrs dispatched today.");
    await fireEvent.press(screen.getByTestId("ticket-reply-send"));
    await screen.findByText("Replacement burrs dispatched today.");
    expect(t.calls.some((c) => c.method === "POST" && c.path === "/helpdesk/tickets/tkt_s1/web")).toBe(true);

    await fireEvent.press(screen.getByTestId("ticket-status-solved"));
    await waitFor(() => expect(t.calls.some((c) => c.method === "PATCH" && c.path === "/helpdesk/tickets/tkt_s1")).toBe(true));

    await screen.findByTestId("ticket-macro-mac_1");
    await fireEvent.press(screen.getByTestId("ticket-macro-mac_1"));
    await waitFor(() => expect(t.calls.some((c) => c.method === "POST" && c.path === "/helpdesk/tickets/tkt_s1/macros/mac_1")).toBe(true));
    await waitFor(() =>
      expect(screen.getAllByText("We have dispatched your parcel and sent tracking details.").length).toBeGreaterThanOrEqual(2),
    );
  });

  test("HelpCenterScreen toggles article and publishes community question", async () => {
    const t = wrapped(() => undefined);
    await wrap(<HelpCenterScreen />, t);
    await screen.findByTestId("hc-article-hca_1");
    await fireEvent.press(screen.getByTestId("hc-article-toggle-hca_2"));
    await waitFor(() => expect(t.calls.some((c) => c.method === "PATCH" && c.path === "/help-center/articles/hca_2")).toBe(true));

    await fireEvent.press(screen.getByTestId("hc-tab-questions"));
    await screen.findByTestId("hc-question-hcq_1");
    await fireEvent.press(screen.getByTestId("hc-q-publish-hcq_1"));
    await waitFor(() => expect(t.calls.some((c) => c.method === "PATCH" && c.path === "/help-center/questions/hcq_1")).toBe(true));
  });
});
