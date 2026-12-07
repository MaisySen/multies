/**
 * MPAR5: Custom Domains screen. View domain verification status, DNS records, run DNS check, or add a domain.
 */
import { useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Banner, Button, Card, EmptyState, IconButton, Loading } from "@/components/ui";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { Note, Sheet } from "@/components/mpar3-ui";
import { ConfirmSheet } from "@/components/social";
import { useDomains } from "@/lib/mpar5-queries";
import { useSession } from "@/lib/session";
import { showQuickToast } from "@/lib/quick-actions";
import { success, tick, warning } from "@/lib/haptics";
import { colors, font, radius, space } from "@/theme";

const DOMAIN_RE = /^(?=.{1,253}$)(?!-)([a-z0-9-]{1,63}(?<!-)\.)+[a-z]{2,63}$/;

function normalizeDomainInput(raw: string): string {
  return raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "");
}

function isValidDomainInput(raw: string): boolean {
  const clean = normalizeDomainInput(raw);
  return DOMAIN_RE.test(clean) && !/\.(invalid|localhost)$/.test(clean);
}

export default function DomainsScreen() {
  const insets = useSafeAreaInsets();
  const { me } = useSession();
  const role = me?.organization?.role;
  const canManage = role === "owner" || role === "admin";
  const q = useDomains();
  const [addOpen, setAddOpen] = useState(false);
  const [domainInput, setDomainInput] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<{ id: string; label: string } | null>(null);

  const header = (
    <ScreenHeader
      title="Domains"
      right={canManage ? <IconButton icon="plus" label="Add custom domain" onPress={() => { setAddError(null); setAddOpen(true); }} testID="domains-add-open" /> : undefined}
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
  const normalized = normalizeDomainInput(domainInput);
  const domainValid = isValidDomainInput(domainInput);

  const submitDomain = () => {
    if (!canManage || !domainValid || q.add.isPending) return;
    setAddError(null);
    tick();
    q.add.mutate(normalized, {
      onSuccess: () => {
        success();
        setAddOpen(false);
        setDomainInput("");
        setAddError(null);
        showQuickToast("Domain added");
      },
      onError: (e) => {
        warning();
        setAddError(e instanceof Error ? e.message : "Couldn't add domain");
      },
    });
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="domains-screen">
      {header}
      {!canManage ? (
        <Banner tone="neutral" icon="lock" text="Only workspace admins can add, verify, or remove custom domains." />
      ) : null}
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
            body={canManage ? "Add your company domain to send and receive on @yourcompany.com." : "Ask a workspace admin to add your company domain."}
            action={canManage ? <Button label="Add custom domain" icon="globe" onPress={() => { setAddError(null); setAddOpen(true); }} testID="domains-add-btn" /> : undefined}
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
            const removingThis = q.remove.isPending && q.remove.variables === d.id;
            const verifyingThis = q.verify.isPending && q.verify.variables === d.id;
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
              {canManage ? (
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <Button
                    label="Verify DNS"
                    variant="secondary"
                    onPress={() => q.verify.mutate(d.id, {
                      onSuccess: () => { success(); showQuickToast("DNS check complete"); },
                      onError: (e) => { warning(); showQuickToast(e instanceof Error ? e.message : "DNS check failed", "bad"); },
                    })}
                    loading={verifyingThis}
                    disabled={verifyingThis || removingThis}
                    testID={`domain-verify-${d.id}`}
                  />
                  <Button
                    label="Remove"
                    variant="danger"
                    loading={removingThis}
                    disabled={q.remove.isPending}
                    onPress={() => {
                      warning();
                      setRemoveTarget({ id: d.id, label });
                    }}
                    testID={`domain-remove-${d.id}`}
                  />
                </View>
              ) : null}
            </Card>
            </View>
            );
          })
        )}
      </ScrollView>

      {canManage ? (
        <Sheet
          visible={addOpen}
          title="Add custom domain"
          onClose={() => { if (!q.add.isPending) setAddOpen(false); }}
          footer={<Button label="Add domain" onPress={submitDomain} loading={q.add.isPending} disabled={!domainValid || q.add.isPending} testID="domains-new-submit" />}
          testID="domains-add-sheet"
        >
          <TextInput
            value={domainInput}
            onChangeText={(v) => { setDomainInput(v); if (addError) setAddError(null); }}
            placeholder="yourcompany.com"
            placeholderTextColor={colors.subtle}
            accessibilityLabel="Custom domain"
            autoCapitalize="none"
            autoCorrect={false}
            style={st.input}
            testID="domains-new-input"
          />
          {addError ? (
            <Note tone="bad">{addError}</Note>
          ) : domainInput.trim().length > 0 && !domainValid ? (
            <Note tone="bad">Enter a valid domain like yourcompany.com</Note>
          ) : null}
        </Sheet>
      ) : null}

      <ConfirmSheet
        visible={!!removeTarget}
        title="Remove domain?"
        body={removeTarget ? `${removeTarget.label} will stop sending and receiving mail in this workspace.` : ""}
        confirmLabel="Remove"
        cancelLabel="Cancel"
        busy={q.remove.isPending}
        onConfirm={() => {
          if (!removeTarget) return;
          q.remove.mutate(removeTarget.id, {
            onSuccess: () => {
              success();
              setRemoveTarget(null);
              showQuickToast("Domain removed");
            },
            onError: (e) => {
              warning();
              setRemoveTarget(null);
              showQuickToast(e instanceof Error ? e.message : "Couldn't remove domain", "bad");
            },
          });
        }}
        onClose={() => {
          if (!q.remove.isPending) setRemoveTarget(null);
        }}
        testID="domains-remove-confirm"
      />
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
