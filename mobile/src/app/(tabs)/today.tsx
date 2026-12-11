import { calFmt } from "@/lib/mpar3";
import { useState, type ReactNode } from "react";
import { Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQueryClient } from "@tanstack/react-query";
import type { MessageSummary } from "@/api/types";
import { Avatar, Badge, Button, Icon, LargeTitle, PressableCard, Skeleton, type IconName } from "@/components/ui";
import { AnimatedCheck, IconFrame, MotionEntrance, SpringPressable, useAnimatedScrollHeader } from "@/components/motion";
import { NotificationBell } from "@/components/notification-bell";
import { useBadges } from "@/lib/use-badges";
import { useToursMe } from "@/lib/mpar2-queries";
import { checklistVisible } from "@/lib/mpar2";
import { ProgressBar } from "@/components/m3-ui";
import { useMeetings, useMessages, useTaskMutations, useTasks } from "@/lib/queries";
import { useSession } from "@/lib/session";
import { useInboxBadge, useSocialPosts, useSocialStatus } from "@/lib/social-queries";
import { badgeText } from "@/lib/social-inbox";
import { socialSummary } from "@/lib/social";
import { isLive, openMeeting } from "@/lib/meetings";
import { dayFrom } from "@/lib/tasks";
import { daySummary, focusTasks, greeting, nextMeeting, topUnread, whenLabel } from "@/lib/today";
import { displayName, shortDate } from "@/lib/format";
import { groupCount, statCount } from "@/lib/numbers";
import { success, tick } from "@/lib/haptics";
import { HeroAction, Hero, SectionHeader, TintIcon, m4s } from "@/components/m4-ui";
import { FEATURES } from "@/config";
import { shotFixture } from "@/lib/shot-fixture";
import { colors, font, radius, scheme, shadow, space, TOUCH } from "@/theme";
import { tr } from "@/i18n";

/**
 * R34 / 1.13.0 Editorial Briefing: compact greeting hero, 4-column Live Pulse bar, quick AI/mail/task
 * launchpad, live Up Next meeting card with direct Join, Priority Mail, and interactive Due Today tasks.
 */
export default function Today() {
  const insets = useSafeAreaInsets();
  const { me } = useSession();
  const b = useBadges();
  const tours = useToursMe();
  const meetings = useMeetings();
  const inbox = useMessages("inbox");
  const qc = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const collapse = useAnimatedScrollHeader();
  const now = new Date();
  const next = nextMeeting(meetings.data?.meetings, now);
  const first = (shotFixture()?.name ?? me?.user.name)?.split(" ")[0];
  const unreadMail = topUnread(inbox.data?.pages?.[0]?.messages, b.inbox ? 3 : 0);
  const socialOn = useSocialStatus();
  const posts = useSocialPosts(!!socialOn.data?.available);
  const social = socialOn.data?.available ? socialSummary(posts.data) : null;
  const inboxOpen = badgeText(useInboxBadge(!!socialOn.data?.available).data);
  const date = calFmt(now, { weekday: "long", day: "numeric", month: "long" });
  const go = (path: string) => { tick(); router.push(path as never); };
  const when = next ? whenLabel(next.startsAt, now) : null;
  const nextLive = next ? isLive(next, now.getTime()) : false;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <LargeTitle
        title={tr("m.today.today")}
        subtitle={date}
        top={insets.top}
        collapsed={collapse.collapsed}
        scrollY={collapse.scrollY}
        right={<NotificationBell />}
      />
      <Animated.ScrollView
        {...(collapse.scrollProps as Record<string, unknown>)}
        contentContainerStyle={{
          paddingHorizontal: space.lg,
          paddingTop: space.xs,
          gap: space.md,
          paddingBottom: Math.max(insets.bottom, 16) + 104,
        }}
        testID="today"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void qc.invalidateQueries().finally(() => setRefreshing(false));
            }}
            tintColor={colors.brand}
          />
        }
      >
        <MotionEntrance index={0}>
          <Hero
            testID="today-hero"
            title={first ? `${greeting(now)}, ${first}` : greeting(now)}
            subtitle={daySummary(FEATURES.tasks ? b.tasks : 0, next ? `${next.title} ${when}` : null)}
          >
            <HeroAction icon="compose" label={tr("m.today.write")} onPress={() => go("/compose")} testID="today-compose" />
            <HeroAction icon="sparkle" label="Ask AI" onPress={() => go("/ask")} testID="today-ask" />
            {FEATURES.tasks
              ? <HeroAction icon="tasks" label={tr("m.today.my_tasks")} onPress={() => go("/tasks")} testID="today-mytasks" />
              : <HeroAction icon="search" label={tr("m.today.search")} onPress={() => go("/search")} testID="today-search" />}
          </Hero>
        </MotionEntrance>

        {/* Compact 4-column Live Pulse bar replacing oversized 340px stat tiles */}
        <MotionEntrance index={1}>
          <View style={ts.pulseBar}>
            <PulseCell testID="today-mail" dot={colors.brand} value={b.inbox} label="Mail" onPress={() => go("/inbox")} />
            <View style={ts.pulseDiv} />
            {FEATURES.tasks
              ? <PulseCell testID="today-tasks" dot={colors.warn} value={b.tasks} label="Tasks" onPress={() => go("/tasks")} />
              : <PulseCell testID="today-tasks" dot={colors.ok} value={b.approvals} label="Reviews" onPress={() => go("/review")} />}
            <View style={ts.pulseDiv} />
            <PulseCell testID="today-mentions" dot={scheme === "dark" ? "#A78BFA" : "#6D28D9"} value={b.mentions} label="Mentions" onPress={() => go("/chat")} />
            <View style={ts.pulseDiv} />
            {FEATURES.tasks
              ? <PulseCell testID="today-approvals" dot={colors.ok} value={b.approvals} label="Approvals" onPress={() => go("/review")} />
              : <PulseCell testID="today-chat" dot={colors.brand} value={b.chat} label="Chat" onPress={() => go("/chat")} />}
          </View>
        </MotionEntrance>

        {checklistVisible(tours.data?.checklist) ? (
          <MotionEntrance index={2}>
            <PressableCard
              onPress={() => go("/get-started")}
              testID="today-get-started"
              accessibilityRole="button"
              accessibilityLabel={`${tr("common.get_started")}, ${tr("m.started.n_of_total_done", { done: tours.data!.checklist!.doneCount, total: tours.data!.checklist!.total })}`}
              style={{ flexDirection: "row", alignItems: "center", gap: space.md, padding: space.md }}
            >
              <IconFrame icon="check-circle" tone="teal" size={38} />
              <View style={{ flex: 1, gap: 6 }}>
                <Text style={font.headline}>{tr("common.get_started")}</Text>
                <ProgressBar
                  value={tours.data!.checklist!.total ? (tours.data!.checklist!.doneCount / tours.data!.checklist!.total) * 100 : 0}
                  label={tr("m.started.progress", { done: tours.data!.checklist!.doneCount, total: tours.data!.checklist!.total })}
                />
                <Text style={font.tiny}>{tr("m.started.n_of_total_done", { done: tours.data!.checklist!.doneCount, total: tours.data!.checklist!.total })}</Text>
              </View>
              <Icon name="chevron-right" size={16} color={colors.subtle} />
            </PressableCard>
          </MotionEntrance>
        ) : null}

        <MotionEntrance index={3}>
          <SectionHeader title={tr("m.today.coming_up")} action={next ? "All" : undefined} onAction={() => go("/meetings")} />
          {meetings.isPending && !meetings.data ? (
            <View style={m4s.card} testID="today-meeting-loading"><CardSkeleton rows={1} /></View>
          ) : meetings.isError && !meetings.data ? (
            <View style={m4s.card} testID="today-meeting">
              <ErrorLine title={tr("m.common.couldn_t_load_tolowercase", { toLowerCase: tr("nav.meetings").toLowerCase() })} onRetry={() => void meetings.refetch()} testID="today-meeting-retry" />
            </View>
          ) : (
            <PressableCard
              onPress={() => go("/meetings")}
              testID="today-meeting"
              accessibilityRole="button"
              accessibilityLabel={next ? tr("m.today.next_meeting_title_when", { title: next.title, when }) : tr("m.today.no_meetings_coming_up")}
              style={{ flexDirection: "row", alignItems: "center", gap: space.md, padding: space.md }}
            >
              <IconFrame icon="video" tone={nextLive ? "ok" : "teal"} size={38} />
              <View style={{ flex: 1, gap: 2 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  {nextLive ? <View style={ts.liveDot} /> : null}
                  <Text style={[font.headline, { flex: 1 }]} numberOfLines={1}>{next ? next.title : tr("m.today.no_meetings_coming_up")}</Text>
                </View>
                <Text style={[font.tiny, next ? { color: nextLive ? colors.ok : colors.brand, fontWeight: "600" } : { color: colors.muted }]} numberOfLines={1}>
                  {next ? when : tr("m.today.your_calendar_is_clear")}
                </Text>
              </View>
              {next?.joinUrl ? (
                <SpringPressable
                  onPress={() => { tick(); void openMeeting(next.joinUrl); }}
                  scaleTo={0.93}
                  accessibilityRole="button"
                  accessibilityLabel={`Join ${next.title}`}
                  testID="today-meeting-join"
                  style={ts.joinBtn}
                >
                  <Text style={ts.joinText}>Join</Text>
                </SpringPressable>
              ) : (
                <Icon name="chevron-right" size={16} color={colors.subtle} />
              )}
            </PressableCard>
          )}
        </MotionEntrance>

        <MotionEntrance index={4}>
          <SectionHeader title={tr("m.today.unread_mail")} action={b.inbox ? tr("m.today.see_all") : undefined} onAction={() => go("/inbox")} testID="today-unread-header" />
          <View style={m4s.card} testID="today-unread">
            {inbox.isPending && !inbox.data ? (
              <CardSkeleton rows={2} testID="today-unread-loading" />
            ) : inbox.isError && !inbox.data ? (
              <ErrorLine title={tr("m.inbox.couldn_t_load_your_mail")} onRetry={() => void inbox.refetch()} testID="today-unread-retry" />
            ) : unreadMail.length ? unreadMail.map((m, i) => (
              <MailLine key={m.id} m={m} last={i === unreadMail.length - 1} now={now} onPress={() => go(`/thread/${m.id}`)} />
            )) : (
              b.inbox
                ? <QuietLine icon="inbox" tone="brand" text={tr("m.today.count_unread_in_your_inbox", { count: groupCount(b.inbox) })} onPress={() => go("/inbox")} />
                : <QuietLine icon="check" text={tr("m.today.you_re_all_caught_up_on_mail")} />
            )}
          </View>
        </MotionEntrance>

        {FEATURES.tasks ? (
          <MotionEntrance index={5}>
            <DueTodaySection now={now} dueCount={b.tasks} onGo={go} />
          </MotionEntrance>
        ) : null}

        {social ? (
          <MotionEntrance index={6}>
            <PressableCard
              onPress={() => go(inboxOpen && !social.failed ? "/social?tab=inbox" : "/social")}
              testID="today-social"
              accessibilityRole="button"
              accessibilityLabel={[tr("m.today.social_title", { title: social.title }), social.detail, inboxOpen ? tr("m.today.open_in_the_inbox", { count: inboxOpen }) : ""].filter(Boolean).join(", ")}
              style={{ flexDirection: "row", alignItems: "center", gap: space.md, padding: space.md }}
            >
              <IconFrame icon="send" tone="pink" size={38} />
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={font.tiny}>{tr("m.today.social")}</Text>
                <Text style={font.headline} numberOfLines={1}>{social.title}</Text>
                {social.detail ? <Text style={[font.tiny, { color: colors.muted }]} numberOfLines={1}>{social.detail}</Text> : null}
                {inboxOpen && social.failed ? <Text style={[font.tiny, { color: colors.muted }]} numberOfLines={1} testID="today-social-inbox">{tr("m.today.n_open_in_the_inbox", { count: inboxOpen })}</Text> : null}
              </View>
              {social.failed ? <Badge label={tr("m.today.count_failed", { count: social.failed })} tone="bad" />
                : inboxOpen ? <Badge label={tr("m.today.count_to_answer", { count: inboxOpen })} tone="brand" icon="inbox" />
                : <Icon name="chevron-right" size={16} color={colors.subtle} />}
            </PressableCard>
          </MotionEntrance>
        ) : null}
      </Animated.ScrollView>
    </View>
  );
}

function PulseCell({ dot, value, label, onPress, testID }: { dot: string; value: number; label: string; onPress: () => void; testID: string }) {
  return (
    <SpringPressable
      onPress={onPress}
      haptic="tick"
      scaleTo={0.95}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`${groupCount(value)} ${label}`}
      style={({ pressed }) => [ts.pulseCell, pressed && { backgroundColor: colors.hover }]}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
        <View style={[ts.pulseDot, { backgroundColor: value ? dot : colors.lineStrong }]} />
        <Text
          style={{ fontSize: 21, lineHeight: 26, fontWeight: "700", color: value ? colors.fg : colors.subtle, fontVariant: ["tabular-nums"] }}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.7}
          testID={`${testID}-value`}
        >
          {statCount(value)}
        </Text>
      </View>
      <Text style={[font.tiny, { color: colors.muted, fontWeight: "500" }]} numberOfLines={1}>{label}</Text>
    </SpringPressable>
  );
}

function PressRow({ children, onPress, label, last }: { children: ReactNode; onPress: () => void; label: string; last: boolean }) {
  return (
    <SpringPressable onPress={onPress} haptic="tick" scaleTo={0.988} accessibilityRole="button" accessibilityLabel={label}
      style={({ pressed }) => [m4s.row, !last && m4s.sep, pressed && { backgroundColor: colors.hover }]}>{children}</SpringPressable>
  );
}

function MailLine({ m, onPress, last, now }: { m: MessageSummary; onPress: () => void; last: boolean; now: Date }) {
  const who = displayName(m.from);
  return (
    <PressRow onPress={onPress} last={last} label={tr("m.m3x.row_unread", { who, subject: m.subject || tr("m.inbox.no_subject_plain") })}>
      <Avatar name={who} size={36} />
      <View style={{ flex: 1, gap: 2, minWidth: 0 }}>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: space.sm }}>
          <Text style={[font.headline, { flex: 1 }]} numberOfLines={1}>{who}</Text>
          <Text style={[font.tiny, { fontVariant: ["tabular-nums"] }]}>{shortDate(m.date, now)}</Text>
        </View>
        <Text style={[font.small, { color: colors.fg }]} numberOfLines={1}>{m.subject || tr("m.today.no_subject")}</Text>
      </View>
    </PressRow>
  );
}

function QuietLine({ icon, text, tone = "ok", onPress }: { icon: IconName; text: string; tone?: "ok" | "brand"; onPress?: () => void }) {
  const body = (
    <>
      <TintIcon icon={icon} color={tone === "ok" ? colors.ok : colors.brand} size={30} />
      <Text style={[font.small, { flex: 1, color: colors.fg }]}>{text}</Text>
      {onPress ? <Icon name="chevron-right" size={16} color={colors.subtle} /> : null}
    </>
  );
  return onPress ? (
    <SpringPressable onPress={onPress} haptic="tick" scaleTo={0.985} accessibilityRole="button" accessibilityLabel={text} style={({ pressed }) => [m4s.row, { minHeight: 54 }, pressed && { backgroundColor: colors.hover }]}>{body}</SpringPressable>
  ) : (
    <View style={[m4s.row, { minHeight: 54 }]} accessible accessibilityLabel={text}>{body}</View>
  );
}

function DueTodaySection({ now, dueCount, onGo }: { now: Date; dueCount: number; onGo: (path: string) => void }) {
  const mine = useTasks({ assignee: "me" });
  const { update } = useTaskMutations();
  const focus = focusTasks(mine.data, dayFrom(0, now));
  return (
    <>
      <SectionHeader title={tr("m.today.due_today")} action={dueCount ? tr("m.today.see_all") : undefined} onAction={() => onGo("/tasks")} testID="today-focus-header" />
      <View style={m4s.card} testID="today-focus">
        {mine.isPending && !mine.data ? (
          <CardSkeleton rows={2} testID="today-focus-loading" />
        ) : mine.isError && !mine.data ? (
          <ErrorLine title={tr("m.tasks.couldn_t_load_tasks")} onRetry={() => void mine.refetch()} testID="today-focus-retry" />
        ) : focus.length ? focus.map((t, i) => {
          const late = t.due!.slice(0, 10) < dayFrom(0, now);
          const done = t.status === "done";
          return (
            <View key={t.id} style={[m4s.row, i < focus.length - 1 && m4s.sep, { paddingVertical: space.sm, minHeight: 56 }]}>
              <AnimatedCheck
                checked={done}
                color={late ? colors.bad : colors.brand}
                onPress={() => {
                  if (!done) success(); else tick();
                  update.mutate({ id: t.id, patch: { status: done ? "todo" : "done" } });
                }}
                testID={`today-toggle-${t.id}`}
                accessibilityLabel={done ? `Mark ${t.title} not done` : `Mark ${t.title} done`}
              />
              <Pressable onPress={() => onGo(`/task/${t.id}`)} style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: TOUCH }}>
                <Text style={[font.body, { flex: 1 }, done && { textDecorationLine: "line-through", color: colors.subtle }]} numberOfLines={2}>{t.title}</Text>
                <Text style={{ color: late ? colors.bad : colors.subtle, fontSize: 12.5, fontWeight: "600" }}>{late ? tr("m.today.overdue") : tr("m.today.today")}</Text>
              </Pressable>
            </View>
          );
        }) : dueCount ? <QuietLine icon="tasks" tone="brand" text={tr("m.today.count_due_or_overdue_in_tasks", { count: groupCount(dueCount) })} onPress={() => onGo("/tasks")} />
          : <QuietLine icon="check" text={tr("m.today.nothing_due_today")} />}
      </View>
    </>
  );
}

function CardSkeleton({ rows = 2, testID }: { rows?: number; testID?: string }) {
  return (
    <View testID={testID} accessible accessibilityRole="progressbar" accessibilityLabel={tr("m.common.loading")}>
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={[m4s.row, i < rows - 1 && m4s.sep, { minHeight: 54 }]}>
          <Skeleton width={32} height={32} radius={16} />
          <View style={{ flex: 1, gap: 6 }}>
            <Skeleton width={i % 2 ? "55%" : "70%"} height={13} />
            <Skeleton width={i % 2 ? "75%" : "45%"} height={11} />
          </View>
        </View>
      ))}
    </View>
  );
}

function ErrorLine({ title, onRetry, testID }: { title: string; onRetry: () => void; testID: string }) {
  return (
    <View style={[m4s.row, { minHeight: 54 }]} accessibilityRole="alert">
      <TintIcon icon="alert-circle" color={colors.bad} size={30} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[font.small, { color: colors.fg, fontWeight: "600" }]}>{title}</Text>
        <Text style={[font.tiny, { color: colors.muted }]}>{tr("m.today.check_your_connection_and_try_again")}</Text>
      </View>
      <Button label={tr("m.common.retry")} variant="secondary" onPress={onRetry} testID={testID} />
    </View>
  );
}

const ts = StyleSheet.create({
  pulseBar: {
    flexDirection: "row",
    alignItems: "stretch",
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    overflow: "hidden",
    ...shadow,
  },
  pulseCell: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 11,
    paddingHorizontal: 4,
    gap: 2,
  },
  pulseDiv: { width: StyleSheet.hairlineWidth, backgroundColor: colors.line, marginVertical: 12 },
  pulseDot: { width: 6, height: 6, borderRadius: 3 },
  liveDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.ok },
  joinBtn: {
    paddingHorizontal: 14,
    minHeight: 34,
    borderRadius: radius.pill,
    backgroundColor: colors.okSoft,
    borderWidth: 1,
    borderColor: colors.ok,
    alignItems: "center",
    justifyContent: "center",
  },
  joinText: { color: colors.ok, fontSize: 13, fontWeight: "700" },
});
