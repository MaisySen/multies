export interface InAppBrowserInfo {
  isInApp: boolean;
  appName: string | null;
}

const PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/Instagram/i, "Instagram"],
  [/FBAN|FBAV|FB_IAB/i, "Facebook"],
  [/LinkedInApp/i, "LinkedIn"],
  [/MicroMessenger/i, "WeChat"],
  [/\bLine\//i, "LINE"],
  [/musical_ly|BytedanceWebview|TikTok/i, "TikTok"],
  [/Twitter/i, "X / Twitter"],
  [/; wv\)/i, "embedded in-app browser"],
];

/**
 * Detects embedded social/chat webviews where third-party OAuth popups, passkeys,
 * or persistent browser sessions often break. Never throws in SSR.
 */
export function detectInAppBrowser(ua?: string | null): InAppBrowserInfo {
  const agent = ua ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");
  if (!agent) return { isInApp: false, appName: null };
  for (const [re, appName] of PATTERNS) {
    if (re.test(agent)) return { isInApp: true, appName };
  }
  return { isInApp: false, appName: null };
}
