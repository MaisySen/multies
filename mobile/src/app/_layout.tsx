import { useEffect, useRef, useState } from "react";
import { shouldRetry } from "@/lib/retry";
import { Appearance, Linking, Platform, View } from "react-native";
import { Stack, router, usePathname } from "expo-router";
import { StatusBar } from "expo-status-bar";
import * as SplashScreen from "expo-splash-screen";
import * as Notifications from "expo-notifications";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { SessionProvider, useSession } from "@/lib/session";
import { configureNotifications } from "@/lib/push";
import { extractPushData, routeForPush } from "@/lib/push-events";
import "@/lib/push-task";
import { SAMPLE_ONLY } from "@/config";
import { tr } from "@/i18n";
import { colors, scheme, mode as themeMode } from "@/theme";
import { useReduceMotion } from "@/lib/motion";
import { LaunchCurtain } from "@/components/launch-curtain";
import { HeldSendBar } from "@/components/held-send-bar";
import { OtaProvider, recordOtaScreen } from "@/lib/ota/provider";
import { AppErrorBoundary } from "@/components/error-boundary";
import { LockScreen, PrivacyCover } from "@/components/lock-screen";
import { LockOffer } from "@/components/lock-offer";
import { useAppLock } from "@/lib/app-lock";
import { QuickActionsHost, QuickToastHost } from "@/components/quick-actions";
import { TwoStepOverlay, TwoStepProvider } from "@/components/two-step-gate";
import { mfaBlocked } from "@/lib/two-step";
import { shouldClearQueryCache, type SessionCacheSnapshot } from "@/lib/session-cache";
import { routeForSharedLeadUrl } from "@/lib/share-intent-capture";

export { shouldClearQueryCache, type SessionCacheSnapshot };
export const unstable_settings = { initialRouteName: "(tabs)" };

// MPAR2: a fixed Light or Dark choice also sets the phone's own controls (keyboard, alerts) for this app. Fails soft.
if (themeMode !== "system") { try { Appearance.setColorScheme?.(scheme); } catch { /* older runtime */ } }

SplashScreen.preventAutoHideAsync().catch(() => {});
if (Platform.OS !== "web") configureNotifications();

export default function RootLayout() {
  const [client] = useState(() => new QueryClient({
    defaultOptions: { queries: { retry: shouldRetry, staleTime: 15_000 } },
  }));
  return (
    <View style={{ flex: 1 }}>
    <SafeAreaProvider>
      <QueryClientProvider client={client}>
        <SessionProvider initialMode={SAMPLE_ONLY && process.env.EXPO_PUBLIC_AUTO_SAMPLE === "1" ? "sample" : undefined}>
          <StatusBar style={scheme === "light" ? "dark" : "light"} />
          <OtaProvider>
            <AppErrorBoundary>
              <Navigator client={client} />
            </AppErrorBoundary>
          </OtaProvider>
        </SessionProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
    </View>
  );
}

const useSafePathname = typeof usePathname === "function" ? usePathname : () => "";

function Navigator({ client }: { client: QueryClient }) {
  const { status, mode, me } = useSession();
  const pathname = useSafePathname();
  const reduceMotion = useReduceMotion();
  // M4: Lock Multies (Face ID, fingerprint or PIN), set in Settings > Security.
  const lock = useAppLock(status === "signedIn");

  const prevStatusRef = useRef(status);
  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = status;
    if (prev !== "twoFactor" && status === "twoFactor" && pathname !== "/two-factor") {
      router.replace("/two-factor" as never);
    }
  }, [status, pathname]);
  useEffect(() => { if (pathname) recordOtaScreen(pathname); }, [pathname]);
  useEffect(() => { if (status !== "loading") SplashScreen.hideAsync().catch(() => {}); }, [status]);
  // Never show one account's data to another session, without destroying initial hydration queries.
  const orgId = me?.organization?.id ?? null;
  const prevCacheRef = useRef<SessionCacheSnapshot>({ status, mode, orgId });
  useEffect(() => {
    const prev = prevCacheRef.current;
    const next: SessionCacheSnapshot = { status, mode, orgId };
    prevCacheRef.current = next;
    const action = shouldClearQueryCache(prev, next);
    if (action === "clear") client.clear();
    else if (action === "reset") void client.resetQueries();
  }, [status, mode, orgId, client]);

  // Tapping a notification opens the screen it is about: a local one carries its url, a server
  // push carries { type, id }. A tap that launched the app is read once sign in is restored.
  useEffect(() => {
    if (Platform.OS === "web" || status !== "signedIn") return;
    const open = (r: Notifications.NotificationResponse | null) => {
      if (!r) return;
      const data = r.notification.request.content.data as Record<string, unknown> | undefined;
      const push = extractPushData(data) ?? extractPushData(r.notification.request.trigger);
      const url = typeof data?.url === "string" ? data.url : push ? routeForPush(push) : null;
      if (url && url.startsWith("/")) router.push(url as never);
    };
    Notifications.getLastNotificationResponseAsync().then((r) => { open(r); Notifications.clearLastNotificationResponseAsync?.().catch(() => {}); }).catch(() => {});
    const sub = Notifications.addNotificationResponseReceivedListener(open);
    return () => sub.remove();
  }, [status]);

  // Route incoming OS Share Sheet & tel:/vCard deep links directly into Quick Add & Send.
  useEffect(() => {
    if (Platform.OS === "web" || status !== "signedIn") return;
    const handleShareUrl = (url: string | null | undefined) => {
      const target = routeForSharedLeadUrl(url);
      if (target) router.push(target as never);
    };
    Linking.getInitialURL().then(handleShareUrl).catch(() => {});
    const sub = Linking.addEventListener("url", (event) => handleShareUrl(event.url));
    return () => sub.remove();
  }, [status]);

  const signedIn = status === "signedIn";
  // Login fix (part 5): the workspace needs two step sign in this session hasn't done; the check screen is up.
  const twoStep = signedIn && mode === "live" && mfaBlocked(me);
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
    {status === "loading" ? null : (
    <TwoStepProvider>
    {/* Login fix (part 5): while the two step check is up, TalkBack and VoiceOver skip the app underneath it. */}
    <View style={{ flex: 1 }} testID="app-content" importantForAccessibility={twoStep ? "no-hide-descendants" : "auto"} accessibilityElementsHidden={twoStep}>
    <Stack screenOptions={{
      headerStyle: { backgroundColor: colors.bg }, headerTintColor: colors.fg, headerTitleStyle: { color: colors.fg },
      contentStyle: { backgroundColor: colors.bg }, headerShadowVisible: false, headerBackButtonDisplayMode: "minimal",
      animation: reduceMotion ? "none" : Platform.OS === "ios" ? "default" : "ios_from_right",
    }}>
      <Stack.Protected guard={!signedIn}>
        <Stack.Screen name="sign-in" options={{ headerShown: false }} />
        <Stack.Screen name="two-factor" options={{ title: "Two step sign in" }} />
      </Stack.Protected>
      <Stack.Protected guard={signedIn}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="thread/[id]" options={{ headerShown: false, title: "" }} />
        <Stack.Screen name="compose" options={{ presentation: "modal", title: "New message" }} />
        <Stack.Screen name="search" options={{ title: "Search" }} />
        <Stack.Screen name="approval/[id]" options={{ title: "Review message" }} />
        <Stack.Screen name="task/[id]" options={{ title: "Task" }} />
        <Stack.Screen name="task/new" options={{ presentation: "modal", title: "New task" }} />
        <Stack.Screen name="meetings" options={{ headerLargeTitle: true, headerLargeTitleShadowVisible: false, headerLargeTitleStyle: { color: colors.fg }, title: tr("m.m3x.meetings") }} />
        <Stack.Screen name="portfolio" options={{ headerLargeTitle: true, headerLargeTitleShadowVisible: false, headerLargeTitleStyle: { color: colors.fg }, title: "Portfolio" }} />
        <Stack.Screen name="workspaces" options={{ headerLargeTitle: true, headerLargeTitleShadowVisible: false, headerLargeTitleStyle: { color: colors.fg }, title: "Workspaces" }} />
        {/* 1.10.6: Social keeps a fixed standard header (no large title): its parts and filters are pinned under it and
            only the list below scrolls, so nothing slides under the header. See __tests__/social-1106.test.tsx. */}
        <Stack.Screen name="social" options={{ headerLargeTitle: false, title: "Social" }} />
        <Stack.Screen name="social-inbox/[id]" options={{ headerLargeTitle: false, title: "Conversation" }} />
        <Stack.Screen name="social-post/[id]" options={{ headerLargeTitle: false, title: "Post" }} />
        <Stack.Screen name="social-posted/[id]" options={{ headerLargeTitle: false, title: "", headerBackVisible: false, gestureEnabled: false }} />
        <Stack.Screen name="deals" options={{ headerLargeTitle: false, title: "Deals" }} />
        <Stack.Screen name="deal/[id]" options={{ headerLargeTitle: false, title: "Deal" }} />
        <Stack.Screen name="expenses" options={{ headerLargeTitle: false, title: "Expenses" }} />
        <Stack.Screen name="expense/[id]" options={{ headerLargeTitle: false, title: "Expense" }} />
        <Stack.Screen name="more/[section]" options={{ headerShown: false, title: "More" }} />
        <Stack.Screen name="settings" options={{ headerShown: false, title: "Settings" }} />
        <Stack.Screen name="account" options={{ headerShown: false, title: "Account" }} />
        <Stack.Screen name="billing" options={{ headerShown: false, title: "Plan and usage" }} />
        <Stack.Screen name="get-started" options={{ headerShown: false, title: "Get started" }} />
        <Stack.Screen name="language" options={{ headerShown: false, title: "Language" }} />
        <Stack.Screen name="appearance" options={{ headerShown: false, title: "Appearance" }} />
        <Stack.Screen name="calendar" options={{ headerShown: false, title: "Calendar" }} />
        <Stack.Screen name="calendar-settings" options={{ headerShown: false, title: "Calendar settings" }} />
        <Stack.Screen name="one-inbox" options={{ headerShown: false, title: "One inbox" }} />
        <Stack.Screen name="meeting-notes/[id]" options={{ headerShown: false, title: "Meeting notes" }} />
        <Stack.Screen name="review" options={{ headerShown: false, title: "Approvals" }} />
        <Stack.Screen name="goals" options={{ headerShown: false, title: "Goals" }} />
        <Stack.Screen name="security" options={{ headerShown: false, title: "Lock Multies" }} />
        <Stack.Screen name="invoices" options={{ headerShown: false, title: "Invoices" }} />
        <Stack.Screen name="invoice/[id]" options={{ headerShown: false, title: "Invoice" }} />
        <Stack.Screen name="scheduling" options={{ headerShown: false, title: "Scheduling" }} />
        <Stack.Screen name="links" options={{ headerShown: false, title: "Links" }} />
        <Stack.Screen name="forms" options={{ headerShown: false, title: "Forms" }} />
        <Stack.Screen name="form/[id]" options={{ headerShown: false, title: "Responses" }} />
        <Stack.Screen name="time" options={{ headerShown: false, title: "Time" }} />
        <Stack.Screen name="automations" options={{ headerShown: false, title: "Automations" }} />
        <Stack.Screen name="docs" options={{ headerLargeTitle: false, title: "Docs" }} />
        <Stack.Screen name="doc/[id]" options={{ title: "" }} />
        <Stack.Screen name="doc/comments/[id]" options={{ presentation: "modal", title: "Comments" }} />
        <Stack.Screen name="doc/share/[id]" options={{ presentation: "modal", title: "Share" }} />
        <Stack.Screen name="contacts" options={{ headerLargeTitle: false, title: "Contacts" }} />
        <Stack.Screen name="contact/[id]" options={{ headerLargeTitle: false, title: "Contact" }} />
        <Stack.Screen name="leads" options={{ headerLargeTitle: false, title: "Leads" }} />
        <Stack.Screen name="share" options={{ headerShown: false }} />
        <Stack.Screen name="leads-actions" options={{ headerLargeTitle: false, title: "Actions" }} />
        <Stack.Screen name="leads-content" options={{ headerLargeTitle: false, title: "Content Library" }} />
        <Stack.Screen name="leads-team" options={{ headerLargeTitle: false, title: "Team Speed-to-Lead" }} />
        <Stack.Screen name="visits" options={{ headerLargeTitle: false, title: "Visits" }} />
        <Stack.Screen name="mail-merge" options={{ headerLargeTitle: false, title: "Mail merge" }} />
        <Stack.Screen name="newsletter/[id]" options={{ headerLargeTitle: false, title: "Newsletter" }} />
        <Stack.Screen name="journey/[id]" options={{ headerLargeTitle: false, title: "Journey" }} />
        <Stack.Screen name="mail-archive" options={{ headerLargeTitle: false, title: "Mail archive" }} />
        <Stack.Screen name="sync" options={{ headerLargeTitle: false, title: "Calendar and contacts sync" }} />
        <Stack.Screen name="people" options={{ headerLargeTitle: true, headerLargeTitleShadowVisible: false, headerLargeTitleStyle: { color: colors.fg }, title: "People" }} />
        <Stack.Screen name="tools" options={{ headerLargeTitle: true, headerLargeTitleShadowVisible: false, headerLargeTitleStyle: { color: colors.fg }, title: "Tools" }} />
        <Stack.Screen name="files" options={{ headerLargeTitle: false, title: "Files" }} />
        <Stack.Screen name="files-item/[id]" options={{ title: "File" }} />
        <Stack.Screen name="files-preview/[id]" options={{ presentation: "fullScreenModal", headerShown: false }} />
        <Stack.Screen name="tool/[op]" options={{ presentation: "modal", title: "Tool" }} />
        <Stack.Screen name="runs" options={{ headerLargeTitle: true, headerLargeTitleShadowVisible: false, headerLargeTitleStyle: { color: colors.fg }, title: "Agent runs" }} />
        <Stack.Screen name="run/[id]" options={{ title: "Run" }} />
        <Stack.Screen name="chat/[id]" options={{ title: "" }} />
        <Stack.Screen name="chat/thread/[id]" options={{ title: "Thread" }} />
        <Stack.Screen name="chat/message/[id]" options={{ title: "" }} />
        <Stack.Screen name="chat/new" options={{ presentation: "modal", title: "New message" }} />
        <Stack.Screen name="notifications" options={{ headerLargeTitle: false, title: "Notifications" }} />
        <Stack.Screen name="notification-settings" options={{ headerLargeTitle: true, headerLargeTitleShadowVisible: false, headerLargeTitleStyle: { color: colors.fg }, title: "Notification settings" }} />
        <Stack.Screen name="delete-account" options={{ title: "Delete account" }} />
        <Stack.Screen name="blocked" options={{ headerLargeTitle: true, headerLargeTitleShadowVisible: false, headerLargeTitleStyle: { color: colors.fg }, title: "Blocked people" }} />
        <Stack.Screen name="email-setup" options={{ headerLargeTitle: true, headerLargeTitleShadowVisible: false, headerLargeTitleStyle: { color: colors.fg }, title: "Email addresses" }} />
        <Stack.Screen name="connect-mailbox" options={{ title: "Connect your email" }} />
        <Stack.Screen name="free-address" options={{ title: "Free address" }} />
        <Stack.Screen name="mail-settings" options={{ headerLargeTitle: true, headerLargeTitleShadowVisible: false, headerLargeTitleStyle: { color: colors.fg }, title: "Mail" }} />
        <Stack.Screen name="mail-rule/[id]" options={{ title: "Rule" }} />
        <Stack.Screen name="ask" options={{ headerShown: false, title: "Workspace AI" }} />
        <Stack.Screen name="channels" options={{ headerShown: false, title: "WhatsApp & Channels" }} />
        <Stack.Screen name="channel-chat/[id]" options={{ headerShown: false, title: "Channel Chat" }} />
        <Stack.Screen name="contracts" options={{ headerShown: false, title: "Contracts" }} />
        <Stack.Screen name="contract/[id]" options={{ headerShown: false, title: "Contract" }} />
        <Stack.Screen name="booking-poll/[id]" options={{ headerShown: false, title: "Time poll" }} />
        <Stack.Screen name="booking-event/[id]" options={{ headerShown: false, title: "Event" }} />
        <Stack.Screen name="tables" options={{ headerShown: false, title: "Tables" }} />
        <Stack.Screen name="table/[id]" options={{ headerShown: false, title: "Table" }} />
        <Stack.Screen name="sites" options={{ headerShown: false, title: "Sites" }} />
        <Stack.Screen name="site-page/[id]" options={{ headerShown: false, title: "Page" }} />
        <Stack.Screen name="helpdesk" options={{ headerShown: false, title: "Helpdesk" }} />
        <Stack.Screen name="ticket/[id]" options={{ headerShown: false, title: "Ticket" }} />
        <Stack.Screen name="help-center" options={{ headerShown: false, title: "Help Center" }} />
        <Stack.Screen name="spaces" options={{ headerShown: false, title: "Team Spaces" }} />
        <Stack.Screen name="space/[id]" options={{ headerShown: false, title: "Space" }} />
        <Stack.Screen name="lobby" options={{ headerShown: false, title: "Company Lobby" }} />
        <Stack.Screen name="dashboards" options={{ headerShown: false, title: "Dashboards" }} />
        <Stack.Screen name="reports" options={{ headerShown: false, title: "Reports" }} />
        <Stack.Screen name="agents" options={{ headerShown: false, title: "AI Agents" }} />
        <Stack.Screen name="ai-control" options={{ headerShown: false, title: "AI Control" }} />
        <Stack.Screen name="templates" options={{ headerShown: false, title: "Templates" }} />
        <Stack.Screen name="link-library" options={{ headerShown: false, title: "Link Library" }} />
        <Stack.Screen name="team-manage" options={{ headerShown: false, title: "Team" }} />
        <Stack.Screen name="connections" options={{ headerShown: false, title: "Connections" }} />
        <Stack.Screen name="domains" options={{ headerShown: false, title: "Domains" }} />
        <Stack.Screen name="admin-console" options={{ headerShown: false, title: "Admin Console" }} />
        <Stack.Screen name="security-devices" options={{ headerShown: false, title: "Security & Devices" }} />
      </Stack.Protected>
    </Stack>
    {signedIn && <HeldSendBar />}
    {signedIn ? <QuickActionsHost /> : null}
    <QuickToastHost />
    </View>
    {/* Over the app, under App Lock: the lock screen and privacy cover below are mounted after it, so they cover it.
        Native modal screens (iOS) carry their own copy of the check through withTwoStepCover. */}
    {signedIn ? <TwoStepOverlay /> : null}
    {signedIn && !lock.locked && !twoStep ? <LockOffer onDone={lock.refresh} /> : null}
    {signedIn && lock.locked ? <LockScreen onUnlock={lock.unlock} settings={lock.settings} /> : null}
    {signedIn && lock.covered ? <PrivacyCover /> : null}
    </TwoStepProvider>
    )}
    <LaunchCurtain ready={status !== "loading"} />
    </View>
  );
}
