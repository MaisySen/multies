/**
 * MPAR5: Workspace Admin Console. Overview stats, Security Policies, Mailbox Delegations, and SSO / SCIM.
 */
import { useState } from "react";
import { Alert, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Card, EmptyState, Loading, Segmented } from "@/components/ui";
import { GroupRow, InsetGroup } from "@/components/grouped";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { useWorkspaceAdmin } from "@/lib/mpar5-queries";
import { success, tick, warning } from "@/lib/haptics";
import { colors, font, space } from "@/theme";

type AdminTab = "overview" | "policies" | "delegations" | "sso";

export default function AdminConsoleScreen() {
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState<AdminTab>("overview");
  const { overview, orgInfo, policies, delegations, ssoProviders, scimTokens, updatePolicy, revokeDelegation } = useWorkspaceAdmin();
  const header = <ScreenHeader title="Admin Console" />;

  if (overview.isError && policies.isError) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }} testID="admin-console-error">
        {header}
        <Problem q={overview} what="Admin Console" testID="admin-console" />
      </View>
    );
  }

  const ov = overview.data;
  const org = orgInfo.data;
  const pol = policies.data;
  const dels = delegations.data ?? [];
  const ssos = ssoProviders.data ?? [];
  const scims = scimTokens.data ?? [];

  const cycleMfaScope = () => {
    if (!pol) return;
    const next = pol.mfaScope === "off" ? "admins" : pol.mfaScope === "admins" ? "all" : "off";
    tick();
    updatePolicy.mutate({ mfaScope: next }, { onSuccess: () => success(), onError: (e) => Alert.alert("Error", e.message) });
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="admin-console-screen">
      {header}
      <View style={{ paddingHorizontal: space.lg, paddingBottom: space.sm }}>
        <Segmented
          label="Admin sections"
          value={tab}
          options={[
            { id: "overview", label: "Overview" },
            { id: "policies", label: "Policies" },
            { id: "delegations", label: "Delegations" },
            { id: "sso", label: "SSO" },
          ]}
          onChange={(v) => { tick(); setTab(v); }}
        />
      </View>

      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl, gap: space.md }}
        refreshControl={
          <RefreshControl
            refreshing={overview.isRefetching || policies.isRefetching}
            onRefresh={() => {
              tick();
              void overview.refetch();
              void policies.refetch();
              void delegations.refetch();
              void ssoProviders.refetch();
            }}
            tintColor={colors.brand}
          />
        }
      >
        {overview.isPending && policies.isPending ? (
          <Loading label="Loading console" rows={4} variant="task" />
        ) : tab === "overview" ? (
          <>
            {org?.organization ? (
              <Card style={{ marginHorizontal: space.lg, gap: 4 }}>
                <Text style={font.headline}>{org.organization.name}</Text>
                <Text style={font.small}>Plan: {org.plan?.name ?? "Standard"}</Text>
              </Card>
            ) : null}
            <View style={st.grid}>
              <StatCard label="Members" value={String(ov?.membersCount ?? org?.usage?.members ?? 0)} />
              <StatCard label="Mailboxes" value={String(ov?.mailboxesCount ?? org?.usage?.mailboxes ?? 0)} />
              <StatCard label="Domains" value={String(ov?.domainsCount ?? org?.usage?.domains ?? 0)} />
              <StatCard label="Delegations" value={String(ov?.delegationsCount ?? dels.length)} />
            </View>
          </>
        ) : tab === "policies" ? (
          pol ? (
            <InsetGroup header="Workspace Security Policy">
              <GroupRow
                icon="shield"
                tile="green"
                label="Require Two-Step Sign-In"
                sub="Tap to cycle: Off, Admins, All"
                value={pol.mfaScope}
                onPress={cycleMfaScope}
                testID="admin-policy-mfa"
              />
              <GroupRow
                icon="key"
                tile="indigo"
                label="Require Passkeys"
                toggle={{
                  value: pol.requirePasskey,
                  onChange: (next) => updatePolicy.mutate({ requirePasskey: next }, { onError: (e) => Alert.alert("Error", e.message) }),
                }}
              />
              <GroupRow
                icon="globe"
                tile="blue"
                label="Allow public share links"
                toggle={{
                  value: pol.allowPublicShares,
                  onChange: (next) => updatePolicy.mutate({ allowPublicShares: next }, { onError: (e) => Alert.alert("Error", e.message) }),
                }}
              />
              <GroupRow
                icon="mail"
                tile="orange"
                label="Personal mailbox connections"
                toggle={{
                  value: pol.allowPersonalMailConnect,
                  onChange: (next) => updatePolicy.mutate({ allowPersonalMailConnect: next }, { onError: (e) => Alert.alert("Error", e.message) }),
                }}
              />
            </InsetGroup>
          ) : (
            <EmptyState icon="shield" title="Policies unavailable" body="Workspace admin permission is required to view policies." />
          )
        ) : tab === "delegations" ? (
          <InsetGroup header={`Shared Mailbox Delegations (${dels.length})`}>
            {dels.length ? (
              dels.map((d) => (
                <GroupRow
                  key={`${d.mailboxId}-${d.userId}`}
                  icon="mail"
                  tile="blue"
                  label={d.mailboxAddress || d.mailboxId}
                  sub={d.userName || d.userEmail || d.userId}
                  value="Revoke"
                  onPress={() => {
                    warning();
                    Alert.alert("Revoke delegation?", `${d.userEmail || d.userId} -> ${d.mailboxAddress || d.mailboxId}`, [
                      { text: "Keep", style: "cancel" },
                      {
                        text: "Revoke",
                        style: "destructive",
                        onPress: () => revokeDelegation.mutate({ mailboxId: d.mailboxId, userId: d.userId }),
                      },
                    ]);
                  }}
                />
              ))
            ) : (
              <EmptyState icon="mail" title="No delegations" body="Mailbox delegations granted by admins appear here." />
            )}
          </InsetGroup>
        ) : (
          <>
            <InsetGroup header={`SSO Providers (${ssos.length})`}>
              {ssos.length ? (
                ssos.map((s) => (
                  <GroupRow
                    key={s.id}
                    icon="lock"
                    tile="purple"
                    label={s.name}
                    sub={`${s.vendor.toUpperCase()} (${s.protocol.toUpperCase()})`}
                    value={s.enforced ? "Enforced" : s.enabled ? "Enabled" : "Off"}
                  />
                ))
              ) : (
                <EmptyState icon="lock" title="No SSO configured" body="Enterprise SAML or OIDC providers show here." />
              )}
            </InsetGroup>
            <InsetGroup header={`SCIM Provisioning Tokens (${scims.length})`}>
              {scims.length ? (
                scims.map((tk) => (
                  <GroupRow key={tk.id} icon="key" tile="gray" label={tk.name} value={tk.prefix ?? "Active"} />
                ))
              ) : (
                <Card style={{ marginHorizontal: space.lg }}><Badge label="No SCIM tokens created" /></Card>
              )}
            </InsetGroup>
          </>
        )}
      </ScrollView>
    </View>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <Card style={{ width: "48%", gap: 4, padding: space.md }}>
      <Text style={font.tiny}>{label}</Text>
      <Text style={{ fontSize: 24, fontWeight: "700", color: colors.fg, fontVariant: ["tabular-nums"] }}>{value}</Text>
    </Card>
  );
}

const st = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", gap: space.sm, paddingHorizontal: space.lg },
});
