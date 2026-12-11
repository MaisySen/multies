import { useEffect, useMemo, useRef } from "react";
import { AppState, Text, View } from "react-native";
import { showAlert } from "@/lib/web-alert";
import { useQueryClient } from "@tanstack/react-query";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CommandQueue, OFFLINE_SYNC_TEXT, apiExecutor, setCommandQueue, useWaitingCount, waitingLabel } from "@/lib/command-queue";
import { kv } from "@/lib/kv";
import { setOffline, useOffline } from "@/lib/offline";
import { useSession } from "@/lib/session";
import { success, warning } from "@/lib/haptics";
import { Icon } from "./ui";
import { colors, radius, space } from "@/theme";

/** How often a waiting queue tries again while the app is open. */
const RETRY_MS = 20_000;

export function useCommandQueueRunner() {
  const { api, mode, status, me } = useSession();
  const qc = useQueryClient();
  const offline = useOffline();
  const live = mode === "live" && status === "signedIn";
  const ws = me ? me.organization?.id ?? "" : null;
  const wsRef = useRef(ws);
  wsRef.current = ws;
  const queue = useMemo(() => (live ? new CommandQueue(kv(), apiExecutor(api), () => wsRef.current) : null), [live, api, ws]);
  useEffect(() => { setCommandQueue(queue); return () => setCommandQueue(null); }, [queue]);

  const flushRef = useRef<() => void>(() => {});
  useEffect(() => { flushRef.current = () => {
    if (!queue) return;
    void queue.load().then(() => {
      if (!queue.size) return;
      return queue.flush().then((r) => {
        if (r.sent) { setOffline(false); qc.invalidateQueries({ queryKey: ["tasks"] }); qc.invalidateQueries({ queryKey: ["messages"] }); success(); }
        if (r.rejected.length) {
          warning();
          const n = r.rejected.length;
          showAlert(n === 1 ? "One change couldn't be saved" : `${n} changes couldn't be saved`, r.rejected[0].error.message);
        }
      });
    }).catch(() => {});
  }; });

  useEffect(() => { if (!offline) flushRef.current(); }, [offline, queue]);
  useEffect(() => {
    const sub = AppState.addEventListener?.("change", (s) => { if (s === "active") flushRef.current(); });
    const timer = setInterval(() => flushRef.current(), RETRY_MS);
    return () => { sub?.remove(); clearInterval(timer); };
  }, []);
}

/** R33 / 1.13.0: floats cleanly above the floating glass tab dock while edits wait to sync. */
export function SyncPill({ bottom = 84 }: { bottom?: number }) {
  const count = useWaitingCount();
  const offline = useOffline();
  const insets = useSafeAreaInsets();
  if (!count) return null;
  const label = waitingLabel(count);
  return (
    <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, bottom: bottom + insets.bottom, alignItems: "center" }}>
      <View accessible accessibilityLiveRegion="polite" accessibilityLabel={offline ? `${label}. ${OFFLINE_SYNC_TEXT}` : `${label}. Syncing now.`} testID="sync-pill"
        style={{ flexDirection: "row", alignItems: "center", gap: space.sm, backgroundColor: colors.glass, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.glassBorder,
          paddingHorizontal: space.md, paddingVertical: 6, maxWidth: 340, shadowColor: "#000", shadowOpacity: 0.16, shadowRadius: 10, shadowOffset: { width: 0, height: 3 }, elevation: 4 }}>
        <Icon name={offline ? "wifi-off" : "refresh-cw"} size={14} color={offline ? colors.warn : colors.brand} />
        <View style={{ flexShrink: 1 }}>
          <Text style={{ color: colors.fg, fontSize: 12.5, fontWeight: "600" }}>{label}</Text>
          {offline ? <Text style={{ color: colors.subtle, fontSize: 11.5 }}>{OFFLINE_SYNC_TEXT}</Text> : null}
        </View>
      </View>
    </View>
  );
}
