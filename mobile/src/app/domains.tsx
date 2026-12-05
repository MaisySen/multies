/**
 * MPAR5: Custom Domains screen. View domain verification status, DNS records, run DNS check, or add a domain.
 */
import { useState } from "react";
import { Alert, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Button, Card, EmptyState, IconButton, Loading } from "@/components/ui";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { Sheet } from "@/components/mpar3-ui";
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
      right={<IconButton icon="plus" label="Add custom domain" onPress={() => setAddOpen(true)} testID="domains-add-open" />}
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
        {q.isPending ? (
          <Loading label="Loading domains" rows={4} variant="task" />
        ) : !domains.length ? (
          <EmptyState
            icon="globe"
            title="No custom domains yet"
            body="Add your company domain to send and receive on @yourcompany.com."
            action={<Button label="Add custom domain" icon="globe" onPress={() => setAddOpen(true)} testID="domains-add-btn" />}
          />
        ) : (
          domains.map((d) => {
            const label = d.name || d.domain || "";
            const isVerified = d.status === "verified" || !!d.verified;
            const checkPass = (id: "mx" | "spf" | "dkim", legacy?: boolean) => {
              const hit = d.lastCheck?.records?.find((r) => r.id === id);
              return hit ? hit.status === "pass" : !!legacy;
            };
            const mxOk = checkPass("mx", d.mxVerified);
            const spfOk = checkPass("spf", d.spfVerified);
            const dkimOk = checkPass("dkim", d.dkimVerified);
            return (
            <View key={d.id} testID={`domain-${d.id}`}>
            <Card style={{ gap: space.sm }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <Text style={[font.headline, { flex: 1 }]}>{label}</Text>
                <Badge label={isVerified ? "Verified" : d.status || "Pending"} tone={isVerified ? "ok" : "warn"} />
              </View>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <Badge label={mxOk ? "MX OK" : "MX pending"} tone={mxOk ? "ok" : "neutral"} />
                <Badge label={spfOk ? "SPF OK" : "SPF pending"} tone={spfOk ? "ok" : "neutral"} />
                <Badge label={dkimOk ? "DKIM OK" : "DKIM pending"} tone={dkimOk ? "ok" : "neutral"} />
              </View>
              {d.records?.slice(0, 4).map((rec, i) => (
                <View key={`${d.id}-rec-${i}`} style={st.recBox}>
                  <Text style={font.tiny}>{rec.type} · Host: {rec.host}</Text>
                  <Text style={[font.small, { color: colors.fg }]} selectable>{rec.value}</Text>
                </View>
              ))}
              <View style={{ flexDirection: "row", gap: 8 }}>
                <Button
                  label="Verify DNS"
                  variant="secondary"
                  onPress={() => q.verify.mutate(d.id, { onSuccess: () => success(), onError: (e) => Alert.alert("DNS check failed", e.message) })}
                  loading={q.verify.isPending && q.verify.variables === d.id}
                />
                <Button
                  label="Remove"
                  variant="danger"
                  onPress={() => {
                    warning();
                    Alert.alert("Remove domain?", label, [
                      { text: "Cancel", style: "cancel" },
                      { text: "Remove", style: "destructive", onPress: () => q.remove.mutate(d.id, { onError: (e) => Alert.alert("Couldn't remove domain", e.message) }) },
                    ]);
                  }}
                />
              </View>
            </Card>
            </View>
            );
          })
        )}
      </ScrollView>

      <Sheet
        visible={addOpen}
        title="Add custom domain"
        onClose={() => setAddOpen(false)}
        footer={<Button label="Add domain" onPress={submitDomain} loading={q.add.isPending} disabled={!domainInput.includes(".")} testID="domains-new-submit" />}
        testID="domains-add-sheet"
      >
        <TextInput
          value={domainInput}
          onChangeText={setDomainInput}
          placeholder="yourcompany.com"
          placeholderTextColor={colors.subtle}
          accessibilityLabel="Custom domain"
          autoCapitalize="none"
          autoCorrect={false}
          style={st.input}
          testID="domains-new-input"
        />
      </Sheet>
    </View>
  );
}

const st = StyleSheet.create({
  recBox: { backgroundColor: colors.elevated, borderRadius: radius.md, padding: space.sm, gap: 2 },
  input: {
    color: colors.fg, fontSize: 15, minHeight: 44, paddingHorizontal: space.md,
    borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.elevated,
  },
});
