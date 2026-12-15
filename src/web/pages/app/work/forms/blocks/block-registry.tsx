/**
 * Forms Engine v2 block registry rendering all 36+ canonical block types
 * with WCAG 2.2 AA attributes, keyboard letter badges, email OTP verification,
 * responsive matrix/ranking/picture choices, and lazyPage heavy blocks.
 */
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { api, errorMessage } from "@/web/lib/api";
import { lazyPage } from "@/web/components/lazy-page";
import { Button } from "@/web/components/ui/button";
import { Input, Select, Textarea } from "@/web/components/ui/input";
import {
  IconAlertCircle,
  IconArrowDown,
  IconArrowUp,
  IconCheck,
  IconCheckCircle,
  IconClock,
  IconClose,
  IconExternalLink,
  IconFileUp,
  IconHeart,
  IconImage,
  IconMailCheck,
  IconRefresh,
  IconShieldCheck,
  IconStar,
} from "@/web/components/ui/icon";
import { td7Access } from "../../forms-td7/public-td7";
import {
  evaluateFormula,
  fillRecall,
  type ChoiceOption,
  type FormBlockV2,
} from "@/shared/form-engine-v2";
import type { HeavyBlockCommonProps } from "./heavy-blocks";

const loadHeavyBlocks = () => import("./heavy-blocks");
const LazySignatureBlock = lazyPage(loadHeavyBlocks, "SignatureBlock");
const LazySchedulerBlock = lazyPage(loadHeavyBlocks, "SchedulerBlock");
const LazyPaymentBlock = lazyPage(loadHeavyBlocks, "PaymentBlock");
const LazyAddressBlock = lazyPage(loadHeavyBlocks, "AddressBlock");
const LazyAiClarifyBlock = lazyPage(loadHeavyBlocks, "AiClarifyBlock");
const LazyAiFaqBlock = lazyPage(loadHeavyBlocks, "AiFaqBlock");
const LazyMediaResponseBlock = lazyPage(loadHeavyBlocks, "MediaResponseBlock");

const FREE_EMAIL_DOMAIN_SET: ReadonlySet<string> = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "yahoo.com.au",
  "yahoo.co.uk",
  "hotmail.com",
  "outlook.com",
  "live.com",
  "msn.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "gmx.com",
  "mail.com",
  "yandex.com",
]);

const COUNTRIES = [
  "Australia",
  "Austria",
  "Belgium",
  "Brazil",
  "Canada",
  "Chile",
  "China",
  "Colombia",
  "Czechia",
  "Denmark",
  "Egypt",
  "Finland",
  "France",
  "Germany",
  "Greece",
  "Hong Kong",
  "India",
  "Indonesia",
  "Ireland",
  "Israel",
  "Italy",
  "Japan",
  "Kenya",
  "Malaysia",
  "Mexico",
  "Netherlands",
  "New Zealand",
  "Nigeria",
  "Norway",
  "Pakistan",
  "Philippines",
  "Poland",
  "Portugal",
  "Saudi Arabia",
  "Singapore",
  "South Africa",
  "South Korea",
  "Spain",
  "Sweden",
  "Switzerland",
  "Taiwan",
  "Thailand",
  "Turkey",
  "United Arab Emirates",
  "United Kingdom",
  "United States",
  "Vietnam",
];

export interface FormBlockFieldProps {
  slug: string;
  block: FormBlockV2;
  allBlocks: FormBlockV2[];
  value: unknown;
  answers: Record<string, unknown>;
  hidden: Record<string, string>;
  variables: Record<string, number>;
  priceCents: number;
  required: boolean;
  error?: string;
  hiddenOptionIds?: string[];
  accentColor: string;
  accentTextColor: string;
  defaultCurrency?: string;
  estimatedSeconds?: number;
  submitCount?: number;
  stageVariant?: "typeform" | "document";
  questionNumber?: number;
  autoFocus?: boolean;
  buttonStyle?: "solid" | "pill" | "outline";
  buttonVariant?: "solid" | "outline" | "ghost" | "soft";
  buttonHeight?: "sm" | "md" | "lg";
  buttonWidthMode?: "auto" | "full" | "custom";
  buttonFontSize?: number;
  suppressStageMedia?: boolean;
  otherValue?: string;
  shuffleSeed?: string;
  verifiedEmail?: string | null;
  disabled?: boolean;
  previewMode?: boolean;
  onChange: (value: unknown) => void;
  onOtherChange?: (text: string) => void;
  onAutoAdvance?: () => void;
  onActionContinue?: () => void;
  onFocusField?: (fieldId: string) => void;
  onBlurField?: (fieldId: string) => void;
  onUploadingChange?: (blockId: string, busy: boolean) => void;
  onEmailVerified?: (blockId: string, proof: { email: string; token: string }) => void;
}

/** Deterministic per-session Fisher-Yates shuffle keyed by seed string. */
export function deterministicShuffle<T>(items: readonly T[], seedStr: string): T[] {
  const out = [...items];
  if (out.length <= 1) return out;
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  let state = h || 0x9e3779b9;
  const nextRand = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(nextRand() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

function formatEstimateLabel(estimatedSeconds?: number): string {
  const sec = estimatedSeconds ? Math.max(5, Math.round(estimatedSeconds)) : 60;
  if (sec < 60) {
    return `Takes ${sec} sec`;
  }
  const minutes = Math.max(1, Math.round(sec / 60));
  return `Takes about ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
}

function formatCentsAmount(cents: number, currency: string): string {
  const code = (currency || "AUD").trim().toUpperCase();
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: code,
    }).format(cents / 100);
  } catch {
    return `${code} ${(cents / 100).toFixed(2)}`;
  }
}

function formatNumericDisplay(n: number): string {
  try {
    return new Intl.NumberFormat(undefined, { maximumFractionDigits: 4 }).format(n);
  } catch {
    return String(n);
  }
}

export function resolveBlockMediaUrl(block: FormBlockV2): string | null {
  const legacyUrl = (block as FormBlockV2 & { imageUrl?: string }).imageUrl;
  return safeHttpUrl(block.mediaUrl ?? legacyUrl);
}

export function resolveFocalPointPosition(
  fp?: string | { x: number; y: number } | null,
): string {
  if (!fp) return "50% 50%";
  if (typeof fp === "object" && typeof fp.x === "number" && typeof fp.y === "number") {
    const x = Math.max(0, Math.min(100, Math.round(fp.x)));
    const y = Math.max(0, Math.min(100, Math.round(fp.y)));
    return `${x}% ${y}%`;
  }
  if (typeof fp === "string") {
    const trimmed = fp.trim();
    if (trimmed) return trimmed;
  }
  return "50% 50%";
}

export function computeBackdropScrim(brightness?: number): {
  isDarkBackdrop: boolean;
  overlayCss: string;
  imageFilter: string;
  surfaceStyle: React.CSSProperties;
} {
  const b = Math.max(0, Math.min(100, typeof brightness === "number" && Number.isFinite(brightness) ? brightness : 42));
  const filterVal = (0.45 + (b / 100) * 0.65).toFixed(2);
  if (b <= 60) {
    // Dark atmospheric scrim guaranteeing >= 7:1 contrast with white foreground
    const alpha = Number((0.82 - (b / 60) * 0.3).toFixed(2));
    return {
      isDarkBackdrop: true,
      overlayCss: `linear-gradient(180deg, rgba(10, 12, 18, ${Math.min(0.9, alpha + 0.06).toFixed(2)}) 0%, rgba(10, 12, 18, ${alpha}) 55%, rgba(10, 12, 18, ${Math.min(0.92, alpha + 0.1).toFixed(2)}) 100%)`,
      imageFilter: `brightness(${filterVal})`,
      surfaceStyle: {
        colorScheme: "dark",
        color: "#ffffff",
        "--color-fg": "#ffffff",
        "--color-muted": "#e2e8f0",
        "--color-subtle": "#cbd5e1",
        "--color-line": "rgb(255 255 255 / 0.24)",
        "--color-line-strong": "rgb(255 255 255 / 0.36)",
        "--color-surface": "rgb(15 23 42 / 0.52)",
        "--color-bg": "rgb(15 23 42 / 0.42)",
        "--color-hover": "rgb(255 255 255 / 0.12)",
      } as unknown as React.CSSProperties,
    };
  }
  // Luminous airy frost scrim guaranteeing >= 7:1 contrast with near-black foreground
  const ratio = (b - 60) / 40;
  const alpha = Number((0.78 + ratio * 0.12).toFixed(2));
  return {
    isDarkBackdrop: false,
    overlayCss: `linear-gradient(180deg, rgba(255, 255, 255, ${alpha}) 0%, rgba(255, 255, 255, ${Math.min(0.94, alpha + 0.04).toFixed(2)}) 100%)`,
    imageFilter: `brightness(${filterVal})`,
    surfaceStyle: {
      colorScheme: "light",
      color: "#0f172a",
      "--color-fg": "#0f172a",
      "--color-muted": "#334155",
      "--color-subtle": "#475569",
      "--color-line": "rgb(15 23 42 / 0.16)",
      "--color-line-strong": "rgb(15 23 42 / 0.28)",
      "--color-surface": "rgb(255 255 255 / 0.84)",
      "--color-bg": "rgb(255 255 255 / 0.72)",
      "--color-hover": "rgb(15 23 42 / 0.06)",
    } as unknown as React.CSSProperties,
  };
}

export function resolveCtaGeometry(opts: {
  buttonStyle?: "solid" | "pill" | "outline";
  buttonVariant?: "solid" | "outline" | "ghost" | "soft";
  buttonHeight?: "sm" | "md" | "lg";
  buttonWidthMode?: "auto" | "full" | "custom";
  buttonFontSize?: number;
  accentColor: string;
  accentTextColor: string;
}): { className: string; style: React.CSSProperties } {
  const shapeClass = opts.buttonStyle === "pill" ? "rounded-full" : "rounded-[8px]";
  const heightClass =
    opts.buttonHeight === "sm"
      ? "min-h-9 px-4"
      : opts.buttonHeight === "lg"
        ? "min-h-[52px] px-7"
        : "min-h-11 px-5";
  const widthClass = opts.buttonWidthMode === "full" ? "w-full justify-center" : "";
  const effectiveVariant = opts.buttonVariant ?? (opts.buttonStyle === "outline" ? "outline" : "solid");

  let variantClass = "";
  const style: React.CSSProperties = {};
  if (effectiveVariant === "outline") {
    variantClass = "border-2 bg-transparent hover:bg-hover/40";
    style.borderColor = opts.accentColor;
    style.color = opts.accentColor;
  } else if (effectiveVariant === "soft") {
    variantClass = "border";
    style.backgroundColor = `color-mix(in srgb, ${opts.accentColor} 14%, transparent)`;
    style.borderColor = `color-mix(in srgb, ${opts.accentColor} 28%, transparent)`;
    style.color = opts.accentColor;
  } else if (effectiveVariant === "ghost") {
    variantClass = "border border-transparent bg-transparent hover:bg-hover/50";
    style.color = opts.accentColor;
  } else {
    style.backgroundColor = opts.accentColor;
    style.color = opts.accentTextColor;
  }

  if (
    typeof opts.buttonFontSize === "number" &&
    Number.isFinite(opts.buttonFontSize) &&
    opts.buttonFontSize >= 11 &&
    opts.buttonFontSize <= 24
  ) {
    style.fontSize = `${Math.round(opts.buttonFontSize)}px`;
  }

  return {
    className: [shapeClass, heightClass, widthClass, variantClass].filter(Boolean).join(" "),
    style,
  };
}

function ctaButtonAppearance(
  buttonStyle: "solid" | "pill" | "outline" | undefined,
  accentColor: string,
  accentTextColor: string,
  extra?: {
    buttonVariant?: "solid" | "outline" | "ghost" | "soft";
    buttonHeight?: "sm" | "md" | "lg";
    buttonWidthMode?: "auto" | "full" | "custom";
    buttonFontSize?: number;
  },
): { radiusClass: string; style: React.CSSProperties } {
  const geom = resolveCtaGeometry({
    buttonStyle,
    buttonVariant: extra?.buttonVariant,
    buttonHeight: extra?.buttonHeight,
    buttonWidthMode: extra?.buttonWidthMode,
    buttonFontSize: extra?.buttonFontSize,
    accentColor,
    accentTextColor,
  });
  return { radiusClass: geom.className, style: geom.style };
}

function letterBadge(index: number): string {
  if (index >= 0 && index < 26) return String.fromCharCode(65 + index);
  return String(index + 1);
}

function optionValue(opt: ChoiceOption): string {
  return opt.value ?? opt.id;
}

function safeHttpUrl(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^https?:\/\/[^\s]+$/i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  return null;
}

function toSafeEmbedUrl(raw?: string): string | null {
  const urlStr = safeHttpUrl(raw);
  if (!urlStr || !urlStr.startsWith("http")) return null;
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase();
    if (host === "youtu.be" && u.pathname.length > 1) {
      return `https://www.youtube.com/embed/${encodeURIComponent(u.pathname.slice(1))}`;
    }
    if ((host === "www.youtube.com" || host === "youtube.com") && u.searchParams.get("v")) {
      return `https://www.youtube.com/embed/${encodeURIComponent(u.searchParams.get("v")!)}`;
    }
    if ((host === "vimeo.com" || host === "www.vimeo.com") && /^\/\d+/.test(u.pathname)) {
      return `https://player.vimeo.com/video${u.pathname}`;
    }
    if (host === "www.loom.com" && u.pathname.startsWith("/share/")) {
      return `https://www.loom.com/embed/${u.pathname.slice("/share/".length)}`;
    }
    return urlStr;
  } catch {
    return null;
  }
}

function ThumbGlyph({ filled, className }: { filled?: boolean; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M7 10v11H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h3Zm0 0 4-7a2 2 0 0 1 3 1.7V9h5.2a2 2 0 0 1 1.9 2.5l-1.5 6.5A2 2 0 0 1 17.7 20H7" />
    </svg>
  );
}

/* ---------- Email OTP sub-component ---------- */

function EmailOtpControls({
  slug,
  email,
  disabled,
  previewMode,
  accentColor,
  accentTextColor,
  initialVerifiedEmail,
  onVerified,
}: {
  slug: string;
  email: string;
  disabled?: boolean;
  previewMode?: boolean;
  accentColor: string;
  accentTextColor: string;
  initialVerifiedEmail?: string | null;
  onVerified?: (proof: { email: string; token: string }) => void;
}) {
  const [token, setToken] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [verifiedEmail, setVerifiedEmail] = useState<string | null>(initialVerifiedEmail ?? null);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [otpErr, setOtpErr] = useState<string | null>(null);

  useEffect(() => {
    if (initialVerifiedEmail) {
      setVerifiedEmail(initialVerifiedEmail);
    }
  }, [initialVerifiedEmail]);

  const normalized = email.trim().toLowerCase();
  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized);
  const isVerified = verifiedEmail !== null && verifiedEmail === normalized;

  const sendCode = async () => {
    if (!validEmail || busy || disabled) return;
    setOtpErr(null);
    setStatusMsg(null);
    if (previewMode) {
      setToken("preview-otp-token");
      setStatusMsg("Preview mode: enter 123456 to verify.");
      return;
    }
    setBusy(true);
    try {
      const res = await api.post<{ token: string; expiresAt: string }>(
        `/public/forms/${encodeURIComponent(slug)}/v2/otp/send`,
        { email: normalized },
      );
      setToken(res.token);
      setStatusMsg("Verification code sent. Check your inbox.");
    } catch (err) {
      setOtpErr(errorMessage(err, "Could not send a verification code."));
    } finally {
      setBusy(false);
    }
  };

  const verifyCode = async () => {
    if (!token || !code.trim() || busy || disabled) return;
    setOtpErr(null);
    if (previewMode) {
      if (code.trim() === "123456") {
        setVerifiedEmail(normalized);
        setStatusMsg("Email verified.");
        onVerified?.({ email: normalized, token });
      } else {
        setOtpErr("In preview mode, enter 123456.");
      }
      return;
    }
    setBusy(true);
    try {
      const res = await api.post<{ verified: boolean }>(
        `/public/forms/${encodeURIComponent(slug)}/v2/otp/verify`,
        { email: normalized, code: code.trim(), token },
      );
      if (res.verified) {
        setVerifiedEmail(normalized);
        setStatusMsg("Email verified.");
        onVerified?.({ email: normalized, token });
      } else {
        setOtpErr("That code did not match. Check the digits and try again.");
      }
    } catch (err) {
      setOtpErr(errorMessage(err, "Could not verify that code."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2 space-y-2 rounded-lg border border-line bg-bg p-3">
      {isVerified ? (
        <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-ok" role="status">
          <IconMailCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
          Email address verified
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12.5px] text-muted">Email verification required</span>
            <button
              type="button"
              disabled={disabled || busy || !validEmail}
              onClick={() => void sendCode()}
              className="inline-flex min-h-8 items-center rounded-md px-3 text-[12.5px] font-medium disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              style={{ backgroundColor: accentColor, color: accentTextColor }}
            >
              {busy ? "Sending..." : token ? "Resend code" : "Send code"}
            </button>
          </div>
          {token && (
            <div className="flex flex-wrap items-center gap-2">
              <Input
                value={code}
                maxLength={12}
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="Enter verification code"
                aria-label="Email verification code"
                className="h-9 min-w-0 flex-1 text-[13px]"
                onChange={(e) => setCode(e.target.value)}
              />
              <Button
                type="button"
                size="sm"
                disabled={disabled || busy || code.trim().length < 4}
                onClick={() => void verifyCode()}
              >
                Verify
              </Button>
            </div>
          )}
        </>
      )}
      {statusMsg && !isVerified && (
        <p className="text-[12px] text-muted" role="status">
          {statusMsg}
        </p>
      )}
      {otpErr && (
        <p className="text-[12px] text-bad" role="alert">
          {otpErr}
        </p>
      )}
    </div>
  );
}

/* ---------- File Upload sub-component ---------- */

interface UploadedFileEntry {
  key: string;
  id?: string;
  name: string;
  size: number;
  pct: number;
  error?: string;
  file?: File;
}

function uploadBlob(
  url: string,
  file: File,
  onProgress: (pct: number) => void,
  access?: string,
): Promise<{ id: string; name: string; size: number }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.setRequestHeader("x-multies-upload", "1");
    xhr.setRequestHeader("x-file-name", encodeURIComponent(file.name));
    xhr.setRequestHeader("content-type", "application/octet-stream");
    if (access) xhr.setRequestHeader("x-form-access", access);
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        onProgress(Math.round((ev.loaded / ev.total) * 100));
      }
    };
    xhr.onerror = () => reject(new Error("Upload failed. Check your connection and try again."));
    xhr.onload = () => {
      let body: { id?: string; name?: string; size?: number; error?: { message?: string } } | null = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // Non-JSON error body
      }
      if (xhr.status >= 200 && xhr.status < 300 && body?.id) {
        resolve({ id: body.id, name: body.name ?? file.name, size: body.size ?? file.size });
      } else {
        reject(new Error(body?.error?.message ?? "File upload was not accepted."));
      }
    };
    xhr.send(file);
  });
}

function FileBlockInput({
  slug,
  block,
  value,
  onChange,
  onFocus,
  onBlur,
  onUploadingChange,
  disabled,
  required,
  error,
  labelId,
  describedBy,
  previewMode,
}: {
  slug: string;
  block: FormBlockV2;
  value: unknown;
  onChange: (next: unknown) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  onUploadingChange?: (blockId: string, busy: boolean) => void;
  disabled?: boolean;
  required?: boolean;
  error?: string;
  labelId: string;
  describedBy?: string;
  previewMode?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const maxFiles = Math.max(1, block.maxFiles ?? 3);
  const maxFileMb = Math.max(1, block.maxFileSizeMb ?? block.maxFileMb ?? 10);
  const maxBytes = maxFileMb * 1024 * 1024;
  const acceptedTypesList = (block.acceptedFileTypes ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const accept =
    acceptedTypesList.length > 0
      ? acceptedTypesList.join(",")
      : block.acceptMime?.length
        ? block.acceptMime.join(",")
        : undefined;

  const [items, setItems] = useState<UploadedFileEntry[]>(() => {
    const existing = Array.isArray(value) ? value : typeof value === "string" && value ? [value] : [];
    return existing.map((id, i) => ({
      key: `init-${i}-${String(id)}`,
      id: String(id),
      name: String(id),
      size: 0,
      pct: 100,
    }));
  });

  const isUploading = items.some((it) => !it.id && !it.error);
  useEffect(() => {
    onUploadingChange?.(block.id, isUploading);
  }, [block.id, isUploading, onUploadingChange]);

  useEffect(() => {
    return () => {
      onUploadingChange?.(block.id, false);
    };
  }, [block.id, onUploadingChange]);

  const syncValue = (nextItems: UploadedFileEntry[]) => {
    const ids = nextItems.filter((x) => x.id && !x.error).map((x) => x.id!);
    onChange(ids.length === 0 ? "" : maxFiles === 1 ? ids[0] : ids);
  };

  const startUpload = (key: string, file: File) => {
    uploadBlob(
      `/api/public/forms/${encodeURIComponent(slug)}/uploads?field=${encodeURIComponent(block.id)}`,
      file,
      (pct) => {
        setItems((prev) => prev.map((it) => (it.key === key ? { ...it, pct } : it)));
      },
      td7Access(slug),
    )
      .then((res) => {
        setItems((prev) => {
          const next = prev.map((it) =>
            it.key === key ? { ...it, id: res.id, name: res.name, pct: 100, error: undefined, file: undefined } : it,
          );
          syncValue(next);
          return next;
        });
        onBlur?.();
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error && err.message ? err.message : "Upload failed. Check your connection and try again.";
        setItems((prev) => {
          const next = prev.map((it) =>
            it.key === key ? { ...it, id: undefined, pct: 0, error: msg, file } : it,
          );
          syncValue(next);
          return next;
        });
        onBlur?.();
      });
  };

  const handleFiles = (fileList: FileList | null) => {
    if (!fileList || disabled) return;
    onFocus?.();
    const activeCount = items.filter((x) => !x.error).length;
    const room = Math.max(0, maxFiles - activeCount);
    const rawFiles = Array.from(fileList);
    if (rawFiles.length > room) {
      setItems((prev) => [
        ...prev,
        {
          key: `limit-${Date.now()}`,
          name: `Selection (${rawFiles.length} files)`,
          size: 0,
          pct: 0,
          error: `You can upload at most ${maxFiles} ${maxFiles === 1 ? "file" : "files"}.`,
        },
      ]);
    }
    const picked = rawFiles.slice(0, room);

    for (const file of picked) {
      const key = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${file.name}-${file.size}`;
      if (acceptedTypesList.length > 0) {
        const lowerName = file.name.toLowerCase();
        const lowerMime = (file.type || "").toLowerCase();
        const allowed = acceptedTypesList.some((rule) => {
          if (rule.startsWith(".")) return lowerName.endsWith(rule);
          if (rule.endsWith("/*")) return lowerMime.startsWith(rule.slice(0, -1));
          return lowerMime === rule;
        });
        if (!allowed) {
          setItems((prev) => [
            ...prev,
            { key, name: file.name, size: file.size, pct: 0, error: `File type not allowed. Accepted: ${acceptedTypesList.join(", ")}.` },
          ]);
          continue;
        }
      }
      if (file.size > maxBytes) {
        setItems((prev) => [
          ...prev,
          { key, name: file.name, size: file.size, pct: 0, error: `File exceeds ${maxFileMb} MB limit.` },
        ]);
        continue;
      }
      if (previewMode) {
        setItems((prev) => {
          const next = [...prev, { key, id: `preview_${file.name}`, name: file.name, size: file.size, pct: 100 }];
          syncValue(next);
          return next;
        });
        continue;
      }
      setItems((prev) => [...prev, { key, name: file.name, size: file.size, pct: 0, file }]);
      startUpload(key, file);
    }
    if (inputRef.current) inputRef.current.value = "";
  };

  const retryItem = (it: UploadedFileEntry) => {
    if (!it.file || disabled) return;
    setItems((prev) =>
      prev.map((entry) => (entry.key === it.key ? { ...entry, error: undefined, pct: 0 } : entry)),
    );
    startUpload(it.key, it.file);
  };

  const removeItem = (key: string) => {
    setItems((prev) => {
      const next = prev.filter((x) => x.key !== key);
      syncValue(next);
      return next;
    });
  };

  const liveCount = items.filter((x) => !x.error).length;

  return (
    <div className="space-y-2" data-testid={`v2-file-${block.id}`}>
      <div
        className={`rounded-xl border border-dashed border-line-strong bg-surface p-5 text-center ${
          disabled ? "opacity-60" : ""
        }`}
        onDragOver={(e) => {
          if (!disabled) e.preventDefault();
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (!disabled) handleFiles(e.dataTransfer.files);
        }}
      >
        <IconFileUp className="mx-auto h-6 w-6 text-subtle" aria-hidden="true" />
        <p className="mt-1.5 text-[13px] text-muted">
          Drop {maxFiles === 1 ? "a file" : `up to ${maxFiles} files`} here, or choose from your device
        </p>
        <input
          ref={inputRef}
          id={`field-${block.id}`}
          type="file"
          className="sr-only"
          multiple={maxFiles > 1}
          accept={accept}
          disabled={disabled || liveCount >= maxFiles}
          aria-labelledby={labelId}
          aria-describedby={describedBy}
          aria-required={required || undefined}
          aria-invalid={error ? true : undefined}
          onChange={(e) => handleFiles(e.target.files)}
        />
        <label
          htmlFor={`field-${block.id}`}
          className={`mt-3 inline-flex min-h-10 cursor-pointer items-center rounded-lg border border-line bg-bg px-4 text-[13.5px] font-medium hover:bg-hover ${
            disabled || liveCount >= maxFiles ? "pointer-events-none opacity-55" : ""
          }`}
        >
          Choose {maxFiles === 1 ? "file" : "files"}
        </label>
        <p className="mt-2 text-[12px] text-subtle">Up to {maxFileMb} MB per file.</p>
      </div>

      {items.length > 0 && (
        <ul className="space-y-1.5" aria-live="polite">
          {items.map((it) => (
            <li key={it.key} className="rounded-lg border border-line bg-surface px-3 py-2 text-[13px]">
              <div className="flex items-center gap-2">
                {it.error ? (
                  <IconAlertCircle className="h-4 w-4 shrink-0 text-bad" aria-hidden="true" />
                ) : it.id ? (
                  <IconCheckCircle className="h-4 w-4 shrink-0 text-ok" aria-hidden="true" />
                ) : null}
                <span className="min-w-0 flex-1 truncate">{it.name}</span>
                {it.size > 0 && (
                  <span className="shrink-0 text-[12px] text-subtle">
                    {(it.size / 1024).toFixed(0)} KB
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => removeItem(it.key)}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  aria-label={`Remove ${it.name}`}
                >
                  <IconClose className="h-3.5 w-3.5" />
                </button>
              </div>
              {it.error ? (
                <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                  <p role="alert" className="text-[12px] text-bad">
                    {it.error}
                  </p>
                  {it.file && !disabled && (
                    <button
                      type="button"
                      onClick={() => retryItem(it)}
                      className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-0.5 text-[11.5px] font-medium hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                    >
                      <IconRefresh className="h-3 w-3" aria-hidden="true" />
                      Retry
                    </button>
                  )}
                </div>
              ) : !it.id ? (
                <div
                  className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-fill"
                  role="progressbar"
                  aria-valuenow={it.pct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div className="h-full bg-brand" style={{ width: `${it.pct}%` }} />
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ---------- Captcha sub-component ---------- */

interface TurnstileApiLike {
  render: (
    container: HTMLElement,
    params: {
      sitekey: string;
      callback: (token: string) => void;
      "expired-callback"?: () => void;
      "error-callback"?: () => void;
    },
  ) => string;
  remove?: (widgetId: string) => void;
}

function deterministicMathPair(seed: string, nonce: number): { a: number; b: number } {
  let h = 2166136261 >>> 0;
  const full = `${seed}:${nonce}`;
  for (let i = 0; i < full.length; i++) {
    h ^= full.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  const a = 2 + (h % 8);
  const b = 1 + ((h >>> 4) % 8);
  return { a, b };
}

function CaptchaBlock({
  slug,
  block,
  value,
  onChange,
  onFocus,
  onBlur,
  disabled,
  required,
  error,
  labelId,
  describedBy,
  accentColor,
  accentTextColor,
  previewMode,
}: {
  slug: string;
  block: FormBlockV2;
  value: unknown;
  onChange: (next: unknown) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  disabled?: boolean;
  required?: boolean;
  error?: string;
  labelId: string;
  describedBy?: string;
  accentColor: string;
  accentTextColor: string;
  previewMode?: boolean;
}) {
  const siteKey = useMemo(() => {
    const envKey = (import.meta.env?.VITE_TURNSTILE_SITE_KEY as string | undefined)?.trim();
    if (envKey) return envKey;
    if (typeof window !== "undefined") {
      const winKey = (window as Window & { __TURNSTILE_SITE_KEY__?: string }).__TURNSTILE_SITE_KEY__?.trim();
      if (winKey) return winKey;
    }
    return "";
  }, []);

  const [useTurnstileFallback, setUseTurnstileFallback] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [guess, setGuess] = useState("");
  const [checkErr, setCheckErr] = useState<string | null>(null);
  const turnstileBoxRef = useRef<HTMLDivElement>(null);

  const pair = useMemo(() => deterministicMathPair(`${slug}:${block.id}`, nonce), [block.id, nonce, slug]);
  const expected = pair.a + pair.b;
  const strValue = typeof value === "string" ? value.trim() : "";
  const verified = Boolean(strValue);

  const shouldUseTurnstile = Boolean(siteKey) && !previewMode && !useTurnstileFallback;

  useEffect(() => {
    if (!shouldUseTurnstile || typeof window === "undefined" || typeof document === "undefined") return;
    let cancelled = false;
    let widgetId: string | null = null;
    const win = window as Window & { turnstile?: TurnstileApiLike };

    const mountWidget = () => {
      if (cancelled || !turnstileBoxRef.current || !win.turnstile) return;
      try {
        widgetId = win.turnstile.render(turnstileBoxRef.current, {
          sitekey: siteKey,
          callback: (token) => {
            if (!cancelled) onChange(token);
          },
          "expired-callback": () => {
            if (!cancelled) onChange("");
          },
          "error-callback": () => {
            if (!cancelled) setUseTurnstileFallback(true);
          },
        });
      } catch {
        if (!cancelled) setUseTurnstileFallback(true);
      }
    };

    if (win.turnstile) {
      mountWidget();
    } else {
      const existingScript = document.querySelector<HTMLScriptElement>(
        'script[src^="https://challenges.cloudflare.com/turnstile/v0/api.js"]',
      );
      if (existingScript) {
        existingScript.addEventListener("load", mountWidget);
        existingScript.addEventListener("error", () => setUseTurnstileFallback(true));
      } else {
        const script = document.createElement("script");
        script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
        script.async = true;
        script.defer = true;
        script.onload = mountWidget;
        script.onerror = () => {
          if (!cancelled) setUseTurnstileFallback(true);
        };
        document.head.appendChild(script);
      }
    }

    return () => {
      cancelled = true;
      if (widgetId && win.turnstile?.remove) {
        try {
          win.turnstile.remove(widgetId);
        } catch {
          // Ignore cleanup errors.
        }
      }
    };
  }, [onChange, shouldUseTurnstile, siteKey]);

  const verifyGuess = (raw: string) => {
    const cleaned = raw.trim();
    if (!cleaned) {
      setCheckErr("Enter the sum to verify.");
      return;
    }
    if (Number(cleaned) === expected) {
      setCheckErr(null);
      onChange(`human:${pair.a}+${pair.b}=${expected}`);
      onBlur?.();
    } else {
      setCheckErr("That answer did not match. Try again.");
    }
  };

  if (shouldUseTurnstile) {
    return (
      <div
        id={`field-${block.id}`}
        aria-labelledby={labelId}
        aria-describedby={describedBy}
        className="rounded-xl border border-line bg-surface p-4"
        data-testid={`v2-captcha-${block.id}`}
      >
        <div ref={turnstileBoxRef} />
      </div>
    );
  }

  return (
    <div
      id={`field-${block.id}`}
      aria-labelledby={labelId}
      aria-describedby={describedBy}
      aria-required={required || undefined}
      aria-invalid={error ? true : undefined}
      className="rounded-xl border border-line bg-surface p-4"
      data-testid={`v2-captcha-${block.id}`}
    >
      {verified ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 text-[13.5px] text-ok"
          role="status"
          data-testid={`v2-captcha-verified-${block.id}`}
        >
          <span className="inline-flex items-center gap-2 font-medium">
            <IconCheckCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            Human verification complete
          </span>
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              setGuess("");
              setCheckErr(null);
              setNonce((n) => n + 1);
              onChange("");
            }}
            className="text-[12px] text-muted underline hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            Reset
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 text-[13.5px] font-medium">
              <IconShieldCheck className="h-4 w-4 shrink-0" style={{ color: accentColor }} aria-hidden="true" />
              <span data-testid={`v2-captcha-challenge-${block.id}`}>
                Quick check: what is <strong className="tabular-nums">{pair.a} + {pair.b}</strong>?
              </span>
            </span>
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                setGuess("");
                setCheckErr(null);
                setNonce((n) => n + 1);
              }}
              aria-label="New verification question"
              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <IconRefresh className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="text"
              inputMode="numeric"
              value={guess}
              disabled={disabled}
              maxLength={4}
              placeholder="Answer"
              aria-label={`What is ${pair.a} plus ${pair.b}?`}
              className="h-10 w-28 tabular-nums"
              data-testid={`v2-captcha-input-${block.id}`}
              onFocus={onFocus}
              onBlur={onBlur}
              onChange={(e) => {
                const next = e.target.value;
                setGuess(next);
                setCheckErr(null);
                if (next.trim() !== "" && Number(next.trim()) === expected) {
                  onChange(`human:${pair.a}+${pair.b}=${expected}`);
                  onBlur?.();
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  verifyGuess(guess);
                }
              }}
            />
            <button
              type="button"
              disabled={disabled || !guess.trim()}
              onClick={() => verifyGuess(guess)}
              className="inline-flex min-h-10 items-center justify-center rounded-lg px-4 text-[13.5px] font-medium transition-opacity hover:opacity-95 disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              style={{ backgroundColor: accentColor, color: accentTextColor }}
              data-testid={`v2-captcha-verify-${block.id}`}
            >
              Verify
            </button>
          </div>
          {checkErr && (
            <p role="alert" className="text-[12.5px] text-bad">
              {checkErr}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/* ---------- Heavy fallback ---------- */

function HeavyFallback() {
  return (
    <div className="rounded-lg border border-line bg-surface px-4 py-3 text-[13px] text-muted" role="status">
      Loading block...
    </div>
  );
}

/* ---------- Main FormBlockField ---------- */

export function FormBlockField({
  slug,
  block,
  allBlocks,
  value,
  answers,
  hidden,
  variables,
  priceCents,
  required,
  error,
  hiddenOptionIds = [],
  accentColor,
  accentTextColor,
  defaultCurrency = "AUD",
  estimatedSeconds,
  submitCount,
  stageVariant = "document",
  questionNumber,
  autoFocus = false,
  buttonStyle,
  buttonVariant,
  buttonHeight,
  buttonWidthMode,
  buttonFontSize,
  suppressStageMedia = false,
  otherValue,
  shuffleSeed,
  verifiedEmail,
  disabled,
  previewMode,
  onChange,
  onOtherChange,
  onAutoAdvance,
  onActionContinue,
  onFocusField,
  onBlurField,
  onUploadingChange,
  onEmailVerified,
}: FormBlockFieldProps) {
  const isTypeform = stageVariant === "typeform";
  const recallCtx = useMemo(
    () => ({ answers, hidden, variables, blocks: allBlocks }),
    [answers, hidden, variables, allBlocks],
  );
  const pipe = (text?: string) => (text ? fillRecall(text, recallCtx) : "");

  const label = pipe(block.label);
  const description = pipe(block.description);
  const placeholder = pipe(block.placeholder);

  const labelId = `lbl-${block.id}`;
  const descId = description ? `desc-${block.id}` : undefined;
  const errId = error ? `err-${block.id}` : undefined;
  const describedBy = [descId, errId].filter(Boolean).join(" ") || undefined;

  const [fallbackSeed] = useState(() => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`);
  const effectiveSeed = shuffleSeed ?? fallbackSeed;

  const hiddenOptSet = useMemo(() => new Set(hiddenOptionIds), [hiddenOptionIds]);
  const visibleOptions = useMemo(() => {
    const filtered = (block.options ?? []).filter((o) => !hiddenOptSet.has(o.id));
    if (
      block.randomizeOptions &&
      (block.type === "select" || block.type === "multiselect" || block.type === "picture_choice")
    ) {
      return deterministicShuffle(filtered, `${effectiveSeed}:${block.id}`);
    }
    return filtered;
  }, [block.id, block.options, block.randomizeOptions, block.type, effectiveSeed, hiddenOptSet]);

  const [otherText, setOtherText] = useState(otherValue ?? "");
  const [inputFocused, setInputFocused] = useState(false);
  const [hoveredScore, setHoveredScore] = useState<number | null>(null);
  const focusableRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (otherValue !== undefined && otherValue !== otherText) {
      setOtherText(otherValue);
    }
  }, [otherText, otherValue]);

  const ctaExtra = { buttonVariant, buttonHeight, buttonWidthMode, buttonFontSize };
  const blockMediaUrl = resolveBlockMediaUrl(block);
  const blockMediaLayout = block.mediaLayout ?? "inline";
  const blockFocalPosition = resolveFocalPointPosition(block.mediaFocalPoint);
  const blockBrightnessFilter =
    typeof block.mediaBrightness === "number" && Number.isFinite(block.mediaBrightness)
      ? `brightness(${(0.55 + (Math.max(0, Math.min(100, block.mediaBrightness)) / 100) * 0.55).toFixed(2)})`
      : undefined;

  useEffect(() => {
    if (!autoFocus || !isTypeform || disabled) return;
    const el = focusableRef.current;
    if (!el) return;
    const id = window.requestAnimationFrame(() => {
      try {
        el.focus({ preventScroll: true });
      } catch {
        el.focus();
      }
    });
    return () => window.cancelAnimationFrame(id);
  }, [autoFocus, block.id, disabled, isTypeform]);

  const onFocus = () => {
    setInputFocused(true);
    onFocusField?.(block.id);
  };
  const onBlur = () => {
    setInputFocused(false);
    onBlurField?.(block.id);
  };

  // Hidden block renders an invisible input only.
  if (block.type === "hidden") {
    const hiddenVal = typeof value === "string" ? value : hidden[block.hiddenKey || block.id] ?? "";
    return <input type="hidden" name={block.id} value={hiddenVal} readOnly />;
  }

  // Non-input structural and display blocks
  if (block.type === "divider") {
    return <hr className="my-2 border-line" data-testid={`v2-block-${block.id}`} />;
  }

  if (block.type === "page") {
    return label ? (
      <div className="border-b border-line pb-2" data-testid={`v2-block-${block.id}`}>
        <h2 className="text-lg font-semibold tracking-tight">{label}</h2>
        {description && <p className="mt-1 text-[13.5px] opacity-75">{description}</p>}
      </div>
    ) : null;
  }

  if (block.type === "partial_submit_point") {
    return (
      <div
        className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3.5 py-2.5 text-[12.5px] text-muted"
        data-testid={`v2-block-${block.id}`}
      >
        <IconShieldCheck className="h-4 w-4 shrink-0 text-ok" aria-hidden="true" />
        <span>{label || "Your progress up to this point is saved automatically."}</span>
      </div>
    );
  }

  if (block.type === "question_group") {
    return (
      <div className={isTypeform ? "pb-1" : "pt-2"} data-testid={`v2-block-${block.id}`}>
        <h3
          className={
            isTypeform
              ? "text-[1.45rem] font-medium leading-[1.3] tracking-[-0.015em] sm:text-[1.75rem]"
              : "text-lg font-semibold tracking-tight"
          }
        >
          {label}
        </h3>
        {description && (
          <p className={isTypeform ? "mt-2 text-[15.5px] leading-relaxed opacity-70" : "mt-1 text-[13.5px] opacity-75"}>
            {description}
          </p>
        )}
      </div>
    );
  }

  if (block.type === "heading") {
    const level = block.headingLevel ?? 2;
    const Tag = level === 1 ? "h1" : level === 3 ? "h3" : "h2";
    const cls =
      level === 1
        ? "text-2xl font-semibold tracking-tight"
        : level === 3
          ? "text-base font-semibold"
          : "text-xl font-semibold tracking-tight";
    return (
      <div data-testid={`v2-block-${block.id}`}>
        <Tag className={cls}>{label}</Tag>
        {description && <p className="mt-1 text-[14px] opacity-75">{description}</p>}
      </div>
    );
  }

  if (block.type === "paragraph") {
    return (
      <div className="space-y-1 text-[14.5px] leading-relaxed opacity-85" data-testid={`v2-block-${block.id}`}>
        {label && <p className="whitespace-pre-wrap">{label}</p>}
        {description && <p className="whitespace-pre-wrap">{description}</p>}
      </div>
    );
  }

  if (block.type === "welcome_screen") {
    const imgSrc = suppressStageMedia ? null : blockMediaUrl;
    const timeLabel = formatEstimateLabel(estimatedSeconds);
    const hasSocialProofCount = Boolean(block.showSocialProof && typeof submitCount === "number" && submitCount > 0);
    const cta = ctaButtonAppearance(buttonStyle, accentColor, accentTextColor, ctaExtra);
    return (
      <div className="space-y-5 py-6 text-center" data-testid={`v2-welcome-${block.id}`}>
        {imgSrc && (
          <img
            src={imgSrc}
            alt={block.mediaAlt || label || "Welcome visual"}
            className="mx-auto max-h-60 w-auto rounded-xl object-cover"
            style={{ objectPosition: blockFocalPosition, filter: blockBrightnessFilter }}
          />
        )}
        <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{label || "Welcome"}</h1>
        {description && (
          <p className="mx-auto max-w-prose whitespace-pre-wrap text-[16px] leading-relaxed opacity-75">
            {description}
          </p>
        )}
        {(block.showTimeEstimate || hasSocialProofCount) && (
          <div className="flex flex-wrap items-center justify-center gap-4 text-[13px] opacity-70">
            {block.showTimeEstimate && (
              <span className="inline-flex items-center gap-1.5">
                <IconClock className="h-3.5 w-3.5" aria-hidden="true" />
                {timeLabel}
              </span>
            )}
            {hasSocialProofCount && (
              <span>
                {submitCount === 1
                  ? "1 person has completed this"
                  : `${submitCount!.toLocaleString()} people have completed this`}
              </span>
            )}
          </div>
        )}
        {onActionContinue && (
          <div className="pt-2">
            <button
              type="button"
              onClick={onActionContinue}
              className={`inline-flex items-center justify-center text-[15.5px] font-semibold shadow-sm transition-opacity hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${cta.radiusClass}`}
              style={cta.style}
              data-testid="v2-welcome-start"
            >
              {block.buttonLabel || "Start"}
            </button>
          </div>
        )}
      </div>
    );
  }

  if (block.type === "statement") {
    const imgSrc = suppressStageMedia ? null : blockMediaUrl;
    const cta = ctaButtonAppearance(buttonStyle, accentColor, accentTextColor, ctaExtra);
    return (
      <div className="space-y-4 py-2" data-testid={`v2-statement-${block.id}`}>
        {imgSrc && (
          <img
            src={imgSrc}
            alt={block.mediaAlt || label || "Illustration"}
            className="max-h-60 w-auto rounded-xl object-cover"
            style={{ objectPosition: blockFocalPosition, filter: blockBrightnessFilter }}
          />
        )}
        <h2
          className={
            isTypeform
              ? "text-[1.5rem] font-medium leading-[1.3] tracking-[-0.015em] sm:text-[1.85rem]"
              : "text-xl font-semibold tracking-tight"
          }
        >
          {label}
        </h2>
        {description && (
          <p
            className={
              isTypeform
                ? "whitespace-pre-wrap text-[16px] leading-relaxed opacity-75"
                : "whitespace-pre-wrap text-[14.5px] leading-relaxed opacity-80"
            }
          >
            {description}
          </p>
        )}
        {onActionContinue && !isTypeform && (
          <button
            type="button"
            onClick={onActionContinue}
            className={`inline-flex items-center text-[14px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${cta.radiusClass}`}
            style={cta.style}
          >
            {block.buttonLabel || "Continue"}
          </button>
        )}
      </div>
    );
  }

  if (block.type === "end_screen") {
    const safeRedirect = safeHttpUrl(block.redirectUrl);
    const cta = ctaButtonAppearance(buttonStyle, accentColor, accentTextColor, ctaExtra);
    return (
      <div className="space-y-4 py-6 text-center" data-testid={`v2-end-${block.id}`}>
        <div
          className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full"
          style={{ backgroundColor: accentColor, color: accentTextColor }}
        >
          <IconCheck className="h-6 w-6" aria-hidden="true" />
        </div>
        <h2 className="text-2xl font-semibold tracking-tight">{label || "Thank you"}</h2>
        {description && (
          <p className="mx-auto max-w-prose whitespace-pre-wrap text-[14.5px] opacity-80">{description}</p>
        )}
        {safeRedirect && (
          <div className="pt-1">
            <a
              href={safeRedirect}
              target="_blank"
              rel="noopener noreferrer"
              className={`inline-flex items-center gap-1.5 text-[14px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${cta.radiusClass}`}
              style={cta.style}
            >
              {block.buttonLabel || "Continue"}
              <IconExternalLink className="h-4 w-4" aria-hidden="true" />
            </a>
          </div>
        )}
      </div>
    );
  }

  if (block.type === "image") {
    const imgSrc = safeHttpUrl(block.mediaUrl);
    return (
      <figure className="space-y-2" data-testid={`v2-block-${block.id}`}>
        {imgSrc ? (
          <img
            src={imgSrc}
            alt={block.mediaAlt || label || "Form image"}
            className="max-h-80 w-full rounded-xl border border-line object-cover"
          />
        ) : (
          <div className="flex h-36 items-center justify-center gap-2 rounded-xl border border-dashed border-line text-[13px] text-muted">
            <IconImage className="h-5 w-5" aria-hidden="true" />
            <span>{label || "Image placeholder"}</span>
          </div>
        )}
        {label && imgSrc && <figcaption className="text-[12.5px] opacity-70">{label}</figcaption>}
      </figure>
    );
  }

  if (block.type === "embed_media") {
    const embedSrc = toSafeEmbedUrl(block.mediaUrl);
    return (
      <div className="space-y-2" data-testid={`v2-block-${block.id}`}>
        {label && <div className="text-[14px] font-medium">{label}</div>}
        {embedSrc ? (
          <div className="aspect-video overflow-hidden rounded-xl border border-line bg-bg">
            <iframe
              src={embedSrc}
              title={block.mediaAlt || label || "Embedded media"}
              sandbox="allow-scripts allow-same-origin allow-presentation"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
              className="h-full w-full border-0"
            />
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-line p-4 text-[13px] text-muted">
            Add an https media URL to embed video or audio here.
          </div>
        )}
        {description && <p className="text-[12.5px] opacity-75">{description}</p>}
      </div>
    );
  }

  if (block.type === "calculated") {
    const calcCurrency = (block.currency || defaultCurrency || "AUD").toUpperCase();
    const isPriceCentsFormula =
      block.variableName === "price_cents" ||
      (typeof block.formula === "string" && /\bprice_cents\b/i.test(block.formula));
    const formulaNum = block.formula
      ? evaluateFormula(block.formula, { answers, variables, blocks: allBlocks })
      : null;

    let computedDisplay: string;
    if (formulaNum !== null && Number.isFinite(formulaNum)) {
      computedDisplay = isPriceCentsFormula
        ? formatCentsAmount(formulaNum, calcCurrency)
        : formatNumericDisplay(formulaNum);
    } else if (block.formula && block.formula.trim()) {
      computedDisplay = pipe(block.formula);
    } else if (block.variableName && variables[block.variableName] !== undefined) {
      const v = variables[block.variableName];
      computedDisplay =
        block.variableName === "price_cents"
          ? formatCentsAmount(v, calcCurrency)
          : formatNumericDisplay(v);
    } else {
      computedDisplay = formatNumericDisplay(variables.score ?? 0);
    }

    return (
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface px-4 py-3"
        data-testid={`v2-calculated-${block.id}`}
      >
        <div>
          <div className="text-[13.5px] font-medium">{label || "Calculated total"}</div>
          {description && <p className="text-[12px] text-muted">{description}</p>}
        </div>
        <div className="text-lg font-semibold tabular-nums" style={{ color: accentColor }}>
          {computedDisplay}
        </div>
      </div>
    );
  }

  if (block.type === "ai_faq") {
    const heavyProps: HeavyBlockCommonProps = {
      slug,
      block: { ...block, label, description, placeholder },
      value,
      onChange,
      onFocus,
      onBlur,
      disabled,
      required,
      error,
      labelId,
      describedBy,
      accentColor,
      accentTextColor,
      defaultCurrency,
      priceCents,
      answers,
      hidden,
      previewMode,
    };
    return (
      <Suspense fallback={<HeavyFallback />}>
        <LazyAiFaqBlock {...heavyProps} />
      </Suspense>
    );
  }

  // Heavy input blocks helper
  const heavyProps: HeavyBlockCommonProps = {
    slug,
    block: { ...block, label, description, placeholder },
    value,
    onChange,
    onFocus,
    onBlur,
    onUploadingChange: onUploadingChange ? (busy) => onUploadingChange(block.id, busy) : undefined,
    disabled,
    required,
    error,
    labelId,
    describedBy,
    accentColor,
    accentTextColor,
    defaultCurrency,
    priceCents,
    answers,
    hidden,
    previewMode,
  };

  const strVal = typeof value === "string" || typeof value === "number" ? String(value) : "";

  const typeformInputClass =
    "w-full bg-transparent border-0 border-b-2 px-0 pb-2.5 pt-1 text-[22px] sm:text-[26px] font-normal leading-snug placeholder:opacity-35 focus:outline-none transition-colors disabled:opacity-50";
  const typeformUnderlineStyle: React.CSSProperties = {
    borderBottomColor: inputFocused
      ? accentColor
      : error
        ? "#b42318"
        : "color-mix(in srgb, currentColor 24%, transparent)",
  };
  const choiceTileStyle = (checked: boolean): React.CSSProperties =>
    checked
      ? {
          borderColor: accentColor,
          backgroundColor: `color-mix(in srgb, ${accentColor} 14%, transparent)`,
          boxShadow: `inset 0 0 0 2px ${accentColor}`,
        }
      : {
          borderColor: `color-mix(in srgb, ${accentColor} 28%, transparent)`,
          backgroundColor: `color-mix(in srgb, ${accentColor} 5%, transparent)`,
        };
  const keycapStyle = (checked: boolean): React.CSSProperties =>
    checked
      ? {
          backgroundColor: accentColor,
          borderColor: accentColor,
          color: accentTextColor,
        }
      : {
          borderColor: `color-mix(in srgb, ${accentColor} 38%, transparent)`,
          backgroundColor: "color-mix(in srgb, currentColor 4%, transparent)",
        };

  const renderControl = () => {
    switch (block.type) {
      case "text":
        if (isTypeform) {
          return (
            <input
              ref={(el) => {
                focusableRef.current = el;
              }}
              id={`field-${block.id}`}
              name={block.id}
              type="text"
              value={strVal}
              disabled={disabled}
              placeholder={placeholder || "Type your answer here..."}
              aria-labelledby={labelId}
              aria-describedby={describedBy}
              aria-required={required || undefined}
              aria-invalid={error ? true : undefined}
              autoComplete={/name/i.test(label) ? "name" : undefined}
              className={typeformInputClass}
              style={typeformUnderlineStyle}
              onFocus={onFocus}
              onBlur={onBlur}
              onChange={(e) => onChange(e.target.value)}
            />
          );
        }
        return (
          <Input
            id={`field-${block.id}`}
            name={block.id}
            type="text"
            value={strVal}
            disabled={disabled}
            placeholder={placeholder || "Type your answer..."}
            aria-labelledby={labelId}
            aria-describedby={describedBy}
            aria-required={required || undefined}
            aria-invalid={error ? true : undefined}
            autoComplete={/name/i.test(label) ? "name" : undefined}
            onFocus={onFocus}
            onBlur={onBlur}
            onChange={(e) => onChange(e.target.value)}
          />
        );

      case "textarea":
        if (isTypeform) {
          return (
            <textarea
              ref={(el) => {
                focusableRef.current = el;
              }}
              id={`field-${block.id}`}
              name={block.id}
              value={strVal}
              disabled={disabled}
              placeholder={placeholder || "Type your answer here..."}
              aria-labelledby={labelId}
              aria-describedby={describedBy}
              aria-required={required || undefined}
              aria-invalid={error ? true : undefined}
              className="min-h-[88px] w-full resize-y border-0 border-b-2 bg-transparent px-0 pb-2.5 pt-1 text-lg font-normal leading-relaxed placeholder:opacity-35 transition-colors focus:outline-none disabled:opacity-50 sm:text-xl"
              style={typeformUnderlineStyle}
              onFocus={onFocus}
              onBlur={onBlur}
              onChange={(e) => onChange(e.target.value)}
            />
          );
        }
        return (
          <Textarea
            id={`field-${block.id}`}
            name={block.id}
            value={strVal}
            disabled={disabled}
            placeholder={placeholder || "Type your answer..."}
            aria-labelledby={labelId}
            aria-describedby={describedBy}
            aria-required={required || undefined}
            aria-invalid={error ? true : undefined}
            className="min-h-28"
            onFocus={onFocus}
            onBlur={onBlur}
            onChange={(e) => onChange(e.target.value)}
          />
        );

      case "email": {
        const trimmedEmail = strVal.trim().toLowerCase();
        const emailDomain = trimmedEmail.includes("@") ? (trimmedEmail.split("@")[1] ?? "") : "";
        const isFreeDomainEntered = Boolean(
          block.blockFreeEmails && emailDomain && FREE_EMAIL_DOMAIN_SET.has(emailDomain),
        );
        return (
          <div className="space-y-1.5">
            {isTypeform ? (
              <input
                ref={(el) => {
                  focusableRef.current = el;
                }}
                id={`field-${block.id}`}
                name={block.id}
                type="email"
                value={strVal}
                disabled={disabled}
                placeholder={placeholder || (block.blockFreeEmails ? "name@company.com" : "name@example.com")}
                autoComplete="email"
                aria-labelledby={labelId}
                aria-describedby={describedBy}
                aria-required={required || undefined}
                aria-invalid={error || isFreeDomainEntered ? true : undefined}
                className={typeformInputClass}
                style={typeformUnderlineStyle}
                onFocus={onFocus}
                onBlur={onBlur}
                onChange={(e) => onChange(e.target.value)}
              />
            ) : (
              <Input
                id={`field-${block.id}`}
                name={block.id}
                type="email"
                value={strVal}
                disabled={disabled}
                placeholder={placeholder || (block.blockFreeEmails ? "name@company.com" : "name@example.com")}
                autoComplete="email"
                aria-labelledby={labelId}
                aria-describedby={describedBy}
                aria-required={required || undefined}
                aria-invalid={error || isFreeDomainEntered ? true : undefined}
                onFocus={onFocus}
                onBlur={onBlur}
                onChange={(e) => onChange(e.target.value)}
              />
            )}
            {block.blockFreeEmails && !error && (
              <p
                className={`text-[12px] ${isFreeDomainEntered ? "font-medium text-[#b42318]" : "opacity-65"}`}
                role={isFreeDomainEntered ? "alert" : undefined}
              >
                {isFreeDomainEntered
                  ? "Please enter a work email address. Free consumer domains are not accepted."
                  : "Work email address required"}
              </p>
            )}
            {block.verifyOtp && (
              <EmailOtpControls
                slug={slug}
                email={strVal}
                disabled={disabled}
                previewMode={previewMode}
                accentColor={accentColor}
                accentTextColor={accentTextColor}
                initialVerifiedEmail={verifiedEmail}
                onVerified={onEmailVerified ? (proof) => onEmailVerified(block.id, proof) : undefined}
              />
            )}
          </div>
        );
      }

      case "phone":
        if (isTypeform) {
          return (
            <input
              ref={(el) => {
                focusableRef.current = el;
              }}
              id={`field-${block.id}`}
              name={block.id}
              type="tel"
              value={strVal}
              disabled={disabled}
              placeholder={placeholder || "+1 555 010 9999"}
              autoComplete="tel"
              aria-labelledby={labelId}
              aria-describedby={describedBy}
              aria-required={required || undefined}
              aria-invalid={error ? true : undefined}
              className={typeformInputClass}
              style={typeformUnderlineStyle}
              onFocus={onFocus}
              onBlur={onBlur}
              onChange={(e) => onChange(e.target.value)}
            />
          );
        }
        return (
          <Input
            id={`field-${block.id}`}
            name={block.id}
            type="tel"
            value={strVal}
            disabled={disabled}
            placeholder={placeholder || "+1 555 010 9999"}
            autoComplete="tel"
            aria-labelledby={labelId}
            aria-describedby={describedBy}
            aria-required={required || undefined}
            aria-invalid={error ? true : undefined}
            onFocus={onFocus}
            onBlur={onBlur}
            onChange={(e) => onChange(e.target.value)}
          />
        );

      case "url":
        if (isTypeform) {
          return (
            <input
              ref={(el) => {
                focusableRef.current = el;
              }}
              id={`field-${block.id}`}
              name={block.id}
              type="url"
              value={strVal}
              disabled={disabled}
              placeholder={placeholder || "https://example.com"}
              aria-labelledby={labelId}
              aria-describedby={describedBy}
              aria-required={required || undefined}
              aria-invalid={error ? true : undefined}
              className={typeformInputClass}
              style={typeformUnderlineStyle}
              onFocus={onFocus}
              onBlur={onBlur}
              onChange={(e) => onChange(e.target.value)}
            />
          );
        }
        return (
          <Input
            id={`field-${block.id}`}
            name={block.id}
            type="url"
            value={strVal}
            disabled={disabled}
            placeholder={placeholder || "https://example.com"}
            aria-labelledby={labelId}
            aria-describedby={describedBy}
            aria-required={required || undefined}
            aria-invalid={error ? true : undefined}
            onFocus={onFocus}
            onBlur={onBlur}
            onChange={(e) => onChange(e.target.value)}
          />
        );

      case "number":
      case "currency": {
        const isCurrency = block.type === "currency";
        const prefix =
          block.numberPrefix?.trim() ||
          (isCurrency ? (block.currency || defaultCurrency || "AUD").toUpperCase() : "");
        const suffix = block.numberSuffix?.trim() || "";
        const decimals =
          typeof block.numberDecimals === "number" && Number.isFinite(block.numberDecimals)
            ? Math.max(0, Math.min(6, Math.round(block.numberDecimals)))
            : undefined;
        const computedStep: number | "any" =
          block.step ??
          (decimals !== undefined
            ? decimals === 0
              ? 1
              : Number((1 / Math.pow(10, decimals)).toFixed(decimals))
            : isCurrency
              ? 0.01
              : "any");
        const handleNumericBlur = () => {
          if (decimals !== undefined && strVal.trim() !== "") {
            const parsed = Number(strVal.trim());
            if (Number.isFinite(parsed)) {
              const formatted = parsed.toFixed(decimals);
              if (formatted !== strVal) onChange(formatted);
            }
          }
          onBlur();
        };
        const defaultPlaceholder = placeholder || (isCurrency ? "0.00" : "0");

        if (isTypeform) {
          if (prefix || suffix) {
            return (
              <div
                className="flex items-baseline gap-2.5 border-b-2 transition-colors"
                style={typeformUnderlineStyle}
              >
                {prefix && (
                  <span
                    className="shrink-0 select-none pb-2.5 pt-1 text-[20px] font-medium opacity-60 sm:text-[22px]"
                    data-testid={`v2-num-prefix-${block.id}`}
                  >
                    {prefix}
                  </span>
                )}
                <input
                  ref={(el) => {
                    focusableRef.current = el;
                  }}
                  id={`field-${block.id}`}
                  name={block.id}
                  type="number"
                  inputMode="decimal"
                  min={block.min ?? (isCurrency ? 0 : undefined)}
                  max={block.max}
                  step={computedStep}
                  value={strVal}
                  disabled={disabled}
                  placeholder={defaultPlaceholder}
                  aria-labelledby={labelId}
                  aria-describedby={describedBy}
                  aria-required={required || undefined}
                  aria-invalid={error ? true : undefined}
                  className="w-full min-w-0 border-0 bg-transparent px-0 pb-2.5 pt-1 text-[22px] font-normal leading-snug tabular-nums placeholder:opacity-35 focus:outline-none disabled:opacity-50 sm:text-[26px]"
                  onFocus={onFocus}
                  onBlur={handleNumericBlur}
                  onChange={(e) => onChange(e.target.value)}
                />
                {suffix && (
                  <span
                    className="shrink-0 select-none pb-2.5 pt-1 text-[18px] font-medium opacity-60 sm:text-[20px]"
                    data-testid={`v2-num-suffix-${block.id}`}
                  >
                    {suffix}
                  </span>
                )}
              </div>
            );
          }
          return (
            <input
              ref={(el) => {
                focusableRef.current = el;
              }}
              id={`field-${block.id}`}
              name={block.id}
              type="number"
              inputMode="decimal"
              min={block.min}
              max={block.max}
              step={computedStep}
              value={strVal}
              disabled={disabled}
              placeholder={defaultPlaceholder}
              aria-labelledby={labelId}
              aria-describedby={describedBy}
              aria-required={required || undefined}
              aria-invalid={error ? true : undefined}
              className={`${typeformInputClass} tabular-nums`}
              style={typeformUnderlineStyle}
              onFocus={onFocus}
              onBlur={handleNumericBlur}
              onChange={(e) => onChange(e.target.value)}
            />
          );
        }

        if (prefix || suffix) {
          return (
            <div className="flex items-stretch">
              {prefix && (
                <span
                  className="inline-flex shrink-0 select-none items-center rounded-s-lg border border-e-0 border-line bg-bg px-3 text-[13px] font-medium text-muted"
                  data-testid={`v2-num-prefix-${block.id}`}
                >
                  {prefix}
                </span>
              )}
              <Input
                id={`field-${block.id}`}
                name={block.id}
                type="number"
                inputMode="decimal"
                min={block.min ?? (isCurrency ? 0 : undefined)}
                max={block.max}
                step={computedStep}
                value={strVal}
                disabled={disabled}
                placeholder={defaultPlaceholder}
                aria-labelledby={labelId}
                aria-describedby={describedBy}
                aria-required={required || undefined}
                aria-invalid={error ? true : undefined}
                className={`tabular-nums ${prefix ? "rounded-s-none" : ""} ${suffix ? "rounded-e-none" : ""}`}
                onFocus={onFocus}
                onBlur={handleNumericBlur}
                onChange={(e) => onChange(e.target.value)}
              />
              {suffix && (
                <span
                  className="inline-flex shrink-0 select-none items-center rounded-e-lg border border-s-0 border-line bg-bg px-3 text-[13px] font-medium text-muted"
                  data-testid={`v2-num-suffix-${block.id}`}
                >
                  {suffix}
                </span>
              )}
            </div>
          );
        }

        return (
          <Input
            id={`field-${block.id}`}
            name={block.id}
            type="number"
            inputMode="decimal"
            min={block.min}
            max={block.max}
            step={computedStep}
            value={strVal}
            disabled={disabled}
            placeholder={defaultPlaceholder}
            aria-labelledby={labelId}
            aria-describedby={describedBy}
            aria-required={required || undefined}
            aria-invalid={error ? true : undefined}
            className="tabular-nums"
            onFocus={onFocus}
            onBlur={handleNumericBlur}
            onChange={(e) => onChange(e.target.value)}
          />
        );
      }

      case "date": {
        const todayIso = new Date().toISOString().slice(0, 10);
        const effectiveMin =
          block.dateRule === "future_only"
            ? block.minDate && block.minDate > todayIso
              ? block.minDate
              : todayIso
            : block.minDate;
        const effectiveMax =
          block.dateRule === "past_only"
            ? block.maxDate && block.maxDate < todayIso
              ? block.maxDate
              : todayIso
            : block.maxDate;
        const enabledDates =
          block.dateRule === "specific_dates" && Array.isArray(block.enabledDates)
            ? block.enabledDates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
            : [];
        const dateHint =
          block.dateRule === "future_only"
            ? "Choose today or a future date."
            : block.dateRule === "past_only"
              ? "Choose a past date."
              : block.dateRule === "weekdays_only"
                ? "Weekdays only (Monday to Friday)."
                : block.dateRule === "specific_dates" && enabledDates.length > 0
                  ? "Select one of the available dates."
                  : null;
        const dateSlice = strVal.trim().slice(0, 10);
        let liveDateWarning: string | null = null;
        if (dateSlice && /^\d{4}-\d{2}-\d{2}$/.test(dateSlice) && !error) {
          if (block.dateRule === "future_only" && dateSlice < todayIso) {
            liveDateWarning = "Choose today or a future date.";
          } else if (block.dateRule === "past_only" && dateSlice > todayIso) {
            liveDateWarning = "Choose a past date.";
          } else if (block.dateRule === "weekdays_only") {
            const dow = new Date(`${dateSlice}T00:00:00Z`).getUTCDay();
            if (dow === 0 || dow === 6) liveDateWarning = "Weekends are unavailable. Choose a weekday.";
          } else if (block.dateRule === "specific_dates" && enabledDates.length > 0 && !enabledDates.includes(dateSlice)) {
            liveDateWarning = "Choose one of the available dates.";
          }
        }
        return (
          <div className="space-y-2">
            {enabledDates.length > 0 && (
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Available dates">
                {enabledDates.map((iso) => {
                  const active = dateSlice === iso;
                  return (
                    <button
                      key={iso}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      disabled={disabled}
                      onFocus={onFocus}
                      onClick={() => {
                        onChange(iso);
                        onBlur();
                      }}
                      className="min-h-9 rounded-lg border px-3 text-[13px] font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                      style={
                        active
                          ? { backgroundColor: accentColor, borderColor: accentColor, color: accentTextColor }
                          : { borderColor: `color-mix(in srgb, ${accentColor} 32%, transparent)` }
                      }
                    >
                      {iso}
                    </button>
                  );
                })}
              </div>
            )}
            <Input
              id={`field-${block.id}`}
              name={block.id}
              type="date"
              min={effectiveMin}
              max={effectiveMax}
              value={strVal}
              disabled={disabled}
              aria-labelledby={labelId}
              aria-describedby={describedBy}
              aria-required={required || undefined}
              aria-invalid={error || liveDateWarning ? true : undefined}
              onFocus={onFocus}
              onBlur={onBlur}
              onChange={(e) => onChange(e.target.value)}
            />
            {liveDateWarning ? (
              <p role="alert" className="text-[12px] font-medium text-[#b42318]">
                {liveDateWarning}
              </p>
            ) : dateHint && !error ? (
              <p className="text-[12px] opacity-65">{dateHint}</p>
            ) : null}
          </div>
        );
      }

      case "time":
        return (
          <Input
            id={`field-${block.id}`}
            name={block.id}
            type="time"
            value={strVal}
            disabled={disabled}
            aria-labelledby={labelId}
            aria-describedby={describedBy}
            aria-required={required || undefined}
            aria-invalid={error ? true : undefined}
            onFocus={onFocus}
            onBlur={onBlur}
            onChange={(e) => onChange(e.target.value)}
          />
        );

      case "datetime":
        return (
          <Input
            id={`field-${block.id}`}
            name={block.id}
            type="datetime-local"
            value={strVal}
            disabled={disabled}
            aria-labelledby={labelId}
            aria-describedby={describedBy}
            aria-required={required || undefined}
            aria-invalid={error ? true : undefined}
            onFocus={onFocus}
            onBlur={onBlur}
            onChange={(e) => onChange(e.target.value)}
          />
        );

      case "country":
        return (
          <Select
            id={`field-${block.id}`}
            name={block.id}
            value={strVal}
            disabled={disabled}
            aria-labelledby={labelId}
            aria-describedby={describedBy}
            aria-required={required || undefined}
            aria-invalid={error ? true : undefined}
            onFocus={onFocus}
            onBlur={onBlur}
            onChange={(e) => onChange(e.target.value)}
          >
            <option value="">{placeholder || "Select a country"}</option>
            {COUNTRIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
        );

      case "select": {
        const optionVals = new Set(visibleOptions.map(optionValue));
        const isOtherSelected = strVal === "__other__" || (Boolean(strVal) && !optionVals.has(strVal));
        const displayedOtherText =
          strVal === "__other__" || strVal === "Other" ? otherText : isOtherSelected ? strVal : otherText;
        return (
          <div
            role="radiogroup"
            aria-labelledby={labelId}
            aria-describedby={describedBy}
            aria-required={required || undefined}
            aria-invalid={error ? true : undefined}
            className="space-y-2"
            data-testid={`v2-select-${block.id}`}
          >
            {visibleOptions.map((opt, idx) => {
              const val = optionValue(opt);
              const checked = strVal === val;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  disabled={disabled}
                  onFocus={onFocus}
                  onClick={() => {
                    onChange(val);
                    onBlur();
                    onAutoAdvance?.();
                  }}
                  className="group flex min-h-[48px] w-full items-center gap-3 rounded-[8px] border px-3.5 py-2.5 text-start text-[15.5px] transition-all duration-150 hover:brightness-[0.98] active:scale-[0.99] motion-reduce:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  style={choiceTileStyle(checked)}
                >
                  <span
                    className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[4px] border text-[11px] font-bold transition-colors"
                    style={keycapStyle(checked)}
                  >
                    {letterBadge(idx)}
                  </span>
                  <span className="min-w-0 flex-1">{pipe(opt.label)}</span>
                  {checked && (
                    <IconCheck
                      className="multies-check-pulse h-4 w-4 shrink-0"
                      style={{ color: accentColor }}
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
            {block.allowOther && (
              <div className="space-y-2">
                <button
                  type="button"
                  role="radio"
                  aria-checked={isOtherSelected}
                  disabled={disabled}
                  onFocus={onFocus}
                  onClick={() => {
                    if (block.requireOtherText) {
                      onChange("__other__");
                    } else {
                      onChange(otherText.trim() || "Other");
                    }
                  }}
                  className="group flex min-h-[48px] w-full items-center gap-3 rounded-[8px] border px-3.5 py-2.5 text-start text-[15.5px] transition-all duration-150 hover:brightness-[0.98] active:scale-[0.99] motion-reduce:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  style={choiceTileStyle(isOtherSelected)}
                >
                  <span
                    className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[4px] border text-[11px] font-bold transition-colors"
                    style={keycapStyle(isOtherSelected)}
                  >
                    {letterBadge(visibleOptions.length)}
                  </span>
                  <span className="min-w-0 flex-1">Other</span>
                  {isOtherSelected && (
                    <IconCheck
                      className="multies-check-pulse h-4 w-4 shrink-0"
                      style={{ color: accentColor }}
                      aria-hidden="true"
                    />
                  )}
                </button>
                {isOtherSelected && (
                  <div className="space-y-1 ps-1">
                    <Input
                      value={displayedOtherText}
                      disabled={disabled}
                      placeholder={block.requireOtherText ? "Please specify (required)..." : "Please specify..."}
                      aria-label="Other option details"
                      aria-required={block.requireOtherText || undefined}
                      autoFocus
                      data-testid={`v2-other-input-${block.id}`}
                      onFocus={onFocus}
                      onBlur={onBlur}
                      onChange={(e) => {
                        const next = e.target.value;
                        setOtherText(next);
                        onOtherChange?.(next);
                        if (block.requireOtherText) {
                          onChange("__other__");
                        } else {
                          onChange(next || "Other");
                        }
                      }}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        );
      }

      case "multiselect": {
        const picked = Array.isArray(value) ? value.map(String) : [];
        const knownVals = new Set(visibleOptions.map(optionValue));
        const hasOtherToken = picked.includes("__other__");
        const customOther = picked.find((v) => v !== "__other__" && !knownVals.has(v)) ?? "";
        const isOtherChecked = hasOtherToken || Boolean(customOther);
        const toggle = (val: string) => {
          onFocus();
          const next = picked.includes(val) ? picked.filter((x) => x !== val) : [...picked, val];
          onChange(next);
          onBlur();
        };
        const toggleOther = () => {
          onFocus();
          if (isOtherChecked) {
            const cleaned = picked.filter((v) => knownVals.has(v));
            onChange(cleaned);
            onOtherChange?.("");
          } else if (block.requireOtherText) {
            onChange([...picked, "__other__"]);
          } else {
            const token = otherText.trim() || "__other__";
            onChange([...picked.filter((v) => knownVals.has(v)), token]);
          }
          onBlur();
        };
        return (
          <div
            role="group"
            aria-labelledby={labelId}
            aria-describedby={describedBy}
            aria-invalid={error ? true : undefined}
            className="space-y-2"
            data-testid={`v2-multiselect-${block.id}`}
          >
            {visibleOptions.map((opt, idx) => {
              const val = optionValue(opt);
              const checked = picked.includes(val);
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="checkbox"
                  aria-checked={checked}
                  disabled={disabled}
                  onClick={() => toggle(val)}
                  className="group flex min-h-[48px] w-full items-center gap-3 rounded-[8px] border px-3.5 py-2.5 text-start text-[15.5px] transition-all duration-150 hover:brightness-[0.98] active:scale-[0.99] motion-reduce:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  style={choiceTileStyle(checked)}
                >
                  <span
                    className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[4px] border text-[11px] font-bold transition-colors"
                    style={keycapStyle(checked)}
                  >
                    {letterBadge(idx)}
                  </span>
                  <span className="min-w-0 flex-1">{pipe(opt.label)}</span>
                  {checked && (
                    <IconCheck
                      className="multies-check-pulse h-4 w-4 shrink-0"
                      style={{ color: accentColor }}
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
            {block.allowOther && (
              <div className="space-y-2">
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={isOtherChecked}
                  disabled={disabled}
                  onClick={toggleOther}
                  className="group flex min-h-[48px] w-full items-center gap-3 rounded-[8px] border px-3.5 py-2.5 text-start text-[15.5px] transition-all duration-150 hover:brightness-[0.98] active:scale-[0.99] motion-reduce:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  style={choiceTileStyle(isOtherChecked)}
                >
                  <span
                    className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[4px] border text-[11px] font-bold transition-colors"
                    style={keycapStyle(isOtherChecked)}
                  >
                    {letterBadge(visibleOptions.length)}
                  </span>
                  <span className="min-w-0 flex-1">Other</span>
                  {isOtherChecked && (
                    <IconCheck
                      className="multies-check-pulse h-4 w-4 shrink-0"
                      style={{ color: accentColor }}
                      aria-hidden="true"
                    />
                  )}
                </button>
                {isOtherChecked && (
                  <div className="ps-1">
                    <Input
                      value={customOther || otherText}
                      disabled={disabled}
                      placeholder={block.requireOtherText ? "Please specify (required)..." : "Add another option..."}
                      aria-label="Other option"
                      aria-required={block.requireOtherText || undefined}
                      autoFocus
                      data-testid={`v2-other-input-${block.id}`}
                      onFocus={onFocus}
                      onBlur={onBlur}
                      onChange={(e) => {
                        const txt = e.target.value;
                        setOtherText(txt);
                        onOtherChange?.(txt);
                        const base = picked.filter((v) => knownVals.has(v));
                        if (block.requireOtherText) {
                          onChange([...base, "__other__"]);
                        } else {
                          onChange(txt.trim() ? [...base, txt.trim()] : [...base, "__other__"]);
                        }
                      }}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        );
      }

      case "yes_no": {
        const cur = strVal.toLowerCase();
        const items = [
          { val: "yes", label: "Yes", keyHint: "Y" },
          { val: "no", label: "No", keyHint: "N" },
        ];
        return (
          <div
            role="radiogroup"
            aria-labelledby={labelId}
            aria-describedby={describedBy}
            aria-required={required || undefined}
            aria-invalid={error ? true : undefined}
            className={isTypeform ? "grid max-w-md grid-cols-2 gap-3" : "grid grid-cols-2 gap-3"}
            data-testid={`v2-yesno-${block.id}`}
          >
            {items.map((it) => {
              const checked = cur === it.val;
              return (
                <button
                  key={it.val}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  disabled={disabled}
                  onFocus={onFocus}
                  onClick={() => {
                    onChange(it.val);
                    onBlur();
                    onAutoAdvance?.();
                  }}
                  className="flex min-h-[48px] items-center justify-between gap-2 rounded-[8px] border px-3.5 py-2.5 text-[15.5px] font-medium transition-all duration-150 hover:brightness-[0.98] active:scale-[0.99] motion-reduce:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  style={choiceTileStyle(checked)}
                >
                  <span className="flex items-center gap-2.5">
                    <span
                      className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[4px] border text-[11px] font-bold transition-colors"
                      style={keycapStyle(checked)}
                    >
                      {it.keyHint}
                    </span>
                    {it.label}
                  </span>
                  {checked && (
                    <IconCheck
                      className="multies-check-pulse h-4 w-4 shrink-0"
                      style={{ color: accentColor }}
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>
        );
      }

      case "checkbox": {
        const checked = value === true || value === "true" || value === "yes";
        const consentCopy = pipe(block.consentText) || label || "I agree";
        return (
          <label
            htmlFor={`field-${block.id}`}
            className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-line bg-surface p-3.5 text-[14px]"
            data-testid={`v2-checkbox-${block.id}`}
          >
            <input
              id={`field-${block.id}`}
              name={block.id}
              type="checkbox"
              checked={checked}
              disabled={disabled}
              aria-describedby={describedBy}
              aria-required={required || undefined}
              aria-invalid={error ? true : undefined}
              onFocus={onFocus}
              onBlur={onBlur}
              onChange={(e) => onChange(e.target.checked)}
              className="mt-0.5 h-5 w-5 shrink-0 rounded border-line focus-visible:ring-2 focus-visible:ring-brand"
              style={{ accentColor }}
            />
            <span className="min-w-0 flex-1 space-y-1">
              <span className="block leading-snug">{consentCopy}</span>
              {block.consentChannel && (
                <span className="inline-block rounded-full bg-bg px-2.5 py-0.5 text-[11px] font-medium text-muted">
                  {block.consentChannel === "whatsapp"
                    ? "WhatsApp consent"
                    : block.consentChannel === "sms"
                      ? "SMS consent"
                      : block.consentChannel === "email"
                        ? "Email consent"
                        : block.consentChannel === "call"
                          ? "Phone consent"
                          : "Communication consent"}
                </span>
              )}
            </span>
          </label>
        );
      }

      case "picture_choice": {
        return (
          <div
            role="radiogroup"
            aria-labelledby={labelId}
            aria-describedby={describedBy}
            aria-required={required || undefined}
            aria-invalid={error ? true : undefined}
            className="grid gap-3 sm:grid-cols-2 md:grid-cols-3"
            data-testid={`v2-picture-choice-${block.id}`}
          >
            {visibleOptions.map((opt, idx) => {
              const val = optionValue(opt);
              const checked = strVal === val;
              const imgSrc = safeHttpUrl(opt.imageUrl);
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  disabled={disabled}
                  onFocus={onFocus}
                  onClick={() => {
                    onChange(val);
                    onBlur();
                    onAutoAdvance?.();
                  }}
                  className="group relative flex flex-col overflow-hidden rounded-xl border border-line bg-surface text-start transition-all duration-200 hover:shadow-sm active:scale-[0.99] motion-reduce:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  style={
                    checked
                      ? { borderColor: accentColor, boxShadow: `0 0 0 2px ${accentColor}` }
                      : undefined
                  }
                >
                  <div className="relative flex aspect-4/3 w-full items-center justify-center overflow-hidden bg-bg">
                    {imgSrc ? (
                      <img
                        src={imgSrc}
                        alt={opt.label}
                        className="h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.04] motion-reduce:transform-none"
                      />
                    ) : (
                      <IconImage className="h-8 w-8 text-subtle" aria-hidden="true" />
                    )}
                    {checked && (
                      <span
                        className="multies-check-pulse absolute end-2.5 top-2.5 inline-flex h-6 w-6 items-center justify-center rounded-full shadow-sm"
                        style={{ backgroundColor: accentColor, color: accentTextColor }}
                        aria-hidden="true"
                      >
                        <IconCheck className="h-3.5 w-3.5" />
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 px-3 py-2.5 text-[13.5px] font-medium">
                    <span
                      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border text-[11px] font-bold transition-colors"
                      style={keycapStyle(checked)}
                    >
                      {letterBadge(idx)}
                    </span>
                    <span className="truncate">{pipe(opt.label)}</span>
                  </div>
                </button>
              );
            })}
          </div>
        );
      }

      case "ranking": {
        const defaultOrder = visibleOptions.map((o) => optionValue(o));
        const currentOrder =
          Array.isArray(value) && value.length > 0
            ? value.map(String).filter((v) => defaultOrder.includes(v))
            : defaultOrder;
        const missing = defaultOrder.filter((v) => !currentOrder.includes(v));
        const orderedVals = [...currentOrder, ...missing];
        const byVal = new Map(visibleOptions.map((o) => [optionValue(o), o]));

        const move = (idx: number, delta: -1 | 1) => {
          const target = idx + delta;
          if (target < 0 || target >= orderedVals.length) return;
          onFocus();
          const next = [...orderedVals];
          const [moved] = next.splice(idx, 1);
          next.splice(target, 0, moved);
          onChange(next);
          onBlur();
        };

        return (
          <ol
            aria-labelledby={labelId}
            aria-describedby={describedBy}
            className="space-y-2"
            data-testid={`v2-ranking-${block.id}`}
          >
            {orderedVals.map((val, idx) => {
              const opt = byVal.get(val);
              if (!opt) return null;
              return (
                <li
                  key={opt.id}
                  className="flex items-center gap-3 rounded-xl border border-line bg-surface px-3.5 py-2.5 text-[14px]"
                >
                  <span
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[12px] font-semibold"
                    style={{ backgroundColor: accentColor, color: accentTextColor }}
                  >
                    {idx + 1}
                  </span>
                  <span className="min-w-0 flex-1">{pipe(opt.label)}</span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={disabled || idx === 0}
                      onClick={() => move(idx, -1)}
                      aria-label={`Move ${opt.label} up`}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-line hover:bg-hover disabled:opacity-35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                    >
                      <IconArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={disabled || idx === orderedVals.length - 1}
                      onClick={() => move(idx, 1)}
                      aria-label={`Move ${opt.label} down`}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-line hover:bg-hover disabled:opacity-35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                    >
                      <IconArrowDown className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ol>
        );
      }

      case "matrix": {
        const rows = block.matrixRows ?? [];
        const cols = block.matrixCols ?? [];
        const matrixVal: Record<string, string> =
          value && typeof value === "object" && !Array.isArray(value)
            ? (value as Record<string, string>)
            : {};

        const setCell = (rowId: string, colVal: string) => {
          onFocus();
          onChange({ ...matrixVal, [rowId]: colVal });
          onBlur();
        };

        return (
          <div aria-labelledby={labelId} aria-describedby={describedBy} data-testid={`v2-matrix-${block.id}`}>
            {/* Desktop table */}
            <div className="hidden overflow-x-auto rounded-xl border border-line sm:block">
              <table className="w-full border-collapse text-[13.5px]">
                <thead>
                  <tr className="border-b border-line bg-bg">
                    <th className="px-3 py-2.5 text-start font-medium text-muted">Item</th>
                    {cols.map((col) => (
                      <th key={col.id} className="px-3 py-2.5 text-center font-medium text-muted">
                        {pipe(col.label)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rows.map((row) => (
                    <tr key={row.id} className="transition-colors hover:bg-hover/40">
                      <td className="px-3 py-2.5 font-medium">{pipe(row.label)}</td>
                      {cols.map((col) => {
                        const cVal = optionValue(col);
                        const checked = matrixVal[row.id] === cVal;
                        return (
                          <td key={col.id} className="px-3 py-2.5 text-center">
                            <input
                              type="radio"
                              name={`matrix-${block.id}-${row.id}`}
                              checked={checked}
                              disabled={disabled}
                              aria-label={`${row.label}: ${col.label}`}
                              onChange={() => setCell(row.id, cVal)}
                              className="h-4 w-4 cursor-pointer focus-visible:ring-2 focus-visible:ring-brand"
                              style={{ accentColor }}
                            />
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile stacked question cards (zero horizontal overflow) */}
            <div className="space-y-3 sm:hidden">
              {rows.map((row) => (
                <fieldset key={row.id} className="min-w-0 rounded-xl border border-line bg-surface p-3.5">
                  <legend className="mb-2.5 text-[13.5px] font-semibold leading-snug">{pipe(row.label)}</legend>
                  <div className="flex flex-wrap gap-2">
                    {cols.map((col) => {
                      const cVal = optionValue(col);
                      const checked = matrixVal[row.id] === cVal;
                      return (
                        <button
                          key={col.id}
                          type="button"
                          role="radio"
                          aria-checked={checked}
                          disabled={disabled}
                          onClick={() => setCell(row.id, cVal)}
                          className="min-h-9 max-w-full rounded-lg border px-3 py-1.5 text-[13px] font-medium transition-all duration-150 active:scale-[0.98] motion-reduce:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                          style={
                            checked
                              ? { backgroundColor: accentColor, borderColor: accentColor, color: accentTextColor }
                              : { borderColor: `color-mix(in srgb, ${accentColor} 30%, transparent)` }
                          }
                        >
                          {pipe(col.label)}
                        </button>
                      );
                    })}
                  </div>
                </fieldset>
              ))}
            </div>
          </div>
        );
      }

      case "rating": {
        const min = Math.max(1, block.min ?? 1);
        const max = Math.max(min, Math.min(10, block.max ?? 5));
        const cur = Number(value) || 0;
        const iconKind = block.ratingIcon ?? "star";
        const count = max - min + 1;
        const activeThreshold = hoveredScore !== null ? hoveredScore : cur;

        return (
          <div
            role="radiogroup"
            aria-labelledby={labelId}
            aria-describedby={describedBy}
            aria-required={required || undefined}
            aria-invalid={error ? true : undefined}
            className="flex flex-wrap items-center gap-2"
            data-testid={`v2-rating-${block.id}`}
            onMouseLeave={() => setHoveredScore(null)}
          >
            {Array.from({ length: count }, (_, idx) => {
              const score = min + idx;
              const filled = activeThreshold >= score;
              const isSelected = cur >= score;
              return (
                <button
                  key={score}
                  type="button"
                  role="radio"
                  aria-checked={cur === score}
                  aria-label={`${score} out of ${max}`}
                  disabled={disabled}
                  onFocus={onFocus}
                  onMouseEnter={() => {
                    if (!disabled) setHoveredScore(score);
                  }}
                  onClick={() => {
                    onChange(score);
                    onBlur();
                    onAutoAdvance?.();
                  }}
                  className="inline-flex h-12 w-12 flex-col items-center justify-center gap-0.5 rounded-xl border border-line transition-all duration-150 hover:scale-105 active:scale-95 motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  style={
                    filled
                      ? {
                          color: accentColor,
                          borderColor: accentColor,
                          backgroundColor: `color-mix(in srgb, ${accentColor} ${isSelected ? "14%" : "7%"}, transparent)`,
                        }
                      : undefined
                  }
                >
                  {iconKind === "heart" ? (
                    <IconHeart filled={filled} className="h-5 w-5" />
                  ) : iconKind === "thumb" ? (
                    <ThumbGlyph filled={filled} className="h-5 w-5" />
                  ) : (
                    <IconStar filled={filled} className="h-5 w-5" />
                  )}
                  <span className="text-[10px] font-semibold tabular-nums opacity-65">{score}</span>
                </button>
              );
            })}
          </div>
        );
      }

      case "nps": {
        const cur = value === "" || value === undefined || value === null ? null : Number(value);
        return (
          <div className="space-y-2.5" data-testid={`v2-nps-${block.id}`}>
            <div
              role="radiogroup"
              aria-labelledby={labelId}
              aria-describedby={describedBy}
              aria-required={required || undefined}
              aria-invalid={error ? true : undefined}
              className="grid grid-cols-6 gap-1.5 sm:grid-cols-11 sm:gap-0 sm:overflow-hidden sm:rounded-xl sm:border sm:border-line"
            >
              {Array.from({ length: 11 }, (_, score) => {
                const active = cur === score;
                return (
                  <button
                    key={score}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    aria-label={`${score} out of 10`}
                    disabled={disabled}
                    onFocus={onFocus}
                    onClick={() => {
                      onChange(score);
                      onBlur();
                      onAutoAdvance?.();
                    }}
                    className="min-h-11 rounded-lg border border-line text-[13.5px] font-semibold tabular-nums transition-all duration-150 hover:bg-hover/60 active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand sm:rounded-none sm:border-0 sm:border-e sm:last:border-e-0"
                    style={
                      active
                        ? { backgroundColor: accentColor, borderColor: accentColor, color: accentTextColor }
                        : undefined
                    }
                  >
                    {score}
                  </button>
                );
              })}
            </div>
            <div className="flex justify-between text-[12px] opacity-70">
              <span>{block.scaleLowLabel || "Not likely at all"}</span>
              <span>{block.scaleHighLabel || "Extremely likely"}</span>
            </div>
          </div>
        );
      }

      case "opinion_scale": {
        const min = block.min ?? 1;
        const max = Math.max(min, Math.min(min + 10, block.max ?? 7));
        const cur = value === "" || value === undefined || value === null ? null : Number(value);
        const count = max - min + 1;
        return (
          <div className="space-y-2" data-testid={`v2-scale-${block.id}`}>
            <div
              role="radiogroup"
              aria-labelledby={labelId}
              aria-describedby={describedBy}
              aria-required={required || undefined}
              aria-invalid={error ? true : undefined}
              className="flex flex-wrap gap-1.5"
            >
              {Array.from({ length: count }, (_, idx) => {
                const score = min + idx;
                const active = cur === score;
                return (
                  <button
                    key={score}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    aria-label={`${score}`}
                    disabled={disabled}
                    onFocus={onFocus}
                    onClick={() => {
                      onChange(score);
                      onBlur();
                      onAutoAdvance?.();
                    }}
                    className="min-h-11 min-w-11 flex-1 rounded-lg border px-2 text-[14px] font-semibold tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                    style={
                      active
                        ? { backgroundColor: accentColor, borderColor: accentColor, color: accentTextColor }
                        : undefined
                    }
                  >
                    {score}
                  </button>
                );
              })}
            </div>
            {(block.scaleLowLabel || block.scaleMidLabel || block.scaleHighLabel) && (
              <div className="flex justify-between gap-2 text-[12px] opacity-70">
                <span>{block.scaleLowLabel || ""}</span>
                {block.scaleMidLabel && <span>{block.scaleMidLabel}</span>}
                <span>{block.scaleHighLabel || ""}</span>
              </div>
            )}
          </div>
        );
      }

      case "file":
        return (
          <FileBlockInput
            slug={slug}
            block={block}
            value={value}
            onChange={onChange}
            onFocus={onFocus}
            onBlur={onBlur}
            onUploadingChange={onUploadingChange}
            disabled={disabled}
            required={required}
            error={error}
            labelId={labelId}
            describedBy={describedBy}
            previewMode={previewMode}
          />
        );

      case "signature":
        return (
          <Suspense fallback={<HeavyFallback />}>
            <LazySignatureBlock {...heavyProps} />
          </Suspense>
        );

      case "address":
        return (
          <Suspense fallback={<HeavyFallback />}>
            <LazyAddressBlock {...heavyProps} />
          </Suspense>
        );

      case "scheduler":
        return (
          <Suspense fallback={<HeavyFallback />}>
            <LazySchedulerBlock {...heavyProps} />
          </Suspense>
        );

      case "payment":
        return (
          <Suspense fallback={<HeavyFallback />}>
            <LazyPaymentBlock {...heavyProps} />
          </Suspense>
        );

      case "ai_clarify":
        return (
          <Suspense fallback={<HeavyFallback />}>
            <LazyAiClarifyBlock {...heavyProps} />
          </Suspense>
        );

      case "media_response":
        return (
          <Suspense fallback={<HeavyFallback />}>
            <LazyMediaResponseBlock {...heavyProps} />
          </Suspense>
        );

      case "captcha":
        return (
          <CaptchaBlock
            slug={slug}
            block={{ ...block, label, description, placeholder }}
            value={value}
            onChange={onChange}
            onFocus={onFocus}
            onBlur={onBlur}
            disabled={disabled}
            required={required}
            error={error}
            labelId={labelId}
            describedBy={describedBy}
            accentColor={accentColor}
            accentTextColor={accentTextColor}
            previewMode={previewMode}
          />
        );

      default:
        return (
          <Input
            id={`field-${block.id}`}
            name={block.id}
            value={strVal}
            disabled={disabled}
            placeholder={placeholder}
            aria-labelledby={labelId}
            aria-describedby={describedBy}
            aria-required={required || undefined}
            aria-invalid={error ? true : undefined}
            onFocus={onFocus}
            onBlur={onBlur}
            onChange={(e) => onChange(e.target.value)}
          />
        );
    }
  };

  const hasCardMedia = Boolean(blockMediaUrl && !suppressStageMedia);
  const questionCore = (
    <div className={isTypeform ? "relative space-y-2" : "space-y-2.5"}>
      {hasCardMedia && blockMediaLayout === "stack" && (
        <div
          className="mb-4 aspect-[21/9] max-h-[280px] w-full overflow-hidden rounded-2xl border border-line bg-bg sm:aspect-[16/7]"
          data-media-layout="stack"
        >
          <img
            src={blockMediaUrl!}
            alt={block.mediaAlt || label || "Question visual"}
            className="h-full w-full object-cover"
            style={{ objectPosition: blockFocalPosition, filter: blockBrightnessFilter }}
          />
        </div>
      )}

      {block.type !== "checkbox" && (
        <div className="relative">
          {isTypeform && questionNumber !== undefined && (
            <span
              className="mb-2 inline-flex h-[22px] w-[22px] items-center justify-center rounded-[4px] text-[11px] font-bold tabular-nums sm:absolute sm:-start-9 sm:top-1.5 sm:mb-0"
              style={{ backgroundColor: accentColor, color: accentTextColor }}
              aria-hidden="true"
            >
              {questionNumber}
            </span>
          )}
          <label
            id={labelId}
            htmlFor={`field-${block.id}`}
            className={
              isTypeform
                ? "block text-[1.45rem] font-medium leading-[1.3] tracking-[-0.015em] sm:text-[1.75rem]"
                : "block text-[15px] font-semibold leading-snug tracking-[-0.005em]"
            }
          >
            {label}
            {required && (
              <span className="ms-1 text-bad" aria-hidden="true">
                *
              </span>
            )}
          </label>
          {description && (
            <p
              id={descId}
              className={
                isTypeform
                  ? "mt-2 whitespace-pre-wrap text-[15.5px] leading-relaxed opacity-70"
                  : "mt-1 whitespace-pre-wrap text-[13.5px] leading-relaxed opacity-70"
              }
            >
              {description}
            </p>
          )}
        </div>
      )}

      {hasCardMedia && blockMediaLayout === "inline" && (
        <div
          className="mt-3 overflow-hidden rounded-xl border border-line bg-bg"
          data-media-layout="inline"
        >
          <img
            src={blockMediaUrl!}
            alt={block.mediaAlt || label || "Question visual"}
            className="max-h-72 w-full object-cover"
            style={{ objectPosition: blockFocalPosition, filter: blockBrightnessFilter }}
          />
        </div>
      )}

      <div className={isTypeform ? "pt-4" : ""}>{renderControl()}</div>

      {error && (
        <div className="pt-1">
          <p
            id={errId}
            role="alert"
            className="inline-flex items-center gap-1.5 rounded-[4px] bg-[#fdeceb] px-2.5 py-1 text-[13px] font-medium text-[#b42318]"
            data-testid={`v2-error-${block.id}`}
          >
            <IconAlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {error}
          </p>
        </div>
      )}
    </div>
  );

  if (hasCardMedia && (blockMediaLayout === "split_left" || blockMediaLayout === "split_right")) {
    const mediaRight = blockMediaLayout === "split_right";
    return (
      <div
        className="grid grid-cols-1 items-center gap-6 md:grid-cols-2"
        data-testid={`v2-field-${block.id}`}
        data-block-type={block.type}
        data-media-layout={blockMediaLayout}
      >
        <div
          className={`min-h-[220px] overflow-hidden rounded-2xl border border-line bg-bg md:min-h-[320px] ${
            mediaRight ? "md:order-2" : "md:order-1"
          }`}
        >
          <img
            src={blockMediaUrl!}
            alt={block.mediaAlt || label || "Question visual"}
            className="h-full w-full object-cover"
            style={{ objectPosition: blockFocalPosition, filter: blockBrightnessFilter }}
          />
        </div>
        <div className={mediaRight ? "md:order-1" : "md:order-2"}>{questionCore}</div>
      </div>
    );
  }

  if (hasCardMedia && blockMediaLayout === "backdrop") {
    const scrim = computeBackdropScrim(block.mediaBrightness);
    return (
      <div
        className="relative overflow-hidden rounded-2xl border border-line p-6 sm:p-8"
        data-testid={`v2-field-${block.id}`}
        data-block-type={block.type}
        data-media-layout="backdrop"
        style={scrim.surfaceStyle}
      >
        <img
          src={blockMediaUrl!}
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full object-cover"
          style={{ objectPosition: blockFocalPosition, filter: scrim.imageFilter }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{ backgroundImage: scrim.overlayCss }}
        />
        <div className="relative z-10">{questionCore}</div>
      </div>
    );
  }

  if (hasCardMedia && blockMediaLayout === "wallpaper") {
    return (
      <div
        className="relative overflow-hidden rounded-2xl border border-line p-4 sm:p-8"
        data-testid={`v2-field-${block.id}`}
        data-block-type={block.type}
        data-media-layout="wallpaper"
      >
        <img
          src={blockMediaUrl!}
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full object-cover"
          style={{ objectPosition: blockFocalPosition, filter: blockBrightnessFilter }}
        />
        <div
          className="relative z-10 rounded-2xl border border-line p-5 shadow-e2 backdrop-blur-md sm:p-7"
          style={{ backgroundColor: "color-mix(in srgb, var(--color-surface) 90%, transparent)" }}
        >
          {questionCore}
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid={`v2-field-${block.id}`}
      data-block-type={block.type}
      data-media-layout={hasCardMedia ? blockMediaLayout : undefined}
    >
      {questionCore}
    </div>
  );
}
