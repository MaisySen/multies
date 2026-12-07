/**
 * MPAR5: Workspace Admin Console. Overview stats, Security Policies, Mailbox Delegations, and SSO / SCIM.
 */
import { useState } from "react";
import { Alert, Platform, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Banner, Button, Card, EmptyState, Loading, Segmented } from "@/components/ui";
import { GroupRow, InsetGroup } from "@/components/grouped";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { useWorkspaceAdmin } from "@/lib/mpar5-queries";
import { success, tick, warning } from "@/lib/haptics";
import { colors, font, space } from "@/theme";

type AdminTab = "overview" | "policies" | "delegations" | "sso";
const MFA_SCOPE_LABEL: Record<string, string> = { off: "Off", admins: "Admins only", all: "Everyone" };

function parseAdminTab(raw?: string): AdminTab {
  if (raw === "policies" || raw === "delegations" || raw === "sso") return raw;
  return "overview";
}

export default function AdminConsoleScreen() {
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ tab?: string }>();
  const [selectedTab, setSelectedTab] = useState<{ param?: string; tab: AdminTab }>(() => ({
    param: params.tab,
    tab: parseAdminTab(params.tab),
  }));
  const tab: AdminTab = selectedTab.param === params.tab ? selectedTab.tab : parseAdminTab(params.tab);
  const [confirmRevoke, setConfirmRevoke] = useState<{ mailboxId: string; userId: string; who: string; mailbox: string } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const setTab = (next: AdminTab) => {
    setConfirmRevoke(null);
    setActionError(null);
    setSelectedTab({ param: params.tab, tab: next });
  };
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

  const showMutationError = (title: string, message: string) => {
    if (Platform.OS === "web") setActionError(message);
    else Alert.alert(title, message);
  };

  const cycleMfaScope = () => {
    if (!pol || updatePolicy.isPending) return;
    setActionError(null);
    const next = pol.mfaScope === "off" ? "admins" : pol.mfaScope === "admins" ? "all" : "off";
    tick();
    updatePolicy.mutate({ mfaScope: next }, { onSuccess: () => success(), onError: (e) => showMutationError("Error", e.message) });
  };

  const togglePolicy = (patch: { requirePasskey?: boolean; allowPublicShares?: boolean; allowPersonalMailConnect?: boolean }) => {
    if (updatePolicy.isPending) return;
    setActionError(null);
    updatePolicy.mutate(patch, { onError: (e) => showMutationError("Error", e.message) });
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
            {overview.isError ? <Banner tone="warn" icon="alert-circle" text="Couldn't load workspace overview." /> : null}
            {org?.organization ? (
              <Card style={{ marginHorizontal: space.lg, gap: 4 }}>
                <Text style={font.headline}>{org.organization.name}</Text>
                <Text style={font.small}>Plan: {org.plan?.name ?? "Standard"}</Text>
              </Card>
            ) : null}
            <View style={{ paddingHorizontal: space.lg, gap: space.sm }}>
              <View style={st.gridRow}>
                <StatCard label="Members" value={String(ov?.counts?.members ?? ov?.membersCount ?? org?.usage?.seats ?? 0)} />
                <StatCard label="Mailboxes" value={String((ov?.counts ? (ov.counts.teamMailboxes ?? 0) + (ov.counts.personalMailboxes ?? 0) : undefined) ?? ov?.mailboxesCount ?? org?.usage?.mailboxes ?? 0)} />
              </View>
              <View style={st.gridRow}>
                <StatCard label="Domains" value={String(ov?.counts?.domains ?? ov?.domainsCount ?? org?.usage?.domains ?? 0)} />
                <StatCard label="Delegations" value={String(ov?.counts?.activeDelegations ?? ov?.delegationsCount ?? dels.length)} />
              </View>
            </View>
          </>
        ) : tab === "policies" ? (
          policies.isError ? (
            <Banner tone="warn" icon="alert-circle" text="Couldn't load workspace security policies." />
          ) : pol ? (
            <>
              {actionError ? <Banner tone="bad" icon="alert-circle" text={actionError} /> : null}
              <InsetGroup header="Workspace Security Policy">
                <GroupRow
                  icon="shield"
                  tile="green"
                  label="Require Two-Step Sign-In"
                  sub="Tap to cycle: Off, Admins, Everyone"
                  value={MFA_SCOPE_LABEL[pol.mfaScope] ?? pol.mfaScope}
                  chevron={false}
                  onPress={updatePolicy.isPending ? undefined : cycleMfaScope}
                  testID="admin-policy-mfa"
                />
                <GroupRow
                  icon="key"
                  tile="indigo"
                  label="Require Passkeys"
                  toggle={{
                    value: pol.requirePasskey,
                    disabled: updatePolicy.isPending,
                    onChange: (next) => togglePolicy({ requirePasskey: next }),
                  }}
                />
                <GroupRow
                  icon="globe"
                  tile="blue"
                  label="Allow public share links"
                  toggle={{
                    value: pol.allowPublicShares,
                    disabled: updatePolicy.isPending,
                    onChange: (next) => togglePolicy({ allowPublicShares: next }),
                  }}
                />
                <GroupRow
                  icon="mail"
                  tile="orange"
                  label="Personal mailbox connections"
                  toggle={{
                    value: pol.allowPersonalMailConnect,
                    disabled: updatePolicy.isPending,
                    onChange: (next) => togglePolicy({ allowPersonalMailConnect: next }),
                  }}
                />
              </InsetGroup>
            </>
          ) : (
            <EmptyState icon="shield" title="Policies unavailable" body="Workspace admin permission is required to view policies." />
          )
        ) : tab === "delegations" ? (
          <>
            {delegations.isError ? <Banner tone="warn" icon="alert-circle" text="Couldn't load mailbox delegations." /> : null}
            {actionError ? <Banner tone="bad" icon="alert-circle" text={actionError} /> : null}
            {confirmRevoke ? (
              <View style={{ paddingHorizontal: space.lg }} testID="admin-confirm-revoke">
                <Card style={{ gap: space.sm }}>
                  <Text style={font.headline}>Revoke delegation?</Text>
                  <Text style={font.small}>{`${confirmRevoke.who} -> ${confirmRevoke.mailbox}`}</Text>
                  <View style={{ flexDirection: "row", gap: space.sm }}>
                    <Button label="Keep" variant="secondary" disabled={revokeDelegation.isPending} onPress={() => setConfirmRevoke(null)} testID="admin-confirm-revoke-cancel" />
                    <Button
                      label="Revoke"
                      variant="danger"
                      loading={revokeDelegation.isPending}
                      onPress={() =>
                        revokeDelegation.mutate(
                          { mailboxId: confirmRevoke.mailboxId, userId: confirmRevoke.userId },
                          {
                            onSuccess: () => { setConfirmRevoke(null); success(); },
                            onError: (e) => showMutationError("Couldn't revoke delegation", e.message),
                          },
                        )
                      }
                      testID="admin-confirm-revoke-go"
                    />
                  </View>
                </Card>
              </View>
            ) : null}
            <InsetGroup header={`Shared Mailbox Delegations (${dels.length})`}>
              {dels.length ? (
                dels.map((d) => {
                  const delUserId = d.delegateUserId ?? d.userId ?? "";
                  const delLabel = d.delegateName || d.delegateEmail || d.userName || d.userEmail || delUserId;
                  const delWho = d.delegateEmail || d.delegateName || d.userEmail || d.userName || delUserId;
                  const mailboxLabel = d.mailboxAddress || d.mailboxId;
                  const busyRevoke = revokeDelegation.isPending && revokeDelegation.variables?.mailboxId === d.mailboxId && revokeDelegation.variables?.userId === delUserId;
                  return (
                  <GroupRow
                    key={`${d.mailboxId}-${delUserId}`}
                    icon="mail"
                    tile="blue"
                    label={mailboxLabel}
                    sub={delLabel}
                    chevron={false}
                    right={
                      <Text style={{ color: revokeDelegation.isPending ? colors.subtle : colors.bad, fontSize: 15, fontWeight: "600" }}>
                        {busyRevoke ? "Revoking..." : "Revoke"}
                      </Text>
                    }
                    onPress={
                      !delUserId || revokeDelegation.isPending
                        ? undefined
                        : () => {
                            warning();
                            setActionError(null);
                            if (Platform.OS === "web") {
                              setConfirmRevoke({ mailboxId: d.mailboxId, userId: delUserId, who: delWho, mailbox: mailboxLabel });
                              return;
                            }
                            Alert.alert("Revoke delegation?", `${delWho} -> ${mailboxLabel}`, [
                              { text: "Keep", style: "cancel" },
                              {
                                text: "Revoke",
                                style: "destructive",
                                onPress: () =>
                                  revokeDelegation.mutate(
                                    { mailboxId: d.mailboxId, userId: delUserId },
                                    { onSuccess: () => success(), onError: (e) => showMutationError("Couldn't revoke delegation", e.message) },
                                  ),
                              },
                            ]);
                          }
                    }
                  />
                  );
                })
              ) : (
                <View style={st.emptyRow}>
                  <Text style={font.small}>No mailbox delegations granted by admins yet.</Text>
                </View>
              )}
            </InsetGroup>
          </>
        ) : (
          <>
            {ssoProviders.isError ? <Banner tone="warn" icon="alert-circle" text="Couldn't load SSO providers." /> : null}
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
                <View style={st.emptyRow}>
                  <Text style={font.small}>No enterprise SAML or OIDC providers configured yet.</Text>
                </View>
              )}
            </InsetGroup>
            {scimTokens.isError ? <Banner tone="warn" icon="alert-circle" text="Couldn't load SCIM provisioning tokens." /> : null}
            <InsetGroup header={`SCIM Provisioning Tokens (${scims.length})`}>
              {scims.length ? (
                scims.map((tk) => (
                  <GroupRow
                    key={tk.id}
                    icon="key"
                    tile="gray"
                    label={tk.name}
                    value={tk.revokedAt ? "Revoked" : (tk.tokenPrefix ?? tk.prefix ?? "Active")}
                  />
                ))
              ) : (
                <View style={st.emptyRow}>
                  <Text style={font.small}>No SCIM provisioning tokens created yet.</Text>
                </View>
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
    <Card style={{ flex: 1, flexBasis: 0, gap: 4, padding: space.md }}>
      <Text style={font.tiny}>{label}</Text>
      <Text style={{ fontSize: 24, fontWeight: "700", color: colors.fg, fontVariant: ["tabular-nums"] }}>{value}</Text>
    </Card>
  );
}

const st = StyleSheet.create({
  gridRow: { flexDirection: "row", gap: space.md },
  emptyRow: { padding: space.lg },
});
