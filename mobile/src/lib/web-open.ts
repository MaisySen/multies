/**
 * M2 (1.10.10): open a web page inside the app, signed in. The app asks the server for a one time code
 * (POST /api/auth/mobile/web-link) and opens the sign in link with it in the in-app browser, so there is no
 * second sign in. A server without that route (404) gets the plain page, which may ask the person to sign in; the
 * app remembers that for this session and stops asking.
 */
import { Alert, Linking } from "react-native";
import * as WebBrowser from "expo-web-browser";
import type { Transport } from "@/api/transport";
import { API_BASE, FEATURES } from "@/config";
import { appPathOf, browserBridgePath, inAppOptions, openInSystemBrowser, opensInSystemBrowser, signedInUrl } from "./web-link";
import { router } from "expo-router";
import { nativeRoute } from "./nav-menu";
import { webTransport } from "./web-transport";

function alertOpenFailed(): false {
  Alert.alert("Couldn't open page", "Unable to open this link in a browser right now.");
  return false;
}

async function openBrowserOrFallback(url: string): Promise<boolean> {
  try {
    await WebBrowser.openBrowserAsync(url, inAppOptions());
    return true;
  } catch {
    try {
      const supported = typeof Linking.canOpenURL === "function" ? await Linking.canOpenURL(url) : true;
      if (supported) {
        await Linking.openURL(url);
        return true;
      }
    } catch {
      // Fall through to alert below.
    }
    return alertOpenFailed();
  }
}

async function openSystemOrAlert(url: string): Promise<boolean> {
  const mode = await openInSystemBrowser(url);
  return mode === "none" ? alertOpenFailed() : true;
}

/** Opens any https page (policies, help, a public page, or this server) inside the app. Never another app. */
export async function openInApp(url: string): Promise<boolean> {
  if (typeof url !== "string" || !(/^https:\/\//i.test(url) || url.startsWith(`${API_BASE}/`))) return false;
  return openBrowserOrFallback(url);
}

/** Opens one of the web app's own pages inside the app, already signed in. */
export async function openWebPage(transport: Pick<Transport, "request">, path: string): Promise<boolean> {
  const url = await signedInUrl(transport, path);
  return opensInSystemBrowser(path) ? openSystemOrAlert(url) : openBrowserOrFallback(url);
}

export { registerWebTransport } from "./web-transport";
export { appPathOf, browserBridgePath, inAppOptions, openInSystemBrowser, opensInSystemBrowser, resetWebLink, safeAppPath, signedInUrl, withQueryParam } from "./web-link";

/** Any page: the web app's own pages open signed in, anything else https opens inside the app. */
export async function openWeb(urlOrPath: string): Promise<boolean> {
  const path = appPathOf(urlOrPath);
  if (path) {
    const current = webTransport();
    if (current) return openWebPage(current, path);
    const target = `${API_BASE}${browserBridgePath(path)}`;
    return opensInSystemBrowser(path) ? openSystemOrAlert(target) : openInApp(target);
  }
  return openInApp(urlOrPath);
}

/** A web app page: its app screen when there is one, else the page inside the app, signed in. */
export async function openAppPath(urlOrPath: string): Promise<void> {
  const path = appPathOf(urlOrPath);
  const screen = path ? nativeRoute(path, { tasks: FEATURES.tasks }) : null;
  if (screen) { router.push(screen as never); return; }
  await openWeb(urlOrPath);
}
