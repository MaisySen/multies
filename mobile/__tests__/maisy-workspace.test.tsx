import React from "react";
import { Alert } from "react-native";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import AskScreen from "../src/app/ask";

const mockTransport = { request: jest.fn() };
jest.mock("expo-router", () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() },
  Stack: { Screen: () => null },
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 12, bottom: 15, left: 0, right: 0 }),
}));
jest.mock("@/lib/offline", () => ({ useOffline: () => false }));
jest.mock("@/lib/session", () => ({
  useSession: () => ({ mode: "live", me: { organization: { id: "test" } }, transport: mockTransport }),
}));

async function setup(withLookup = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const thread = { id: "thread", title: "Workshop" };
  const saved = { id: "msg", threadId: thread.id, revision: 7, favorite: false, current: { title: "Review", text: "Project outline" } };
  const rows: Record<string, unknown> = {
    "/ask/library?cursor=": { items: [saved], next: null },
    "/ask/library/msg": { ...saved, versions: [saved.current] },
    "/ask/state": {
      available: true,
      selectionMax: 6,
      routing: { source: "built_in" },
      usage: { used: 3, left: 12, cap: 15, reached: false },
    },
    "/ask/threads": { threads: [thread] },
    "/ask/threads/thread": {
      thread,
      messages: [
        {
          id: "msg",
          status: "answered",
          question: "Follow up",
          answer: "Review the changes",
          sources: [],
          cards: [],
          proposals: [
            {
              id: "done",
              title: "Add to triage",
              status: "applied",
              summary: "Follow up",
              receipt: { summary: "Added to triage", resultUrl: "/app/triage", auditLogId: "aud_1" },
            },
            {
              id: "pending",
              title: "Share update",
              status: "pending",
              impactTier: "high",
              warning: "Visible to the team",
              summary: "Send the draft to the channel",
            },
          ],
        },
        ...(withLookup ? [{
          id: "lookup", mode: "local", question: "Find Blueberry", status: "answered", answer: "One match",
          sources: [{ n: 1, type: "tasks", id: "task2", title: "Blueberry delivery", url: "/app/tasks?task=task2" }],
          cards: [],
        }] : []),
      ],
    },
  };
  mockTransport.request
    .mockReset()
    .mockImplementation(async (method: string, path: string) =>
      method === "GET"
        ? rows[path]
        : path === "/ask/records"
          ? { items: [{ type: "tasks", id: "task1", title: "Blueberry shipment", subtitle: "Orchard" }] }
          : { thread, message: { status: "answered" } },
    );
  await render(
    <QueryClientProvider client={client}>
      <AskScreen />
    </QueryClientProvider>,
  );
  await screen.findByTestId("ask-proposal-pending", {}, { timeout: 8000 });
}
afterEach(() => {
  jest.restoreAllMocks();
});

test("renders the server quota and object receipt, and asks before a high-impact action", async () => {
  const dialog = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  await setup();
  expect(screen.getByTestId("ask-usage").props.children).toBe("12 of 15 left today");
  expect(screen.getByText("Added to triage")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("ask-proposal-apply-pending"));
  expect(dialog.mock.calls[0][1]).toContain("Visible to the team");
  expect(mockTransport.request.mock.calls.some((c) => c[0] === "POST")).toBe(false);
  await act(async () => {
    dialog.mock.calls[0][2]?.[1].onPress?.();
  });
  await waitFor(() =>
    expect(mockTransport.request).toHaveBeenCalledWith("POST", "/ask/proposals/pending/apply", { confirmed: true }),
  );
});

test("saves privately, learns only an explicit correction, and checks before sharing", async () => {
  await setup();
  const dialog = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  await fireEvent.press(screen.getByText("Save privately"));
  await waitFor(() => expect(mockTransport.request).toHaveBeenCalledWith("POST", "/ask/library/msg", {}));
  await fireEvent.press(screen.getByText("Teach a correction"));
  await fireEvent.changeText(screen.getByLabelText("Personal correction"), "List the next deadline first.");
  await fireEvent.press(screen.getByText("Save personal note"));
  await waitFor(() => expect(mockTransport.request).toHaveBeenCalledWith("POST", "/team-ai/memory", {
    scope: "personal", text: "List the next deadline first.",
  }));
  dialog.mockClear();
  dialog.mockImplementation((_title, _message, buttons) => buttons?.find(b => b.style === "cancel")?.onPress?.());
  await fireEvent.press(screen.getByTestId("ask-save-doc-msg"));
  expect(dialog.mock.calls[0][0]).toBe("Save as a shared doc?");
  expect(mockTransport.request.mock.calls.some(c => c[1].endsWith("/doc"))).toBe(false);
  dialog.mockImplementation((_title, _message, buttons) => buttons?.find(b => b.text === "Save shared doc")?.onPress?.());
  await fireEvent.press(screen.getByTestId("ask-save-doc-msg"));
  expect(mockTransport.request.mock.calls.filter(c => c[1].endsWith("/doc"))).toHaveLength(1);
});

test("filters, renames and removes saved versions only after confirmation", async () => {
  await setup();
  const dialog = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  await fireEvent.press(screen.getByTestId("open-maisy-library"));
  const search = await screen.findByLabelText("Search this page");
  await fireEvent.changeText(search, "missing");
  expect(screen.queryByText("Project outline")).toBeNull();
  await fireEvent.changeText(search, "OUTLINE");
  await fireEvent.press(screen.getByText("Edit and versions"));
  await fireEvent.changeText(await screen.findByLabelText("Saved answer title"), "New title");
  await fireEvent.press(screen.getByText("Save version"));
  await waitFor(() => expect(mockTransport.request).toHaveBeenCalledWith("PATCH", "/ask/library/msg", {
    revision: 7, title: "New title", text: "Project outline",
  }));
  await fireEvent.press(await screen.findByText("Edit and versions"));
  await fireEvent.press(await screen.findByText("Remove saved versions"));
  expect(mockTransport.request.mock.calls.some(c => c[0] === "DELETE")).toBe(false);
  await act(async () => { dialog.mock.calls[0][2]?.find(b => b.style === "destructive")?.onPress?.(); });
  await waitFor(() => expect(mockTransport.request).toHaveBeenCalledWith("DELETE", "/ask/library/msg?revision=7"));
});

test("sends only selected record references and clears them after one turn", async () => {
  await setup();
  await fireEvent.press(screen.getByTestId("ask-mode-selected"));
  await fireEvent.changeText(await screen.findByTestId("ask-record-search"), "Blueberry");
  await fireEvent.press(screen.getByTestId("ask-record-find"));
  await fireEvent.press(await screen.findByTestId("ask-record-tasks:task1"));
  await fireEvent.press(screen.getByTestId("ask-record-accept"));
  await fireEvent.changeText(screen.getByTestId("ask-input"), "When is this due?");
  await fireEvent.press(screen.getByTestId("ask-send"));
  await waitFor(() =>
    expect(mockTransport.request).toHaveBeenCalledWith("POST", "/ask", {
      mode: "selected",
      question: "When is this due?",
      threadId: "thread",
      records: [{ type: "tasks", id: "task1" }],
    }),
  );
  await screen.findByText("Choose records");
  expect(mockTransport.request.mock.calls.filter((c) => c[1] === "/ask")).toHaveLength(1);
});

test("reuses a lookup only on request and never auto-sends it", async () => {
  await setup(true);
  await fireEvent.press(screen.getByTestId("ask-mode-selected"));
  const option = await screen.findByTestId("ask-record-tasks:task2");
  expect(option.props.accessibilityState.checked).toBe(false);
  await fireEvent.press(screen.getByTestId("ask-record-reuse"));
  await fireEvent.press(screen.getByTestId("ask-record-accept"));
  expect(mockTransport.request.mock.calls.some((c) => c[0] === "POST")).toBe(false);
  await fireEvent.changeText(screen.getByTestId("ask-input"), "What is the status?");
  await fireEvent.press(screen.getByTestId("ask-send"));
  await waitFor(() =>
    expect(mockTransport.request).toHaveBeenCalledWith("POST", "/ask", {
      mode: "selected", question: "What is the status?", threadId: "thread",
      records: [{ type: "tasks", id: "task2" }],
    }),
  );
});

test("carries the local-only choice through the query transport", async () => {
  await setup();
  await fireEvent.press(screen.getByTestId("ask-mode-local"));
  await fireEvent.changeText(screen.getByTestId("ask-input"), "My overdue tasks");
  await fireEvent.press(screen.getByTestId("ask-send"));
  await waitFor(() =>
    expect(mockTransport.request).toHaveBeenCalledWith("POST", "/ask", {
      mode: "local",
      question: "My overdue tasks",
      threadId: "thread",
    }),
  );
});
