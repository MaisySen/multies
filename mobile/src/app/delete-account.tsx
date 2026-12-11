import { useState } from "react";
import { Alert, Platform, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GroupRow, InsetGroup } from "@/components/grouped";
import { warning } from "@/lib/haptics";
import { Button, Card, Field } from "@/components/ui";
import { useSession } from "@/lib/session";
import { CONFIRM_WORD, confirmTyped, deleteAccountMessage } from "@/lib/delete-account";
import { LINKS } from "@/config";
import { colors, font, space } from "@/theme";
import { ApiError } from "@/api/errors";
import { openInApp } from "@/lib/web-open";

/** In-app account deletion, which the App Store and Google Play both require. */
export default function DeleteAccount() {
  const insets = useSafeAreaInsets();
  const { deleteAccount, mode, me, signInWithIdp } = useSession();
  const [typed, setTyped] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [needsReauth, setNeedsReauth] = useState(false);
  const [busy, setBusy] = useState(false);
  const openOnWeb = () => openInApp(LINKS.deleteAccount);

  if (mode === "sample") {
    const leave = async () => { setBusy(true); try { await deleteAccount(); } finally { setBusy(false); } };
    return (
      <ScrollView contentContainerStyle={{ padding: space.lg, paddingBottom: insets.bottom + space.xxl, gap: space.lg }}>
        <Card style={{ gap: space.sm }}>
          <Text style={[font.heading, { fontSize: 18 }]}>There{"'"}s no account to delete</Text>
          <Text style={font.small} testID="sample-delete-note">You{"'"}re exploring sample data. Nothing about you is stored on Multies{"'"}s servers, so there is no account here to delete.</Text>
          <Text style={font.small}>With a real account, this screen deletes your login and the workspaces only you use, straight from the app.</Text>
        </Card>
        <Button variant="ghost" icon="log-out" label="Leave the sample workspace" onPress={leave} loading={busy} testID="leave-sample" />
        <Button variant="ghost" icon="external-link" label="Delete account on the web" onPress={openOnWeb} testID="delete-on-web" />
      </ScrollView>
    );
  }

  const hasPassword = (me?.user as { hasPassword?: boolean } | undefined)?.hasPassword !== false;
  const ready = confirmTyped(typed);
  const run = async () => {
    setError(null);
    setNeedsReauth(false);
    setBusy(true);
    try { await deleteAccount(hasPassword ? password : ""); }
    catch (e) {
      setError(deleteAccountMessage(e));
      if (e instanceof ApiError && e.code === "reauth_required") setNeedsReauth(true);
    }
    finally { setBusy(false); }
  };
  const reauthAndRetry = async () => {
    setBusy(true);
    try {
      await signInWithIdp("signin");
      setNeedsReauth(false);
      setError(null);
    } catch (e) {
      setError(deleteAccountMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const confirm = () => {
    warning();
    if (!ready) return setError(`Type ${CONFIRM_WORD} in capitals to confirm.`);
    if (Platform.OS === "web") return run();
    Alert.alert("Delete your account for good?", "This can't be undone.", [{ text: "Cancel", style: "cancel" }, { text: "Delete", style: "destructive", onPress: run }]);
  };

  return (
    <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl * 2, gap: space.lg }} keyboardShouldPersistTaps="handled">
      {/* R36: what goes, as an inset group with tiles, then the confirm fields. */}
      <InsetGroup header="What gets deleted" footer={"This can't be undone. Copies in backups expire within 30 days."}>
        <GroupRow icon="user" tile="red" label="Your login" sub={`${me?.user.email ? `${me.user.email}, ` : ""}your sessions and this phone's notifications.`} />
        <GroupRow icon="layers" tile="orange" label="Workspaces only you use" sub="With all of their mailboxes, mail, agents, tasks, projects, docs, contacts, time entries and meetings." />
        <GroupRow icon="users" tile="gray" label="Shared workspaces stay" sub="If you own a workspace other people use, make someone else an owner on the web first." />
      </InsetGroup>
      <View style={{ paddingHorizontal: space.lg, gap: space.lg }}>
      <Field label={`Type ${CONFIRM_WORD} to confirm`} value={typed} onChangeText={setTyped} autoCapitalize="characters" autoCorrect={false} testID="delete-confirm-word" />
      {hasPassword ? (
        <>
          <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" testID="delete-password" />
          <Text style={font.tiny}>Signed in with Google, Apple, or another provider? Leave the password empty.</Text>
        </>
      ) : (
        <Text style={font.tiny}>Signed in with an external provider. Confirm by typing {CONFIRM_WORD} above.</Text>
      )}
      {error ? <Text style={{ color: colors.bad }} accessibilityRole="alert" testID="delete-error">{error}</Text> : null}
      {needsReauth ? (
        <Button variant="secondary" icon="shield" label="Sign in again to verify" onPress={reauthAndRetry} loading={busy} testID="reauth-delete" />
      ) : null}
      <Button variant="danger" icon="user-x" label="Delete my account" onPress={confirm} loading={busy} disabled={!ready} testID="confirm-delete" />
      <Button variant="ghost" icon="external-link" label="Delete account on the web" onPress={openOnWeb} testID="delete-on-web" />
      </View>
    </ScrollView>
  );
}
