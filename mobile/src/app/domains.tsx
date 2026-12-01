/**
 * MPAR5: Custom Domains screen. View domain verification status, DNS records, run DNS check, or add a domain.
 */
import { useState } from "react";
import { Alert, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Button, Card, EmptyState, Icon, Loading } from "@/components/ui";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { useDomains } from "@/lib/mpar5-queries";
import { success, tick, warning } from "@/lib/haptics";
import { colors, font, radius, space } from "@/theme";

export default function DomainsScreen() {
  const insets = useSafeAreaInsets();
  const q = useDomains();
  const [addOpen, setAddOpen] = useState(false);
  const [domainInput, setDomainInput] = useState("");

  const header = (
    <ScreenHeader
      title="Domains"
      right={
        <Pressable onPress={() => setAddOpen(true)} hitSlop={8} testID="domains-add-open">
          <Icon name="plus" size={22} color={colors.brand} />
        </Pressable>
      }
    />
  );

  if (q.isError) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }} testID="domains-error">
        {header}
        <Problem q={q} what="Domains" testID="domains" />
      </View>
    );
  }

  const domains = q.data ?? [];

  const submitDomain = () => {
    const clean = domainInput.trim().toLowerCase();
    if (!clean) return;
    tick();
    q.add.mutate(clean, {
      onSuccess: () => { success(); setAddOpen(false); setDomainInput(""); },
      onError: (e) => Alert.alert("Couldn't add domain", e.message),
    });
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="domains-screen">
      {header}
      <ScrollView
        contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: insets.bottom + space.xxl }}
        refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => { tick(); q.refetch(); }} tintColor={colors.brand} />}
      >
        <Button label="Add custom domain" icon="globe" onPress={() => setAddOpen(true)} testID="domains-add-btn" />

        {q.isPending ? (
          <Loading label="Loading domains" rows={4} variant="task" />
        ) : !domains.length ? (
          <EmptyState icon="globe" title="No custom domains yet" body="Add your company domain to send and receive on @yourcompany.com." />
        ) : (
          domains.map((d) => (
            <View key={d.id} testID={`domain-${d.id}`}>
            <Card style={{ gap: space.sm }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <Text style={[font.headline, { flex: 1 }]}>{d.domain}</Text>
                <Badge label={d.verified ? "Verified" : d.status || "Pending"} tone={d.verified ? "ok" : "warn"} />
              </View>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <Badge label={d.mxVerified ? "MX OK" : "MX pending"} tone={d.mxVerified ? "ok" : "neutral"} />
                <Badge label={d.spfVerified ? "SPF OK" : "SPF pending"} tone={d.spfVerified ? "ok" : "neutral"} />
                <Badge label={d.dkimVerified ? "DKIM OK" : "DKIM pending"} tone={d.dkimVerified ? "ok" : "neutral"} />
              </View>
              {d.records?.slice(0, 4).map((rec, i) => (
                <View key={`${d.id}-rec-${i}`} style={st.recBox}>
                  <Text style={font.tiny}>{rec.type} | Host: {rec.host}</Text>
                  <Text style={[font.small, { color: colors.fg }]} selectable>{rec.value}</Text>
                </View>
              ))}
              <View style={{ flexDirection: "row", gap: 8 }}>
                <Button
                  label="Verify DNS"
                  variant="secondary"
                  onPress={() => q.verify.mutate(d.id, { onSuccess: () => success(), onError: (e) => Alert.alert("DNS check failed", e.message) })}
                  loading={q.verify.isPending}
                />
                <Button
                  label="Remove"
                  variant="danger"
                  onPress={() => {
                    warning();
                    Alert.alert("Remove domain?", d.domain, [
                      { text: "Cancel", style: "cancel" },
                      { text: "Remove", style: "destructive", onPress: () => q.remove.mutate(d.id) },
                    ]);
                  }}
                />
              </View>
            </Card>
            </View>
          ))
        )}
      </ScrollView>

      <Modal visible={addOpen} animationType="slide" transparent onRequestClose={() => setAddOpen(false)}>
        <Pressable style={st.backdrop} onPress={() => setAddOpen(false)}>
          <Pressable style={[st.sheet, { paddingBottom: Math.max(insets.bottom, 20) }]} onPress={() => {}}>
            <View style={st.header}>
              <Text style={font.heading}>Add custom domain</Text>
              <Pressable onPress={() => setAddOpen(false)} hitSlop={10}>
                <Icon name="x" size={20} color={colors.muted} />
              </Pressable>
            </View>
            <TextInput
              value={domainInput}
              onChangeText={setDomainInput}
              placeholder="yourcompany.com"
              placeholderTextColor={colors.subtle}
              autoCapitalize="none"
              autoCorrect={false}
              style={st.input}
              testID="domains-new-input"
            />
            <Button label="Add domain" onPress={submitDomain} loading={q.add.isPending} disabled={!domainInput.includes(".")} testID="domains-new-submit" />
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const st = StyleSheet.create({
  recBox: { backgroundColor: colors.elevated, borderRadius: radius.md, padding: space.sm, gap: 2 },
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "flex-end" },
  sheet: { backgroundColor: colors.surface, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, padding: space.lg, gap: space.md },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  input: {
    color: colors.fg, fontSize: 15, minHeight: 44, paddingHorizontal: space.md,
    borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.elevated,
  },
});
