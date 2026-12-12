import { useEffect, useRef, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import * as Clipboard from "expo-clipboard";
import { useQueryClient } from "@tanstack/react-query";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Avatar, Badge, Button, EmptyState, Field, Icon, Loading } from "@/components/ui";
import { GlassSurface, LuminousBadge } from "@/components/aurora";
import { AnimatedSegmented, IconFrame, MotionEntrance, MotionSheet, SpringPressable, useAnimatedScrollHeader } from "@/components/motion";
import { BrandTile } from "@/components/brand-icons";
import { ScreenHeader } from "@/components/m3-ui";
import { m4s } from "@/components/m4-ui";
import { MobileQrCode } from "@/components/qr-code";
import { success, tick } from "@/lib/haptics";
import { useSession } from "@/lib/session";
import { colors, font, radius, space, TOUCH } from "@/theme";
import {
  useBridgeQr,
  useChannelConversations,
  useChannelsStatus,
  useConnectWhatsAppBridge,
  useDisconnectChannel,
  useMockPairBridge,
  useRequestBridgePairingCode,
} from "@/lib/channels-queries";

export default function ChannelsScreen() {
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ connect?: string }>();
  const { mode } = useSession();
  const [search, setSearch] = useState("");
  const [connectOpen, setConnectOpen] = useState(() => params.connect === "1");
  const [pairMode, setPairMode] = useState<"phone" | "qr">("phone");
  const [phoneInput, setPhoneInput] = useState("");
  const [bridgeUrlInput, setBridgeUrlInput] = useState("");
  const [showCustomUrl, setShowCustomUrl] = useState(false);
  const [activeBridgeId, setActiveBridgeId] = useState<string | undefined>(undefined);
  const [manualPairingCode, setManualPairingCode] = useState<string | null>(null);
  const [manualQr, setManualQr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [sheetError, setSheetError] = useState<string | null>(null);

  const collapse = useAnimatedScrollHeader();
  const qc = useQueryClient();
  const connectedNotifiedRef = useRef<string | null>(null);
  const statusQ = useChannelsStatus();
  const listQ = useChannelConversations(search);
  const connectBridge = useConnectWhatsAppBridge();
  const reqCode = useRequestBridgePairingCode();
  const mockPair = useMockPairBridge();
  const disconnectCh = useDisconnectChannel();

  useEffect(() => {
    if (params.connect === "1") setConnectOpen(true);
  }, [params.connect]);

  const convs = listQ.data ?? [];
  const channels = statusQ.data?.channels ?? [];
  const activeChannels = channels.filter((c) => c.status === "active");
  const linkedChannels = activeChannels.filter((c) => c.bridgeMode === "linked_device");
  const pendingLinked = linkedChannels.find((c) => c.healthStatus !== "connected");
  const targetChannelId = activeBridgeId ?? pendingLinked?.id;
  const targetChannel = activeChannels.find((c) => c.id === targetChannelId);
  const pollChannelId = targetChannelId ?? (mode !== "sample" ? linkedChannels[0]?.id : undefined);
  const needsPolling = connectOpen && !!pollChannelId && (mode !== "sample" || targetChannel?.healthStatus !== "connected");
  const qrPoll = useBridgeQr(pollChannelId, needsPolling);

  useEffect(() => {
    if (pollChannelId && qrPoll.data?.healthStatus === "connected" && targetChannelId && targetChannel?.healthStatus !== "connected" && connectedNotifiedRef.current !== targetChannelId) {
      connectedNotifiedRef.current = targetChannelId;
      success();
      setManualPairingCode(null);
      setManualQr(null);
      setConnectOpen(false);
      void qc.invalidateQueries({ queryKey: ["channels"] });
      void listQ.refetch();
      void statusQ.refetch();
    } else if (pollChannelId && !targetChannelId && qrPoll.data && qrPoll.data.healthStatus !== "connected" && qrPoll.data.healthStatus !== "ok") {
      connectedNotifiedRef.current = null;
      void qc.invalidateQueries({ queryKey: ["channels"] });
    }
  }, [pollChannelId, targetChannelId, targetChannel?.healthStatus, qrPoll.data, qc, listQ, statusQ]);

  const pairedChannels = activeChannels.filter((c) => c.bridgeMode !== "linked_device" || c.healthStatus === "connected" || c.healthStatus === "ok");
  const pairedCount = pairedChannels.length;
  const activeCount = activeChannels.length;
  const canManage = statusQ.data?.canManage ?? true;
  const isManaged = statusQ.data?.bridgeManaged ?? mode === "sample";
  const isMockBridge = !!statusQ.data?.bridgeMock || mode === "sample";
  const needsCustomUrl = !isManaged && !isMockBridge;
  const pairingCode = manualPairingCode || qrPoll.data?.pairingCode || null;
  const rawQr = qrPoll.data?.qrData || manualQr || (isMockBridge ? qrPoll.data?.qrToken : null) || null;
  const liveQr = rawQr && !rawQr.startsWith("multies-bridge://") ? rawQr : null;

  const openConnect = () => {
    tick();
    setSheetError(null);
    setConnectOpen(true);
  };

  const handleRequestCode = async () => {
    setSheetError(null);
    const phone = phoneInput.trim();
    if (!phone) {
      setSheetError("Enter your WhatsApp phone number with country code (e.g. +61 412 345 678).");
      return;
    }
    try {
      if (targetChannelId) {
        const res = await reqCode.mutateAsync({ channelId: targetChannelId, phoneNumber: phone });
        setManualPairingCode(res.pairingCode);
      } else {
        const res = await connectBridge.mutateAsync({
          phoneNumber: phone,
          ...(bridgeUrlInput.trim() ? { bridgeUrl: bridgeUrlInput.trim() } : {}),
          ...(isMockBridge && !bridgeUrlInput.trim() && mode !== "sample" ? { mock: true } : {}),
        });
        setActiveBridgeId(res.channel.id);
        setManualPairingCode(res.pairingCode ?? null);
        setManualQr(res.qrData ?? res.qrToken ?? null);
      }
      success();
    } catch (e) {
      setSheetError((e as Error).message || "Could not generate pairing code.");
    }
  };

  const handleGenerateQr = async () => {
    setSheetError(null);
    try {
      if (!targetChannelId) {
        const res = await connectBridge.mutateAsync({
          ...(bridgeUrlInput.trim() ? { bridgeUrl: bridgeUrlInput.trim() } : {}),
          ...(isMockBridge && !bridgeUrlInput.trim() && mode !== "sample" ? { mock: true } : {}),
        });
        setActiveBridgeId(res.channel.id);
        setManualQr(res.qrData ?? res.qrToken ?? null);
        setManualPairingCode(res.pairingCode ?? null);
      } else {
        await qrPoll.refetch();
      }
      success();
    } catch (e) {
      setSheetError((e as Error).message || "Could not start QR pairing.");
    }
  };

  const handleCopyCode = async () => {
    if (!pairingCode) return;
    await Clipboard.setStringAsync(pairingCode);
    success();
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleSimulatePair = async () => {
    if (!targetChannelId) return;
    setSheetError(null);
    try {
      await mockPair.mutateAsync({ channelId: targetChannelId, handle: phoneInput.trim() || undefined });
      success();
      setManualPairingCode(null);
      setManualQr(null);
    } catch (e) {
      setSheetError((e as Error).message || "Could not complete simulated link.");
    }
  };

  const connectBusy = connectBridge.isPending || reqCode.isPending || mockPair.isPending;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="channels-screen">
      <ScreenHeader
        title="WhatsApp & Channels"
        right={
          canManage ? (
            <SpringPressable
              testID="channels-connect-btn"
              scaleTo={0.94}
              accessibilityRole="button"
              accessibilityLabel="Connect WhatsApp"
              onPress={openConnect}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 12,
                height: 32,
                borderRadius: radius.pill,
                backgroundColor: colors.brandSoft,
                borderWidth: StyleSheet.hairlineWidth,
                borderColor: colors.brandLine,
              }}
            >
              <Icon name="plus" size={14} color={colors.brand} />
              <Text style={{ color: colors.brand, fontSize: 13, fontWeight: "700" }}>Connect</Text>
            </SpringPressable>
          ) : null
        }
      />

      <View style={st.subRow}>
        <View style={[st.statusDot, { backgroundColor: pairedCount ? colors.ok : activeCount ? colors.warn : colors.subtle }]} />
        <Text style={st.subtitle}>
          {pairedCount
            ? `${pairedCount} paired WhatsApp line${pairedCount === 1 ? "" : "s"}${pairedChannels[0]?.handle ? ` · ${pairedChannels[0].handle}` : ""}`
            : activeCount
              ? "Waiting for QR scan or 8-digit pairing code"
              : "Link personal or Business WhatsApp"}
        </Text>
      </View>

      <View style={st.searchWrap}>
        <Icon name="search" size={16} color={colors.subtle} />
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Search WhatsApp threads or groups"
          placeholderTextColor={colors.subtle}
          testID="channels-search-input"
          style={st.searchInput}
        />
      </View>

      {listQ.isPending && !convs.length ? (
        <Loading label="Loading channel inbox" rows={5} />
      ) : listQ.isError && !convs.length ? (
        <View style={{ paddingHorizontal: space.lg, paddingTop: space.sm }}>
          <EmptyState
            icon="message-circle"
            title="Connect WhatsApp in 10 seconds"
            body="Pair personal or Business WhatsApp right here with an 8-digit phone code or QR scan."
            action={canManage ? <Button label="Connect WhatsApp" icon="message-circle" onPress={openConnect} testID="channels-empty-connect-btn" /> : undefined}
          />
        </View>
      ) : !convs.length ? (
        <View style={{ paddingHorizontal: space.lg, paddingTop: space.sm }}>
          <EmptyState
            icon="message-circle"
            title={pairedCount ? "WhatsApp is paired" : "No conversations yet"}
            body={pairedCount ? "Your recent chats and incoming WhatsApp messages sync here automatically. Pull down to refresh." : "Link your WhatsApp number right here, and incoming 1:1 and group chats will stream into this inbox."}
            action={canManage ? <Button label={pairedCount ? "Manage WhatsApp" : "Connect WhatsApp"} icon="message-circle" onPress={openConnect} testID="channels-empty-connect-btn" /> : undefined}
          />
        </View>
      ) : (
        <Animated.ScrollView
          {...(collapse.scrollProps as Record<string, unknown>)}
          contentContainerStyle={{ paddingHorizontal: space.lg, paddingTop: space.xs, paddingBottom: Math.max(insets.bottom, 16) + space.xxl }}
          refreshControl={<RefreshControl refreshing={listQ.isRefetching} onRefresh={() => { void listQ.refetch(); void statusQ.refetch(); }} tintColor={colors.muted} />}
        >
          <MotionEntrance index={0} style={m4s.card}>
            {convs.map((c, idx) => (
              <SpringPressable
                key={c.id}
                testID={`channel-conv-${c.id}`}
                scaleTo={0.985}
                accessibilityRole="button"
                onPress={() => { tick(); router.push(`/channel-chat/${c.id}` as never); }}
                style={({ pressed }) => [st.row, idx < convs.length - 1 && st.sep, pressed && { backgroundColor: colors.hover }]}
              >
                {c.isGroup ? (
                  <View style={{ position: "relative" }}>
                    <IconFrame icon="users" tone="ok" size={40} />
                    <BrandTile brand={c.provider} size={16} rounded="full" style={{ position: "absolute", right: -2, bottom: -2, borderWidth: 1.5, borderColor: colors.surface }} />
                  </View>
                ) : (
                  <View style={{ position: "relative" }}>
                    <Avatar name={c.contactName} size={40} />
                    <BrandTile brand={c.provider} size={16} rounded="full" style={{ position: "absolute", right: -2, bottom: -2, borderWidth: 1.5, borderColor: colors.surface }} />
                  </View>
                )}
                <View style={{ flex: 1, gap: 2 }}>
                  <View style={st.titleRow}>
                    <Text numberOfLines={1} style={[font.body, { fontWeight: c.unreadCount > 0 ? "700" : "600", flex: 1 }]}>
                      {c.contactName}
                    </Text>
                    {c.unreadCount > 0 ? (
                      <View style={st.unreadDot}>
                        <Text style={st.unreadText}>{c.unreadCount}</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text numberOfLines={1} style={[font.small, { color: colors.muted }]}>
                    {c.snippet || c.contactHandle}
                  </Text>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    {c.isGroup ? (
                      <Text style={[font.tiny, { color: colors.brand, fontWeight: "600" }]}>{`${c.participantCount ?? 2} members`}</Text>
                    ) : null}
                    <Text style={[font.tiny, { color: colors.subtle }]}>
                      {c.isGroup ? "· " : ""}{c.provider.toUpperCase()} · {c.status}
                    </Text>
                  </View>
                </View>
                <Icon name="chevron-right" size={16} color={colors.subtle} />
              </SpringPressable>
            ))}
          </MotionEntrance>
        </Animated.ScrollView>
      )}

      <MotionSheet
        visible={connectOpen}
        onClose={() => setConnectOpen(false)}
        title="Connect WhatsApp"
        subtitle="Link personal or Business WhatsApp in seconds"
        testID="wa-connect-sheet"
      >
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: space.lg, gap: space.md, paddingBottom: space.md }}>
          <AnimatedSegmented
            label="Pairing method"
            options={[
              { id: "phone", label: "Phone Code" },
              { id: "qr", label: "QR Code" },
            ]}
            value={pairMode}
            onChange={(id) => { setPairMode(id); setSheetError(null); }}
          />

          {(needsCustomUrl || showCustomUrl) && (
            <Field
              label="WhatsApp bridge server URL"
              value={bridgeUrlInput}
              onChangeText={setBridgeUrlInput}
              placeholder="https://your-bridge.onrender.com"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              testID="wa-bridge-url-input"
              hint="Paste your deployed multies-whatsapp-bridge HTTPS URL."
            />
          )}

          {!needsCustomUrl && !showCustomUrl && (
            <SpringPressable onPress={() => setShowCustomUrl(true)} scaleTo={0.98}>
              <Text style={[font.tiny, { color: colors.brand }]}>Use a custom self-hosted bridge URL instead</Text>
            </SpringPressable>
          )}

          {pairMode === "phone" ? (
            <View style={{ gap: space.sm }} testID="wa-tab-phone">
              <Text style={[font.small, { color: colors.muted }]}>
                Best when WhatsApp is on this same phone. Pair with a 1-tap 8-digit code.
              </Text>
              <Field
                label="WhatsApp phone number"
                value={phoneInput}
                onChangeText={setPhoneInput}
                placeholder="+61 412 345 678"
                keyboardType="phone-pad"
                testID="wa-phone-input"
              />
              <Button
                label="Get 8-digit pairing code"
                icon="smartphone"
                loading={connectBusy}
                onPress={() => void handleRequestCode()}
                testID="wa-get-code-btn"
              />

              {pairingCode ? (
                <GlassSurface tone="emerald" style={{ padding: space.md, gap: space.sm }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                    <Text style={[font.tiny, { color: colors.ok, fontWeight: "700" }]}>YOUR 8-DIGIT WHATSAPP CODE</Text>
                    <LuminousBadge label="Waiting" tone="emerald" />
                  </View>
                  <Text
                    testID="wa-pairing-code"
                    selectable
                    style={{ fontSize: 28, fontWeight: "800", letterSpacing: 4, color: colors.fg, fontVariant: ["tabular-nums"] }}
                  >
                    {pairingCode}
                  </Text>
                  <Button
                    label={copied ? "Copied to clipboard" : "Copy code"}
                    icon={copied ? "check" : "copy"}
                    variant="secondary"
                    onPress={() => void handleCopyCode()}
                    testID="wa-copy-code-btn"
                  />
                  <Text style={[font.small, { color: colors.muted }]}>
                    {`1. Open WhatsApp > Settings > Linked Devices > Link a Device\n2. Tap "Link with phone number instead"\n3. Paste ${pairingCode}. Status updates here automatically.`}
                  </Text>
                </GlassSurface>
              ) : null}
            </View>
          ) : (
            <View style={{ gap: space.sm, alignItems: "center" }} testID="wa-tab-qr">
              <Text style={[font.small, { color: colors.muted, textAlign: "center" }]}>
                Best when WhatsApp is on another phone. Scan with its camera.
              </Text>
              {liveQr ? (
                <>
                  <MobileQrCode value={liveQr} size={196} label="WhatsApp linked-device QR code" testID="wa-qr-svg" />
                  <Text style={[font.small, { color: colors.muted, textAlign: "center" }]}>
                    Open WhatsApp on your phone &gt; Linked Devices &gt; Link a Device &gt; Scan this QR code.
                  </Text>
                  <Button
                    label="Refresh QR"
                    icon="refresh-cw"
                    variant="secondary"
                    loading={qrPoll.isFetching}
                    onPress={() => void qrPoll.refetch()}
                  />
                </>
              ) : (
                <Button
                  label={targetChannelId ? "Load QR code" : "Generate QR code"}
                  icon="zap"
                  loading={connectBusy || qrPoll.isFetching}
                  onPress={() => void handleGenerateQr()}
                  testID="wa-generate-qr-btn"
                />
              )}
            </View>
          )}

          {isMockBridge && targetChannelId && targetChannel?.healthStatus !== "connected" ? (
            <Button
              label="Simulate phone linked"
              icon="check-circle"
              variant="secondary"
              loading={mockPair.isPending}
              onPress={() => void handleSimulatePair()}
              testID="wa-simulate-pair-btn"
            />
          ) : null}

          {sheetError ? (
            <Text testID="wa-sheet-error" style={[font.small, { color: colors.bad }]}>{sheetError}</Text>
          ) : null}

          {activeChannels.length > 0 ? (
            <View style={{ gap: space.xs, paddingTop: space.xs }}>
              <Text style={[font.tiny, { fontWeight: "700", color: colors.muted, letterSpacing: 0.6 }]}>CONNECTED NUMBERS</Text>
              {activeChannels.map((ch) => (
                <View key={ch.id} style={st.connRow} testID={`wa-connected-${ch.id}`}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={[font.body, { fontWeight: "600" }]} numberOfLines={1}>{ch.handle || ch.name}</Text>
                    <Badge
                      label={ch.healthStatus === "connected" || ch.healthStatus === "ok" ? "Paired" : ch.healthStatus ?? "Pending"}
                      tone={ch.healthStatus === "connected" || ch.healthStatus === "ok" ? "ok" : "warn"}
                    />
                  </View>
                  <Button
                    label="Disconnect"
                    variant="danger"
                    loading={disconnectCh.isPending && disconnectCh.variables === ch.id}
                    onPress={() => disconnectCh.mutate(ch.id)}
                    testID={`wa-disconnect-${ch.id}`}
                  />
                </View>
              ))}
            </View>
          ) : null}
        </ScrollView>
      </MotionSheet>
    </View>
  );
}

const st = StyleSheet.create({
  subRow: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: space.lg, paddingTop: space.xs },
  statusDot: { width: 7, height: 7, borderRadius: 3.5 },
  subtitle: { ...font.small, color: colors.muted },
  searchWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    marginHorizontal: space.lg,
    marginVertical: space.sm,
    paddingHorizontal: space.md,
    minHeight: 42,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
  },
  searchInput: { flex: 1, color: colors.fg, fontSize: 14, paddingVertical: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.md, minHeight: TOUCH + 20 },
  sep: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  unreadDot: {
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 6,
    backgroundColor: colors.brandFill,
    alignItems: "center",
    justifyContent: "center",
  },
  unreadText: { color: colors.brandFg, fontSize: 11, fontWeight: "700", fontVariant: ["tabular-nums"] },
  connRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    padding: space.sm,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
});
