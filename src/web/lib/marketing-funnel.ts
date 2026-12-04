/**
 * Cookieless marketing funnel beacons from public pages.
 * Honours Do Not Track / Global Privacy Control. Never sends email or other PII.
 */
import {
  isMarketingFunnelEvent,
  sanitizeFunnelProps,
  type MarketingFunnelEvent,
} from "@/shared/marketing-funnel";

const ENDPOINT = "/api/marketing/funnel";

function optedOut(): boolean {
  if (typeof navigator === "undefined") return true;
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  const win = typeof window !== "undefined" ? (window as unknown as { doNotTrack?: string }) : undefined;
  return nav.globalPrivacyControl === true || nav.doNotTrack === "1" || nav.doNotTrack === "yes" || win?.doNotTrack === "1";
}

/** Fire-and-forget funnel event. Safe to call from click handlers and effects. */
export function trackFunnel(
  name: MarketingFunnelEvent,
  props?: Record<string, unknown>,
): void {
  if (typeof window === "undefined" || optedOut()) return;
  if (!isMarketingFunnelEvent(name)) return;
  const body = JSON.stringify({
    events: [{ name, props: sanitizeFunnelProps(props) }],
  });
  try {
    if (navigator.sendBeacon) {
      const ok = navigator.sendBeacon(ENDPOINT, new Blob([body], { type: "application/json" }));
      if (ok) return;
    }
  } catch { /* fall through */ }
  void fetch(ENDPOINT, {
    method: "POST",
    keepalive: true,
    headers: { "content-type": "application/json" },
    body,
  }).catch(() => undefined);
}
