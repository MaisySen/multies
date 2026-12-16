/* global jest */
jest.mock("expo-secure-store", () => {
  const m = new Map();
  return {
    getItemAsync: jest.fn(async (k) => m.get(k) ?? null),
    setItemAsync: jest.fn(async (k, v) => { m.set(k, v); }),
    deleteItemAsync: jest.fn(async (k) => { m.delete(k); }),
  };
});
jest.mock("expo-notifications", () => ({
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(async () => null),
  getPermissionsAsync: jest.fn(async () => ({ granted: false })),
  requestPermissionsAsync: jest.fn(async () => ({ granted: false })),
  getExpoPushTokenAsync: jest.fn(async () => ({ data: "ExponentPushToken[test]" })),
  scheduleNotificationAsync: jest.fn(async () => "id"),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  getLastNotificationResponseAsync: jest.fn(async () => null),
  registerTaskAsync: jest.fn(async () => null),
  AndroidImportance: { DEFAULT: 3, HIGH: 4 },
  BackgroundNotificationTaskResult: { NewData: 0, NoData: 1, Failed: 2 },
}));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskDefined: jest.fn(() => false) }));
jest.mock("expo-device", () => ({ isDevice: true }));
jest.mock("expo-haptics", () => ({
  impactAsync: jest.fn(async () => {}), selectionAsync: jest.fn(async () => {}), notificationAsync: jest.fn(async () => {}),
  ImpactFeedbackStyle: { Medium: "medium" }, NotificationFeedbackType: { Success: "success" },
}));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: jest.fn(async () => ({})), openAuthSessionAsync: jest.fn(async () => ({ type: "cancel" })) }));
jest.mock("expo-document-picker", () => ({ getDocumentAsync: jest.fn(async () => ({ canceled: true, assets: null })) }));
jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock("expo-crypto", () => {
  const nodeCrypto = require("crypto");
  return {
    randomUUID: () => "00000000-0000-4000-8000-000000000000",
    getRandomBytes: (n) => new Uint8Array(nodeCrypto.randomBytes(n)),
    digestStringAsync: async (_alg, s) => nodeCrypto.createHash("sha256").update(s).digest("base64"),
    CryptoDigestAlgorithm: { SHA256: "SHA-256" },
    CryptoEncoding: { BASE64: "base64" },
  };
});
jest.mock("react-native-svg", () => {
  const { View } = require("react-native");
  const React = require("react");
  const C = (props) => React.createElement(View, props, props.children);
  return { __esModule: true, default: C, Svg: C, Path: C, Rect: C, Circle: C, Ellipse: C, G: C, Polyline: C, Defs: C, LinearGradient: C, Stop: C, Line: C, RadialGradient: C };
});
jest.mock("react-native-gesture-handler", () => {
  const { View } = require("react-native");
  const React = require("react");
  const chain = () => {
    const g = {};
    for (const m of ["onBegin", "onStart", "onUpdate", "onEnd", "onFinalize", "onTouchesDown", "onTouchesMove", "onTouchesUp", "activeOffsetX", "activeOffsetY", "failOffsetX", "failOffsetY", "enabled", "hitSlop", "minDistance", "minDuration", "maxPointers", "shouldCancelWhenOutside", "simultaneousWithExternalGesture", "runOnJS"]) {
      g[m] = () => g;
    }
    return g;
  };
  return {
    GestureHandlerRootView: ({ children, ...p }) => React.createElement(View, p, children),
    GestureDetector: ({ children }) => children,
    Gesture: { Pan: chain, Tap: chain, LongPress: chain, Simultaneous: chain, Race: chain },
  };
});
jest.mock("react-native-reanimated", () => {
  const React = require("react");
  const { View, Text, ScrollView, FlatList, Pressable } = require("react-native");
  const enteringMock = () => {
    const o = { duration: () => o, delay: () => o, springify: () => o, damping: () => o, stiffness: () => o, mass: () => o, withInitialValues: () => o };
    return o;
  };
  const makeAnim = (name, Comp) => {
    const C = React.forwardRef((props, ref) => React.createElement(Comp || Pressable, { ...props, ref }));
    C.displayName = name;
    return C;
  };
  const Animated = {
    View: makeAnim("AnimatedView", View),
    Text: makeAnim("AnimatedText", Text),
    ScrollView: makeAnim("AnimatedScrollView", ScrollView),
    FlatList: makeAnim("AnimatedFlatList", FlatList),
    createAnimatedComponent: (Comp) => makeAnim("AnimatedCustom", Comp || Pressable),
  };
  return {
    __esModule: true,
    default: Animated,
    ...Animated,
    useSharedValue: (init) => {
      const ref = React.useRef(null);
      if (!ref.current) {
        const box = {
          value: init,
          get() { return box.value; },
          set(v) { box.value = typeof v === "function" ? v(box.value) : v; },
        };
        ref.current = box;
      }
      return ref.current;
    },
    useAnimatedStyle: (fn) => { try { return fn(); } catch { return {}; } },
    useAnimatedReaction: () => {},
    useAnimatedProps: (fn) => { try { return fn(); } catch { return {}; } },
    useAnimatedScrollHandler: (handler) => (e) => {
      if (typeof handler === "function") handler(e?.nativeEvent ?? { contentOffset: { y: 0 } });
      else if (handler && typeof handler.onScroll === "function") handler.onScroll(e?.nativeEvent ?? { contentOffset: { y: 0 } });
    },
    withSpring: (v, _cfg, cb) => { if (typeof cb === "function") cb(true); return v; },
    withTiming: (v, _cfg, cb) => { if (typeof cb === "function") cb(true); return v; },
    withDelay: (_d, v) => v,
    withSequence: (...vals) => vals[vals.length - 1],
    withRepeat: (v) => v,
    cancelAnimation: () => {},
    runOnJS: (fn) => fn,
    runOnUI: (fn) => fn,
    interpolate: (x, inp, out) => {
      if (!inp?.length || !out?.length) return 0;
      if (x <= inp[0]) return out[0];
      if (x >= inp[inp.length - 1]) return out[out.length - 1];
      const span = inp[inp.length - 1] - inp[0];
      const t = span ? (x - inp[0]) / span : 0;
      return out[0] + (out[out.length - 1] - out[0]) * t;
    },
    interpolateColor: (_x, _inp, out) => out?.[0] ?? "transparent",
    Extrapolation: { CLAMP: "clamp", EXTEND: "extend" },
    Easing: {
      linear: (x) => x,
      quad: (x) => x * x,
      cubic: (x) => x * x * x,
      in: (fn) => fn,
      out: (fn) => fn,
      inOut: (fn) => fn,
      bezier: () => (x) => x,
    },
    FadeIn: enteringMock(),
    FadeInDown: enteringMock(),
    FadeInUp: enteringMock(),
    FadeOut: enteringMock(),
    FadeOutUp: enteringMock(),
    ZoomIn: enteringMock(),
    Layout: enteringMock(),
    LinearTransition: enteringMock(),
  };
});
jest.setTimeout(15000);
