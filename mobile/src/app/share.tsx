/**
 * Deep-link and Android Share Sheet entry route (`mymail://share?text=...`).
 * Immediately forwards shared lead payloads into Leads -> Quick Add & Send so Expo Router
 * never flashes an Unmatched Route screen.
 */
import { Redirect, useLocalSearchParams } from "expo-router";

export default function ShareRedirectScreen() {
  const params = useLocalSearchParams<{
    text?: string;
    sharedText?: string;
    phone?: string;
    vcard?: string;
    url?: string;
  }>();

  const raw =
    (typeof params.sharedText === "string" && params.sharedText.trim()) ||
    (typeof params.text === "string" && params.text.trim()) ||
    (typeof params.vcard === "string" && params.vcard.trim()) ||
    (typeof params.phone === "string" && params.phone.trim()) ||
    (typeof params.url === "string" && params.url.trim()) ||
    "";

  const href = raw
    ? (`/leads?quickAdd=1&sharedText=${encodeURIComponent(raw)}` as const)
    : ("/leads?quickAdd=1" as const);

  return <Redirect href={href as never} />;
}
