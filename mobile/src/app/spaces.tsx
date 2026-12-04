/**
 * MPAR5: Team Spaces directory. Lists every space with member/project/channel/goal counts.
 */
import { RefreshControl, ScrollView, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { EmptyState, Loading } from "@/components/ui";
import { GroupRow, InsetGroup } from "@/components/grouped";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { Hero, m4s } from "@/components/m4-ui";
import { tick } from "@/lib/haptics";
import { useSpaces } from "@/lib/mpar5-queries";
import { colors, space } from "@/theme";

function countLabel(n: number, one: string, many: string = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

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
        {q.isPending ? (
          <Loading label="Loading spaces" rows={4} variant="task" />
        ) : !spaces.length ? (
          <EmptyState icon="users" title="No Team Spaces yet" body="Spaces created for departments appear here with their projects and channels." />
        ) : (
          <>
            <View style={{ paddingHorizontal: space.lg, paddingTop: space.sm }}>
              <Hero
                title={`${spaces.length} ${spaces.length === 1 ? "Space" : "Spaces"}`}
                subtitle="Departments and squads with their own projects, channels, mailboxes, and goals."
                testID="spaces-hero"
              />
            </View>
            <InsetGroup header="All Spaces">
              {spaces.map((s) => (
                <GroupRow
                  key={s.unit.id}
                  icon="users"
                  tile="indigo"
                  label={s.unit.name}
                  sub={`${countLabel(s.counts.projects, "project")} · ${countLabel(s.counts.channels, "channel")} · ${countLabel(s.counts.members, "person", "people")}${s.counts.goals ? ` · ${countLabel(s.counts.goals, "goal")}` : ""}${s.unit.description ? ` · ${s.unit.description}` : ""}`}
                  value={s.isLead ? "Lead" : s.isMember ? "Member" : undefined}
                  chevron
                  onPress={() => { tick(); router.push(`/space/${s.unit.id}` as never); }}
                  testID={`space-row-${s.unit.id}`}
                />
              ))}
            </InsetGroup>
          </>
        )}
      </ScrollView>
    </View>
  );
}
