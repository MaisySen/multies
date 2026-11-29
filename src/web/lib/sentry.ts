/**
 * Browser error tracking with the official Sentry SDK. Off unless the server reports a DSN,
 * and loaded only then (it is about a third of the first-load JavaScript otherwise).
 */
import { shouldHoldBack as slowConnection } from "./prefetch";
import { isStaleChunkError } from "./stale-chunk";

let scrubAllowed: ((type: unknown) => boolean) | null = null;

type SentryModule = typeof import("@sentry/react");
let sdk: SentryModule | null = null;
type Queued = { err: unknown; warning?: { tags?: Record<string, string> } };
const early: Queued[] = [];

/**
 * R73: a page file that could not load (offline, a flaky network, a tab open across a release) is a warning, not an
 * error: the app shows its own Retry note. This also catches any such failure the app did not report itself.
 */
export function downgradePageLoadFailures<E extends { level?: string; exception?: { values?: { type?: string; value?: string }[] } }>(event: E): E {
  const hit = (event.exception?.values ?? []).some((v) => v.type === "PageLoadError" || isStaleChunkError(`${v.type ?? ""} ${v.value ?? ""}`));
  if (hit && (event.level === undefined || event.level === "error" || event.level === "fatal")) event.level = "warning";
  return event;
}

type SentryBootConfig = { sentry: { dsn: string; environment: string; release?: string; tracesSampleRate?: number } | null };

export async function startSentry(getConfig?: () => Promise<SentryBootConfig | null>) {
  try {
    const config = getConfig
      ? await getConfig()
      : (await (await fetch("/api/config", { credentials: "same-origin" })).json()) as SentryBootConfig;
    if (!config?.sentry || sdk) return;
    const [mod, { envelopeItemAllowed, sentryPrivacy }] = await Promise.all([import("@sentry/react"), import("../../shared/sentry-scrub")]);
    scrubAllowed = envelopeItemAllowed;
    mod.init({
      dsn: config.sentry.dsn,
      environment: config.sentry.environment,
      release: config.sentry.release,
      // POL3: reports go through our own origin (POST /api/monitoring/tunnel), which checks and forwards them.
      tunnel: "/api/monitoring/tunnel",
      // Performance tracing: page loads, navigations and API calls (same origin only).
      // POL5: no long task or long animation frame spans (a phone video compositor makes thousands of them).
      integrations: [mod.browserTracingIntegration({ enableLongTask: false, enableLongAnimationFrame: false })],
      tracesSampleRate: config.sentry.tracesSampleRate ?? 0.1,
      tracePropagationTargets: [/^\/api\//],
      ...sentryPrivacy,
      ...BROWSER_TRACE_OPTIONS,
      beforeSend: (event) => sentryPrivacy.beforeSend(downgradePageLoadFailures(event)),
    });
    // POL5: only plain report items leave; attachments, replays and profiles are dropped before the tunnel.
    mod.getClient()?.on("beforeEnvelope", filterEnvelope);
    sdk = mod;
    for (const q of early.splice(0)) mod.captureException(q.err, q.warning ? { level: "warning", tags: q.warning.tags } : undefined);
  } catch {
    // Error tracking must never break the app.
  }
}

/**
 * POL5: traces leave as one transaction per page or call (the SDK's static lifecycle), so the transaction hook can
 * drop noisy spans and cap the rest under the trace budget. The SDK's default streamed lifecycle batches up to 1000
 * spans per post (measured 330 to 440 KB on an emulated phone call, refused by the tunnel) and skips that hook.
 * beforeSendSpan is left out here: the transaction hook scrubs every span instead.
 */
export const BROWSER_TRACE_OPTIONS = { traceLifecycle: "static" as const, beforeSendSpan: undefined };

/** POL5: the most one envelope item may weigh once serialised; a heavier item is dropped, never sent to be refused. */
export const MAX_ITEM_BYTES = 150_000;

/** POL5: removes every envelope item whose type is not on the allowed list, or that is too heavy, in place. */
export function filterEnvelope(envelope: unknown) {
  const allow = scrubAllowed ?? ((type: unknown) => type === "event" || type === "transaction" || type === "client_report");
  const items = Array.isArray(envelope) ? (envelope[1] as unknown) : null;
  if (!Array.isArray(items)) return;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = Array.isArray(items[i]) ? (items[i] as unknown[]) : [];
    const head = item[0] as { type?: unknown } | undefined;
    let heavy = false;
    if (allow(head?.type)) {
      try { const body = item[1]; heavy = (typeof body === "string" ? body.length : JSON.stringify(body)?.length ?? 0) > MAX_ITEM_BYTES; } catch { heavy = true; }
    }
    if (!allow(head?.type) || heavy) items.splice(i, 1);
  }
}

export const sentryEnabled = () => !!sdk;

type Target = Pick<Window, "addEventListener" | "removeEventListener">;
let pendingBoot: (() => void) | null = null;

/**
 * R34: errors thrown on the page before the SDK has loaded go into the small queue above and are sent once it
 * starts. The SDK installs its own global handlers when it starts, so these step aside then. Returns a stop function.
 */
export function queueEarlyErrors(target: Target = window): () => void {
  const onError = (e: Event) => captureError((e as ErrorEvent).error ?? new Error((e as ErrorEvent).message || "Script error"));
  const onRejection = (e: Event) => captureError((e as PromiseRejectionEvent).reason);
  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);
  return () => {
    target.removeEventListener("error", onError);
    target.removeEventListener("unhandledrejection", onRejection);
  };
}

/** Errors waiting for the SDK (tests and the admin page read this). */
export const queuedErrorCount = () => early.length;

/**
 * R34: error tracking starts only after the page has loaded and the browser is idle (at most 4 s after load),
 * so its code is never on a page's critical path (sign in was spending 148 KB on it before first paint).
 */
/** POL2 (HQ MB-343): error tracking runs only on signed in pages (/app, and /guest for invited guests). */
export function tracksErrors(pathname: string): boolean {
  return /^\/(app|guest)(\/|$)/.test(pathname);
}

const SENTRY_SETTLE_MS = 2500;

export function scheduleSentry(win: Window & typeof globalThis = window, getConfig?: () => Promise<SentryBootConfig | null>) {
  const stopEarly = queueEarlyErrors(win);
  let booted = false;
  let settleTimer: number | undefined;
  const boot = () => {
    if (booted) return;
    booted = true;
    pendingBoot = null;
    if (settleTimer !== undefined) win.clearTimeout(settleTimer);
    void startSentry(getConfig).finally(stopEarly);
  };
  const slow = slowConnection(win.navigator as unknown as Parameters<typeof slowConnection>[0]);
  const start = () => {
    // MPLAT-81: defer loading the 428 KB SDK until after first paint + Home settle, unless errors already queued.
    if (early.length > 0 || slow || typeof win.requestAnimationFrame !== "function") {
      boot();
      return;
    }
    pendingBoot = boot;
    win.requestAnimationFrame(() => {
      win.requestAnimationFrame(() => {
        if (booted) return;
        settleTimer = win.setTimeout(boot, SENTRY_SETTLE_MS);
      });
    });
  };
  const ric = (win as { requestIdleCallback?: Window["requestIdleCallback"] }).requestIdleCallback;
  const now = () => (typeof ric === "function" ? ric.call(win, start, { timeout: 4000 }) : win.setTimeout(start, 1500));
  // R40 (MB-203): on a slow phone network the SDK (about 145 KB) waits 20 s more, so the opened page's data and
  // images come first. Errors in the meantime are queued above and sent once it starts.
  const idle = () => (slow ? win.setTimeout(now, 20_000) : now());
  if (win.document.readyState === "complete") idle();
  else win.addEventListener("load", idle, { once: true });
}

/** Reports an error; errors raised before the SDK loads are queued (up to 10). */
export function captureError(err: unknown) {
  if (sdk) sdk.captureException(err);
  else {
    if (early.length < 10) early.push({ err });
    pendingBoot?.();
  }
}

/** R73: reports something the app handled (a page that could not load) at warning level. */
export function captureWarning(err: unknown, tags?: Record<string, string>) {
  if (sdk) sdk.captureException(err, { level: "warning", tags });
  else {
    if (early.length < 10) early.push({ err, warning: { tags } });
    pendingBoot?.();
  }
}

/** Sends one test event and waits for it to leave the browser. Returns the event id. */
export async function sendSentryTest() {
  if (!sdk) return null;
  const id = sdk.captureException(new Error(`Multies web test event (${new Date().toISOString()})`));
  await sdk.flush(3000);
  return id;
}
