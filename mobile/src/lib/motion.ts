import { useEffect, useState } from "react";
import { AccessibilityInfo, LayoutAnimation, Platform } from "react-native";
import { motion } from "@/theme";

/** True when the person has turned on Reduce Motion (iOS) or Remove animations (Android). */
export function useReduceMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled?.().then((v) => { if (live) setReduce(v); }).catch(() => {});
    const sub = AccessibilityInfo.addEventListener?.("reduceMotionChanged", setReduce);
    return () => { live = false; sub?.remove(); };
  }, []);
  return reduce;
}

/**
 * 1.13.0 Unified UI-thread physics curves for Reanimated 4 + Gesture Handler 3.
 * Named curves enforce a consistent tactile feel from cold launch through every screen.
 */
export const SPRINGS = {
  /** Crisp button press, tab bounce, segmented thumb, checkbox pop. */
  snappy: { damping: 22, stiffness: 380, mass: 0.8 },
  /** Bottom sheets, scope pickers, command palette, drawer transitions. */
  smooth: { damping: 24, stiffness: 220, mass: 1 },
  /** Launch reveal, staggered list entrances, progress bars. */
  gentle: { damping: 20, stiffness: 150, mass: 1 },
  /** Swipe-row resistance & overscroll recoil. */
  rubber: { damping: 18, stiffness: 280, mass: 0.9 },
} as const;

/** R35 backwards-compatible spring & list timing tokens. */
export const SPRING = motion.spring;
export const LIST = { duration: motion.base, type: "easeInEaseOut" as const, property: "opacity" as const };

let reduceNow = false;
AccessibilityInfo.isReduceMotionEnabled?.().then((v) => { reduceNow = v; }).catch(() => {});
AccessibilityInfo.addEventListener?.("reduceMotionChanged", (v: boolean) => { reduceNow = v; });

/** Whether list motion should play. Exported for tests. */
export function listMotionAllowed(opts: { platform?: string; reduce?: boolean } = {}): boolean {
  return (opts.platform ?? Platform.OS) !== "web" && !(opts.reduce ?? reduceNow);
}

/** Smooth list reflow animation on native UI layout changes. */
export function animateList() {
  if (!listMotionAllowed()) return;
  LayoutAnimation.configureNext(LayoutAnimation.create(LIST.duration, LIST.type, LIST.property));
}

/** Capped list stagger delay (ms) so long feeds enter cleanly without delaying off-screen rows. */
export function staggerDelay(index: number, step = 28, maxItems = 8): number {
  return Math.max(0, Math.min(index, maxItems)) * step;
}
