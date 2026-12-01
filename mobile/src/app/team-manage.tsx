/**
 * MPAR5: Team Management screen. Inspect workspace members, pending invites, seats, and invite teammates.
 */
import { useState } from "react";
import { Alert, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Button, Card, EmptyState, Icon, Loading, Segmented } from "@/components/ui";
import { GroupRow, InsetGroup } from "@/components/grouped";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { useTeamManagement } from "@/lib/mpar5-queries";
import { success, tick, warning } from "@/lib/haptics";
import { colors, font, radius, space } from "@/theme";

export default function TeamManageScreen() {
  const insets = useSafeAreaInsets();
  const q = useTeamManagement();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"member" | "admin">("member");

  const header = (
    <ScreenHeader
      title="Team"
      right={
        <Pressable onPress={() => setInviteOpen(true)} hitSlop={8} testID="team-invite-open">
          <Icon name="plus" size={22} color={colors.brand} />
        </Pressable>
      }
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

  const d = q.data;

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
            <Card style={{ marginHorizontal: space.lg, marginTop: space.sm, gap: space.sm }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Text style={font.headline}>Workspace Roster</Text>
                {d.seats ? (
                  <Badge label={`${d.seats.used}${d.seats.limit ? ` / ${d.seats.limit}` : ""} seats`} tone="brand" />
                ) : null}
              </View>
              <Button label="Invite teammate" icon="plus" onPress={() => setInviteOpen(true)} testID="team-invite-btn" />
            </Card>

            <InsetGroup header={`Members (${d.members.length})`}>
              {d.members.map((m) => (
                <GroupRow
                  key={m.userId}
                  icon="user"
                  tile={m.role === "owner" ? "orange" : m.role === "admin" ? "purple" : "blue"}
                  label={m.name || m.email}
                  sub={m.title ? `${m.title} | ${m.email}` : m.email}
                  value={m.role}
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
                    sub={`Role: ${inv.role}`}
                    value="Revoke"
                    onPress={() => {
                      warning();
                      Alert.alert("Revoke invitation?", inv.email, [
                        { text: "Keep", style: "cancel" },
                        {
                          text: "Revoke",
                          style: "destructive",
                          onPress: () => q.revokeInvite.mutate(inv.id, { onError: (e) => Alert.alert("Error", e.message) }),
                        },
                      ]);
                    }}
                  />
                ))
              ) : (
                <EmptyState icon="mail" title="No pending invites" body="Invite new people above." />
              )}
            </InsetGroup>
          </>
        )}
      </ScrollView>

      <Modal visible={inviteOpen} animationType="slide" transparent onRequestClose={() => setInviteOpen(false)}>
        <Pressable style={st.backdrop} onPress={() => setInviteOpen(false)}>
          <Pressable style={[st.sheet, { paddingBottom: Math.max(insets.bottom, 20) }]} onPress={() => {}}>
            <View style={st.header}>
              <Text style={font.heading}>Invite teammate</Text>
              <Pressable onPress={() => setInviteOpen(false)} hitSlop={10}>
                <Icon name="x" size={20} color={colors.muted} />
              </Pressable>
            </View>
            <TextInput
              value={email}
              onChangeText={setEmail}
              placeholder="teammate@company.com"
              placeholderTextColor={colors.subtle}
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
            <Button label="Send invitation" onPress={sendInvite} loading={q.invite.isPending} disabled={!email.trim().includes("@")} testID="team-invite-submit" />
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const st = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "flex-end" },
  sheet: { backgroundColor: colors.surface, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, padding: space.lg, gap: space.md },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  input: {
    color: colors.fg, fontSize: 15, minHeight: 44, paddingHorizontal: space.md,
    borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.elevated,
  },
});
