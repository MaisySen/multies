import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "./session";

export type MobileChannelProvider = "whatsapp" | "messenger" | "instagram" | "mock";

export interface MobileChannelSummary {
  id: string;
  provider: MobileChannelProvider;
  name: string;
  handle: string | null;
  status: "active" | "disconnected" | "error";
  bridgeMode?: "cloud" | "linked_device";
  leaseEpoch?: number;
  lastSyncAt?: string | null;
  healthStatus?: string;
}

export interface MobileChannelsStatus {
  available: boolean;
  mock: boolean;
  bridgeMock?: boolean;
  bridgeAvailable?: boolean;
  bridgeManaged?: boolean;
  canManage?: boolean;
  enabled: boolean;
  channels: MobileChannelSummary[];
}

export interface BridgeConnectResult {
  channel: MobileChannelSummary;
  leaseEpoch: number;
  qrToken: string;
  qrData?: string | null;
  pairingCode?: string | null;
  provisioned?: boolean;
  managed?: boolean;
}

export interface BridgeQrResult {
  channelId: string;
  leaseEpoch: number;
  healthStatus: string;
  qrToken: string | null;
  qrData: string | null;
  pairingCode: string | null;
  handle: string | null;
}

export interface MobileConversationSummary {
  id: string;
  channelId: string;
  provider: MobileChannelProvider;
  contactName: string;
  contactHandle: string;
  snippet: string;
  lastMessageAt: string;
  lastInboundAt: string | null;
  unreadCount: number;
  status: "open" | "waiting" | "done";
  isGroup?: boolean;
  participantCount?: number | null;
  participants?: { id: string; name?: string | null }[];
}

export interface MobileChannelMessage {
  id: string;
  direction: "in" | "out";
  kind: string;
  text: string;
  date: string;
  delivery: string;
  error: string | null;
  origin?: "inbound" | "outbound" | "smb_echo" | "history" | "bridge_in" | "bridge_out";
  senderExternalId?: string | null;
  senderName?: string | null;
  sentBy: { userId: string; name: string } | null;
}

export interface MobileConversationDetail {
  conversation: MobileConversationSummary;
  channel: MobileChannelSummary;
  messages: MobileChannelMessage[];
  window: { open: boolean; closesAt: string | null };
}

const SAMPLE_CHANNEL_CLOUD: MobileChannelSummary = {
  id: "demo-wa-cloud",
  provider: "whatsapp",
  name: "Acme Sales WhatsApp",
  handle: "+61 400 123 456",
  status: "active",
  bridgeMode: "cloud",
  healthStatus: "ok",
  lastSyncAt: "2026-12-09T09:15:00.000Z",
};

const SAMPLE_CHANNEL_LINKED: MobileChannelSummary = {
  id: "demo-wa-linked",
  provider: "whatsapp",
  name: "Field Ops Device",
  handle: "+61 412 000 001",
  status: "active",
  bridgeMode: "linked_device",
  leaseEpoch: 1,
  healthStatus: "connected",
  lastSyncAt: "2026-12-09T09:20:00.000Z",
};

const SAMPLE_CONVS: MobileConversationSummary[] = [
  {
    id: "demo-cv-1",
    channelId: "demo-wa-cloud",
    provider: "whatsapp",
    contactName: "Nadia Chen",
    contactHandle: "+61 411 222 333",
    snippet: "Sent you the revised delivery window from my phone.",
    lastMessageAt: "2026-12-09T09:15:00.000Z",
    lastInboundAt: "2026-12-09T09:10:00.000Z",
    unreadCount: 1,
    status: "open",
  },
  {
    id: "demo-cv-2",
    channelId: "demo-wa-linked",
    provider: "whatsapp",
    contactName: "Sydney Warehouse Dispatch",
    contactHandle: "1203630421@g.us",
    snippet: "Sam: Dock 4 unloaded ahead of schedule.",
    lastMessageAt: "2026-12-09T09:20:00.000Z",
    lastInboundAt: "2026-12-09T09:20:00.000Z",
    unreadCount: 2,
    status: "open",
    isGroup: true,
    participantCount: 4,
    participants: [
      { id: "61401", name: "Sam Patel" },
      { id: "61402", name: "Claire Wu" },
    ],
  },
];

const SAMPLE_DETAILS: Record<string, MobileConversationDetail> = {
  "demo-cv-1": {
    conversation: SAMPLE_CONVS[0]!,
    channel: SAMPLE_CHANNEL_CLOUD,
    window: { open: true, closesAt: "2026-12-10T09:10:00.000Z" },
    messages: [
      {
        id: "demo-m1",
        direction: "in",
        kind: "text",
        text: "Can you confirm tomorrow's courier drop?",
        date: "2026-12-09T09:10:00.000Z",
        delivery: "received",
        error: null,
        origin: "inbound",
        sentBy: null,
      },
      {
        id: "demo-m2",
        direction: "out",
        kind: "text",
        text: "Sent you the revised delivery window from my phone.",
        date: "2026-12-09T09:15:00.000Z",
        delivery: "sent",
        error: null,
        origin: "smb_echo",
        sentBy: null,
      },
    ],
  },
  "demo-cv-2": {
    conversation: SAMPLE_CONVS[1]!,
    channel: SAMPLE_CHANNEL_LINKED,
    window: { open: true, closesAt: null },
    messages: [
      {
        id: "demo-g1",
        direction: "in",
        kind: "text",
        text: "Morning check-in: bay 2 ready.",
        date: "2026-12-09T09:12:00.000Z",
        delivery: "received",
        error: null,
        origin: "bridge_in",
        senderExternalId: "61402",
        senderName: "Claire Wu",
        sentBy: null,
      },
      {
        id: "demo-g2",
        direction: "in",
        kind: "text",
        text: "Dock 4 unloaded ahead of schedule.",
        date: "2026-12-09T09:20:00.000Z",
        delivery: "received",
        error: null,
        origin: "bridge_in",
        senderExternalId: "61401",
        senderName: "Sam Patel",
        sentBy: null,
      },
    ],
  },
};

const sampleDynamicChannels: MobileChannelSummary[] = [];

export const channelKeys = {
  status: (mode: string) => ["channels", "status", mode] as const,
  conversations: (mode: string, q: string) => ["channels", "conversations", mode, q] as const,
  thread: (mode: string, id: string) => ["channels", "thread", mode, id] as const,
  bridgeQr: (mode: string, channelId: string) => ["channels", "bridgeQr", mode, channelId] as const,
};

export function useChannelsStatus() {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: channelKeys.status(mode),
    networkMode: "always",
    queryFn: async () => {
      if (mode === "sample") {
        return {
          available: true,
          mock: true,
          bridgeMock: true,
          bridgeAvailable: true,
          bridgeManaged: true,
          canManage: true,
          enabled: true,
          channels: [SAMPLE_CHANNEL_CLOUD, SAMPLE_CHANNEL_LINKED, ...sampleDynamicChannels],
        } satisfies MobileChannelsStatus;
      }
      return transport.request<MobileChannelsStatus>("GET", "/channels/status");
    },
  });
}

export function useChannelConversations(q = "") {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: channelKeys.conversations(mode, q),
    networkMode: "always",
    queryFn: async () => {
      if (mode === "sample") {
        const needle = q.trim().toLowerCase();
        return needle
          ? SAMPLE_CONVS.filter((c) => c.contactName.toLowerCase().includes(needle) || c.snippet.toLowerCase().includes(needle))
          : SAMPLE_CONVS;
      }
      const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : "";
      const res = await transport.request<{ data: MobileConversationSummary[] }>("GET", `/channels/conversations${qs}`);
      return res.data ?? [];
    },
  });
}

export function useChannelThread(id: string | undefined) {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: channelKeys.thread(mode, id ?? ""),
    enabled: !!id,
    networkMode: "always",
    queryFn: async () => {
      if (mode === "sample") {
        const sample = SAMPLE_DETAILS[id ?? ""];
        if (sample) return sample;
      }
      return transport.request<MobileConversationDetail>("GET", `/channels/conversations/${encodeURIComponent(id!)}`);
    },
  });
}

export function useSendChannelMessage(id: string) {
  const { transport, mode } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (text: string) => {
      const clean = text.trim();
      if (mode === "sample") {
        const msg: MobileChannelMessage = {
          id: `demo-out-${Date.now()}`,
          direction: "out",
          kind: "text",
          text: clean,
          date: new Date().toISOString(),
          delivery: "sent",
          error: null,
          origin: "bridge_out",
          sentBy: { userId: "demo-user", name: "You" },
        };
        const current = SAMPLE_DETAILS[id];
        if (current) {
          current.messages = [...current.messages, msg];
          current.conversation = { ...current.conversation, snippet: clean, lastMessageAt: msg.date, unreadCount: 0 };
        }
        return msg;
      }
      const res = await transport.request<{ message: MobileChannelMessage }>(
        "POST",
        `/channels/conversations/${encodeURIComponent(id)}/messages`,
        { text: clean },
      );
      return res.message;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["channels"] });
    },
  });
}

export function useConnectWhatsAppBridge() {
  const { transport, mode } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { name?: string; bridgeUrl?: string; phoneNumber?: string; mock?: boolean }): Promise<BridgeConnectResult> => {
      if (mode === "sample") {
        const digits = input.phoneNumber ? input.phoneNumber.replace(/\D/g, "") : "";
        if (input.phoneNumber && (digits.length < 8 || digits.length > 15)) {
          throw new Error("Enter a full phone number including country code (e.g. +61 412 345 678).");
        }
        const id = `demo-wa-${Date.now()}`;
        const ch: MobileChannelSummary = {
          id,
          provider: "whatsapp",
          name: input.name?.trim() || "WhatsApp Linked Device",
          handle: digits ? `+${digits}` : null,
          status: "active",
          bridgeMode: "linked_device",
          leaseEpoch: 1,
          healthStatus: "qr_ready",
          lastSyncAt: null,
        };
        sampleDynamicChannels.push(ch);
        return {
          channel: ch,
          leaseEpoch: 1,
          qrToken: `qr_${id}`,
          qrData: `2@multies-sample-whatsapp-${id}`,
          pairingCode: digits ? "MULT-2026" : null,
          provisioned: true,
          managed: true,
        };
      }
      return transport.request<BridgeConnectResult>("POST", "/channels/bridge/connect", {
        ...(input.name?.trim() ? { name: input.name.trim() } : {}),
        ...(input.bridgeUrl?.trim() ? { bridgeUrl: input.bridgeUrl.trim() } : {}),
        ...(input.phoneNumber?.trim() ? { phoneNumber: input.phoneNumber.trim() } : {}),
        ...(input.mock ? { mock: true } : {}),
      });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["channels"] });
    },
  });
}

export function useBridgeQr(channelId: string | undefined, enabled: boolean) {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: channelKeys.bridgeQr(mode, channelId ?? ""),
    enabled: !!channelId && enabled,
    networkMode: "always",
    refetchInterval: enabled ? 3000 : false,
    queryFn: async (): Promise<BridgeQrResult> => {
      if (mode === "sample") {
        const found = sampleDynamicChannels.find((c) => c.id === channelId) ?? SAMPLE_CHANNEL_LINKED;
        return {
          channelId: found.id,
          leaseEpoch: found.leaseEpoch ?? 1,
          healthStatus: found.healthStatus ?? "qr_ready",
          qrToken: `qr_${found.id}`,
          qrData: found.healthStatus === "connected" ? null : `2@multies-sample-whatsapp-${found.id}`,
          pairingCode: found.healthStatus === "connected" ? null : "MULT-2026",
          handle: found.handle,
        };
      }
      return transport.request<BridgeQrResult>("GET", `/channels/bridge/${encodeURIComponent(channelId!)}/qr`);
    },
  });
}

export function useRequestBridgePairingCode() {
  const { transport, mode } = useSession();
  return useMutation({
    mutationFn: async (input: { channelId: string; phoneNumber: string }) => {
      if (mode === "sample") {
        const digits = input.phoneNumber.replace(/\D/g, "");
        if (digits.length < 8 || digits.length > 15) {
          throw new Error("Enter a full phone number including country code (e.g. +61 412 345 678).");
        }
        return { channelId: input.channelId, pairingCode: "MULT-2026", healthStatus: "qr_ready" };
      }
      return transport.request<{ channelId: string; pairingCode: string; healthStatus: string }>(
        "POST",
        `/channels/bridge/${encodeURIComponent(input.channelId)}/pairing-code`,
        { phoneNumber: input.phoneNumber.trim() },
      );
    },
  });
}

export function useMockPairBridge() {
  const { transport, mode } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { channelId: string; handle?: string }) => {
      if (mode === "sample") {
        const target = sampleDynamicChannels.find((c) => c.id === input.channelId);
        if (target) {
          target.healthStatus = "connected";
          target.handle = input.handle?.trim() || target.handle || "+61 412 345 678";
          target.lastSyncAt = new Date().toISOString();
        }
        return { paired: true };
      }
      return transport.request<{ channel: MobileChannelSummary; paired: boolean }>("POST", "/channels/bridge/mock/pair", input);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["channels"] });
    },
  });
}

export function useDisconnectChannel() {
  const { transport, mode } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (channelId: string) => {
      if (mode === "sample") {
        const idx = sampleDynamicChannels.findIndex((c) => c.id === channelId);
        if (idx >= 0) sampleDynamicChannels.splice(idx, 1);
        return { ok: true };
      }
      return transport.request<{ channel: MobileChannelSummary }>("POST", `/channels/${encodeURIComponent(channelId)}/disconnect`, {});
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["channels"] });
    },
  });
}
