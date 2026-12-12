/**
 * MPAR5: Connections Hub. Manage connected IMAP/mail accounts and connected social/app accounts.
 */
import { useState } from "react";
import { Alert, Platform, RefreshControl, ScrollView, Text, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Banner, Button, Card, EmptyState, Loading } from "@/components/ui";
import { GroupRow, InsetGroup } from "@/components/grouped";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { BrandTile } from "@/components/brand-icons";
import { connectionStatusLabel, connectionTone, isFullConnection, lastSyncLabel } from "@/lib/mail-connect";
import { DIRECT_NAMES, appName } from "@/lib/social";
import { useConnectionActions } from "@/lib/queries";
import { useConnectionsHub } from "@/lib/mpar5-queries";
import { useChannelsStatus } from "@/lib/channels-queries";
import { success, tick, warning } from "@/lib/haptics";
import { colors, font, space } from "@/theme";

const APP_STATUS: Record<string, { label: string; tone: "ok" | "warn" | "neutral" }> = {
  active: { label: "Connected", tone: "ok" },
  pending: { label: "Sign in not finished", tone: "warn" },
  expired: { label: "Sign in expired", tone: "warn" },
  failed: { label: "Needs attention", tone: "warn" },
  error: { label: "Needs attention", tone: "warn" },
  disabled: { label: "Off", tone: "neutral" },
};

export default function ConnectionsScreen() {
  const insets = useSafeAreaInsets();
  const { mailConns, appStatus, appAccounts, directStatus, testApp, reconnectApp, disconnectApp } = useConnectionsHub();
  const channelsStatus = useChannelsStatus();
  const mailActions = useConnectionActions();
  const [confirmRemove, setConfirmRemove] = useState<{ kind: "app" | "mail"; id: string; title: string } | null>(null);
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; message: string }>>({});
  const header = <ScreenHeader title="Connections" />;

  if (mailConns.isError && appAccounts.isError) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }} testID="connections-error">
        {header}
        <Problem q={mailConns} what="Connections" testID="connections" />
      </View>
    );
  }

  const mailboxes = mailConns.data?.connections ?? [];
  const apps = appAccounts.data ?? [];
  const directConnected = (directStatus.data?.accounts ?? []).filter((d) => d.connected);
  const socialAvailable = appStatus.data?.available ?? false;
  const canManage = appStatus.data?.canManage ?? true;
  const canManageDirect = directStatus.data?.canManage ?? canManage;
  const activeWa = (channelsStatus.data?.channels ?? []).filter((c) => c.status === "active");
  const pairedWa = activeWa.filter((c) => c.bridgeMode !== "linked_device" || c.healthStatus === "connected" || c.healthStatus === "ok");

  const requestRemove = (kind: "app" | "mail", id: string, title: string) => {
    warning();
    const go = () => {
      if (kind === "app") {
        disconnectApp.mutate(id, {
          onSuccess: () => { setConfirmRemove(null); success(); },
          onError: (e) => Alert.alert("Couldn't disconnect", e.message),
        });
      } else {
        mailActions.remove.mutate(id, {
          onSuccess: () => { setConfirmRemove(null); success(); },
          onError: (e) => Alert.alert("Couldn't remove", (e as Error).message),
        });
      }
    };
    if (Platform.OS === "web") {
      setConfirmRemove({ kind, id, title });
      return;
    }
    Alert.alert(
      kind === "app" ? `Disconnect ${title}?` : `Remove ${title}?`,
      kind === "app" ? "You can reconnect this account again later." : "Syncing stops and the saved password is deleted.",
      [
        { text: "Cancel", style: "cancel" },
        { text: kind === "app" ? "Disconnect" : "Remove", style: "destructive", onPress: go },
      ],
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="connections-screen">
      {header}
      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl, gap: space.md }}
        refreshControl={
          <RefreshControl
            refreshing={mailConns.isRefetching || appAccounts.isRefetching || directStatus.isRefetching || channelsStatus.isRefetching}
            onRefresh={() => { tick(); void mailConns.refetch(); void appAccounts.refetch(); void directStatus.refetch(); void appStatus.refetch(); void channelsStatus.refetch(); }}
            tintColor={colors.brand}
          />
        }
      >
        <View style={{ paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.sm }}>
          {canManage ? (
            <Button label="Connect a mailbox" icon="mail" onPress={() => router.push("/connect-mailbox" as never)} testID="conn-add-mail" />
          ) : (
            <Banner tone="warn" icon="lock" text="Only workspace admins and owners can connect or remove apps." />
          )}
          {mailConns.isError ? <Banner tone="warn" icon="alert-circle" text="Couldn't load connected mailboxes." /> : null}
          {appAccounts.isError ? <Banner tone="warn" icon="alert-circle" text="Couldn't load connected apps." /> : null}
          {confirmRemove ? (
            <View testID="conn-confirm-remove">
              <Card style={{ gap: space.sm }}>
              <Text style={font.headline}>{confirmRemove.kind === "app" ? `Disconnect ${confirmRemove.title}?` : `Remove ${confirmRemove.title}?`}</Text>
              <Text style={font.small}>{confirmRemove.kind === "app" ? "You can reconnect this account later." : "Syncing stops and the stored password is deleted."}</Text>
              <View style={{ flexDirection: "row", gap: space.sm }}>
                <Button label="Cancel" variant="secondary" onPress={() => setConfirmRemove(null)} />
                <Button
                  label={confirmRemove.kind === "app" ? "Disconnect" : "Remove"}
                  variant="danger"
                  loading={disconnectApp.isPending || mailActions.remove.isPending}
                  onPress={() => {
                    if (confirmRemove.kind === "app") {
                      disconnectApp.mutate(confirmRemove.id, {
                        onSuccess: () => { setConfirmRemove(null); success(); },
                        onError: (e) => Alert.alert("Couldn't disconnect", e.message),
                      });
                    } else {
                      mailActions.remove.mutate(confirmRemove.id, {
                        onSuccess: () => { setConfirmRemove(null); success(); },
                        onError: (e) => Alert.alert("Couldn't remove", (e as Error).message),
                      });
                    }
                  }}
                  testID="conn-confirm-remove-go"
                />
              </View>
              </Card>
            </View>
          ) : null}
        </View>

        {mailConns.isPending && appAccounts.isPending ? (
          <Loading label="Loading connections" rows={4} variant="task" />
        ) : (
          <>
            <View style={{ paddingHorizontal: space.lg, gap: space.sm }} testID="conn-whatsapp-section">
              <Text style={[font.tiny, { fontWeight: "700", color: colors.muted, letterSpacing: 0.6 }]}>WHATSAPP & MESSAGING</Text>
              <Card style={{ gap: space.sm }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                  <BrandTile brand="whatsapp" size={32} />
                  <Text style={[font.headline, { flex: 1 }]}>WhatsApp & Channels</Text>
                  <Badge
                    label={pairedWa.length ? `${pairedWa.length} Connected` : activeWa.length ? "Finish setup" : "10-sec setup"}
                    tone={pairedWa.length ? "ok" : activeWa.length ? "warn" : "brand"}
                  />
                </View>
                <Text style={font.small}>
                  {pairedWa.length
                    ? pairedWa.map((c) => c.handle || c.name).join(" · ")
                    : activeWa.length
                      ? "Enter pairing code or scan QR to start syncing."
                      : "8-digit code or QR pairing."}
                </Text>
                <Button
                  label={pairedWa.length ? "Manage WhatsApp" : activeWa.length ? "Finish pairing" : "Connect WhatsApp"}
                  icon="message-circle"
                  variant={pairedWa.length ? "secondary" : "primary"}
                  onPress={() => { tick(); router.push((pairedWa.length ? "/channels" : "/channels?connect=1") as never); }}
                  testID="conn-connect-whatsapp"
                />
              </Card>
            </View>

            <View style={{ paddingHorizontal: space.lg, gap: space.sm }}>
              <Text style={[font.tiny, { fontWeight: "700", color: colors.muted, letterSpacing: 0.6 }]}>CONNECTED MAILBOXES</Text>
              {mailboxes.length ? (
                mailboxes.map((c) => {
                  const full = isFullConnection(c);
                  const busy =
                    (mailActions.sync.isPending && mailActions.sync.variables === c.id) ||
                    (mailActions.remove.isPending && mailActions.remove.variables === c.id);
                  return (
                    <View key={c.id} testID={`conn-mail-${c.id}`}>
                      <Card style={{ gap: 6 }}>
                        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                          <BrandTile brand={c.provider || c.providerLabel || "mail"} size={28} />
                          <Text style={[font.headline, { flex: 1 }]} numberOfLines={1}>{c.email}</Text>
                          <Badge label={connectionStatusLabel(c.status)} tone={connectionTone(c.status)} />
                        </View>
                        {full ? (
                          <>
                            <Text style={font.small}>{c.providerLabel} · {lastSyncLabel(c.lastSyncAt)}</Text>
                            {canManage ? (
                              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm, marginTop: 2 }}>
                                {c.status === "verifying" ? (
                                  <Button
                                    label="Verify code"
                                    variant="secondary"
                                    disabled={busy}
                                    onPress={() => router.push({ pathname: "/connect-mailbox", params: { verify: c.id, email: c.email } })}
                                    testID={`conn-mail-verify-${c.id}`}
                                  />
                                ) : c.status === "auth_failed" || c.status === "error" ? (
                                  <Button
                                    label="Reconnect"
                                    variant="secondary"
                                    disabled={busy}
                                    onPress={() => router.push({ pathname: "/connect-mailbox", params: { reconnect: c.id, email: c.email, preset: c.provider } })}
                                    testID={`conn-mail-reconnect-${c.id}`}
                                  />
                                ) : (
                                  <Button
                                    label="Sync now"
                                    variant="secondary"
                                    disabled={busy}
                                    loading={mailActions.sync.isPending && mailActions.sync.variables === c.id}
                                    onPress={() =>
                                      mailActions.sync.mutate(c.id, {
                                        onSuccess: (r) => {
                                          if (r.result.error) Alert.alert("Sync stopped", r.result.error);
                                          else success();
                                        },
                                        onError: (e) => Alert.alert("Couldn't sync", (e as Error).message),
                                      })
                                    }
                                    testID={`conn-mail-sync-${c.id}`}
                                  />
                                )}
                                <Button
                                  label="Remove"
                                  variant="danger"
                                  disabled={busy}
                                  loading={mailActions.remove.isPending && mailActions.remove.variables === c.id}
                                  onPress={() => requestRemove("mail", c.id, c.email)}
                                  testID={`conn-mail-remove-${c.id}`}
                                />
                              </View>
                            ) : null}
                          </>
                        ) : (
                          <Text style={font.small}>Personal mailbox, owner only.</Text>
                        )}
                      </Card>
                    </View>
                  );
                })
              ) : (
                <EmptyState icon="mail" title="No external mailboxes" body="Connect Gmail, Outlook, iCloud, or IMAP anytime." />
              )}
            </View>

            <View style={{ paddingHorizontal: space.lg, gap: space.sm, marginTop: space.xs }}>
              <Text style={[font.tiny, { fontWeight: "700", color: colors.muted, letterSpacing: 0.6 }]}>APP INTEGRATIONS</Text>
              {apps.length > 0 || directConnected.length > 0 ? (
                <>
                  {apps.map((a) => {
                    const st = APP_STATUS[a.status] ?? { label: a.status, tone: "neutral" as const };
                    const testing = testApp.isPending && testApp.variables === a.id;
                    const reconnecting = reconnectApp.isPending && (reconnectApp.variables === a.id || (typeof reconnectApp.variables === "object" && reconnectApp.variables?.id === a.id));
                    const disconnecting = disconnectApp.isPending && disconnectApp.variables === a.id;
                    const busy = testing || reconnecting || disconnecting;
                    const title = a.name || a.label || appName(a.app, a.appName);
                    const probe = testResults[a.id];
                    return (
                      <View key={a.id} testID={`conn-app-${a.id}`}>
                        <Card style={{ gap: space.sm }}>
                          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                            <BrandTile brand={a.app} size={28} />
                            <Text style={[font.headline, { flex: 1 }]} numberOfLines={1}>{title}</Text>
                            <Badge label={st.label} tone={st.tone} />
                          </View>
                          <Text style={font.small}>{appName(a.app, a.appName)}</Text>
                          {probe ? <Badge label={probe.message} tone={probe.ok ? "ok" : "warn"} /> : null}
                          {canManage ? (
                            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                              <Button
                                label="Test"
                                variant="secondary"
                                loading={testing}
                                disabled={busy}
                                onPress={() =>
                                  testApp.mutate(a.id, {
                                    onSuccess: (res) => {
                                      setTestResults((prev) => ({ ...prev, [a.id]: { ok: res.ok, message: res.message } }));
                                      if (res.ok) success();
                                    },
                                    onError: (e) => Alert.alert("Connection check failed", (e as Error).message),
                                  })
                                }
                                testID={`conn-test-${a.id}`}
                              />
                              <Button
                                label={a.status === "pending" ? "Finish sign in" : "Reconnect"}
                                variant="secondary"
                                loading={reconnecting}
                                disabled={busy}
                                onPress={() =>
                                  reconnectApp.mutate({ id: a.id, app: a.app }, {
                                    onSuccess: () => success(),
                                    onError: (e) => Alert.alert("Couldn't reconnect", e.message),
                                  })
                                }
                                testID={`conn-reconnect-${a.id}`}
                              />
                              <Button
                                label="Disconnect"
                                variant="danger"
                                loading={disconnecting}
                                disabled={busy}
                                onPress={() => requestRemove("app", a.id, title)}
                                testID={`conn-disconnect-${a.id}`}
                              />
                            </View>
                          ) : null}
                        </Card>
                      </View>
                    );
                  })}
                  {directConnected.map((d) => (
                    <View key={d.provider} testID={`conn-direct-${d.provider}`}>
                      <Card style={{ gap: space.sm }}>
                        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                          <BrandTile brand={d.provider} size={28} />
                          <Text style={[font.headline, { flex: 1 }]} numberOfLines={1}>{d.username ? `@${d.username}` : DIRECT_NAMES[d.provider]}</Text>
                          <Badge label={d.status === "expired" ? "Sign in expired" : "Connected"} tone={d.status === "expired" ? "warn" : "ok"} />
                        </View>
                        <Text style={font.small}>{DIRECT_NAMES[d.provider]} · Direct social</Text>
                        {canManageDirect ? (
                          <View style={{ flexDirection: "row", gap: 8 }}>
                            <Button
                              label="Manage in Social"
                              variant="secondary"
                              onPress={() => router.push("/social?tab=accounts" as never)}
                              testID={`conn-direct-manage-${d.provider}`}
                            />
                          </View>
                        ) : null}
                      </Card>
                    </View>
                  ))}
                </>
              ) : (
                <EmptyState icon="link" title="No connected apps" body="Social and channel integrations appear here once linked." />
              )}
            </View>

            <InsetGroup header="More Setup">
              <GroupRow
                icon="message-circle"
                tile="green"
                label="WhatsApp & Channels"
                sub={activeWa.length ? `${activeWa.length} active channel${activeWa.length === 1 ? "" : "s"}` : "10-second phone code or QR link"}
                value={activeWa.length ? "Manage" : "Connect"}
                chevron
                onPress={() => router.push("/channels" as never)}
                testID="conn-whatsapp-row"
              />
              <GroupRow
                icon="send"
                tile="pink"
                label="Social accounts"
                sub={socialAvailable ? "Connect or manage Facebook, LinkedIn, Instagram and more" : "Social Hub is off for this workspace"}
                value={socialAvailable ? "Manage" : "Off"}
                chevron={socialAvailable}
                onPress={socialAvailable ? () => router.push("/social?tab=accounts" as never) : undefined}
                testID="conn-social-accounts"
              />
              <GroupRow
                icon="inbox"
                tile="blue"
                label="Email addresses & domains"
                sub="Free addresses, custom domains and calendar sync"
                chevron
                onPress={() => router.push("/email-setup" as never)}
                testID="conn-email-setup"
              />
            </InsetGroup>
          </>
        )}
      </ScrollView>
    </View>
  );
}
