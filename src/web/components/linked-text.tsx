import type { ReactNode } from "react";
import { Link } from "react-router";
import { parseLinks, type MultiesLink } from "@/shared/linkify";
import { cn } from "@/web/lib/cn";

export function currentWebOrigin(): string | undefined {
  return typeof window !== "undefined" ? window.location.origin : undefined;
}

/**
 * Renders plain chat/comment/notes text with safe, clickable URLs:
 * - external links always open in a new tab with noopener noreferrer
 * - same-origin /app/... links use React Router <Link> unless `newTabOnly` is true
 *   (in-call chat / webinar / side panel always open in a new tab so a click never drops the call)
 * - external/untrusted messages (`outside`) keep URLs non-clickable
 */
export function LinkedText({
  text,
  newTabOnly = false,
  outside = false,
  onDark = false,
  className,
}: {
  text: string;
  newTabOnly?: boolean;
  outside?: boolean;
  onDark?: boolean;
  className?: string;
}) {
  const segs = parseLinks(text, currentWebOrigin());
  if (!segs.length) return <>{text}</>;
  const linkCls = onDark
    ? "text-sky-300 underline decoration-sky-300/60 underline-offset-2 break-all hover:text-sky-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 rounded-sm"
    : "text-brand-hover underline decoration-brand/40 underline-offset-2 break-all hover:decoration-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand rounded-sm";
  return (
    <>
      {segs.map((s, i) => {
        if (s.kind === "text") return <span key={i} className={className}>{s.text}</span>;
        if (outside) {
          return (
            <span
              key={i}
              title="From outside your workspace: link disabled"
              className="underline decoration-dotted underline-offset-2 break-all"
            >
              {s.label}
            </span>
          );
        }
        if (!newTabOnly && s.multies?.kind !== undefined && s.multies.path.startsWith("/app/")) {
          return (
            <Link key={i} to={s.multies.path} className={cn(linkCls, className)}>
              {s.label}
            </Link>
          );
        }
        return (
          <a
            key={i}
            href={s.href}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(linkCls, className)}
            onClick={(e) => e.stopPropagation()}
          >
            {s.label}
          </a>
        );
      })}
    </>
  );
}

/** Formatter passed to LiveKit <VideoConference chatMessageFormatter={...} /> so links open safely in a new tab. */
export function formatCallChatMessage(message: string): ReactNode {
  return <LinkedText text={message} newTabOnly onDark />;
}

/** Extracts unique Multies meeting/room links from a message body (same origin or relative). */
export function extractMultiesJoinLinks(body: string): MultiesLink[] {
  const out: MultiesLink[] = [];
  const seen = new Set<string>();
  for (const seg of parseLinks(body, currentWebOrigin())) {
    if (seg.kind !== "link" || !seg.multies) continue;
    if (seg.multies.kind === "app") continue;
    if (seen.has(seg.multies.path)) continue;
    seen.add(seg.multies.path);
    out.push(seg.multies);
  }
  return out;
}
