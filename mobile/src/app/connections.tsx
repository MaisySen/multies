/**
 * MPAR5: Connections Hub. Manage connected IMAP/mail accounts and connected social/app accounts.
 */
import { Alert, Platform, RefreshControl, ScrollView, Text, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Banner, Button, Card, EmptyState, Loading } from "@/components/ui";
import { GroupRow, InsetGroup } from "@/components/grouped";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { connectionStatusLabel, connectionTone, isFullConnection, lastSyncLabel } from "@/lib/mail-connect";
import { appName } from "@/lib/social";
import { useConnectionActions } from "@/lib/queries";
import { useConnectionsHub } from "@/lib/mpar5-queries";
import { success, tick, warning } from "@/lib/haptics";
import { colors, font, space } from "@/theme";

const APP_STATUS: Record<string, { label: string; tone: "ok" | "warn" | "neutral" }> = {
  active: { label: "Connected", tone: "ok" },
  expired: { label: "Sign in expired", tone: "warn" },
  error: { label: "Needs attention", tone: "warn" },
  disabled: { label: "Off", tone: "neutral" },
};

export default function ConnectionsScreen() {
  const insets = useSafeAreaInsets();
  const { mailConns, appStatus, appAccounts, reconnectApp, disconnectApp } = useConnectionsHub();
  const mailActions = useConnectionActions();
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
  const socialAvailable = appStatus.data?.available ?? false;

  const confirmDisconnect = (id: string, title: string) => {
    warning();
    const go = () =>
      disconnectApp.mutate(id, {
        onSuccess: () => success(),
        onError: (e) => Alert.alert("Couldn't disconnect", e.message),
      });
    if (Platform.OS === "web") {
      go();
      return;
    }
    Alert.alert(`Disconnect ${title}?`, "You can reconnect this account again later.", [
      { text: "Cancel", style: "cancel" },
      { text: "Disconnect", style: "destructive", onPress: go },
    ]);
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="connections-screen">
      {header}
      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl, gap: space.md }}
        refreshControl={
          <RefreshControl
            refreshing={mailConns.isRefetching || appAccounts.isRefetching}
            onRefresh={() => { tick(); void mailConns.refetch(); void appAccounts.refetch(); void appStatus.refetch(); }}
            tintColor={colors.brand}
          />
        }
      >
        <View style={{ paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.sm }}>
          <Button label="Connect a mailbox" icon="mail" onPress={() => router.push("/connect-mailbox" as never)} testID="conn-add-mail" />
          {mailConns.isError ? <Banner tone="warn" icon="alert-circle" text="Couldn't load connected mailboxes." /> : null}
          {appAccounts.isError ? <Banner tone="warn" icon="alert-circle" text="Couldn't load connected apps." /> : null}
        </View>

        {mailConns.isPending && appAccounts.isPending ? (
          <Loading label="Loading connections" rows={4} variant="task" />
        ) : (
          <>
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
                        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                          <Text style={[font.headline, { flex: 1 }]} numberOfLines={1}>{c.email}</Text>
                          <Badge label={connectionStatusLabel(c.status)} tone={connectionTone(c.status)} />
                        </View>
                        {full ? (
                          <>
                            <Text style={font.small}>{c.providerLabel} · {lastSyncLabel(c.lastSyncAt)}</Text>
                            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm, marginTop: 2 }}>
                              {c.status === "auth_failed" ? (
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
                            </View>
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
              {apps.length ? (
                apps.map((a) => {
                  const st = APP_STATUS[a.status] ?? { label: a.status, tone: "neutral" as const };
                  const reconnecting = reconnectApp.isPending && reconnectApp.variables === a.id;
                  const disconnecting = disconnectApp.isPending && disconnectApp.variables === a.id;
                  const busy = reconnecting || disconnecting;
                  const title = a.label || appName(a.app, a.appName);
                  return (
                    <View key={a.id} testID={`conn-app-${a.id}`}>
                      <Card style={{ gap: space.sm }}>
                        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                          <Text style={[font.headline, { flex: 1 }]}>{title}</Text>
                          <Badge label={st.label} tone={st.tone} />
                        </View>
                        <Text style={font.small}>{appName(a.app, a.appName)}</Text>
                        <View style={{ flexDirection: "row", gap: 8 }}>
                          <Button
                            label="Reconnect"
                            variant="secondary"
                            loading={reconnecting}
                            disabled={busy}
                            onPress={() =>
                              reconnectApp.mutate(a.id, {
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
                            onPress={() => confirmDisconnect(a.id, title)}
                            testID={`conn-disconnect-${a.id}`}
                          />
                        </View>
                      </Card>
                    </View>
                  );
                })
              ) : (
                <EmptyState icon="link" title="No connected apps" body="Social and channel integrations appear here once linked." />
              )}
            </View>

            <InsetGroup header="More Setup">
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
