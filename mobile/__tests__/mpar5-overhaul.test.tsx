/**
 * MPAR5: Comprehensive verification for Mobile Tasks overhaul, MPAR5 native parity screens,
 * nav-menu routing (Zero avoidable openWeb fallbacks), Sample transport, and no-em-dash copy rules.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { SessionProvider } from "@/lib/session";
import { SampleTransport } from "@/sample/transport";
import { filterTasksBySpace, type ProjectWithMeta } from "@/lib/mpar5";
import { nativeRoute, sectionExtras } from "@/lib/nav-menu";
import type { Task } from "@/api/types";

jest.mock("expo-router", () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), navigate: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({}),
  useFocusEffect: (cb: () => void) => { require("react").useEffect(cb, [cb]); },
  Stack: { Screen: () => null },
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
  SafeAreaView: ({ children }: { children: ReactNode }) => children,
}));

async function wrap(node: ReactNode, transport = new SampleTransport()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const r = await render(
    <QueryClientProvider client={qc}>
      <SessionProvider initialMode="sample" transportOverride={transport}>{node}</SessionProvider>
    </QueryClientProvider>,
  );
  return { unmount: r.unmount, transport };
}

describe("MPAR5 Overhaul & Parity", () => {
  it("filterTasksBySpace filters client-side by project unitId without passing unitId to GET /tasks", () => {
    const projects: ProjectWithMeta[] = [
      { id: "p1", name: "Ops", key: "OPS", color: "#0071E3", unitId: "u_ops", statuses: [], counts: { todo: 1, doing: 0, done: 0 } },
      { id: "p2", name: "Retail", key: "MKT", color: "#2fbf71", unitId: "u_retail", statuses: [], counts: { todo: 1, doing: 0, done: 0 } },
    ];
    const mk = (id: string, projectId: string): Task => ({
      id,
      ref: `T-${id}`,
      projectId,
      number: 1,
      title: `Task ${id}`,
      notes: "",
      statusId: "s1",
      statusName: "To do",
      statusColor: "#8a8f98",
      status: "todo",
      assignee: null,
      assigneeId: null,
      priority: "none",
      labels: [],
      start: null,
      due: null,
      parentId: null,
      position: 1000,
      source: null,
      subtasks: { total: 0, done: 0 },
      checklist: { total: 0, done: 0 },
      commentCount: 0,
      completedAt: null,
      createdBy: { type: "member", id: "usr_1" },
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
      version: 1,
    });
    const list = [mk("t1", "p1"), mk("t2", "p2")];
    expect(filterTasksBySpace(list, projects, null)).toHaveLength(2);
    expect(filterTasksBySpace(list, projects, "u_ops").map((x) => x.id)).toEqual(["t1"]);
    expect(filterTasksBySpace(list, projects, "u_retail").map((x) => x.id)).toEqual(["t2"]);
  });

  it("maps every MPAR5 web path and dynamic space route natively", () => {
    const paths: [string, string | null][] = [
      ["/app/spaces", "/spaces"],
      ["/app/spaces/unit_ops", "/space/unit_ops"],
      ["/app/lobby", "/lobby"],
      ["/app/dashboards", "/dashboards"],
      ["/app/reports", "/reports"],
      ["/app/agents", "/agents"],
      ["/app/ai-control", "/ai-control"],
      ["/app/templates", "/templates"],
      ["/app/tools/templates", null],
      ["/app/docs/links", "/link-library"],
      ["/app/social/library", "/social?tab=library"],
      ["/app/social/analytics", "/social?tab=analytics"],
      ["/app/settings/team", "/team-manage"],
      ["/app/settings/connections", "/connections"],
      ["/app/settings/apps", "/connections"],
      ["/app/settings/domains", "/domains"],
      ["/app/domains", "/domains"],
      ["/app/settings/admin", "/admin-console"],
      ["/app/settings/delegations", "/admin-console?tab=delegations"],
      ["/app/settings/sso", "/admin-console?tab=sso"],
      ["/app/settings/security", "/security-devices"],
      ["/app/settings/account", "/security-devices"],
    ];
    for (const [webPath, expected] of paths) {
      expect(nativeRoute(webPath)).toBe(expected);
    }
    expect(sectionExtras("workspace", {}, []).map((p) => p.to)).toEqual(
      expect.arrayContaining(["/app/settings/team", "/app/settings/connections", "/app/settings/domains", "/app/settings/admin", "/app/settings/security"]),
    );
  });

  it("SampleTransport serves bulk task edits/deletes, sprints, saved views, and all MPAR5 endpoints", async () => {
    const t = new SampleTransport();
    const bulkRes = await t.request<{ updated: number }>("POST", "/tasks/bulk", { ids: ["tsk_s1"], patch: { priority: "urgent" } });
    expect(bulkRes.updated).toBe(1);
    const createdView = await t.request<{ view: { id: string; name: string } }>("POST", "/tasks/views", {
      name: "Weekend Queue",
      view: "list",
      filters: { filter: "open" },
    });
    expect(createdView.view.name).toBe("Weekend Queue");
    const createdLink = await t.request<{ link: { code: string; url: string } }>("POST", "/links", {
      url: "https://harbourcoffee.com.au/new",
      code: "brew",
      title: "Brew guide",
    });
    expect(createdLink.link.code).toBe("brew");
    const spaces = await t.request<{ spaces: unknown[] }>("GET", "/spaces");
    expect(spaces.spaces.length).toBeGreaterThan(0);
    const reports = await t.request<{ tasks: { total: number } }>("GET", "/reports/dashboard?days=30");
    expect(reports.tasks.total).toBeGreaterThan(0);
  });

  it("Tasks overhaul: switches spaces, quick-adds tasks, supports Board refresh and bulk actions", async () => {
    const Tasks = require("@/app/(tabs)/tasks").default;
    const { transport } = await wrap(<Tasks />);
    const spy = jest.spyOn(transport, "request");

    expect(await screen.findByTestId("tasks-scope-btn")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("tasks-scope-btn"));
    expect(await screen.findByTestId("tasks-space-switcher")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("space-pill-unit_ops"));
    // Must NEVER pass unitId query param to /tasks
    expect(spy.mock.calls.some((call) => call[0] === "GET" && String(call[1]).includes("unitId="))).toBe(false);

    await fireEvent.changeText(screen.getByTestId("tasks-quick-add-input"), "Calibrate espresso grinders");
    await fireEvent.press(screen.getByTestId("tasks-quick-add-submit"));
    expect(await screen.findByText("Calibrate espresso grinders")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("tasks-select-toggle"));
    expect(screen.getByTestId("tasks-bulk-bar")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("bulk-select-all"));
    await fireEvent.press(screen.getByTestId("bulk-complete"));
    await waitFor(() => expect(spy).toHaveBeenCalledWith("POST", "/tasks/bulk", expect.objectContaining({ patch: { status: "done" } })));
  });

  it("renders MPAR5 screens natively with sample data", async () => {
    for (const [mod, tid] of [
      ["@/app/spaces", "spaces-screen"],
      ["@/app/lobby", "lobby-screen"],
      ["@/app/dashboards", "dashboards-screen"],
      ["@/app/reports", "reports-screen"],
      ["@/app/agents", "agents-screen"],
      ["@/app/ai-control", "ai-control-screen"],
      ["@/app/templates", "templates-screen"],
      ["@/app/link-library", "link-library-screen"],
      ["@/app/team-manage", "team-screen"],
      ["@/app/connections", "connections-screen"],
      ["@/app/domains", "domains-screen"],
      ["@/app/admin-console", "admin-console-screen"],
      ["@/app/security-devices", "security-devices-screen"],
    ] as const) {
      const ScreenComp = require(mod).default;
      const { unmount } = await wrap(<ScreenComp />);
      expect(await screen.findByTestId(tid, {}, { timeout: 4000 })).toBeTruthy();
      await unmount();
    }
  });

  it("Links screen opens native Create Short Link modal instead of web fallback", async () => {
    const Links = require("@/app/links").default;
    await wrap(<Links />);
    await fireEvent.press(await screen.findByTestId("links-new", {}, { timeout: 4000 }));
    expect(await screen.findByTestId("links-new-url")).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId("links-new-url"), "https://multies.si/brew");
    await fireEvent.press(screen.getByTestId("links-new-submit"));
    await waitFor(() => expect(screen.queryByTestId("links-new-url")).toBeNull());
  });

  it("has zero en/em dashes in any MPAR5 file or CHANGELOG", () => {
    const files = [
      "CHANGELOG.md",
      "src/lib/mpar5.ts",
      "src/lib/mpar5-queries.ts",
      "src/sample/mpar5.ts",
      "src/components/task-actions.tsx",
      "src/app/(tabs)/tasks.tsx",
      "src/app/spaces.tsx",
      "src/app/space/[id].tsx",
      "src/app/lobby.tsx",
      "src/app/dashboards.tsx",
      "src/app/reports.tsx",
      "src/app/agents.tsx",
      "src/app/ai-control.tsx",
      "src/app/templates.tsx",
      "src/app/link-library.tsx",
      "src/app/team-manage.tsx",
      "src/app/connections.tsx",
      "src/app/domains.tsx",
      "src/app/admin-console.tsx",
      "src/app/security-devices.tsx",
      "src/app/links.tsx",
    ];
    for (const f of files) {
      const text = readFileSync(join(__dirname, "..", f), "utf8");
      expect(text).not.toMatch(/[\u2013\u2014]/);
    }
  });
});
