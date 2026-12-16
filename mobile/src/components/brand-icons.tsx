import { useId } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from "react-native-svg";
import { colors } from "@/theme";

export type BrandKey =
  | "whatsapp"
  | "instagram"
  | "facebook"
  | "messenger"
  | "linkedin"
  | "twitter"
  | "youtube"
  | "tiktok"
  | "threads"
  | "reddit"
  | "pinterest"
  | "gmail"
  | "outlook"
  | "mail"
  | "chat";

const ALIAS: Record<string, BrandKey> = {
  whatsapp: "whatsapp",
  wa: "whatsapp",
  whatsapp_bridge: "whatsapp",
  instagram: "instagram",
  ig: "instagram",
  facebook: "facebook",
  fb: "facebook",
  messenger: "messenger",
  linkedin: "linkedin",
  in: "linkedin",
  twitter: "twitter",
  x: "twitter",
  youtube: "youtube",
  yt: "youtube",
  tiktok: "tiktok",
  threads: "threads",
  reddit: "reddit",
  pinterest: "pinterest",
  gmail: "gmail",
  google: "gmail",
  google_mail: "gmail",
  outlook: "outlook",
  microsoft: "outlook",
  office365: "outlook",
  mail: "mail",
  email: "mail",
  smtp: "mail",
  imap: "mail",
  chat: "chat",
};

export function normalizeBrand(raw?: string | null): BrandKey {
  if (!raw) return "chat";
  const key = raw.trim().toLowerCase();
  if (ALIAS[key]) return ALIAS[key];
  if (key.includes("gmail") || key.includes("google")) return "gmail";
  if (key.includes("outlook") || key.includes("microsoft") || key.includes("office")) return "outlook";
  if (key.includes("whatsapp")) return "whatsapp";
  if (key.includes("instagram")) return "instagram";
  if (key.includes("messenger")) return "messenger";
  if (key.includes("facebook")) return "facebook";
  return "chat";
}

export const BRAND_COLOR: Record<BrandKey, string> = {
  whatsapp: "#25D366",
  instagram: "#E1306C",
  facebook: "#1877F2",
  messenger: "#0084FF",
  linkedin: "#0A66C2",
  twitter: "#0F1419",
  youtube: "#FF0000",
  tiktok: "#09090B",
  threads: "#09090B",
  reddit: "#FF4500",
  pinterest: "#E60023",
  gmail: "#EA4335",
  outlook: "#0078D4",
  mail: "#2563EB",
  chat: "#10B981",
};

export const BRAND_LABEL: Record<BrandKey, string> = {
  whatsapp: "WhatsApp",
  instagram: "Instagram",
  facebook: "Facebook",
  messenger: "Messenger",
  linkedin: "LinkedIn",
  twitter: "X",
  youtube: "YouTube",
  tiktok: "TikTok",
  threads: "Threads",
  reddit: "Reddit",
  pinterest: "Pinterest",
  gmail: "Gmail",
  outlook: "Outlook",
  mail: "Email",
  chat: "Chat",
};

function BrandPaths({ brand, color }: { brand: BrandKey; color: string }) {
  switch (brand) {
    case "whatsapp":
      return (
        <>
          <Path
            fill={color}
            fillRule="evenodd"
            clipRule="evenodd"
            d="M12.04 2C6.51 2 2.02 6.48 2.02 12c0 1.76.46 3.49 1.34 5.01L2 22l5.12-1.34A9.96 9.96 0 0 0 12.04 22C17.56 22 22 17.52 22 12S17.56 2 12.04 2Zm0 18.2a8.2 8.2 0 0 1-4.18-1.14l-.3-.18-3.04.8.81-2.96-.2-.31A8.17 8.17 0 0 1 3.84 12c0-4.52 3.68-8.2 8.2-8.2 4.52 0 8.18 3.68 8.18 8.2s-3.66 8.2-8.18 8.2Zm4.5-6.15c-.25-.12-1.46-.72-1.68-.8-.22-.08-.39-.12-.55.12-.16.25-.63.8-.78.96-.14.17-.29.19-.53.06-.25-.12-1.04-.38-1.98-1.22-.73-.65-1.23-1.46-1.37-1.7-.14-.25-.02-.38.11-.5.11-.11.25-.29.37-.43.12-.14.16-.25.25-.41.08-.17.04-.31-.02-.43-.06-.12-.55-1.33-.76-1.83-.2-.48-.4-.41-.55-.42h-.47c-.17 0-.43.06-.66.31-.23.25-.86.84-.86 2.05s.88 2.38 1 2.54c.13.17 1.74 2.66 4.21 3.73.59.25 1.05.41 1.4.52.59.19 1.13.16 1.55.1.47-.07 1.46-.6 1.66-1.17.21-.58.21-1.07.14-1.17-.06-.1-.22-.16-.47-.29Z"
          />
        </>
      );
    case "instagram":
      return (
        <>
          <Rect x={3} y={3} width={18} height={18} rx={5.2} stroke={color} strokeWidth={2} fill="none" />
          <Circle cx={12} cy={12} r={4.2} stroke={color} strokeWidth={2} fill="none" />
          <Circle cx={17.3} cy={6.7} r={1.25} fill={color} />
        </>
      );
    case "facebook":
      return (
        <Path
          fill={color}
          d="M15.12 13.5 15.65 10h-3.36V7.73c0-.96.47-1.89 1.97-1.89h1.53V2.86S14.4 2.62 13.08 2.62c-2.77 0-4.58 1.68-4.58 4.72V10H5.42v3.5H8.5V22h3.79v-8.5h2.83Z"
        />
      );
    case "messenger":
      return (
        <Path
          fill={color}
          d="M12 2.2C6.37 2.2 2 6.32 2 11.7c0 2.86 1.24 5.42 3.31 7.18V22l3.01-1.66c.99.28 2.04.43 3.13.43h.55c5.63 0 10-4.12 10-9.5S17.63 2.2 12 2.2Zm1 12.66-2.55-2.72-4.98 2.72 5.48-5.82 2.61 2.72 4.92-2.72-5.48 5.82Z"
        />
      );
    case "linkedin":
      return (
        <>
          <Circle cx={6.1} cy={6.5} r={1.75} fill={color} />
          <Rect x={4.6} y={9.6} width={3} height={9.8} rx={0.6} fill={color} />
          <Path
            fill={color}
            d="M10.1 9.6h2.86v1.34h.04c.4-.75 1.37-1.55 2.82-1.55 3.01 0 3.57 1.98 3.57 4.56v5.45h-3v-4.83c0-1.15-.02-2.64-1.61-2.64-1.61 0-1.86 1.26-1.86 2.55v4.92h-3V9.6Z"
          />
        </>
      );
    case "twitter":
      return (
        <Path
          fill={color}
          d="M18.24 3h2.9l-6.33 7.24L22.25 21h-5.82l-4.56-5.96L6.65 21H3.75l6.77-7.74L3.4 3h5.97l4.12 5.45L18.24 3Zm-1.02 16.17h1.61L8.51 4.74H6.78l10.44 14.43Z"
        />
      );
    case "youtube":
      return (
        <>
          <Path
            fill={color}
            fillRule="evenodd"
            clipRule="evenodd"
            d="M21.58 7.19a2.76 2.76 0 0 0-1.94-1.95C17.93 4.78 12 4.78 12 4.78s-5.93 0-7.64.46A2.76 2.76 0 0 0 2.42 7.2 28.9 28.9 0 0 0 2 12a28.9 28.9 0 0 0 .42 4.81 2.76 2.76 0 0 0 1.94 1.95c1.71.46 7.64.46 7.64.46s5.93 0 7.64-.46a2.76 2.76 0 0 0 1.94-1.95A28.9 28.9 0 0 0 22 12a28.9 28.9 0 0 0-.42-4.81ZM10 15.1V8.9l5.2 3.1-5.2 3.1Z"
          />
        </>
      );
    case "tiktok":
      return (
        <Path
          fill={color}
          d="M16.6 5.82A4.28 4.28 0 0 1 15.54 3h-3.09v12.4a2.59 2.59 0 0 1-2.59 2.5 2.59 2.59 0 0 1-2.59-2.59 2.59 2.59 0 0 1 2.59-2.59c.28 0 .54.04.79.13V9.7a5.7 5.7 0 0 0-.79-.05A5.68 5.68 0 0 0 4.18 15.3 5.68 5.68 0 0 0 9.86 21a5.68 5.68 0 0 0 5.68-5.68V9.02a7.34 7.34 0 0 0 4.28 1.37V7.3a4.28 4.28 0 0 1-3.22-1.48Z"
        />
      );
    case "threads":
      return (
        <Path
          fill={color}
          d="M15.88 11.4c-.11-.05-.22-.1-.33-.15-.2-3.27-1.98-5.14-5.02-5.16h-.04c-1.82 0-3.34.77-4.27 2.18l1.62 1.11c.66-1 1.7-1.22 2.65-1.22h.02c1 0 1.75.3 2.24.86.35.4.58.95.69 1.66a8.3 8.3 0 0 0-2.71-.23c-2.72.16-4.46 1.74-4.34 3.94.06 1.12.62 2.08 1.56 2.7.8.53 1.83.79 2.9.73 1.41-.08 2.52-.62 3.3-1.6.59-.75.97-1.71 1.13-2.92.68.41 1.19.95 1.46 1.62.47 1.12.5 2.95-1 4.44-1.31 1.31-2.89 1.88-5.26 1.9-2.63-.02-4.63-.86-5.93-2.51C3.27 17.07 2.6 14.84 2.58 12c.02-2.84.69-5.07 1.99-6.66 1.3-1.65 3.3-2.49 5.93-2.51 2.66.02 4.68.87 6.02 2.52.66.81 1.15 1.83 1.47 3.04l1.89-.5C19.5 6.4 18.88 5.14 18.02 4.08 16.32 1.99 13.8.91 10.52.89h-.02C7.22.91 4.72 1.99 3.07 4.09 1.51 6.07.71 8.73.69 12c.02 3.27.82 5.93 2.38 7.91 1.65 2.1 4.15 3.18 7.43 3.2h.02c2.87-.02 4.91-.77 6.6-2.46 2.2-2.2 2.14-4.96 1.41-6.68-.5-.11-.97-.97-2.65-2.57Zm-4.9 4.53c-1.18.07-2.42-.46-2.48-1.61-.05-.85.6-1.8 2.56-1.91.22-.01.44-.02.66-.02.71 0 1.37.07 1.97.21-.22 2.68-1.49 3.27-2.71 3.33Z"
        />
      );
    case "reddit":
      return (
        <>
          <Path
            fill={color}
            d="M21 12.1a2.1 2.1 0 0 0-3.57-1.49 10.2 10.2 0 0 0-5.13-1.6l.87-4.08 2.83.6a1.5 1.5 0 1 0 .25-1.16l-3.44-.73a.58.58 0 0 0-.69.44l-1 4.69a10.24 10.24 0 0 0-5.22 1.62A2.1 2.1 0 1 0 3.7 14a3.6 3.6 0 0 0-.05.61c0 3.11 3.62 5.64 8.1 5.64s8.1-2.53 8.1-5.64c0-.21-.02-.41-.05-.61A2.1 2.1 0 0 0 21 12.1ZM8.3 13.7a1.3 1.3 0 1 1 2.6 0 1.3 1.3 0 0 1-2.6 0Zm6.86 3.52c-.9.9-2.61.97-3.16.97-.55 0-2.26-.07-3.16-.97a.46.46 0 0 1 .65-.65c.56.56 1.76.76 2.51.76.75 0 1.95-.2 2.51-.76a.46.46 0 1 1 .65.65Zm-.16-2.22a1.3 1.3 0 1 1 0-2.6 1.3 1.3 0 0 1 0 2.6Z"
          />
        </>
      );
    case "pinterest":
      return (
        <Path
          fill={color}
          d="M12.15 2.5c-5.3 0-8.15 3.6-8.15 7.5 0 1.82.97 4.08 2.52 4.8.23.11.35.06.4-.16.04-.17.24-.97.33-1.35.03-.12.01-.23-.08-.34-.51-.62-.92-1.76-.92-2.82 0-2.73 2.07-5.36 5.6-5.36 3.05 0 5.18 2.08 5.18 5.05 0 3.36-1.7 5.69-3.9 5.69-1.22 0-2.13-1.01-1.84-2.25.35-1.48 1.03-3.07 1.03-4.14 0-.96-.51-1.75-1.57-1.75-1.25 0-2.25 1.29-2.25 3.02 0 1.1.37 1.84.37 1.84l-1.5 6.36c-.39 1.67.06 4.37.1 4.6.03.11.15.15.22.06.11-.14 1.48-2.06 1.86-3.44.14-.51.7-2.66.7-2.66.37.71 1.46 1.31 2.62 1.31 3.45 0 5.93-3.17 5.93-7.1 0-3.77-3.09-6.67-7.06-6.67Z"
        />
      );
    case "gmail":
      return (
        <>
          <Path
            fill={color}
            d="M3.5 6.4v11.1c0 .83.67 1.5 1.5 1.5h2V10.7l5 3.75 5-3.75V19h2c.83 0 1.5-.67 1.5-1.5V6.4c0-1.15-1.3-1.8-2.22-1.12L12 10 5.72 5.28C4.8 4.6 3.5 5.25 3.5 6.4Z"
          />
        </>
      );
    case "outlook":
      return (
        <>
          <Rect x={3} y={5} width={18} height={14} rx={2.2} stroke={color} strokeWidth={1.8} fill="none" />
          <Path d="M3.6 6.2 12 12.2l8.4-6" stroke={color} strokeWidth={1.8} fill="none" />
        </>
      );
    case "mail":
      return (
        <>
          <Rect x={3} y={5} width={18} height={14} rx={2.4} stroke={color} strokeWidth={2} fill="none" />
          <Path d="M4 7.2 12 12.6 20 7.2" stroke={color} strokeWidth={2} strokeLinecap="round" fill="none" />
        </>
      );
    case "chat":
    default:
      return (
        <Path
          fill={color}
          d="M12 3C6.48 3 2 6.86 2 11.6c0 2.62 1.37 4.97 3.54 6.54-.21 1.24-.75 2.48-1.4 3.36a.5.5 0 0 0 .48.79c1.73-.29 3.63-.95 4.92-1.69.79.16 1.62.25 2.46.25 5.52 0 10-3.86 10-8.6S17.52 3 12 3Z"
        />
      );
  }
}

export function BrandIcon({
  brand,
  size = 18,
  color,
}: {
  brand?: string | null;
  size?: number;
  color?: string;
}) {
  const key = normalizeBrand(brand);
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <BrandPaths brand={key} color={color ?? BRAND_COLOR[key]} />
    </Svg>
  );
}

export function BrandTile({
  brand,
  size = 28,
  muted = false,
  rounded = "lg",
  style,
}: {
  brand?: string | null;
  size?: number;
  muted?: boolean;
  rounded?: "full" | "lg";
  style?: StyleProp<ViewStyle>;
}) {
  const key = normalizeBrand(brand);
  const gradId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const r = rounded === "full" ? size / 2 : Math.max(6, Math.round(size * 0.27));
  const glyphSize = Math.round(size * 0.6);
  const bg = muted ? colors.elevated : BRAND_COLOR[key];
  const hasGradient = !muted && (key === "instagram" || key === "messenger");

  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        {
          width: size,
          height: size,
          borderRadius: r,
          backgroundColor: hasGradient ? "transparent" : bg,
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
          borderWidth: muted || key === "tiktok" || key === "threads" || key === "twitter" ? StyleSheet.hairlineWidth : 0,
          borderColor: colors.lineStrong,
        },
        style,
      ]}
    >
      {hasGradient ? (
        <Svg width={size} height={size} viewBox="0 0 24 24" style={StyleSheet.absoluteFill}>
          <Defs>
            {key === "instagram" ? (
              <LinearGradient id={`ig_${gradId}`} x1="0%" y1="100%" x2="100%" y2="0%">
                <Stop offset="0%" stopColor="#FEDA75" />
                <Stop offset="25%" stopColor="#FA7E1E" />
                <Stop offset="55%" stopColor="#D62976" />
                <Stop offset="80%" stopColor="#962FBF" />
                <Stop offset="100%" stopColor="#4F5BD5" />
              </LinearGradient>
            ) : (
              <LinearGradient id={`msg_${gradId}`} x1="0%" y1="0%" x2="100%" y2="100%">
                <Stop offset="0%" stopColor="#00B2FF" />
                <Stop offset="100%" stopColor="#006AFF" />
              </LinearGradient>
            )}
          </Defs>
          <Rect
            x={0}
            y={0}
            width={24}
            height={24}
            rx={rounded === "full" ? 12 : 6}
            fill={`url(#${key === "instagram" ? "ig_" : "msg_"}${gradId})`}
          />
        </Svg>
      ) : null}
      <BrandIcon brand={key} size={glyphSize} color={muted ? colors.subtle : "#FFFFFF"} />
    </View>
  );
}
