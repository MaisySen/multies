import { Platform } from "react-native";
import * as WebBrowser from "expo-web-browser";
import { API_BASE } from "@/config";
import { resolveNativeIntentPath } from "@/lib/native-intent";
import { inAppOptions, openInSystemBrowser } from "@/lib/web-link";

/** Maps Universal Links and Android App Links into native routes before Expo Router matches them. */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  const res = resolveNativeIntentPath(path, API_BASE);
  if (res.externalUrl && Platform.OS !== "web") {
    setTimeout(() => {
      if (res.externalMode === "system") {
        void openInSystemBrowser(res.externalUrl!);
      } else {
        void WebBrowser.openBrowserAsync(res.externalUrl!, inAppOptions()).catch(() => {});
      }
    }, 0);
  }
  return res.route;
}
