import { Linking } from "react-native";
import { classifyMultiesLink } from "./linkify";
import { openMeeting } from "./meetings";
import { openAppPath } from "./web-open";

/** Opens a Multies meeting/room link in the browser call flow, other Multies /app links natively/in-app, or delegates external links via Linking.openURL. */
export async function openMultiesOrExternalUrl(url: string, onExternalError?: () => void): Promise<void> {
  const m = classifyMultiesLink(url);
  if (m) {
    if (m.kind === "meeting" || m.kind === "room" || m.kind === "guest-meeting" || m.kind === "public-room") {
      await openMeeting(url);
    } else {
      await openAppPath(m.path);
    }
    return;
  }
  try {
    await Linking.openURL(url);
  } catch {
    onExternalError?.();
  }
}
