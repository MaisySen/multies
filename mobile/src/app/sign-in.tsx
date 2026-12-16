import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Animated, Easing, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import Svg, { Circle, Defs, Path, RadialGradient, Stop } from "react-native-svg";
import { Banner, Icon, type IconName } from "@/components/ui";
import { AmbientAurora, GlassSurface, LuminousBadge } from "@/components/aurora";
import { IconFrame, MotionEntrance, SpringPressable } from "@/components/motion";
import { Logo } from "@/components/logo";
import { useSession } from "@/lib/session";
import { IdpError } from "@/lib/idp";
import { LINKS, SAMPLE_ONLY } from "@/config";
import { tick } from "@/lib/haptics";
import { useReduceMotion } from "@/lib/motion";
import { colors, font, liquidSurface, radius, scheme, shadow, space, TOUCH } from "@/theme";
import { openInApp } from "@/lib/web-open";

const SHOWCASE_SLIDES: {
  id: string;
  icon: IconName;
  tone: "brand" | "emerald";
  badge: string;
  title: string;
  body: string;
}[] = [
  {
    id: "mail",
    icon: "inbox",
    tone: "brand",
    badge: "Split Inbox",
    title: "Zero clutter triage",
    body: "Smart inbox splits, custom swipe actions, and AI draft replies.",
  },
  {
    id: "tasks",
    icon: "tasks",
    tone: "brand",
    badge: "Flow",
    title: "Spaces, lists & Kanban",
    body: "Live progress tracking, focus sprints, and inline status control.",
  },
  {
    id: "channels",
    icon: "message-circle",
    tone: "emerald",
    badge: "WhatsApp Bridge",
    title: "Team chat & channels",
    body: "Answer customers, teammates, and AI agents in one workspace.",
  },
];

function GoogleGlyph() {
  return (
    <Svg width={18} height={18} viewBox="0 0 24 24" accessibilityElementsHidden importantForAccessibility="no">
      <Path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4" />
      <Path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853" />
      <Path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05" />
      <Path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335" />
    </Svg>
  );
}

/**
 * 1.13.0 Flagship Sign-In: choreographed reveal over an ambient radial aura with direct one-tap
 * Google sign-in, passkey/email Auth0 login, and quiet secondary links. Zero candy tiles.
 */
export default function SignIn() {
  const { signInWithIdp, startSample } = useSession();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"google" | "signin" | "signup" | null>(null);
  const [slideIdx, setSlideIdx] = useState(0);
  const reduce = useReduceMotion();
  const skip = reduce || process.env.NODE_ENV === "test" || Platform.OS === "web";

  const [auraScale] = useState(() => new Animated.Value(1));
  const [auraOpacity] = useState(() => new Animated.Value(0.8));

  const stepSlide = useCallback((dir: -1 | 1) => {
    tick();
    setSlideIdx((cur) => (cur + dir + SHOWCASE_SLIDES.length) % SHOWCASE_SLIDES.length);
  }, []);

  const stepSlideRef = useRef(stepSlide);
  useEffect(() => {
    stepSlideRef.current = stepSlide;
  }, [stepSlide]);

  const [showcasePan] = useState(() =>
    PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) =>
        process.env.NODE_ENV !== "test" && Math.abs(g.dx) > 18 && Math.abs(g.dx) > Math.abs(g.dy),
      onPanResponderRelease: (_e, g) => {
        if (g.dx < -24) stepSlideRef.current(1);
        else if (g.dx > 24) stepSlideRef.current(-1);
      },
    }),
  );

  const activeSlide = SHOWCASE_SLIDES[slideIdx];

  useEffect(() => {
    if (skip) return;
    const anim = Animated.loop(
      Animated.parallel([
        Animated.sequence([
          Animated.timing(auraScale, { toValue: 1.12, duration: 2800, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
          Animated.timing(auraScale, { toValue: 1, duration: 2800, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        ]),
        Animated.sequence([
          Animated.timing(auraOpacity, { toValue: 1, duration: 2800, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
          Animated.timing(auraOpacity, { toValue: 0.65, duration: 2800, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        ]),
      ]),
    );
    anim.start();
    return () => {
      anim.stop();
    };
  }, [skip, auraScale, auraOpacity]);

  const auraStyle = {
    opacity: auraOpacity,
    transform: [{ scale: auraScale }],
  };

  const go = async (mode: "signin" | "signup", which: "google" | "signin" | "signup", connection?: string) => {
    setError(null);
    setBusy(which);
    try {
      await signInWithIdp(mode, connection);
    } catch (e) {
      if (!(e instanceof IdpError && e.code === "cancelled")) setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
      <AmbientAurora preset="brandBlue" height={240} />
      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: space.xl,
          paddingTop: space.lg,
          paddingBottom: space.lg,
          flexGrow: 1,
          maxWidth: 460,
          width: "100%",
          alignSelf: "center",
          justifyContent: "space-between",
        }}
      >
        <View style={{ flex: 1, justifyContent: "center", alignItems: "center", paddingVertical: space.md }}>
          <MotionEntrance index={0} offset={14} style={{ alignItems: "center", justifyContent: "center" }}>
            <Animated.View pointerEvents="none" style={[st.auraWrap, auraStyle]}>
              <Svg width={220} height={220} viewBox="0 0 240 240">
                <Defs>
                  <RadialGradient id="signAura" cx="50%" cy="50%" r="50%">
                    <Stop offset="0%" stopColor={colors.brand} stopOpacity={scheme === "dark" ? 0.34 : 0.20} />
                    <Stop offset="55%" stopColor={colors.spark} stopOpacity={scheme === "dark" ? 0.10 : 0.06} />
                    <Stop offset="100%" stopColor={colors.bg} stopOpacity={0} />
                  </RadialGradient>
                </Defs>
                <Circle cx={120} cy={120} r={118} fill="url(#signAura)" />
              </Svg>
            </Animated.View>
            <View style={st.logoBadge}>
              <Logo size={50} />
            </View>
          </MotionEntrance>

          <MotionEntrance index={1} delay={60} offset={12} style={{ alignItems: "center", marginTop: space.md }}>
            <Text style={[font.largeTitle, { textAlign: "center", letterSpacing: -0.75 }]} accessibilityRole="header">
              Work in one calm flow
            </Text>
            <Text style={[font.body, { color: colors.muted, textAlign: "center", maxWidth: 310, marginTop: space.xs }]}>
              Your inbox, tasks, team chat and AI agents in one place.
            </Text>
          </MotionEntrance>

          <MotionEntrance index={2} delay={110} offset={10} style={{ alignSelf: "stretch", marginTop: space.lg }}>
            <View collapsable={false} {...showcasePan.panHandlers}>
              <Pressable
                onPress={() => stepSlide(1)}
                accessibilityRole="button"
                accessibilityLabel={`${activeSlide.title}. ${activeSlide.body}. Tap or swipe to preview next capability.`}
                testID="sign-in-showcase"
              >
                <GlassSurface radius={radius.lg} style={{ padding: space.md, gap: space.sm }}>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, flex: 1 }}>
                      <IconFrame icon={activeSlide.icon} tone={activeSlide.tone === "emerald" ? "ok" : "brand"} size={34} />
                      <Text style={[font.headline, { flex: 1 }]} numberOfLines={1}>{activeSlide.title}</Text>
                    </View>
                    <LuminousBadge label={activeSlide.badge} tone={activeSlide.tone === "emerald" ? "emerald" : "brand"} />
                  </View>
                  <Text style={[font.small, { color: colors.muted }]} numberOfLines={2}>{activeSlide.body}</Text>
                  <View style={st.dotBar}>
                    {SHOWCASE_SLIDES.map((s, i) => (
                      <Pressable
                        key={s.id}
                        hitSlop={8}
                        onPress={(e) => {
                          e.stopPropagation?.();
                          tick();
                          setSlideIdx(i);
                        }}
                        accessibilityRole="button"
                        accessibilityLabel={s.title}
                        testID={`showcase-dot-${i}`}
                        style={[st.slideDot, i === slideIdx && st.slideDotActive]}
                      />
                    ))}
                  </View>
                </GlassSurface>
              </Pressable>
            </View>
          </MotionEntrance>
        </View>

        <MotionEntrance index={3} delay={165} offset={14} style={{ gap: space.md }}>
          {SAMPLE_ONLY ? (
            <Banner tone="brand" icon="info" text="This browser preview runs on sample data. Sign in with your Multies account in the iPhone or Android app." />
          ) : null}

          {error ? (
            <View style={st.errCard} accessibilityLiveRegion="assertive" accessibilityRole="alert">
              <Icon name="alert-circle" size={16} color={colors.bad} />
              <Text style={{ color: colors.bad, fontSize: 13.5, flex: 1 }}>{error}</Text>
            </View>
          ) : null}

          {/* R35 (Apple 1.2): keep Terms and Acceptable Use link line directly above sign-in actions. */}
          <Text style={[font.tiny, { textAlign: "center", lineHeight: 18, color: colors.muted, paddingHorizontal: space.xs }]} testID="agree-line">
            By continuing you agree to the{" "}
            <Text style={{ color: colors.brand, fontWeight: "600" }} accessibilityRole="link" onPress={() => openInApp(LINKS.terms)} testID="terms-link">Terms</Text>
            {" "}and the{" "}
            <Text style={{ color: colors.brand, fontWeight: "600" }} accessibilityRole="link" onPress={() => openInApp(LINKS.acceptableUse)} testID="aup-link">Acceptable use policy</Text>
            , including no tolerance for objectionable content or abusive users.
          </Text>

          <SpringPressable
            onPress={() => go("signin", "google", "google-oauth2")}
            disabled={SAMPLE_ONLY || busy !== null}
            haptic="tick"
            scaleTo={0.97}
            testID="sign-in-google"
            accessibilityRole="button"
            accessibilityLabel="Continue with Google"
            accessibilityHint="Signs in immediately with your Google account"
            style={({ pressed }) => [
              st.googleBtn,
              pressed && { opacity: 0.9 },
              (SAMPLE_ONLY || busy !== null) && { opacity: 0.55 },
            ]}
          >
            {busy === "google" ? <ActivityIndicator color="#121316" /> : <GoogleGlyph />}
            <Text style={st.googleText}>Continue with Google</Text>
          </SpringPressable>

          <SpringPressable
            onPress={() => go("signin", "signin")}
            disabled={SAMPLE_ONLY || busy !== null}
            haptic="tick"
            scaleTo={0.97}
            testID="sign-in"
            accessibilityRole="button"
            accessibilityLabel="Continue with Multies"
            accessibilityHint="Opens the Multies sign in page for email, one-time code, passkey, or Apple ID"
            style={({ pressed }) => [
              st.primaryBtn,
              pressed && { backgroundColor: colors.hover },
              (SAMPLE_ONLY || busy !== null) && { opacity: 0.55 },
            ]}
          >
            {busy === "signin" ? <ActivityIndicator color={colors.fg} /> : <Icon name="key" size={18} color={colors.brand} />}
            <Text style={st.primaryText}>Continue with Email or Passkey</Text>
          </SpringPressable>

          <View style={st.footerLinks}>
            <Pressable
              onPress={() => go("signup", "signup")}
              disabled={SAMPLE_ONLY || busy !== null}
              testID="sign-up"
              accessibilityRole="button"
              accessibilityLabel="Create account"
              style={({ pressed }) => [st.footerLinkBtn, pressed && { opacity: 0.6 }, (SAMPLE_ONLY || busy !== null) && { opacity: 0.45 }]}
            >
              <Text style={st.footerBrandText}>{busy === "signup" ? "Opening..." : "Create account"}</Text>
            </Pressable>
            <View style={st.footerSep} />
            <Pressable
              onPress={() => startSample()}
              testID="sample"
              accessibilityRole="button"
              accessibilityLabel="Explore with sample data"
              accessibilityHint="Opens a made up workspace that lives only on this device"
              style={({ pressed }) => [st.footerLinkBtn, pressed && { opacity: 0.6 }]}
            >
              <Text style={st.footerMutedText}>Try sample</Text>
            </Pressable>
            <View style={st.footerSep} />
            <Pressable
              onPress={() => openInApp(LINKS.support)}
              accessibilityRole="button"
              accessibilityLabel="Help signing in"
              style={({ pressed }) => [st.footerLinkBtn, pressed && { opacity: 0.6 }]}
            >
              <Text style={st.footerMutedText}>Help</Text>
            </Pressable>
          </View>
        </MotionEntrance>
      </ScrollView>
    </SafeAreaView>
  );
}

const st = StyleSheet.create({
  auraWrap: { position: "absolute", width: 220, height: 220, alignItems: "center", justifyContent: "center" },
  logoBadge: {
    width: 76,
    height: 76,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: liquidSurface.topLitEdge,
    ...shadow,
    shadowOpacity: scheme === "dark" ? 0.5 : 0.14,
    shadowRadius: 22,
    shadowOffset: { width: 0, height: 8 },
  },
  dotBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingTop: 2,
  },
  slideDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.lineStrong,
  },
  slideDotActive: {
    width: 18,
    backgroundColor: colors.brand,
  },
  errCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.md,
    backgroundColor: colors.badSoft,
    borderWidth: 1,
    borderColor: "rgba(255,105,97,0.28)",
  },
  googleBtn: {
    minHeight: 50,
    borderRadius: 14,
    backgroundColor: scheme === "dark" ? "#F5F5F7" : "#FFFFFF",
    borderWidth: 1,
    borderColor: scheme === "dark" ? "rgba(255,255,255,0.25)" : "rgba(15,23,42,0.14)",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    ...shadow,
  },
  googleText: { color: "#0F0F0F", fontSize: 15.5, fontWeight: "600", letterSpacing: -0.2 },
  primaryBtn: {
    minHeight: 50,
    borderRadius: 14,
    backgroundColor: liquidSurface.insetWell,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    borderTopColor: liquidSurface.topLitEdge,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  primaryText: { color: colors.fg, fontSize: 15.5, fontWeight: "600", letterSpacing: -0.15 },
  footerLinks: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space.sm,
    paddingTop: space.xs,
  },
  footerLinkBtn: { minHeight: TOUCH, paddingHorizontal: space.sm, justifyContent: "center" },
  footerSep: { width: 3, height: 3, borderRadius: 1.5, backgroundColor: colors.lineStrong },
  footerBrandText: { color: colors.brand, fontSize: 14, fontWeight: "600" },
  footerMutedText: { color: colors.muted, fontSize: 14, fontWeight: "500" },
});
