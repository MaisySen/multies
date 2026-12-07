/**
 * MPAR5: AI Control Center. Toggle Workspace AI trust switch, pause individual AI agents/routines,
 * or emergency-pause all AI activity.
 */
import { Alert, RefreshControl, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Banner, Button, Card, EmptyState, Loading } from "@/components/ui";
import { GroupRow, InsetGroup } from "@/components/grouped";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { success, tick, warning } from "@/lib/haptics";
import { useAiControl } from "@/lib/mpar5-queries";
import { ApiError } from "@/api/errors";
import { colors, font, space } from "@/theme";

export default function AiControlScreen() {
  const insets = useSafeAreaInsets();
  const { control, trust, setTrust, toggleItem, pauseAll } = useAiControl();
  const header = <ScreenHeader title="AI Control" />;

  if (control.isError && trust.isError) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }} testID="ai-control-error">
        {header}
        <Problem q={control} what="AI Control" testID="ai-control" />
      </View>
    );
  }

  const c = control.data;
  const t = trust.data;

  const confirmPauseAll = () => {
    warning();
    Alert.alert(
      "Pause all AI automations and agents?",
      "Every active agent, routine, and webhook trigger will be paused.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Pause all AI",
          style: "destructive",
          onPress: () =>
            pauseAll.mutate(undefined, {
              onSuccess: () => success(),
              onError: (e) => Alert.alert("Couldn't pause all AI", e.message),
            }),
        },
      ],
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="ai-control-screen">
      {header}
      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl, gap: space.md }}
        refreshControl={
          <RefreshControl
            refreshing={control.isRefetching || trust.isRefetching}
            onRefresh={() => { tick(); void control.refetch(); void trust.refetch(); }}
            tintColor={colors.brand}
          />
        }
      >
        {trust.isError && !(trust.error instanceof ApiError && trust.error.status === 404) ? (
          <Banner tone="warn" icon="alert-circle" text="Couldn't load Workspace AI switch." />
        ) : null}
        {control.isError ? <Banner tone="warn" icon="alert-circle" text="Couldn't load AI inventory." /> : null}
        {t ? (
          <InsetGroup header="Workspace AI Trust">
            <GroupRow
              icon="sparkle"
              tile="purple"
              label="Workspace AI"
              sub={t.provider ? `Provider: ${t.provider}${t.region ? ` (${t.region})` : ""}` : undefined}
              toggle={
                t.canManage
                  ? {
                      value: t.enabled,
                      onChange: (next) => {
                        tick();
                        setTrust.mutate(next, { onError: (e) => Alert.alert("Couldn't update AI switch", e.message) });
                      },
                    }
                  : undefined
              }
              value={!t.canManage ? (t.enabled ? "On" : "Off") : undefined}
              testID="ai-trust-toggle"
            />
          </InsetGroup>
        ) : null}

        {control.isPending ? (
          <Loading label="Loading AI controls" rows={4} variant="task" />
        ) : !c ? null : (
          <>
            <Card style={{ marginHorizontal: space.lg, gap: space.sm }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Text style={font.headline}>Live AI Inventory</Text>
                <Badge label={`${c.counts.active} active / ${c.counts.paused} paused`} tone={c.counts.active > 0 ? "ok" : "neutral"} />
              </View>
              {c.canManage && c.counts.active > 0 ? (
                <Button label="Pause all AI" variant="danger" icon="pause" onPress={confirmPauseAll} loading={pauseAll.isPending} testID="ai-pause-all" />
              ) : null}
            </Card>

            {!c.items.length ? (
              <EmptyState icon="shield" title="Nothing running" body="Agents, routines, API keys, and OAuth apps appear here." />
            ) : (
              <InsetGroup header="Active & Paused Items">
                {c.items.map((item) => (
                  <GroupRow
                    key={`${item.kind}-${item.id}`}
                    icon={item.kind === "ai_routine" ? "clock" : "bot"}
                    tile={item.active ? "green" : "gray"}
                    label={item.name}
                    sub={item.scope || item.subtitle}
                    toggle={
                      c.canManage && item.pauseMode === "toggle"
                        ? {
                            value: item.active,
                            onChange: (next) => {
                              tick();
                              toggleItem.mutate(
                                { id: item.id, kind: item.kind, active: next },
                                { onError: (e) => Alert.alert("Couldn't toggle item", e.message) },
                              );
                            },
                          }
                        : undefined
                    }
                    value={!(c.canManage && item.pauseMode === "toggle") ? (item.active ? "Active" : "Paused") : undefined}
                    testID={`ai-item-${item.id}`}
                  />
                ))}
              </InsetGroup>
            )}
          </>
        )}
      </ScrollView>
    </View>
  );
}
