import { useEffect, useRef, useState } from "react";
import { Animated, Easing, Platform, StyleSheet, View } from "react-native";
import Svg, { Circle, Defs, Polyline, RadialGradient, Stop } from "react-native-svg";
import { useReduceMotion } from "@/lib/motion";
import { colors } from "@/theme";

const IS_TEST = process.env.NODE_ENV === "test";

/**
 * Branded cold-launch curtain built with React Native's core Animated API (zero Reanimated /
 * Worklets import at root layout load time so iOS surface initialization and expo-updates reloads
 * never race Reanimated TurboModule setup).
 */
export function LaunchCurtain({ ready }: { ready: boolean }) {
  const reduce = useReduceMotion();
  const [done, setDone] = useState(() => Platform.OS === "web" || IS_TEST);
  const [markOpacity] = useState(() => new Animated.Value(0));
  const [markScale] = useState(() => new Animated.Value(0.92));
  const [sparkY] = useState(() => new Animated.Value(-10));
  const [sparkScale] = useState(() => new Animated.Value(0.35));
  const [glowOpacity] = useState(() => new Animated.Value(0));
  const [curtainOpacity] = useState(() => new Animated.Value(1));
  const [curtainScale] = useState(() => new Animated.Value(1));
  const enteredRef = useRef(false);

  // Run entrance choreography once on mount; never restart when `ready` flips.
  useEffect(() => {
    if (done) return;
    if (reduce) {
      markOpacity.setValue(1);
      markScale.setValue(1);
      sparkY.setValue(0);
      sparkScale.setValue(1);
      glowOpacity.setValue(0.3);
      return;
    }
    if (enteredRef.current) return;
    enteredRef.current = true;
    const anim = Animated.parallel([
      Animated.timing(markOpacity, {
        toValue: 1,
        duration: 200,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(markScale, {
        toValue: 1,
        duration: 240,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.sequence([
        Animated.delay(90),
        Animated.parallel([
          Animated.spring(sparkY, {
            toValue: 0,
            damping: 18,
            stiffness: 280,
            mass: 0.8,
            useNativeDriver: true,
          }),
          Animated.spring(sparkScale, {
            toValue: 1,
            damping: 18,
            stiffness: 280,
            mass: 0.8,
            useNativeDriver: true,
          }),
          Animated.timing(glowOpacity, {
            toValue: 0.5,
            duration: 220,
            easing: Easing.out(Easing.quad),
            useNativeDriver: true,
          }),
        ]),
      ]),
    ]);
    anim.start();
    return () => {
      anim.stop();
    };
  }, [done, reduce, markOpacity, markScale, sparkY, sparkScale, glowOpacity]);

  // Dissolve cleanly once auth/session settles, with a guaranteed JS fallback timer.
  useEffect(() => {
    if (done || !ready) return;
    if (reduce) {
      const t = setTimeout(() => setDone(true), 0);
      return () => clearTimeout(t);
    }
    let exitAnim: Animated.CompositeAnimation | null = null;
    const startTimer = setTimeout(() => {
      exitAnim = Animated.parallel([
        Animated.timing(curtainScale, {
          toValue: 1.04,
          duration: 190,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(curtainOpacity, {
          toValue: 0,
          duration: 190,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
      ]);
      exitAnim.start(() => {
        setDone(true);
      });
    }, 240);
    // Guarantee unmount even if an OS interruption aborts the animation callback.
    const safetyTimer = setTimeout(() => {
      setDone(true);
    }, 700);
    return () => {
      clearTimeout(startTimer);
      clearTimeout(safetyTimer);
      exitAnim?.stop();
    };
  }, [done, ready, reduce, curtainScale, curtainOpacity]);

  if (done) return null;

  return (
    <Animated.View
      pointerEvents={ready ? "none" : "auto"}
      testID="launch-curtain"
      style={[
        StyleSheet.absoluteFill,
        s.curtain,
        {
          backgroundColor: colors.bg,
          opacity: curtainOpacity,
          transform: [{ scale: curtainScale }],
        },
      ]}
    >
      <Animated.View style={[s.curtainGlow, { opacity: glowOpacity }]} pointerEvents="none">
        <Svg width={220} height={220} viewBox="0 0 220 220">
          <Defs>
            <RadialGradient id="mGlow" cx="50%" cy="50%" r="50%">
              <Stop offset="0%" stopColor={colors.brand} stopOpacity={0.35} />
              <Stop offset="65%" stopColor={colors.spark} stopOpacity={0.12} />
              <Stop offset="100%" stopColor={colors.brand} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Circle cx={110} cy={110} r={105} fill="url(#mGlow)" />
        </Svg>
      </Animated.View>
      <View style={s.curtainMark}>
        <Animated.View style={{ opacity: markOpacity, transform: [{ scale: markScale }] }}>
          <Svg width={72} height={72} viewBox="0 0 100 100">
            <Polyline
              points="20,79 20,39 50,67 80,39 80,79"
              fill="none"
              stroke={colors.fg}
              strokeWidth={14}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </Svg>
        </Animated.View>
        <Animated.View
          style={[
            s.curtainSparkWrap,
            { transform: [{ translateY: sparkY }, { scale: sparkScale }] },
          ]}
        >
          <Svg width={72} height={72} viewBox="0 0 100 100">
            <Circle cx={50} cy={20} r={7.5} fill={colors.spark} />
          </Svg>
        </Animated.View>
      </View>
    </Animated.View>
  );
}

const s = StyleSheet.create({
  curtain: { alignItems: "center", justifyContent: "center", zIndex: 999 },
  curtainGlow: { position: "absolute", width: 220, height: 220, alignItems: "center", justifyContent: "center" },
  curtainMark: { width: 72, height: 72, alignItems: "center", justifyContent: "center" },
  curtainSparkWrap: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, alignItems: "center", justifyContent: "center" },
});
