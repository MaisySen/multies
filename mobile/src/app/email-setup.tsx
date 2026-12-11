import { useState, type ReactNode } from "react";
import { Alert, Platform, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ConfirmSheet } from "@/components/social";
import { Badge, Banner, Button, Icon, type IconName } from "@/components/ui";
import { useConnectionActions, useConnections, useFreeAddress, useOverview } from "@/lib/queries";
import { connectionStatusLabel, connectionTone, isFullConnection, lastSyncLabel, type ConnectionLimited, type ConnectionView } from "@/lib/mail-connect";
import { colors, font, radius, space, TOUCH } from "@/theme";

/**
 * Email addresses: the three ways to get one (connect an existing mailbox, a free address on the
 * Multies shared domain, or your own domain on the web), and the mailboxes already connected.
 */
export default function EmailSetup() {
  const insets = useSafeAreaInsets();
  const overview = useOverview();
  const conns = useConnections();
  const free = useFreeAddress();
  const mailboxes = overview.data?.filter((m) => m.kind !== "agent") ?? [];
  const connections = conns.data?.connections ?? [];
  const f = free.data;
  const mine = f && f.enabled ? f.addresses[0] : undefined;
  const refreshing = conns.isRefetching || free.isRefetching || overview.isRefetching;
  const refresh = () => { void conns.refetch(); void free.refetch(); void overview.refetch(); };
  const connectOff = conns.data ? !conns.data.enabled : false;

  return (
    <ScrollView style={{ backgroundColor: colors.bg }} contentInsetAdjustmentBehavior="automatic" testID="email-setup"
      contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: insets.bottom + space.xxl * 2 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}>
      <Text style={font.small}>
        {mailboxes.length
          ? `You can send from ${mailboxes.length === 1 ? mailboxes[0].address : `${mailboxes.length} addresses`}. Add another any time.`
          : "Add an email address to send and receive mail in Multies. Pick one way below."}
      </Text>

      <Option icon="link" title="Connect your email" testID="option-connect"
        body="Gmail, Outlook, iCloud, Yahoo, Zoho or any other mailbox. Your mail syncs here and you send as that address."
        onPress={() => (connectOff ? router.push("/connections" as never) : router.push("/connect-mailbox"))} />

      {f && f.enabled && (mine || f.available) ? (
        <Option icon="at-sign" testID="option-free"
          title={mine ? "Your free address" : `Get a free @${f.domain} address`}
          body={mine ? mine.address : "Your own personal address, free. Send and receive straight away. One per person."}
          done={!!mine}
          onPress={() => router.push("/free-address")} />
      ) : null}

      <Option icon="globe" title="Use your own domain" testID="option-domain"
        body="Mail on your business name, like you@yourcompany.com. Add domains and check DNS records here."
        onPress={() => router.push("/domains" as never)} />

      {connections.length ? (
        <View style={{ gap: space.sm, marginTop: space.md }}>
          <Text style={[font.tiny, { textTransform: "uppercase", letterSpacing: 0.6 }]} accessibilityRole="header">Connected accounts</Text>
          {connections.map((c) => (isFullConnection(c) ? <ConnectionCard key={c.id} c={c} /> : <LimitedConnectionCard key={c.id} c={c} />))}
        </View>
      ) : null}
      {conns.error ? <Banner tone="bad" icon="alert-circle" text={`Couldn't load connected accounts. ${conns.error.message}`} /> : null}
    </ScrollView>
  );
}

function Option({ icon, title, body, onPress, done, external, testID }: {
  icon: IconName; title: string; body: string; onPress: () => void; done?: boolean; external?: boolean; testID?: string;
}) {
  return (
    <View style={{ backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, overflow: "hidden" }}>
      <PressRow onPress={onPress} testID={testID} label={`${title}. ${body}`}>
        <View style={{ width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: done ? colors.okSoft : colors.brandSoft }}>
          <Icon name={done ? "check" : icon} size={18} color={done ? colors.ok : colors.brand} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={[font.heading, { fontSize: 16 }]}>{title}</Text>
          <Text style={font.small}>{body}</Text>
        </View>
        <Icon name={external ? "external-link" : "chevron-right"} size={18} color={colors.subtle} />
      </PressRow>
    </View>
  );
}

function PressRow({ children, onPress, testID, label }: { children: ReactNode; onPress: () => void; testID?: string; label: string }) {
  return (
    <Pressable onPress={onPress} testID={testID} accessibilityRole="button" accessibilityLabel={label}
      style={({ pressed }) => [{ flexDirection: "row", alignItems: "center", gap: space.md, padding: space.lg, minHeight: 64 }, pressed && { backgroundColor: colors.hover }]}>
      {children}
    </Pressable>
  );
}

/** MPLAT-110: a personal mailbox someone else connected, which this owner or admin can't open. Read only, no actions. */
function LimitedConnectionCard({ c }: { c: ConnectionLimited }) {
  return (
    <View testID={`connection-limited-${c.id}`} style={{ backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, padding: space.lg, gap: space.sm }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
        <Icon name="lock" size={18} color={colors.muted} />
        <Text style={[font.heading, { fontSize: 16, flex: 1 }]} numberOfLines={1}>{c.email}</Text>
        <Badge label={connectionStatusLabel(c.status)} tone={connectionTone(c.status)} />
      </View>
      <Text style={font.small}>Personal mailbox, owner only.</Text>
    </View>
  );
}

function ConnectionCard({ c }: { c: ConnectionView }) {
  const { sync, remove } = useConnectionActions();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const busy = (sync.isPending && sync.variables === c.id) || (remove.isPending && remove.variables === c.id);
  const go = () => {
    setErrMsg(null);
    remove.mutate(c.id, {
      onSuccess: () => setConfirmOpen(false),
      onError: (e) => {
        const msg = (e as Error).message;
        setConfirmOpen(false);
        setErrMsg(msg);
        if (Platform.OS !== "web") Alert.alert("Couldn't remove", msg);
      },
    });
  };
  const confirmRemove = () => {
    if (Platform.OS === "web") {
      setConfirmOpen(true);
      return;
    }
    Alert.alert(`Remove ${c.email}?`, "Multies stops syncing it and deletes the stored password. Mail already synced stays in the workspace.", [
      { text: "Cancel", style: "cancel" },
      { text: "Remove", style: "destructive", onPress: go },
    ]);
  };
  const syncNow = () => {
    setErrMsg(null);
    sync.mutate(c.id, {
      onSuccess: (r) => {
        if (r.result.error) {
          setErrMsg(r.result.error);
          if (Platform.OS !== "web") Alert.alert("Sync stopped", r.result.error);
        }
      },
      onError: (e) => {
        const msg = (e as Error).message;
        setErrMsg(msg);
        if (Platform.OS !== "web") Alert.alert("Couldn't sync", msg);
      },
    });
  };
  return (
    <View testID={`connection-${c.id}`} style={{ backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, padding: space.lg, gap: space.sm }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
        <Icon name="mail" size={18} color={colors.muted} />
        <Text style={[font.heading, { fontSize: 16, flex: 1 }]} numberOfLines={1}>{c.email}</Text>
        <Badge label={connectionStatusLabel(c.status)} tone={connectionTone(c.status)} />
      </View>
      <Text style={font.small}>{c.providerLabel}. {lastSyncLabel(c.lastSyncAt)}{c.messagesSynced ? `, ${c.messagesSynced} messages` : ""}.</Text>
      {c.lastError ? <Text style={{ color: c.status === "auth_failed" ? colors.warn : colors.bad, fontSize: 14 }}>{c.lastError}</Text> : null}
      {errMsg ? <Banner tone="bad" icon="alert-circle" text={errMsg} /> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
        {c.status === "auth_failed" ? (
          <Button label="Reconnect" icon="key" variant="secondary" testID={`reconnect-${c.id}`} disabled={busy}
            onPress={() => router.push({ pathname: "/connect-mailbox", params: { reconnect: c.id, email: c.email, preset: c.provider } })} style={{ minHeight: TOUCH }} />
        ) : (
          <Button label="Sync now" icon="refresh-cw" variant="secondary" testID={`sync-${c.id}`} loading={sync.isPending && sync.variables === c.id} disabled={busy} onPress={syncNow} style={{ minHeight: TOUCH }} />
        )}
        <Button label="Remove" icon="trash-2" variant="ghost" testID={`remove-${c.id}`} loading={remove.isPending && remove.variables === c.id} disabled={busy} onPress={confirmRemove} style={{ minHeight: TOUCH }} />
      </View>
      <ConfirmSheet
        visible={confirmOpen}
        title={`Remove ${c.email}?`}
        body="Multies stops syncing it and deletes the stored password. Mail already synced stays in the workspace."
        confirmLabel="Remove"
        cancelLabel="Cancel"
        busy={remove.isPending && remove.variables === c.id}
        testID={`remove-confirm-${c.id}`}
        onConfirm={go}
        onClose={() => { if (!remove.isPending) setConfirmOpen(false); }}
      />
    </View>
  );
}
