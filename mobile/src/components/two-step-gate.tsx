/**
 * Login fix, part 5 (phone app, passkey route): the full screen two step check.
 *
 * Shown over the whole app while /account/me says mfa.blocked. A 403 mfa_required from any request asks /account/me
 * again (lib/two-step.ts decides when), and never signs anyone out (lib/auth-keep.ts). The main button opens the signed
 * in web account page at its passkeys section in the in-app browser, where the person adds a Multies passkey (the page
 * may ask them to sign in again first: adding any passkey needs a sign in from the last 15 minutes). When that page
 * closes or the app comes back, /account/me is asked once: cleared closes this screen and reloads what failed, so the
 * person is back where they were; still blocked stays put with one calm line naming the account the passkey must go
 * on. Nothing here reopens the page by itself.
 *
 * Pieces:
 * - TwoStepProvider: the state and actions, wrapping the navigator in the root layout so every screen can reach them.
 * - TwoStepOverlay: the screen over the app. A plain absolute View, not a Modal, so App Lock (mounted after it) covers it.
 * - withTwoStepCover: wraps each native modal screen's export. On iOS those screens are presented above the root view,
 *   where the overlay can't reach, so the same screen shows inside the modal instead. The modal stays mounted
 *   underneath, so what the person typed is still there afterwards. On Android modals live inside the app's own view
 *   and the overlay covers them.
 *
 * Emailed codes come later with their server change; this screen offers only what works today.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { AccessibilityInfo, Alert, BackHandler, Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQueryClient } from "@tanstack/react-query";
import type { Me } from "@/api/types";
import { Button } from "@/components/ui";
import { TintIcon } from "@/components/m4-ui";
import { tr } from "@/i18n";
import { commandQueue } from "@/lib/command-queue";
import { useSession } from "@/lib/session";
import { STALE_AFTER_CLEAR_MS, STALE_AUTH_RETRY_MS, TWO_STEP_WEB_PATH, createRecheck, mfaBlocked, onMfaRequired, type CheckReason } from "@/lib/two-step";
import { openWebPage } from "@/lib/web-open";
import { useWebReturn } from "@/lib/web-return";
import { colors, font, space } from "@/theme";

type NoticeKind = "still" | "failed";
/** The line under the buttons belongs to the /account/me answer it was about: a newer answer hides it. */
type Notice = { kind: NoticeKind; about: Me | null } | null;

/** What the check screen shows and does. Null while nothing blocks this session. */
interface GateModel {
  workspace: string | null;
  email: string | null;
  notice: string | null;
  checking: boolean;
  opening: boolean;
  leaving: boolean;
  onPasskey: () => void;
  onCheck: () => void;
  onSignOut: () => void;
}

const GateContext = createContext<GateModel | null>(null);

/**
 * Listens for mfa_required and holds the check's state while two step blocks this session. Wraps the navigator.
 * `staleRetryMs` is only for tests (the follow up reload after a stale 403, see STALE_AUTH_RETRY_MS).
 */
export function TwoStepProvider({ children, staleRetryMs = STALE_AUTH_RETRY_MS }: { children: ReactNode; staleRetryMs?: number }) {
  const { status, mode, me, transport, refreshMe, signOut } = useSession();
  const qc = useQueryClient();
  const live = status === "signedIn" && mode === "live";
  const blocked = live && mfaBlocked(me);

  const [notice, setNotice] = useState<Notice>(null);
  const [checking, setChecking] = useState(false);
  const [opening, setOpening] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const refreshRef = useRef(refreshMe);
  const meRef = useRef(me);
  const blockedRef = useRef(blocked);
  const liveRef = useRef(live);
  useEffect(() => { refreshRef.current = refreshMe; meRef.current = me; blockedRef.current = blocked; liveRef.current = live; });

  const recheck = useMemo(() => createRecheck<Me | null>(), []);
  const reloadFailed = useCallback(() => qc.invalidateQueries({ predicate: (q) => q.state.status === "error" }), [qc]);

  // A stale 403 soon after the screen closed: one more reload of what failed, once that server cache has passed.
  const clearedAt = useRef(Number.NEGATIVE_INFINITY);
  const followUp = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelFollowUp = useCallback(() => {
    if (followUp.current) clearTimeout(followUp.current);
    followUp.current = null;
  }, []);
  const scheduleFollowUp = useCallback(() => {
    if (followUp.current || Date.now() - clearedAt.current > STALE_AFTER_CLEAR_MS) return;
    followUp.current = setTimeout(() => {
      followUp.current = null;
      if (liveRef.current && !blockedRef.current) void reloadFailed();
    }, staleRetryMs);
  }, [reloadFailed, staleRetryMs]);
  useEffect(() => { if (!live) cancelFollowUp(); }, [live, cancelFollowUp]);
  useEffect(() => cancelFollowUp, [cancelFollowUp]);

  const check = useCallback(async (reason: CheckReason) => {
    const running = recheck(reason, blockedRef.current, () => refreshRef.current());
    if (!running) return;
    // A tap or a closed page gets an answer on screen; a 403 or a plain return to the app stays quiet.
    const speak = reason === "manual" || reason === "browser";
    const shown = reason !== "signal";
    if (shown) setChecking(true);
    try {
      const who = await running;
      if (speak) setNotice(mfaBlocked(who) ? { kind: "still", about: who } : null);
      if (reason === "signal" && who && !mfaBlocked(who)) scheduleFollowUp();
    } catch {
      if (speak) setNotice({ kind: "failed", about: meRef.current });
    } finally {
      if (shown) setChecking(false);
    }
  }, [recheck, scheduleFollowUp]);

  // Any request answering 403 mfa_required.
  useEffect(() => {
    if (!live) return;
    return onMfaRequired(() => { void check("signal"); });
  }, [live, check]);

  // The page closing (iOS) or the app coming back from the background (both; Android's only signal). Closing the page
  // part way through its extra sign in is the same: one check, nothing reopened.
  const openAndWatch = useWebReturn((why) => { if (blockedRef.current) void check(why); }, blocked);

  // Cleared: reload what failed while blocked, so the screens underneath show their data again.
  const wasBlocked = useRef(blocked);
  useEffect(() => {
    const before = wasBlocked.current;
    wasBlocked.current = blocked;
    if (!before || blocked || !live) return;
    clearedAt.current = Date.now();
    void reloadFailed();
  }, [blocked, live, reloadFailed]);

  // Android back would move the screens hidden underneath; while the check is up it does nothing.
  useEffect(() => {
    if (!blocked || Platform.OS !== "android") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => true);
    return () => sub.remove();
  }, [blocked]);

  const email = me?.user.email ?? null;
  const shownNotice = notice && notice.about === me ? notice : null;
  const noticeText = shownNotice ? (shownNotice.kind === "still" ? tr("m.twostep.still", { email: email ?? "" }) : tr("m.twostep.failed")) : null;
  // VoiceOver reads the new line once per answer (Android reads it through the line's live region).
  useEffect(() => {
    if (Platform.OS === "ios" && shownNotice && noticeText) AccessibilityInfo.announceForAccessibility(noticeText);
  }, [shownNotice]); // eslint-disable-line react-hooks/exhaustive-deps

  const openPasskeyPage = async () => {
    if (opening) return;
    setOpening(true);
    try {
      await openAndWatch(() => openWebPage(transport, TWO_STEP_WEB_PATH));
    } finally {
      setOpening(false);
    }
  };

  const leave = async () => {
    // Changes waiting to send are cleared by a sign out: say how many, as a workspace switch does.
    const waiting = (await commandQueue()?.load().catch(() => null))?.length ?? 0;
    const go = () => { setLeaving(true); signOut().catch(() => {}).finally(() => setLeaving(false)); };
    if (Platform.OS === "web") { go(); return; }
    const body = tr("m.settings.mail_and_tasks_saved_on_this_phone_are_removed_w");
    Alert.alert(tr("m.settings.sign_out"), waiting > 0 ? `${body} ${tr("m.twostep.sign_out_loses", { count: waiting })}` : body, [
      { text: tr("m.settings.cancel"), style: "cancel" },
      { text: tr("m.settings.sign_out_2"), style: "destructive", onPress: go },
    ]);
  };

  const model: GateModel | null = blocked ? {
    workspace: me?.organization?.name ?? null,
    email,
    notice: noticeText,
    checking,
    opening,
    leaving,
    onPasskey: () => { void openPasskeyPage(); },
    onCheck: () => { void check("manual"); },
    onSignOut: () => { void leave(); },
  } : null;
  return <GateContext.Provider value={model}>{children}</GateContext.Provider>;
}

/** The check screen over the whole app (root layout, before App Lock). */
export function TwoStepOverlay() {
  const model = useContext(GateContext);
  return model ? <TwoStepGate {...model} /> : null;
}

/** Inside a native modal screen on iOS, where the overlay can't reach. */
function TwoStepModalCover() {
  const model = useContext(GateContext);
  const show = !!model && Platform.OS === "ios";
  useEffect(() => { if (show) Keyboard.dismiss(); }, [show]);
  return show && model ? <TwoStepGate {...model} /> : null;
}

type Covered<P> = ComponentType<P> & { twoStepCovered: true };

/** Wraps a modal screen's default export so the check can show inside it (see the note at the top). */
export function withTwoStepCover<P extends object>(Screen: ComponentType<P>): Covered<P> {
  function TwoStepCovered(props: P) {
    return (
      <View style={s.fill}>
        <Screen {...props} />
        <TwoStepModalCover />
      </View>
    );
  }
  TwoStepCovered.displayName = `withTwoStepCover(${Screen.displayName || Screen.name || "Screen"})`;
  return Object.assign(TwoStepCovered, { twoStepCovered: true as const });
}

/** The provider with its overlay, for a tree that has no modal screens (tests). */
export function TwoStepHost({ staleRetryMs }: { staleRetryMs?: number } = {}) {
  return <TwoStepProvider staleRetryMs={staleRetryMs}><TwoStepOverlay /></TwoStepProvider>;
}

export function TwoStepGate({ workspace, email, notice, checking, opening, leaving, onPasskey, onCheck, onSignOut }: GateModel) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[StyleSheet.absoluteFill, s.screen]} testID="two-step-gate" accessibilityViewIsModal>
      <ScrollView contentContainerStyle={[s.content, { paddingTop: insets.top + space.xxl, paddingBottom: insets.bottom + space.lg }]} keyboardShouldPersistTaps="handled">
        <View style={s.top}>
          <TintIcon icon="shield" color={colors.brand} size={64} />
          <Text style={[font.heading, s.center]} accessibilityRole="header">{tr("m.twostep.title")}</Text>
          <Text style={[font.body, s.center]}>{workspace ? tr("m.twostep.body_named", { workspace }) : tr("m.twostep.body")}</Text>
          <Text style={[font.small, s.center]}>{tr("m.twostep.how")}</Text>
        </View>
        <View style={s.actions}>
          <Button label={tr("m.twostep.use_passkey")} icon="key" onPress={onPasskey} loading={opening} disabled={leaving} testID="two-step-passkey" />
          <Button label={tr("m.twostep.check_again")} variant="secondary" onPress={onCheck} loading={checking} disabled={leaving} testID="two-step-check" />
          {notice ? <Text style={[font.small, s.center]} accessibilityLiveRegion="polite" testID="two-step-notice">{notice}</Text> : null}
        </View>
        <View style={s.foot}>
          {email ? <Text style={[font.small, s.center]} numberOfLines={1}>{tr("m.account.email_line", { email })}</Text> : null}
          <Pressable onPress={onSignOut} disabled={leaving} accessibilityRole="button" accessibilityState={{ disabled: leaving }} hitSlop={12} testID="two-step-sign-out">
            <Text style={s.link}>{tr("common.sign_out")}</Text>
          </Pressable>
        </View>
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  screen: { backgroundColor: colors.bg },
  content: { flexGrow: 1, justifyContent: "space-between", paddingHorizontal: space.xl, gap: space.xl },
  top: { alignItems: "center", gap: space.md },
  actions: { gap: space.md, width: "100%", maxWidth: 420, alignSelf: "center" },
  foot: { alignItems: "center", gap: space.md },
  center: { textAlign: "center" },
  link: { color: colors.brand, fontSize: 15, fontWeight: "600", textAlign: "center" },
});
