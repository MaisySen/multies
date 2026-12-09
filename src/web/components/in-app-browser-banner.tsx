import { useState } from "react";
import { useSearchParams } from "react-router";
import { detectInAppBrowser } from "@/web/lib/in-app-browser";

export function InAppBrowserBanner() {
  const [params] = useSearchParams();
  const [dismissed, setDismissed] = useState(false);
  const [copied, setCopied] = useState(false);

  const detected = detectInAppBrowser();
  const preview = params.get("inapp_preview") === "1";
  const show = !dismissed && (detected.isInApp || preview);
  if (!show) return null;

  const copyLink = async () => {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard && typeof window !== "undefined") {
        await navigator.clipboard.writeText(window.location.href);
        setCopied(true);
      }
    } catch {
      /* ignore clipboard denial in restricted webview */
    }
  };

  return (
    <div
      role="region"
      aria-label="Browser compatibility notice"
      data-testid="in-app-browser-banner"
      className="mb-4 rounded-xl border border-warn/40 bg-elevated px-3.5 py-2.5 text-xs text-fg"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="space-y-1">
          <p className="font-medium">
            {detected.appName ? `Opened inside ${detected.appName}. ` : ""}
            Open in your browser for smooth sign-in and passkeys.
          </p>
          <p className="text-muted">
            Tap the share/menu button in this view and pick &ldquo;Open in Browser&rdquo;.
          </p>
          <div className="pt-1">
            <button
              type="button"
              onClick={() => void copyLink()}
              className="font-medium text-brand-hover underline underline-offset-2"
            >
              {copied ? "Link copied" : "Copy sign-in link"}
            </button>
          </div>
        </div>
        <button
          type="button"
          aria-label="Dismiss browser notice"
          onClick={() => setDismissed(true)}
          className="rounded px-1.5 py-0.5 text-muted hover:text-fg"
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}
