import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router";
import { randomUuid } from "@/shared/random";
import { initials } from "@/web/lib/format";
import { Button } from "@/web/components/ui/button";
import { Avatar, Card, EmptyState, Skeleton } from "@/web/components/ui/misc";
import {
  IconArrowLeft,
  IconArrowRight,
  IconDownload,
  IconExternalLink,
  IconFilePdf,
  IconMail,
  IconMapPin,
  IconPhone,
  IconWarning,
  IconWhatsapp,
} from "@/web/components/ui/icon";
import { buildWhatsAppUrl } from "./lead-format";

interface TrackedRepCard {
  name: string;
  email: string | null;
  workspaceName: string;
  phone: string | null;
  avatarUrl: string | null;
}

interface TrackedViewerPayload {
  linkId: string;
  assetId: string;
  contactId: string;
  sessionId: string;
  isBot: boolean;
  kind: "pdf" | "page" | "link";
  title: string;
  description: string;
  fileKey: string | null;
  fileName: string | null;
  mimeType: string | null;
  fileUrl?: string | null;
  pageCount: number | null;
  pageBlocks: Array<Record<string, unknown>>;
  externalUrl: string | null;
  contactName: string;
  viewCount: number;
  repCard?: TrackedRepCard;
}

interface PdfPageHandle {
  getViewport: (opts: { scale: number }) => { width: number; height: number };
  render: (opts: {
    canvasContext: CanvasRenderingContext2D;
    viewport: { width: number; height: number };
    canvas?: HTMLCanvasElement;
  }) => { promise: Promise<void>; cancel?: () => void };
}

interface PdfDocumentHandle {
  numPages: number;
  getPage: (pageNumber: number) => Promise<PdfPageHandle>;
  destroy?: () => Promise<void>;
}

const BEACON_INTERVAL_MS = 5_000;
const MIN_DWELL_MS = 250;

function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith("/api/public/t/")) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function extractYouTubeVideoId(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    let id: string | null = null;
    if (host === "youtu.be") {
      id = parsed.pathname.slice(1).split("/")[0] ?? null;
    } else if (host.endsWith("youtube.com") || host.endsWith("youtube-nocookie.com")) {
      if (parsed.pathname.startsWith("/embed/")) {
        id = parsed.pathname.split("/embed/")[1]?.split("/")[0] ?? null;
      } else if (parsed.pathname.startsWith("/shorts/")) {
        id = parsed.pathname.split("/shorts/")[1]?.split("/")[0] ?? null;
      } else if (parsed.pathname.startsWith("/live/")) {
        id = parsed.pathname.split("/live/")[1]?.split("/")[0] ?? null;
      } else {
        id = parsed.searchParams.get("v");
      }
    }
    return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

function RefinedRepBusinessCardFooter({
  repCard,
  title,
}: {
  repCard?: TrackedRepCard;
  title: string;
}) {
  if (!repCard || (!repCard.name && !repCard.workspaceName)) return null;
  const waUrl = buildWhatsAppUrl(
    repCard.phone,
    `Hi ${repCard.name || "there"}, I just viewed "${title}" and have a quick question.`,
  );

  return (
    <footer
      className="pointer-events-none fixed inset-x-0 bottom-0 z-40 px-4 pb-4 pt-2"
      data-testid="tracked-viewer-rep-footer"
    >
      <div className="pointer-events-auto mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-3 rounded-2xl bg-elevated/95 px-5 py-3 shadow-pop ring-1 ring-line backdrop-blur-md">
        <div className="flex min-w-0 items-center gap-3">
          {repCard.avatarUrl ? (
            <img
              src={repCard.avatarUrl}
              alt={repCard.name}
              className="h-9 w-9 shrink-0 rounded-full object-cover"
            />
          ) : (
            <Avatar
              label={initials(repCard.name || repCard.workspaceName || "Rep")}
              className="h-9 w-9"
            />
          )}
          <div className="min-w-0">
            <p className="truncate text-[13.5px] font-semibold text-fg">{repCard.name}</p>
            {repCard.workspaceName && (
              <p className="truncate text-xs text-muted">{repCard.workspaceName}</p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {waUrl && (
            <a
              href={waUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-ok px-3.5 text-xs font-semibold text-white transition-opacity hover:opacity-90"
            >
              <IconWhatsapp className="h-3.5 w-3.5" />
              WhatsApp
            </a>
          )}
          {repCard.phone && (
            <a
              href={`tel:${repCard.phone}`}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-3 text-xs font-medium text-fg transition-colors hover:bg-hover"
            >
              <IconPhone className="h-3.5 w-3.5" />
              Call
            </a>
          )}
          {repCard.email && (
            <a
              href={`mailto:${repCard.email}?subject=${encodeURIComponent(`Re: ${title}`)}`}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-3 text-xs font-medium text-fg transition-colors hover:bg-hover"
            >
              <IconMail className="h-3.5 w-3.5" />
              Email
            </a>
          )}
        </div>
      </div>
    </footer>
  );
}

export function TrackedContentPublicPage() {
  const { token } = useParams<{ token: string }>();
  const [payload, setPayload] = useState<TrackedViewerPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // PDF viewer state
  const [pdfDoc, setPdfDoc] = useState<PdfDocumentHandle | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [scale, setScale] = useState(1.2);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // Dwell beacon tracking refs
  const sessionIdRef = useRef<string>(`tvs-${randomUuid()}`);
  const activePageRef = useRef<number>(1);
  const pageStartedAtRef = useRef<number>(Date.now());
  const tokenRef = useRef<string | undefined>(token);
  tokenRef.current = token;

  const postBeacon = useCallback((page: number, deltaMs: number, useSendBeacon = false) => {
    const activeToken = tokenRef.current;
    if (!activeToken || deltaMs < MIN_DWELL_MS) return;
    const url = `/api/public/t/${encodeURIComponent(activeToken)}/beacon`;
    const body = JSON.stringify({
      sessionId: sessionIdRef.current,
      page: Math.max(1, Math.floor(page)),
      deltaMs: Math.round(deltaMs),
    });

    if (
      useSendBeacon &&
      typeof navigator !== "undefined" &&
      typeof navigator.sendBeacon === "function"
    ) {
      const blob = new Blob([body], { type: "application/json" });
      navigator.sendBeacon(url, blob);
      return;
    }

    void fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      keepalive: true,
    }).catch(() => {
      // Dwell beacons are best-effort and should never interrupt reading.
    });
  }, []);

  const flushCurrentPageDwell = useCallback(
    (useSendBeacon = false) => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden" &&
        !useSendBeacon
      ) {
        return;
      }
      const now = Date.now();
      const deltaMs = now - pageStartedAtRef.current;
      pageStartedAtRef.current = now;
      if (deltaMs >= MIN_DWELL_MS) {
        postBeacon(activePageRef.current, deltaMs, useSendBeacon);
      }
    },
    [postBeacon],
  );

  useEffect(() => {
    if (typeof document === "undefined") return;
    document.title = payload?.title ? `${payload.title} | Multies` : "Tracked Document | Multies";
  }, [payload?.title]);

  useEffect(() => {
    if (!token) {
      setError("Missing tracked content token.");
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    const url = `/api/public/t/${encodeURIComponent(token)}?sessionId=${encodeURIComponent(sessionIdRef.current)}`;
    fetch(url)
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(
            res.status === 404
              ? "This tracked link was not found or has expired."
              : "This tracked link is unavailable right now.",
          );
        }
        return (await res.json()) as TrackedViewerPayload;
      })
      .then((data) => {
        if (cancelled) return;
        if (data.sessionId) sessionIdRef.current = data.sessionId;
        setPayload(data);
        setTotalPages(Math.max(1, data.pageCount ?? 1));
        setCurrentPage(1);
        activePageRef.current = 1;
        pageStartedAtRef.current = Date.now();
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "This tracked link is unavailable right now.");
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [token]);

  useEffect(() => {
    if (!payload || payload.kind === "link") return;

    pageStartedAtRef.current = Date.now();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        flushCurrentPageDwell(false);
      }
    }, BEACON_INTERVAL_MS);

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flushCurrentPageDwell(true);
      } else {
        pageStartedAtRef.current = Date.now();
      }
    };

    const onPageHide = () => {
      flushCurrentPageDwell(true);
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
      flushCurrentPageDwell(true);
    };
  }, [payload, flushCurrentPageDwell]);

  const safeRedirectUrl = useMemo(() => safeHttpUrl(payload?.externalUrl), [payload?.externalUrl]);

  useEffect(() => {
    if (!payload || payload.kind !== "link" || !safeRedirectUrl) return;
    postBeacon(1, 500, true);
    const timer = window.setTimeout(() => {
      window.location.replace(safeRedirectUrl);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [payload, safeRedirectUrl, postBeacon]);

  const isUploadedImage = Boolean(payload?.mimeType?.toLowerCase().startsWith("image/"));
  const fileSourceUrl = useMemo(() => {
    if (!payload || payload.kind !== "pdf") return null;
    return safeHttpUrl(payload.fileUrl || payload.externalUrl);
  }, [payload]);

  useEffect(() => {
    if (!payload || payload.kind !== "pdf" || !fileSourceUrl || isUploadedImage) return;

    let cancelled = false;
    let loadedDoc: PdfDocumentHandle | null = null;
    setPdfError(null);

    void import("pdfjs-dist")
      .then(async (pdfjs) => {
        if (cancelled) return;
        try {
          if (pdfjs.GlobalWorkerOptions && !pdfjs.GlobalWorkerOptions.workerSrc) {
            pdfjs.GlobalWorkerOptions.workerSrc = new URL(
              "pdfjs-dist/build/pdf.worker.min.mjs",
              import.meta.url,
            ).toString();
          }
        } catch {
          // Proceed even if bundler worker URL resolution falls back.
        }
        const task = pdfjs.getDocument({ url: fileSourceUrl });
        const doc = (await task.promise) as unknown as PdfDocumentHandle;
        if (cancelled) {
          void doc.destroy?.();
          return;
        }
        loadedDoc = doc;
        setPdfDoc(doc);
        setTotalPages(Math.max(1, doc.numPages || payload.pageCount || 1));
      })
      .catch(() => {
        if (cancelled) return;
        setPdfError(
          "Interactive PDF rendering is unavailable for this source. You can still page through or open the PDF directly.",
        );
      });

    return () => {
      cancelled = true;
      void loadedDoc?.destroy?.();
      setPdfDoc(null);
    };
  }, [payload, fileSourceUrl, isUploadedImage]);

  useEffect(() => {
    if (!pdfDoc || !canvasRef.current) return;
    let cancelled = false;
    let renderTask: { promise: Promise<void>; cancel?: () => void } | null = null;

    void pdfDoc
      .getPage(currentPage)
      .then((page) => {
        if (cancelled || !canvasRef.current) return;
        const canvas = canvasRef.current;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 2) : 1;
        const viewport = page.getViewport({ scale: scale * dpr });
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
        canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;
        renderTask = page.render({ canvasContext: ctx, viewport, canvas });
        return renderTask.promise;
      })
      .catch(() => {
        // Ignore cancelled renders when paging rapidly.
      });

    return () => {
      cancelled = true;
      renderTask?.cancel?.();
    };
  }, [pdfDoc, currentPage, scale]);

  const goToPage = useCallback(
    (nextPage: number) => {
      const clamped = Math.max(1, Math.min(totalPages, nextPage));
      if (clamped === activePageRef.current) return;
      flushCurrentPageDwell(false);
      activePageRef.current = clamped;
      pageStartedAtRef.current = Date.now();
      setCurrentPage(clamped);
    },
    [totalPages, flushCurrentPageDwell],
  );

  useEffect(() => {
    if (!payload || payload.kind !== "pdf" || isUploadedImage) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight" || e.key === "PageDown") {
        goToPage(activePageRef.current + 1);
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        goToPage(activePageRef.current - 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [payload, goToPage, isUploadedImage]);

  if (loading) {
    return (
      <main className="mx-auto max-w-3xl px-6 py-14" data-testid="tracked-viewer-loading">
        <Skeleton className="mb-6 h-10 w-2/3" />
        <Skeleton className="h-[60vh] rounded-2xl" />
      </main>
    );
  }

  if (error || !payload) {
    return (
      <main className="mx-auto max-w-xl px-6 py-20" data-testid="tracked-viewer-error">
        <Card>
          <EmptyState
            icon={<IconWarning />}
            headingLevel="h1"
            title="Content unavailable"
            body={error || "This link could not be opened."}
          />
        </Card>
      </main>
    );
  }

  // External link redirect screen
  if (payload.kind === "link") {
    return (
      <main
        className="mx-auto max-w-xl px-6 py-20 pb-32"
        data-testid="tracked-viewer-redirect"
      >
        <div className="rounded-2xl bg-surface p-10 text-center shadow-[var(--ds-shadow-card,0_0_0_1px_var(--color-line))]">
          <h1 className="text-xl font-semibold tracking-tight text-fg">{payload.title}</h1>
          {payload.description && (
            <p className="mt-2 text-sm leading-relaxed text-muted">{payload.description}</p>
          )}
          {safeRedirectUrl ? (
            <div className="mt-6 space-y-3">
              <p className="text-xs text-subtle">Redirecting you now...</p>
              <a
                href={safeRedirectUrl}
                rel="noopener noreferrer"
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-brand px-5 text-sm font-medium text-brand-fg hover:bg-brand-press"
              >
                <IconExternalLink className="h-4 w-4" />
                Continue to destination
              </a>
            </div>
          ) : (
            <p className="mt-4 text-sm text-bad">Destination link is invalid.</p>
          )}
        </div>
        <RefinedRepBusinessCardFooter repCard={payload.repCard} title={payload.title} />
      </main>
    );
  }

  // Calm Experience-Mode Personalized Micro-Page
  if (payload.kind === "page") {
    return (
      <div className="min-h-screen bg-bg" data-testid="tracked-viewer-micropage">
        {/* Clean minimal top title bar */}
        <header className="sticky top-0 z-30 border-b border-line bg-surface/90 backdrop-blur-md">
          <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-6 py-3.5">
            <span className="truncate text-sm font-medium text-fg">
              {payload.repCard?.workspaceName || payload.title}
            </span>
            {payload.contactName && (
              <span className="shrink-0 text-xs text-muted">
                Prepared for {payload.contactName}
              </span>
            )}
          </div>
        </header>

        <main className="mx-auto max-w-2xl px-6 py-12 pb-36">
          <article className="space-y-8">
            <div className="space-y-3 border-b border-line pb-8">
              <h1 className="text-3xl font-semibold leading-tight tracking-[-0.025em] text-fg">
                {payload.title}
              </h1>
              {payload.description && (
                <p className="text-base leading-relaxed text-muted">{payload.description}</p>
              )}
            </div>

            <div className="space-y-6">
              {payload.pageBlocks.map((block, idx) => {
                const type = typeof block.type === "string" ? block.type : "paragraph";
                const text = typeof block.text === "string" ? block.text : "";
                const rawUrl = typeof block.url === "string" ? block.url : null;
                const url = safeHttpUrl(rawUrl);

                if (type === "heading") {
                  return (
                    <h2
                      key={idx}
                      className="pt-2 text-xl font-semibold tracking-[-0.015em] text-fg"
                    >
                      {text}
                    </h2>
                  );
                }
                if (type === "cta" || type === "button") {
                  return url ? (
                    <div key={idx} className="pt-2">
                      <a
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex h-11 items-center gap-2 rounded-xl bg-brand px-6 text-sm font-medium text-brand-fg transition-colors hover:bg-brand-press"
                      >
                        {text || "Continue"}
                        <IconExternalLink className="h-4 w-4" />
                      </a>
                    </div>
                  ) : null;
                }
                if (type === "image" && url) {
                  return (
                    <figure key={idx} className="overflow-hidden rounded-2xl bg-fill/35">
                      <img
                        src={url}
                        alt={text || payload.title}
                        className="max-h-[520px] w-full object-cover"
                      />
                      {text && (
                        <figcaption className="px-4 py-2.5 text-xs text-muted">{text}</figcaption>
                      )}
                    </figure>
                  );
                }
                if (type === "youtube") {
                  const ytSource =
                    (typeof block.videoId === "string" && block.videoId) ||
                    (typeof block.embedUrl === "string" && block.embedUrl) ||
                    (typeof block.watchUrl === "string" && block.watchUrl) ||
                    rawUrl;
                  const videoId = extractYouTubeVideoId(ytSource);
                  if (!videoId) return null;
                  const caption =
                    (typeof block.title === "string" && block.title.trim()) ||
                    (typeof block.caption === "string" && block.caption.trim()) ||
                    text;
                  return (
                    <div key={idx} className="space-y-2" data-testid={`micropage-youtube-${idx}`}>
                      <div className="aspect-video overflow-hidden rounded-2xl bg-black">
                        <iframe
                          src={`https://www.youtube-nocookie.com/embed/${videoId}`}
                          title={caption || "Video presentation"}
                          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                          allowFullScreen
                          className="h-full w-full border-0"
                        />
                      </div>
                      {caption && <p className="text-xs text-muted">{caption}</p>}
                    </div>
                  );
                }
                if (type === "map") {
                  const address =
                    (typeof block.address === "string" && block.address.trim()) || text.trim();
                  const label =
                    (typeof block.label === "string" && block.label.trim()) ||
                    text.trim() ||
                    address;
                  const mapHref =
                    safeHttpUrl(
                      typeof block.googleMapsUrl === "string" ? block.googleMapsUrl : null,
                    ) ||
                    url ||
                    (address
                      ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`
                      : null);
                  const mapEmbedUrl =
                    safeHttpUrl(typeof block.embedUrl === "string" ? block.embedUrl : null) ||
                    (address
                      ? `https://maps.google.com/maps?q=${encodeURIComponent(address)}&z=15&output=embed`
                      : null);
                  return (
                    <div
                      key={idx}
                      className="overflow-hidden rounded-2xl bg-fill/45"
                      data-testid={`micropage-map-${idx}`}
                    >
                      {mapEmbedUrl && (
                        <iframe
                          src={mapEmbedUrl}
                          title={label || "Location map"}
                          loading="lazy"
                          referrerPolicy="no-referrer-when-downgrade"
                          className="h-56 w-full border-0"
                        />
                      )}
                      <div className="flex flex-wrap items-center justify-between gap-4 p-5">
                        <div className="flex min-w-0 items-start gap-3">
                          <IconMapPin className="mt-0.5 h-5 w-5 shrink-0 text-brand-hover" />
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-muted">Location</p>
                            <p className="mt-0.5 text-sm font-medium text-fg">
                              {label || "View location on map"}
                            </p>
                            {address && label && address !== label && (
                              <p className="mt-0.5 text-xs text-muted">{address}</p>
                            )}
                          </div>
                        </div>
                        {mapHref && (
                          <a
                            href={mapHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-3.5 text-xs font-medium text-fg hover:bg-hover"
                          >
                            <IconExternalLink className="h-3.5 w-3.5" />
                            Open in Maps
                          </a>
                        )}
                      </div>
                    </div>
                  );
                }
                if (type === "divider") {
                  return <hr key={idx} className="border-line" />;
                }
                return (
                  <p
                    key={idx}
                    className="whitespace-pre-wrap text-[15.5px] leading-[1.7] text-fg/90"
                  >
                    {text}
                  </p>
                );
              })}
            </div>
          </article>
        </main>

        <RefinedRepBusinessCardFooter repCard={payload.repCard} title={payload.title} />
      </div>
    );
  }

  // Interactive PDF or Uploaded Image File Viewer
  return (
    <div className="min-h-screen bg-bg" data-testid="tracked-viewer-pdf">
      {/* Clean top title bar */}
      <header className="sticky top-0 z-30 border-b border-line bg-surface/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-6 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <IconFilePdf className="h-4 w-4 shrink-0 text-brand-hover" />
              <h1 className="truncate text-[15px] font-semibold text-fg">{payload.title}</h1>
            </div>
            {payload.description && (
              <p className="mt-0.5 truncate text-xs text-muted">{payload.description}</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!isUploadedImage && (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={currentPage <= 1}
                  onClick={() => goToPage(currentPage - 1)}
                  data-testid="pdf-prev-page"
                >
                  <IconArrowLeft className="h-3.5 w-3.5" />
                  Prev
                </Button>
                <span
                  className="min-w-[88px] text-center text-xs font-medium tabular-nums text-fg"
                  data-testid="pdf-page-indicator"
                >
                  Page {currentPage} of {totalPages}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={currentPage >= totalPages}
                  onClick={() => goToPage(currentPage + 1)}
                  data-testid="pdf-next-page"
                >
                  Next
                  <IconArrowRight className="h-3.5 w-3.5" />
                </Button>

                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    setScale((s) => Math.max(0.7, Math.round((s - 0.15) * 100) / 100))
                  }
                  aria-label="Zoom out"
                >
                  -
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    setScale((s) => Math.min(2.2, Math.round((s + 0.15) * 100) / 100))
                  }
                  aria-label="Zoom in"
                >
                  +
                </Button>
              </>
            )}

            {fileSourceUrl && (
              <a
                href={fileSourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-3 text-xs font-medium text-fg hover:bg-hover"
              >
                <IconDownload className="h-3.5 w-3.5" />
                {isUploadedImage ? "Download Image" : "Download PDF"}
              </a>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-6 py-8 pb-32">
        <div className="flex min-h-[68vh] flex-col items-center justify-center overflow-auto rounded-2xl bg-fill/40 p-6 sm:p-8">
          {isUploadedImage && fileSourceUrl ? (
            <img
              src={fileSourceUrl}
              alt={payload.title}
              className="max-h-[75vh] max-w-full rounded-xl shadow-card"
            />
          ) : pdfError ? (
            <div className="max-w-md space-y-3 text-center">
              <IconFilePdf className="mx-auto h-10 w-10 text-muted" />
              <p className="text-sm font-medium text-fg">{payload.fileName || payload.title}</p>
              <p className="text-xs text-muted">{pdfError}</p>
              {fileSourceUrl && (
                <a
                  href={fileSourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-brand px-4 text-sm font-medium text-brand-fg hover:bg-brand-press"
                >
                  <IconExternalLink className="h-4 w-4" />
                  Open PDF
                </a>
              )}
            </div>
          ) : !fileSourceUrl ? (
            <div className="space-y-2 text-center">
              <IconFilePdf className="mx-auto h-10 w-10 text-brand-hover" />
              <p className="text-sm font-semibold text-fg">
                {payload.fileName || payload.title} (Page {currentPage} of {totalPages})
              </p>
              <p className="text-xs text-muted">
                Use Previous and Next controls to navigate pages.
              </p>
            </div>
          ) : (
            <canvas
              ref={canvasRef}
              aria-label={`${payload.title} page ${currentPage} of ${totalPages}`}
              className="max-w-full rounded-lg bg-white shadow-card"
            />
          )}
        </div>
      </main>

      <RefinedRepBusinessCardFooter repCard={payload.repCard} title={payload.title} />
    </div>
  );
}
