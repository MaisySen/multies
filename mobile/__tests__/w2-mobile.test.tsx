import React, { type ReactNode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

const mockAskMutateAsync = jest.fn();

jest.mock("expo-router", () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => ({}),
  useIsFocused: () => true,
  Stack: { Screen: () => null },
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaView: ({ children }: { children: ReactNode }) => children,
}));
jest.mock("@/lib/offline", () => ({ useOffline: () => false }));
jest.mock("@/lib/session", () => ({
  useSession: () => ({ me: { organization: { id: "org_1", name: "Acme" } } }),
}));
jest.mock("@/lib/mpar4-queries", () => ({
  useAskState: () => ({
    isPending: false,
    isError: false,
    data: { available: true, routing: { provider: "multies" }, usage: { remaining: 5, limit: 10 }, prompts: { builtIn: [], mine: [] } },
  }),
  useAskThreads: () => ({ data: [{ id: "thr_1", title: "Previous chat" }] }),
  useAskThread: () => ({ data: { thread: { id: "thr_1", title: "Previous chat" }, messages: [] } }),
  useAskActions: () => ({
    ask: { isPending: false, mutateAsync: mockAskMutateAsync },
    applyProposal: { isPending: false, variables: null, mutate: jest.fn() },
    dismissProposal: { isPending: false, variables: null, mutate: jest.fn() },
    applyCard: { isPending: false, variables: null, mutate: jest.fn() },
    dismissCard: { isPending: false, variables: null, mutate: jest.fn() },
    saveToDoc: { isPending: false, variables: null, mutateAsync: jest.fn() },
  }),
}));

import AskScreen from "../src/app/ask";

describe("Wave 2 Mobile Ask Optimistic Turn", () => {
  it("shows optimistic user turn immediately before ACK and rolls back input on error", async () => {
    let rejectAsk!: (e: Error) => void;
    mockAskMutateAsync.mockImplementation(
      () => new Promise((_res, rej) => { rejectAsk = rej; }),
    );
    await render(<AskScreen />);
    const input = await screen.findByTestId("ask-input");
    await fireEvent.changeText(input, "What is blocked today?");
    await fireEvent.press(screen.getByTestId("ask-send"));

    expect(await screen.findByTestId("ask-optimistic-turn")).toBeTruthy();
    expect(screen.getByText("What is blocked today?")).toBeTruthy();

    await act(async () => {
      rejectAsk(new Error("Temporary network error"));
    });

    expect(screen.queryByTestId("ask-optimistic-turn")).toBeNull();
    expect(await screen.findByText("Temporary network error")).toBeTruthy();
  });
});
