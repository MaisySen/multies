/**
 * MPAR5: Connections Hub. Manage connected IMAP/mail accounts and connected social/app accounts.
 */
import { Alert, RefreshControl, ScrollView, Text, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Button, Card, EmptyState, Loading } from "@/components/ui";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { connectionStatusLabel, connectionTone, isFullConnection, lastSyncLabel } from "@/lib/mail-connect";
import { useConnectionsHub } from "@/lib/mpar5-queries";
import { success, tick, warning } from "@/lib/haptics";
import { colors, font, space } from "@/theme";

export default function ConnectionsScreen() {
  const insets = useSafeAreaInsets();
  const { mailConns, appStatus, appAccounts, reconnectApp, disconnectApp } = useConnectionsHub();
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

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="connections-screen">
      {header}
      <ScrollView
        contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: insets.bottom + space.xxl }}
        refreshControl={
          <RefreshControl
            refreshing={mailConns.isRefetching || appAccounts.isRefetching}
            onRefresh={() => { tick(); void mailConns.refetch(); void appAccounts.refetch(); void appStatus.refetch(); }}
            tintColor={colors.brand}
          />
        }
      >
        <Button label="Connect a mailbox" icon="mail" onPress={() => router.push("/connect-mailbox" as never)} testID="conn-add-mail" />

        {mailConns.isPending ? (
          <Loading label="Loading connections" rows={4} variant="task" />
        ) : (
          <>
            <Text style={[font.tiny, { fontWeight: "700", color: colors.muted, letterSpacing: 0.6 }]}>CONNECTED MAILBOXES</Text>
            {mailboxes.length ? (
              mailboxes.map((c) => (
                <View key={c.id} testID={`conn-mail-${c.id}`}>
                <Card style={{ gap: 6 }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <Text style={[font.headline, { flex: 1 }]} numberOfLines={1}>{c.email}</Text>
                    <Badge label={connectionStatusLabel(c.status)} tone={connectionTone(c.status)} />
                  </View>
                  {isFullConnection(c) ? (
                    <Text style={font.small}>{lastSyncLabel(c.lastSyncAt)}</Text>
                  ) : (
                    <Text style={font.small}>Personal mailbox, owner only.</Text>
                  )}
                </Card>
                </View>
              ))
            ) : (
              <EmptyState icon="mail" title="No external mailboxes" body="Connect Gmail, Outlook, iCloud, or IMAP anytime." />
            )}

            <Text style={[font.tiny, { fontWeight: "700", color: colors.muted, letterSpacing: 0.6, marginTop: space.sm }]}>APP INTEGRATIONS</Text>
            {apps.length ? (
              apps.map((a) => (
                <View key={a.id} testID={`conn-app-${a.id}`}>
                <Card style={{ gap: space.sm }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <Text style={[font.headline, { flex: 1 }]}>{a.label || a.app}</Text>
                    <Badge label={a.status} tone={a.status === "active" ? "ok" : "warn"} />
                  </View>
                  <Text style={font.small}>{a.app}</Text>
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    <Button
                      label="Reconnect"
                      variant="secondary"
                      onPress={() => reconnectApp.mutate(a.id, { onSuccess: () => success(), onError: (e) => Alert.alert("Error", e.message) })}
                    />
                    <Button
                      label="Disconnect"
                      variant="danger"
                      onPress={() => {
                        warning();
                        disconnectApp.mutate(a.id, { onError: (e) => Alert.alert("Error", e.message) });
                      }}
                    />
                  </View>
                </Card>
                </View>
              ))
            ) : (
              <EmptyState icon="link" title="No connected apps" body="Social and channel integrations appear here once linked." />
            )}

            <Card style={{ gap: 6 }}>
              <Text style={font.headline}>Social Integrations</Text>
              <Badge label={socialAvailable ? "Social Hub Enabled" : "Social Hub Off"} tone={socialAvailable ? "ok" : "neutral"} />
            </Card>
          </>
        )}
      </ScrollView>
    </View>
  );
}
