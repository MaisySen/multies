/**
 * MPAR5: Account Security, Two-Step Sign-In (Auth0 MFA), Passkeys, and Signed-in Devices.
 * Complements mobile/src/app/security.tsx (Device App Lock / Face ID / PIN).
 */
import { Alert, RefreshControl, ScrollView, Text, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Banner, Button, Card, Loading } from "@/components/ui";
import { GroupRow, InsetGroup } from "@/components/grouped";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { useAccountSecurity } from "@/lib/mpar5-queries";
import { openWeb } from "@/lib/web-open";
import { useWebReturn } from "@/lib/web-return";
import { ACCOUNT_WEB_PATH, TWO_STEP_WEB_PATH } from "@/lib/two-step";
import { shortDate } from "@/lib/format";
import { success, tick, warning } from "@/lib/haptics";
import { ApiError } from "@/api/errors";
import { colors, font, space } from "@/theme";

export default function SecurityDevicesScreen() {
  const insets = useSafeAreaInsets();
  const { mfa, sessions, passkeys, enrollMfa, removeMfaMethod, revokeSession } = useAccountSecurity();
  const header = <ScreenHeader title="Security & Devices" />;
  // Login fix (part 5): two step and passkeys change on the web page, so read them again when the person comes back
  // from it (or to the app from anywhere).
  const openAndWatch = useWebReturn(() => { void mfa.refetch(); void passkeys.refetch(); });
  const addPasskey = () => { tick(); void openAndWatch(() => openWeb(TWO_STEP_WEB_PATH)); };

  if (mfa.isError && sessions.isError) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }} testID="security-devices-error">
        {header}
        <Problem q={mfa} what="Security" testID="security-devices" />
      </View>
    );
  }

  const m = mfa.data;
  const deviceList = sessions.data ?? [];
  const pkList = passkeys.data ?? [];

  const startEnroll = () => {
    tick();
    enrollMfa.mutate(undefined, {
      onSuccess: (res) => {
        const url = res.ticketUrl || res.fallbackStepUpUrl;
        if (url) void openAndWatch(() => openWeb(url));
        else success();
      },
      onError: (e) => {
        // Login fix (part 5): adding a sign in method needs a sign in from the last 15 minutes. The web account page
        // asks for one and carries on, so offer that instead of the server's wording.
        if (e instanceof ApiError && e.code === "reauth_required") {
          Alert.alert("Sign in again first", "For your safety, Multies asks for a fresh sign in before adding a sign in method. Open your account page, sign in there, and carry on.", [
            { text: "Not now", style: "cancel" },
            { text: "Open account page", onPress: () => { void openAndWatch(() => openWeb(ACCOUNT_WEB_PATH)); } },
          ]);
          return;
        }
        Alert.alert("Couldn't start enrollment", e.message);
      },
    });
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="security-devices-screen">
      {header}
      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl, gap: space.md }}
        refreshControl={
          <RefreshControl
            refreshing={mfa.isRefetching || sessions.isRefetching || passkeys.isRefetching}
            onRefresh={() => { tick(); void mfa.refetch(); void sessions.refetch(); void passkeys.refetch(); }}
            tintColor={colors.brand}
          />
        }
      >
        <InsetGroup header="App Privacy">
          <GroupRow
            icon="lock"
            tile="green"
            label="App Lock (Biometrics & PIN)"
            chevron
            onPress={() => router.push("/security" as never)}
            testID="sec-app-lock-row"
          />
        </InsetGroup>

        {mfa.isPending && sessions.isPending ? (
          <Loading label="Loading security status" rows={4} variant="task" />
        ) : (
          <>
            {mfa.isError ? <Banner tone="warn" icon="alert-circle" text="Couldn't load two-step sign-in status." /> : null}
            {passkeys.isError && !(passkeys.error instanceof ApiError && passkeys.error.status === 404) ? <Banner tone="warn" icon="alert-circle" text="Couldn't load passkeys." /> : null}
            {sessions.isError ? <Banner tone="warn" icon="alert-circle" text="Couldn't load signed-in devices." /> : null}
            <View testID="sec-mfa-card">
            <Card style={{ marginHorizontal: space.lg, gap: space.sm }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Text style={font.headline}>Two-step sign-in</Text>
                <Badge label={m?.enrolled ? "Enrolled" : "Not enrolled"} tone={m?.enrolled ? "ok" : "warn"} />
              </View>
              <Text style={font.small}>
                {m?.sessionMfaVerified ? "This session verified with two-step sign-in." : "Verify or manage your authenticator and recovery methods."}
              </Text>
              <Button label={m?.enrolled ? "Add / update method" : "Enable two-step sign-in"} variant="secondary" icon="shield"
                onPress={startEnroll} loading={enrollMfa.isPending} testID="sec-mfa-enroll" />
            </Card>
            </View>

            {m?.methods.length ? (
              <InsetGroup header="Two-Step Methods">
                {m.methods.map((method) => (
                  <GroupRow
                    key={method.id}
                    icon="key"
                    tile="indigo"
                    label={method.name || method.type}
                    sub={method.createdAt ? `Added ${shortDate(method.createdAt)}` : method.type}
                    chevron={false}
                    right={<Text style={{ color: colors.bad, fontSize: 15, fontWeight: "600" }}>Remove</Text>}
                    onPress={() => {
                      warning();
                      Alert.alert("Remove method?", method.name || method.type, [
                        { text: "Keep", style: "cancel" },
                        {
                          text: "Remove",
                          style: "destructive",
                          onPress: () => removeMfaMethod.mutate(method.id, { onError: (e) => Alert.alert("Step-up required", e.message) }),
                        },
                      ]);
                    }}
                  />
                ))}
              </InsetGroup>
            ) : null}

            <InsetGroup header={`Passkeys (${pkList.length})`}>
              {pkList.length ? (
                pkList.map((pk) => (
                  <GroupRow
                    key={pk.id}
                    icon="key"
                    tile="purple"
                    label={pk.name}
                    sub={pk.lastUsedAt ? `Last used ${shortDate(pk.lastUsedAt)}` : `Added ${shortDate(pk.createdAt)}`}
                    value={pk.device ?? (pk.backedUp ? "Synced" : "Passkey")}
                  />
                ))
              ) : (
                <View style={{ padding: space.lg }}>
                  <Text style={font.small}>No passkeys registered yet.</Text>
                </View>
              )}
              <GroupRow
                icon="plus"
                tile="purple"
                label="Add a passkey"
                sub="Face ID, fingerprint or device PIN. The page may ask you to sign in again first."
                onPress={addPasskey}
                testID="sec-passkey-add"
              />
            </InsetGroup>

            <InsetGroup header={`Signed-in Devices (${deviceList.length})`}>
              {deviceList.map((ses) => (
                <GroupRow
                  key={ses.id}
                  icon="smartphone"
                  tile={ses.current ? "green" : "gray"}
                  label={ses.userAgent || "Unknown device"}
                  sub={`${ses.ipAddress || "Unknown IP"} · Active ${shortDate(ses.updatedAt)}`}
                  value={ses.current ? "This device" : undefined}
                  chevron={false}
                  right={!ses.current ? <Text style={{ color: colors.bad, fontSize: 15, fontWeight: "600" }}>Sign out</Text> : undefined}
                  onPress={
                    ses.current
                      ? undefined
                      : () => {
                          warning();
                          Alert.alert("Sign out this device?", ses.userAgent || ses.id, [
                            { text: "Cancel", style: "cancel" },
                            {
                              text: "Sign out",
                              style: "destructive",
                              onPress: () => revokeSession.mutate(ses.id, { onError: (e) => Alert.alert("Error", e.message) }),
                            },
                          ]);
                        }
                  }
                  testID={`sec-session-${ses.id}`}
                />
              ))}
            </InsetGroup>
          </>
        )}
      </ScrollView>
    </View>
  );
}
