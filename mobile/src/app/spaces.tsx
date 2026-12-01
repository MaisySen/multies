/**
 * MPAR5: Team Spaces directory. Lists every space with member/project/channel/goal counts.
 */
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, EmptyState, Loading } from "@/components/ui";
import { GroupRow, InsetGroup } from "@/components/grouped";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { Hero, m4s } from "@/components/m4-ui";
import { tick } from "@/lib/haptics";
import { useSpaces } from "@/lib/mpar5-queries";
import { colors, font, space } from "@/theme";

export default function SpacesScreen() {
  const insets = useSafeAreaInsets();
  const q = useSpaces();
  const header = <ScreenHeader title="Team Spaces" />;

  if (q.isError) {
    return (
      <View style={m4s.screen} testID="spaces-error">
        {header}
        <Problem q={q} what="Team Spaces" testID="spaces" />
      </View>
    );
  }

  const spaces = q.data ?? [];

  return (
    <View style={m4s.screen} testID="spaces-screen">
      {header}
      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl, gap: space.md }}
        refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => { tick(); q.refetch(); }} tintColor={colors.brand} />}
      >
        <View style={{ paddingHorizontal: space.lg, paddingTop: space.sm }}>
          <Hero
            title={`${spaces.length} ${spaces.length === 1 ? "Space" : "Spaces"}`}
            subtitle="Departments and squads with their own projects, channels, mailboxes, and goals."
            testID="spaces-hero"
          />
        </View>
        {q.isPending ? (
          <Loading label="Loading spaces" rows={4} variant="task" />
        ) : !spaces.length ? (
          <EmptyState icon="users" title="No Team Spaces yet" body="Spaces created for departments appear here with their projects and channels." />
        ) : (
          <InsetGroup header="All Spaces">
            {spaces.map((s) => (
              <GroupRow
                key={s.unit.id}
                icon="users"
                tile="indigo"
                label={s.unit.name}
                sub={`${s.counts.projects} projects | ${s.counts.channels} channels | ${s.counts.members} people`}
                value={s.isLead ? "Lead" : s.isMember ? "Member" : undefined}
                chevron
                onPress={() => { tick(); router.push(`/space/${s.unit.id}` as never); }}
                testID={`space-row-${s.unit.id}`}
              />
            ))}
          </InsetGroup>
        )}
        {spaces.some((s) => s.unit.description) ? (
          <View style={st.notes}>
            {spaces.map((s) =>
              s.unit.description ? (
                <View key={`${s.unit.id}-desc`} style={st.noteCard}>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <Text style={font.headline}>{s.unit.name}</Text>
                    <Badge label={`${s.counts.goals} goals`} tone="brand" />
                  </View>
                  <Text style={font.small}>{s.unit.description}</Text>
                </View>
              ) : null,
            )}
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

const st = StyleSheet.create({
  notes: { paddingHorizontal: space.lg, gap: space.sm },
  noteCard: { backgroundColor: colors.surface, borderRadius: 14, padding: space.md, gap: 4 },
});
