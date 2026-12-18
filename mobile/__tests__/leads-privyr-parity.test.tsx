/**
 * Wave C Native Privyr Parity tests:
 * - Speed-to-Lead KPI key parsing in deals.tsx
 * - Deep-link intent filters in app.json + nav-menu & native-intent routing
 * - Humanized lead-format helpers (zero raw enums)
 * - Native screens: leads, leads-actions, leads-content, leads-team, and upgraded contact/[id]
 */
import { readFileSync } from "fs";
import { join } from "path";
import type { ReactNode } from "react";
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Linking } from "react-native";
import { SessionProvider } from "@/lib/session";
import { SampleTransport } from "@/sample/transport";
import type { Transport } from "@/api/transport";
import { nativeRoute } from "@/lib/nav-menu";
import { resolveNativeIntentPath } from "@/lib/native-intent";
import {
  followUpPresets,
  parseFollowUp,
  humanLeadSource,
  humanLeadState,
  humanTimelineKind,
  renderClientMerge,
} from "@/lib/lead-format";
import { parseSpeedToLeadKpis } from "@/app/deals";
import LeadsScreen, { parsePastedContactInfo } from "@/app/leads";
import LeadsActionsScreen from "@/app/leads-actions";
import LeadsContentScreen from "@/app/leads-content";
import LeadsTeamScreen from "@/app/leads-team";
import ContactScreen from "@/app/contact/[id]";

let mockParams: Record<string, string> = {};
const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  router: { push: (...a: unknown[]) => mockPush(...a), back: jest.fn(), replace: jest.fn(), navigate: jest.fn() },
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (cb: () => void) => { require("react").useEffect(cb, [cb]); },
  Stack: { Screen: () => null },
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
  SafeAreaView: ({ children }: { children: ReactNode }) => children,
}));

configure({ asyncUtilTimeout: 15_000 });
jest.setTimeout(120_000);

type MockHandler = (method: string, path: string, body?: unknown) => unknown | undefined;

function mockTransport(handler: MockHandler): Transport & { calls: { method: string; path: string; body?: unknown }[] } {
  const sample = new SampleTransport();
  const calls: { method: string; path: string; body?: unknown }[] = [];
  return {
    kind: "sample",
    calls,
    request: async <T,>(method: Parameters<Transport["request"]>[0], path: string, body?: unknown) => {
      calls.push({ method, path, body });
      const res = handler(method, path, body);
      if (res !== undefined) return res as T;
      return sample.request<T>(method, path, body);
    },
  };
}

async function wrap(ui: ReactNode, transport: Transport) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={qc}>
      <SessionProvider initialMode="sample" transportOverride={transport}>
        {ui}
      </SessionProvider>
    </QueryClientProvider>,
  );
}

const openSpy = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);

beforeEach(() => {
  mockPush.mockClear();
  mockParams = {};
  openSpy.mockClear();
});

afterEach(async () => {
  await cleanup();
});

describe("parseSpeedToLeadKpis", () => {
  it("parses live /crm/analytics/overview keys (nested under overview and top-level)", () => {
    expect(
      parseSpeedToLeadKpis({
        overview: {
          medianSpeedToLeadMs: 240_000,
          avgSpeedToLeadMs: 300_000,
          slaUnder15mPct: 87.4,
          slaUnder5mPct: 62,
          totalAssignedLeads: 42,
          contactedLeads: 38,
          uncontactedLeads: 4,
        },
      }),
    ).toEqual({
      medianSec: 240,
      slaPct: 87.4,
      uncontacted: 4,
      totalLeads: 42,
    });

    expect(
      parseSpeedToLeadKpis({
        medianSpeedToLeadMs: 95_000,
        slaUnder15mPct: 92,
        totalAssignedLeads: 15,
        uncontactedLeads: 1,
      }),
    ).toEqual({
      medianSec: 95,
      slaPct: 92,
      uncontacted: 1,
      totalLeads: 15,
    });
  });

  it("still supports legacy response keys as fallback", () => {
    expect(
      parseSpeedToLeadKpis({
        speedToLead: {
          medianResponseSec: 180,
          slaMetPct: 75,
          uncontactedCount: 3,
          totalLeads: 20,
        },
      }),
    ).toEqual({
      medianSec: 180,
      slaPct: 75,
      uncontacted: 3,
      totalLeads: 20,
    });
  });
});

describe("lead-format helpers", () => {
  it("schedules local wall time and rejects invalid, past and overflowing dates", () => {
    const now = new Date(2026, 1, 24, 12, 30);
    expect(parseFollowUp("25022026", "1415", now)).toBe(new Date(2026, 1, 25, 14, 15).toISOString());
    expect(parseFollowUp("25/02/2026", "09:05", now)).toBe(new Date(2026, 1, 25, 9, 5).toISOString());
    expect(parseFollowUp("31/02/2026", "14:15", now)).toBeNull();
    expect(parseFollowUp("24/02/2026", "12:30", now)).toBeNull();
    expect(parseFollowUp("25/02/2026", "24:01", now)).toBeNull();
  });
  it("humanizes raw lead sources, states, and timeline kinds with zero raw enums", () => {
    expect(humanLeadSource("meta_lead_ads")).toBe("Meta Lead Ads");
    expect(humanLeadSource("website_form")).toBe("Website Form");
    expect(humanLeadSource("google_ads")).toBe("Google Ads");
    expect(humanLeadState("DEDUPED_NEW")).toBe("New Lead");
    expect(humanLeadState("ASSIGNED")).toBe("Uncontacted");
    expect(humanLeadState("CONTACTED")).toBe("Contacted");
    expect(humanTimelineKind("outreach.whatsapp_link")).toBe("WhatsApp opened");
    expect(humanTimelineKind("content.viewed")).toBe("Viewed content");
  });

  it("builds follow-up presets including Clear and merges @clientName", () => {
    const presets = followUpPresets(new Date("2026-06-01T10:00:00.000Z"));
    expect(presets.map((p) => p.label)).toEqual([
      "In 1h",
      "Tomorrow 9 AM",
      "In 3d",
      "Next week",
      "In 30 days",
      "Clear",
    ]);
    expect(presets[presets.length - 1]?.iso).toBeNull();
    expect(renderClientMerge("Hi @clientName, welcome!", "Maya Lin")).toBe("Hi Maya Lin, welcome!");
  });
});

describe("Lead CRM routes and deep links", () => {
  it("maps Lead CRM web paths to native screens and registers Android intent filters", () => {
    expect(nativeRoute("/app/leads")).toBe("/leads");
    expect(nativeRoute("/app/leads/sequences")).toBe("/leads-actions");
    expect(nativeRoute("/app/contacts/content")).toBe("/leads-content");
    expect(nativeRoute("/app/leads/team")).toBe("/leads-team");

    expect(resolveNativeIntentPath("https://multies.si/app/leads")).toEqual({ route: "/leads" });
    expect(resolveNativeIntentPath("https://multies.si/app/leads/sequences")).toEqual({ route: "/leads-actions" });
    expect(resolveNativeIntentPath("https://multies.si/app/contacts/content")).toEqual({ route: "/leads-content" });
    expect(resolveNativeIntentPath("https://multies.si/app/leads/team")).toEqual({ route: "/leads-team" });
    expect(resolveNativeIntentPath("https://multies.si/app/contacts")).toEqual({ route: "/contacts" });
    expect(resolveNativeIntentPath("multies://create-lead")).toEqual({ route: "/leads?quickAdd=1" });
    expect(resolveNativeIntentPath("multies://next-steps")).toEqual({ route: "/leads-actions" });
    expect(resolveNativeIntentPath("multies://content")).toEqual({ route: "/leads-content" });
    expect(resolveNativeIntentPath("multies://campaigns")).toEqual({ route: "/leads?dialer=1" });
    expect(resolveNativeIntentPath("multies://lead-sources")).toEqual({ route: "/leads-team" });

    const appJson = JSON.parse(readFileSync(join(__dirname, "..", "app.json"), "utf8"));
    const prefixes = (appJson.expo.android.intentFilters[0].data as { pathPrefix: string }[]).map((d) => d.pathPrefix);
    expect(prefixes).toContain("/app/leads");
    expect(prefixes).toContain("/app/contacts");
  });
});

describe("Native Privyr screens", () => {
  it("renders Leads Inbox with humanized sources, uncontacted badges, and 1-tap row actions", async () => {
    const t = mockTransport((method, path) => {
      if (method === "GET" && path.startsWith("/crm/leads/contacts")) {
        return {
          contacts: [
            {
              id: "lead_1",
              name: "Aria Patel",
              email: "aria@example.com",
              phone: "+61412555001",
              leadState: "DEDUPED_NEW",
              leadSource: "meta_lead_ads",
              firstResponseAt: null,
              lastContactAt: null,
              createdAt: new Date().toISOString(),
            },
            {
              id: "lead_2",
              name: "Liam Chen",
              email: "liam@example.com",
              phone: "+61412555002",
              leadState: "CONTACTED",
              leadSource: "website_form",
              firstResponseAt: new Date().toISOString(),
              lastViewedContentAt: new Date().toISOString(),
              createdAt: new Date().toISOString(),
            },
          ],
          total: 2,
        };
      }
      if (method === "GET" && path === "/crm/leads/duty") {
        return { members: [{ orgId: "org_1", userId: "usr_1", onDuty: true, subteamId: null, timezone: "UTC" }] };
      }
      return undefined;
    });

    await wrap(<LeadsScreen />, t);
    expect(await screen.findByText("Aria Patel")).toBeTruthy();
    expect(screen.getByText("Lead via Meta Lead Ads")).toBeTruthy();
    expect(screen.queryByText("meta_lead_ads")).toBeNull();
    expect(screen.queryByText("DEDUPED_NEW")).toBeNull();

    await fireEvent.press(screen.getByTestId("lead-wa-lead_1"));
    expect(openSpy).toHaveBeenCalledWith(expect.stringContaining("https://wa.me/61412555001"));

    await fireEvent.press(screen.getByTestId("lead-row-lead_1"));
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/contact/[id]", params: { id: "lead_1" } });
  });

  it("renders Actions Due & Sequences, completes an action, and shows overdue pill", async () => {
    const t = mockTransport((method, path) => {
      if (method === "GET" && path === "/crm/engage/actions") {
        return {
          overdue: [
            {
              enrollmentId: "enr_1",
              sequenceId: "seq_1",
              sequenceName: "Default Intro",
              contactId: "lead_1",
              contactName: "Aria Patel",
              contactEmail: "aria@example.com",
              contactPhone: "+61412555001",
              currentStepIndex: 0,
              totalSteps: 3,
              step: {
                id: "s1",
                kind: "whatsapp",
                title: "Send instant greeting",
                templateBody: "Hi @clientName, welcome aboard!",
              },
              nextDueAt: new Date(Date.now() - 7_200_000).toISOString(),
              overdueMs: 7_200_000,
            },
          ],
          dueNow: [
            {
              enrollmentId: "enr_2",
              sequenceId: "seq_1",
              sequenceName: "Default Intro",
              contactId: "lead_2",
              contactName: "Liam Chen",
              contactEmail: "liam@example.com",
              contactPhone: "+61412555002",
              currentStepIndex: 1,
              totalSteps: 3,
              step: {
                id: "s2",
                kind: "whatsapp",
                title: "Follow up on quote",
                templateBody: "Hi @clientName, any questions?",
              },
              nextDueAt: new Date().toISOString(),
              overdueMs: 0,
            },
          ],
          upcoming: [],
        };
      }
      if (method === "GET" && path === "/crm/engage/sequences") {
        return {
          sequences: [
            { id: "seq_1", name: "Default Intro", status: "active", stepsJson: JSON.stringify([{ id: "s1" }, { id: "s2" }]) },
          ],
        };
      }
      if (method === "POST" && path === "/crm/engage/enrollments/enr_2/complete") {
        return { completedSequence: false, currentStepIndex: 2, nextDueAt: null };
      }
      return undefined;
    });

    await wrap(<LeadsActionsScreen />, t);
    expect(await screen.findByText("Liam Chen")).toBeTruthy();
    expect(screen.getByText("Hi Liam Chen, any questions?")).toBeTruthy();
    expect(screen.getByTestId("leads-overdue-pill")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("action-complete-enr_2"));
    await waitFor(() =>
      expect(t.calls.some((c) => c.method === "POST" && c.path === "/crm/engage/enrollments/enr_2/complete")).toBe(true),
    );
    expect(openSpy).toHaveBeenCalledWith(expect.stringContaining("https://wa.me/61412555002"));
  });

  it("renders Content Library and sends a template to a lead with @clientName merge", async () => {
    const t = mockTransport((method, path) => {
      if (method === "GET" && path === "/crm/engage/templates") {
        return {
          templates: [
            { id: "tpl_1", title: "Instant Welcome", channel: "whatsapp", body: "Hi @clientName, thanks for inquiring!" },
          ],
        };
      }
      if (method === "GET" && path === "/crm/engage/assets") {
        return {
          assets: [
            { id: "ast_1", kind: "pdf", title: "Pricing Deck", pageCount: 8, description: "2026 pricing overview" },
          ],
        };
      }
      if (method === "GET" && path.startsWith("/crm/leads/contacts")) {
        return {
          contacts: [{ id: "lead_1", name: "Aria Patel", phone: "+61412555001", email: "aria@example.com", leadSource: "website_form" }],
        };
      }
      if (method === "POST" && path === "/crm/engage/outreach/send") {
        return {
          outboundId: "out_1",
          renderedBody: "Hi Aria Patel, thanks for inquiring!",
          handoffUrl: "https://wa.me/61412555001?text=Hi%20Aria%20Patel",
        };
      }
      return undefined;
    });

    await wrap(<LeadsContentScreen />, t);
    expect(await screen.findByText("Instant Welcome")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("send-template-tpl_1"));
    await fireEvent.press(await screen.findByTestId("pick-lead-lead_1"));
    await fireEvent.press(screen.getByTestId("send-to-lead-confirm"));
    await waitFor(() =>
      expect(t.calls.some((c) => c.method === "POST" && c.path === "/crm/engage/outreach/send")).toBe(true),
    );
  });

  it("renders Team Speed-to-Lead dashboard, breaches, and rep leaderboard", async () => {
    const t = mockTransport((method, path) => {
      if (method === "GET" && path.startsWith("/crm/analytics/overview")) {
        return {
          totalAssignedLeads: 24,
          contactedLeads: 21,
          uncontactedLeads: 3,
          activatedReps: 2,
          medianSpeedToLeadMs: 180_000,
          averageSpeedToLeadMs: 240_000,
          slaUnder5mPct: 70,
          slaUnder15mPct: 88,
          slaUnder1hPct: 96,
          uncontactedBreaches: [
            {
              contactId: "lead_99",
              name: "Noah Brooks",
              phone: "+61412555099",
              email: "noah@example.com",
              leadSource: "meta_lead_ads",
              ownerUserId: "usr_2",
              ownerName: "Samira",
              assignedAt: new Date(Date.now() - 1_800_000).toISOString(),
              waitingMs: 1_800_000,
            },
          ],
        };
      }
      if (method === "GET" && path.startsWith("/crm/analytics/reps")) {
        return {
          reps: [
            {
              userId: "usr_2",
              name: "Samira",
              email: "samira@example.com",
              assignedCount: 14,
              contactedCount: 13,
              uncontactedCount: 1,
              medianSpeedToLeadMs: 120_000,
              slaUnder15mPct: 93,
              activitiesCount: 28,
            },
          ],
        };
      }
      return undefined;
    });

    await wrap(<LeadsTeamScreen />, t);
    expect(await screen.findByTestId("kpi-median-stl")).toHaveTextContent("3m");
    expect(screen.getByTestId("kpi-sla-15m")).toHaveTextContent("88%");
    expect(screen.getByTestId("kpi-assigned")).toHaveTextContent("24");
    expect(screen.getByTestId("kpi-uncontacted")).toHaveTextContent("3");
    expect(screen.getByText("Noah Brooks")).toBeTruthy();
    expect(screen.getByText(/Via Meta Lead Ads/)).toBeTruthy();

    await fireEvent.press(screen.getByTestId("breach-lead_99"));
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/contact/[id]", params: { id: "lead_99" } });
  });

  it("renders upgraded Contact Detail Cockpit with humanized labels, follow-up bar, and Quick Response", async () => {
    mockParams = { id: "lead_1" };
    const t = mockTransport((method, path) => {
      if (method === "GET" && path === "/contacts/lead_1") {
        return {
          contact: {
            id: "lead_1",
            name: "Aria Patel",
            email: "aria@example.com",
            phone: "+61412555001",
            title: "Buyer",
            notes: "Looking for 3-bedroom home",
            company: null,
            companyId: null,
            lastContactAt: null,
            leadState: "DEDUPED_NEW",
            leadSource: "meta_lead_ads",
            firstResponseAt: null,
            followUpAt: null,
          },
          threads: [],
        };
      }
      if (method === "GET" && path === "/crm/leads/stages") {
        return { stages: [{ id: "st1", key: "new", label: "New Lead" }, { id: "st2", key: "qualified", label: "Qualified" }] };
      }
      if (method === "GET" && path === "/crm/leads/groups") {
        return { groups: [{ id: "grp1", name: "VIP Buyer" }] };
      }
      if (method === "GET" && path === "/crm/leads/contacts/lead_1/groups") {
        return { groups: [] };
      }
      if (method === "PUT" && path === "/crm/leads/contacts/lead_1/follow-up") {
        return { ok: true };
      }
      if (method === "PUT" && path === "/crm/leads/contacts/lead_1/status") {
        return { ok: true };
      }
      return undefined;
    });

    await wrap(<ContactScreen />, t);
    expect(await screen.findByTestId("contact-uncontacted-banner")).toBeTruthy();
    expect(screen.getByText("Meta Lead Ads")).toBeTruthy();
    expect(screen.queryByText("DEDUPED_NEW")).toBeNull();
    expect(screen.queryByText("meta_lead_ads")).toBeNull();

    // Tap 1-tap follow-up preset
    await fireEvent.press(screen.getByText("Tomorrow 9 AM"));
    await waitFor(() =>
      expect(t.calls.some((c) => c.method === "PUT" && c.path === "/crm/leads/contacts/lead_1/follow-up")).toBe(true),
    );

    await fireEvent.press(screen.getByText("Custom"));
    await fireEvent.changeText(await screen.findByLabelText("Follow-up date"), "31022039");
    expect(screen.getByText("Set follow-up")).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText("Follow-up date"), "28122039");
    await fireEvent.changeText(screen.getByLabelText("Follow-up time"), "1455");
    await fireEvent.press(screen.getByText("Set follow-up"));
    await waitFor(() => expect(t.calls.filter(c => c.path.endsWith("/follow-up")).at(-1)?.body)
      .toEqual({ followUpAt: new Date(2039, 11, 28, 14, 55).toISOString() }));

    // Open Quick Response picker and verify @clientName merge
    await fireEvent.press(screen.getByTestId("contact-quick-response"));
    expect(await screen.findByTestId("quick-response-modal")).toBeTruthy();
    expect(screen.getByTestId("quick-response-preview")).toHaveTextContent(/Aria Patel/);
  });

  it("parses pasted vCard and freeform contact snippets and shows Raw Lead Info on ContactScreen", async () => {
    expect(
      parsePastedContactInfo("BEGIN:VCARD\nFN:Maya Lin\nTEL:+61412555099\nEMAIL:maya@example.com\nEND:VCARD"),
    ).toEqual({
      name: "Maya Lin",
      phone: "+61412555099",
      email: "maya@example.com",
    });
    expect(
      parsePastedContactInfo("Liam Patel\n+61 428 555 091\nliam@harbour.co"),
    ).toEqual({
      name: "Liam Patel",
      phone: "+61 428 555 091",
      email: "liam@harbour.co",
    });

    mockParams = { id: "lead_raw_1" };
    const t = mockTransport((method, path) => {
      if (method === "GET" && path === "/contacts/lead_raw_1") {
        return {
          contact: {
            id: "lead_raw_1",
            name: "Maya Lin",
            email: "maya@example.com",
            phone: "+61412555099",
            leadState: "ASSIGNED",
            leadSource: "linkedin_lead_gen",
            firstResponseAt: null,
          },
          threads: [],
        };
      }
      if (method === "GET" && path === "/crm/leads/contacts/lead_raw_1/raw-events") {
        return {
          events: [
            {
              id: "le_1",
              source: "linkedin_lead_gen",
              externalEventId: "li_1",
              sourceRef: "li_form_1",
              status: "assigned",
              payload: { campaign: "Q4 Enterprise", budget: "$25k" },
              receivedAt: new Date().toISOString(),
            },
          ],
        };
      }
      if (method === "GET" && path === "/crm/leads/contacts/lead_raw_1/shared-content") {
        return {
          items: [
            {
              id: "lnk_1",
              assetId: "ast_1",
              title: "Pricing Brochure",
              kind: "pdf",
              pageCount: 3,
              token: "tok_1",
              url: "/t/tok_1",
              viewCount: 2,
              totalDwellMs: 45_000,
              pageDwell: { "1": 15_000, "2": 30_000 },
              lastViewedAt: new Date().toISOString(),
              createdAt: new Date().toISOString(),
            },
          ],
        };
      }
      return undefined;
    });

    await wrap(<ContactScreen />, t);
    expect(await screen.findByText("Pricing Brochure")).toBeTruthy();
    const toggle = await screen.findByTestId("contact-raw-lead-toggle");
    await fireEvent.press(toggle);
    expect(await screen.findByText("campaign: Q4 Enterprise")).toBeTruthy();
    expect(screen.getByText("budget: $25k")).toBeTruthy();
  });
});
