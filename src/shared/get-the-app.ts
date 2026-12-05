/**
 * WEB1: where people get the Multies phone apps, in one place. The public pages (home, support, download) read only this.
 *
 * iOS is live on the Apple App Store (id6826562106). Android Play Store listing will be added once published.
 * publicBeta.visible stays false while public App Store distribution supersedes TestFlight.
 */
export interface GetTheAppConfig {
  appStoreUrl: string | null;
  googlePlayUrl: string | null;
  publicBeta: { url: string; visible: boolean; platform: string };
}

export const GET_THE_APP: GetTheAppConfig = {
  appStoreUrl: "https://apps.apple.com/us/app/multies/id6826562106",
  googlePlayUrl: null,
  publicBeta: { url: "https://testflight.apple.com/join/RncpPJ1t", visible: false, platform: "iPhone" },
};

/** Only https links to the two app stores and TestFlight are allowed, so a typo cannot point people elsewhere. */
export const STORE_HOSTS = ["apps.apple.com", "play.google.com", "testflight.apple.com"] as const;

export function safeStoreUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (STORE_HOSTS as readonly string[]).includes(u.hostname) ? u.toString() : null;
  } catch {
    return null;
  }
}

/** What the Get the app section shows for a config: store links, the beta link, or neither. */
export function getTheAppView(cfg: GetTheAppConfig = GET_THE_APP) {
  const appStore = safeStoreUrl(cfg.appStoreUrl);
  const googlePlay = safeStoreUrl(cfg.googlePlayUrl);
  const beta = cfg.publicBeta.visible ? safeStoreUrl(cfg.publicBeta.url) : null;
  return { appStore, googlePlay, beta, betaPlatform: cfg.publicBeta.platform, onStores: !!(appStore || googlePlay) };
}
