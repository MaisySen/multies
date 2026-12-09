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
export const FIRST_TOUCH_STORAGE_KEY = "multies_first_touch_v1";
const FIRST_TOUCH_TTL_MS = 30 * 86_400_000;
const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"] as const;

export interface FirstTouchAttribution {
  capturedAt: number;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_term?: string;
  utm_content?: string;
  referrer_host?: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

function browserStorage(): StorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function getFirstTouchAttribution(
  st: StorageLike | null = browserStorage(),
  now = Date.now(),
): FirstTouchAttribution | null {
  if (!st) return null;
  try {
    const raw = st.getItem(FIRST_TOUCH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as FirstTouchAttribution;
    if (!parsed || typeof parsed.capturedAt !== "number") return null;
    if (now - parsed.capturedAt > FIRST_TOUCH_TTL_MS) {
      st.removeItem?.(FIRST_TOUCH_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Captures first-touch UTM query parameters and external referrer host once per visitor
 * (immutable until expired after 30 days). Never overwrites existing attribution on repeat visits.
 */
export function captureFirstTouchAttribution(
  url?: string,
  referrer?: string,
  st: StorageLike | null = browserStorage(),
  now = Date.now(),
): FirstTouchAttribution | null {
  if (!st) return null;
  const existing = getFirstTouchAttribution(st, now);
  if (existing) return existing;

  const targetUrl = url ?? (typeof window !== "undefined" ? window.location.href : "");
  const ref = referrer ?? (typeof document !== "undefined" ? document.referrer : "");
  const record: FirstTouchAttribution = { capturedAt: now };
  let hasData = false;

  if (targetUrl) {
    try {
      const parsed = new URL(targetUrl, "https://multies.si");
      for (const key of UTM_KEYS) {
        const val = parsed.searchParams.get(key)?.trim().toLowerCase().slice(0, 64);
        if (val && /^[a-z0-9][a-z0-9_.-]{0,63}$/.test(val)) {
          record[key] = val;
          hasData = true;
        }
      }
    } catch {
      /* ignore invalid URL */
    }
  }

  if (ref) {
    try {
      const refUrl = new URL(ref);
      const currentHost = targetUrl ? new URL(targetUrl, "https://multies.si").hostname : "";
      const refHost = refUrl.hostname.toLowerCase();
      if (refHost && refHost !== currentHost && /^[a-z0-9.-]{1,64}$/.test(refHost)) {
        record.referrer_host = refHost;
        hasData = true;
      }
    } catch {
      /* ignore invalid referrer */
    }
  }

  if (!hasData) return null;
  try {
    st.setItem(FIRST_TOUCH_STORAGE_KEY, JSON.stringify(record));
  } catch {
    /* ignore storage quota failures */
  }
  return record;
}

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
  const firstTouch = captureFirstTouchAttribution();
  const mergedProps = {
    ...(firstTouch ?? {}),
    ...(props ?? {}),
  };
  const body = JSON.stringify({
    events: [{ name, props: sanitizeFunnelProps(mergedProps) }],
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
