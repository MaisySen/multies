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

async function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const thread = { id: "thread", title: "Workshop" };
  const rows: Record<string, unknown> = {
    "/ask/state": {
      available: true,
      routing: { source: "built_in" },
      usage: { used: 3, left: 12, cap: 15, reached: false },
    },
    "/ask/threads": { threads: [thread] },
    "/ask/threads/thread": {
      thread,
      messages: [
        {
          id: "msg",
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
      ],
    },
  };
  mockTransport.request
    .mockReset()
    .mockImplementation(async (method: string, path: string) =>
      method === "GET" ? rows[path] : { thread, message: { status: "answered" } },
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
