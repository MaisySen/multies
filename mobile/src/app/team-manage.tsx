/**
 * MPAR5: Team Management screen. Inspect workspace members, pending invites, seats, and invite teammates.
 */
import { useState } from "react";
import { Alert, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Button, Card, IconButton, Loading, Segmented } from "@/components/ui";
import { GroupRow, InsetGroup } from "@/components/grouped";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { Sheet } from "@/components/mpar3-ui";
import { useTeamManagement } from "@/lib/mpar5-queries";
import { useSession } from "@/lib/session";
import { success, tick, warning } from "@/lib/haptics";
import { colors, font, radius, space } from "@/theme";

const ROLE_LABEL: Record<string, string> = { owner: "Owner", admin: "Admin", member: "Member" };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function TeamManageScreen() {
  const insets = useSafeAreaInsets();
  const { me } = useSession();
  const q = useTeamManagement();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"member" | "admin">("member");

  const d = q.data;
  const myRole = d?.members.find((m) => m.userId === me?.user.id)?.role;
  const canManage = myRole === "owner" || myRole === "admin";

  const header = (
    <ScreenHeader
      title="Team"
      right={canManage ? <IconButton icon="plus" label="Invite teammate" onPress={() => setInviteOpen(true)} testID="team-invite-open" /> : undefined}
    />
  );

  if (q.isError) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }} testID="team-error">
        {header}
        <Problem q={q} what="Team" testID="team" />
      </View>
    );
  }

  const sendInvite = () => {
    const clean = email.trim();
    if (!clean) return;
    tick();
    q.invite.mutate(
      { email: clean, role },
      {
        onSuccess: () => { success(); setInviteOpen(false); setEmail(""); },
        onError: (e) => Alert.alert("Couldn't send invite", e.message),
      },
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="team-screen">
      {header}
      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl, gap: space.md }}
        refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => { tick(); q.refetch(); }} tintColor={colors.brand} />}
      >
        {q.isPending || !d ? (
          <Loading label="Loading team" rows={5} variant="task" />
        ) : (
          <>
            <Card style={{ marginHorizontal: space.lg, marginTop: space.sm, gap: 4 }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Text style={font.headline}>Workspace Roster</Text>
                {d.seats ? (
                  <Badge label={`${d.seats.used}${d.seats.limit ? ` / ${d.seats.limit}` : ""} seats`} tone="brand" />
                ) : null}
              </View>
              <Text style={font.small}>{canManage ? "Tap + above to invite a teammate." : "Only owners and admins can invite teammates."}</Text>
            </Card>

            <InsetGroup header={`Members (${d.members.length})`}>
              {d.members.map((m) => (
                <GroupRow
                  key={m.userId}
                  icon="user"
                  tile={m.role === "owner" ? "orange" : m.role === "admin" ? "purple" : "blue"}
                  label={m.name || m.email}
                  sub={m.title ? `${m.title} · ${m.email}` : m.email}
                  value={ROLE_LABEL[m.role] ?? m.role}
                />
              ))}
            </InsetGroup>

            <InsetGroup header={`Pending Invites (${d.invites.length})`}>
              {d.invites.length ? (
                d.invites.map((inv) => (
                  <GroupRow
                    key={inv.id}
                    icon="mail"
                    tile="teal"
                    label={inv.email}
                    sub={`Role: ${ROLE_LABEL[inv.role] ?? inv.role}`}
                    chevron={false}
                    right={<Text style={{ color: colors.bad, fontSize: 15, fontWeight: "600" }}>Revoke</Text>}
                    onPress={() => {
                      warning();
                      Alert.alert("Revoke invitation?", inv.email, [
                        { text: "Keep", style: "cancel" },
                        {
                          text: "Revoke",
                          style: "destructive",
                          onPress: () => q.revokeInvite.mutate(inv.id, { onSuccess: () => success(), onError: (e) => Alert.alert("Error", e.message) }),
                        },
                      ]);
                    }}
                  />
                ))
              ) : (
                <View style={{ padding: space.lg }}>
                  <Text style={font.small}>No pending invites. Tap + above to invite teammates.</Text>
                </View>
              )}
            </InsetGroup>
          </>
        )}
      </ScrollView>

      <Sheet
        visible={inviteOpen}
        title="Invite teammate"
        onClose={() => setInviteOpen(false)}
        footer={
          <Button
            label="Send invitation"
            onPress={sendInvite}
            loading={q.invite.isPending}
            disabled={!EMAIL_RE.test(email.trim())}
            testID="team-invite-submit"
          />
        }
        testID="team-invite-sheet"
      >
        <TextInput
          value={email}
          onChangeText={setEmail}
          placeholder="teammate@company.com"
          placeholderTextColor={colors.subtle}
          accessibilityLabel="Teammate email"
          autoCapitalize="none"
          keyboardType="email-address"
          style={st.input}
          testID="team-invite-email"
        />
        <Segmented
          label="Role"
          value={role}
          options={[{ id: "member", label: "Member" }, { id: "admin", label: "Admin" }]}
          onChange={(v) => setRole(v)}
        />
      </Sheet>
    </View>
  );
}

const st = StyleSheet.create({
  input: {
    color: colors.fg, fontSize: 15, minHeight: 44, paddingHorizontal: space.md,
    borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.elevated,
  },
});
