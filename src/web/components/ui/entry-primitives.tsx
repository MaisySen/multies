import { createContext, type CSSProperties, type ReactNode } from "react";
import { cn } from "@/web/lib/cn";
import { useMarkSkeleton } from "@/web/lib/load-errors-t1g";

/** Context consumed by PageHeader in ui/misc to suppress duplicate headings inside Settings. */
export const InSettings = createContext(false);

/** Wraps an embedded page in Settings so its header drops the redundant title. */
export function SettingsEmbed({ children }: { children: ReactNode }) {
  return <InSettings.Provider value>{children}</InSettings.Provider>;
}

/** Placeholder shimmer block registered with the retryable skeleton tracker. */
export function Skeleton({ className, style }: { className?: string; style?: CSSProperties }) {
  useMarkSkeleton();
  return <div className={cn("skeleton h-4", className)} style={style} aria-hidden />;
}
