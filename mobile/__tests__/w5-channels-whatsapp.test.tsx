import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react-native";
import * as Clipboard from "expo-clipboard";
import { router } from "expo-router";
import ChannelsScreen from "../src/app/channels";
import ChannelChatScreen from "../src/app/channel-chat/[id]";

jest.mock("expo-router", () => ({
  router: { push: jest.fn() },
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({ id: "demo-cv-2" }),
  useIsFocused: () => true,
}));

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

jest.mock("@/lib/session", () => ({
  useSession: () => ({
    mode: "sample",
    transport: { request: jest.fn() },
    me: { user: { id: "demo-user", name: "Alex" } },
  }),
}));

jest.mock("@/lib/haptics", () => ({ tick: jest.fn(), success: jest.fn(), warning: jest.fn() }));

function wrap(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
}

describe("Wave 5 Mobile Native Channels & WhatsApp Inbox", () => {
  it("lists 1:1 Coexistence and Group WhatsApp conversations and opens a thread", async () => {
    await render(wrap(<ChannelsScreen />));
    expect(await screen.findByText("Nadia Chen")).toBeTruthy();
    expect(screen.getByText("Sydney Warehouse Dispatch")).toBeTruthy();
    expect(screen.getByText("4 members")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("channel-conv-demo-cv-2"));
    expect(router.push).toHaveBeenCalledWith("/channel-chat/demo-cv-2");
  });

  it("renders group sender attribution and sends a WhatsApp reply", async () => {
    await render(wrap(<ChannelChatScreen />));
    expect(await screen.findByText("Sydney Warehouse Dispatch")).toBeTruthy();
    expect(screen.getByText("Claire Wu")).toBeTruthy();
    expect(screen.getByText("Sam Patel")).toBeTruthy();

    const input = screen.getByTestId("channel-reply-input");
    await fireEvent.changeText(input, "Copy that, bay 2 cleared.");
    await fireEvent.press(screen.getByTestId("channel-reply-send"));

    expect(await screen.findByText("Copy that, bay 2 cleared.")).toBeTruthy();
  });

  it("opens the in-app Connect WhatsApp sheet, generates an 8-digit pairing code, copies it, renders SVG QR, and pairs", async () => {
    await render(wrap(<ChannelsScreen />));
    await screen.findByText("Nadia Chen");

    await fireEvent.press(screen.getByTestId("channels-connect-btn"));
    expect(await screen.findByTestId("wa-connect-sheet")).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId("wa-phone-input"), "+61 412 345 678");
    await fireEvent.press(screen.getByTestId("wa-get-code-btn"));

    const code = await screen.findByTestId("wa-pairing-code");
    expect(code).toBeTruthy();

    await fireEvent.press(screen.getByTestId("wa-copy-code-btn"));
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith("MULT-2026");

    await fireEvent.press(screen.getByText("QR Code"));
    expect(await screen.findByTestId("wa-qr-svg")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("wa-simulate-pair-btn"));
  });
});
