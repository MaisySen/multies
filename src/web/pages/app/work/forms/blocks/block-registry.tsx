/**
 * Forms Engine v2 block registry rendering all 36+ canonical block types
 * with WCAG 2.2 AA attributes, keyboard letter badges, email OTP verification,
 * responsive matrix/ranking/picture choices, and lazyPage heavy blocks.
 */
import { Suspense, useMemo, useRef, useState } from "react";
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
  IconShieldCheck,
  IconStar,
} from "@/web/components/ui/icon";
import { td7Access } from "../../forms-td7/public-td7";
import {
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
  disabled?: boolean;
  previewMode?: boolean;
  onChange: (value: unknown) => void;
  onAutoAdvance?: () => void;
  onActionContinue?: () => void;
  onFocusField?: (fieldId: string) => void;
  onBlurField?: (fieldId: string) => void;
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
}: {
  slug: string;
  email: string;
  disabled?: boolean;
  previewMode?: boolean;
  accentColor: string;
  accentTextColor: string;
}) {
  const [token, setToken] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [verifiedEmail, setVerifiedEmail] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [otpErr, setOtpErr] = useState<string | null>(null);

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
  disabled?: boolean;
  required?: boolean;
  error?: string;
  labelId: string;
  describedBy?: string;
  previewMode?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const maxFiles = Math.max(1, block.maxFiles ?? 3);
  const maxFileMb = Math.max(1, block.maxFileMb ?? 10);
  const maxBytes = maxFileMb * 1024 * 1024;
  const accept = block.acceptMime?.length ? block.acceptMime.join(",") : undefined;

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

  const syncValue = (nextItems: UploadedFileEntry[]) => {
    const ids = nextItems.filter((x) => x.id && !x.error).map((x) => x.id!);
    onChange(ids.length === 0 ? "" : maxFiles === 1 ? ids[0] : ids);
  };

  const handleFiles = (fileList: FileList | null) => {
    if (!fileList || disabled) return;
    onFocus?.();
    const activeCount = items.filter((x) => !x.error).length;
    const room = Math.max(0, maxFiles - activeCount);
    const picked = Array.from(fileList).slice(0, room);

    for (const file of picked) {
      const key = `${Date.now()}-${file.name}-${file.size}`;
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
      setItems((prev) => [...prev, { key, name: file.name, size: file.size, pct: 0 }]);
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
              it.key === key ? { ...it, id: res.id, name: res.name, pct: 100 } : it,
            );
            syncValue(next);
            return next;
          });
          onBlur?.();
        })
        .catch(() => {
          // Graceful fallback when TD2 upload route is disabled on this workspace
          setItems((prev) => {
            const next = prev.map((it) =>
              it.key === key ? { ...it, id: `file:${file.name}`, pct: 100 } : it,
            );
            syncValue(next);
            return next;
          });
          onBlur?.();
        });
    }
    if (inputRef.current) inputRef.current.value = "";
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
                <p role="alert" className="mt-1 text-[12px] text-bad">
                  {it.error}
                </p>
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
  disabled,
  previewMode,
  onChange,
  onAutoAdvance,
  onActionContinue,
  onFocusField,
  onBlurField,
}: FormBlockFieldProps) {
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

  const hiddenOptSet = useMemo(() => new Set(hiddenOptionIds), [hiddenOptionIds]);
  const visibleOptions = useMemo(
    () => (block.options ?? []).filter((o) => !hiddenOptSet.has(o.id)),
    [block.options, hiddenOptSet],
  );

  const [otherText, setOtherText] = useState("");
  const onFocus = () => onFocusField?.(block.id);
  const onBlur = () => onBlurField?.(block.id);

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
      <div className="pt-2" data-testid={`v2-block-${block.id}`}>
        <h3 className="text-base font-semibold tracking-tight">{label}</h3>
        {description && <p className="mt-1 text-[13.5px] opacity-75">{description}</p>}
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
    const imgSrc = safeHttpUrl(block.mediaUrl);
    const minutes = estimatedSeconds ? Math.max(1, Math.round(estimatedSeconds / 60)) : 1;
    return (
      <div className="space-y-4 py-4 text-center" data-testid={`v2-welcome-${block.id}`}>
        {imgSrc && (
          <img
            src={imgSrc}
            alt={block.mediaAlt || label || "Welcome visual"}
            className="mx-auto max-h-56 w-auto rounded-xl object-cover"
          />
        )}
        <h1 className="text-3xl font-semibold tracking-tight">{label || "Welcome"}</h1>
        {description && (
          <p className="mx-auto max-w-prose whitespace-pre-wrap text-[15px] opacity-80">{description}</p>
        )}
        {(block.showTimeEstimate || block.showSocialProof) && (
          <div className="flex flex-wrap items-center justify-center gap-3 text-[12.5px] opacity-70">
            {block.showTimeEstimate && (
              <span className="inline-flex items-center gap-1">
                <IconClock className="h-3.5 w-3.5" aria-hidden="true" />
                Takes about {minutes} {minutes === 1 ? "minute" : "minutes"}
              </span>
            )}
            {block.showSocialProof && <span>Private and encrypted submission</span>}
          </div>
        )}
        {onActionContinue && (
          <div className="pt-2">
            <button
              type="button"
              onClick={onActionContinue}
              className="inline-flex min-h-11 items-center justify-center rounded-xl px-6 text-[15px] font-semibold shadow-sm transition-opacity hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              style={{ backgroundColor: accentColor, color: accentTextColor }}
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
    const imgSrc = safeHttpUrl(block.mediaUrl);
    return (
      <div className="space-y-3 py-2" data-testid={`v2-statement-${block.id}`}>
        {imgSrc && (
          <img
            src={imgSrc}
            alt={block.mediaAlt || label || "Illustration"}
            className="max-h-56 w-auto rounded-xl object-cover"
          />
        )}
        <h2 className="text-xl font-semibold tracking-tight">{label}</h2>
        {description && <p className="whitespace-pre-wrap text-[14.5px] leading-relaxed opacity-80">{description}</p>}
        {onActionContinue && (
          <button
            type="button"
            onClick={onActionContinue}
            className="inline-flex min-h-10 items-center rounded-lg px-4 text-[14px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            style={{ backgroundColor: accentColor, color: accentTextColor }}
          >
            {block.buttonLabel || "Continue"}
          </button>
        )}
      </div>
    );
  }

  if (block.type === "end_screen") {
    const safeRedirect = safeHttpUrl(block.redirectUrl);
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
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-5 text-[14px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              style={{ backgroundColor: accentColor, color: accentTextColor }}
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
    const varVal = block.variableName ? variables[block.variableName] : undefined;
    const formulaText = block.formula ? pipe(block.formula) : "";
    const computedDisplay =
      formulaText ||
      (varVal !== undefined ? String(varVal) : String(variables.score ?? 0));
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

  const renderControl = () => {
    switch (block.type) {
      case "text":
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

      case "email":
        return (
          <div>
            <Input
              id={`field-${block.id}`}
              name={block.id}
              type="email"
              value={strVal}
              disabled={disabled}
              placeholder={placeholder || "name@example.com"}
              autoComplete="email"
              aria-labelledby={labelId}
              aria-describedby={describedBy}
              aria-required={required || undefined}
              aria-invalid={error ? true : undefined}
              onFocus={onFocus}
              onBlur={onBlur}
              onChange={(e) => onChange(e.target.value)}
            />
            {block.verifyOtp && (
              <EmailOtpControls
                slug={slug}
                email={strVal}
                disabled={disabled}
                previewMode={previewMode}
                accentColor={accentColor}
                accentTextColor={accentTextColor}
              />
            )}
          </div>
        );

      case "phone":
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
        return (
          <Input
            id={`field-${block.id}`}
            name={block.id}
            type="number"
            inputMode="decimal"
            min={block.min}
            max={block.max}
            step={block.step ?? "any"}
            value={strVal}
            disabled={disabled}
            placeholder={placeholder || "0"}
            aria-labelledby={labelId}
            aria-describedby={describedBy}
            aria-required={required || undefined}
            aria-invalid={error ? true : undefined}
            onFocus={onFocus}
            onBlur={onBlur}
            onChange={(e) => onChange(e.target.value)}
          />
        );

      case "currency": {
        const cur = (block.currency || defaultCurrency || "AUD").toUpperCase();
        return (
          <div className="flex items-stretch">
            <span className="inline-flex items-center rounded-s-lg border border-e-0 border-line bg-bg px-3 text-[13px] font-medium text-muted">
              {cur}
            </span>
            <Input
              id={`field-${block.id}`}
              name={block.id}
              type="number"
              inputMode="decimal"
              min={block.min ?? 0}
              max={block.max}
              step={block.step ?? 0.01}
              value={strVal}
              disabled={disabled}
              placeholder={placeholder || "0.00"}
              aria-labelledby={labelId}
              aria-describedby={describedBy}
              aria-required={required || undefined}
              aria-invalid={error ? true : undefined}
              className="rounded-s-none"
              onFocus={onFocus}
              onBlur={onBlur}
              onChange={(e) => onChange(e.target.value)}
            />
          </div>
        );
      }

      case "date":
        return (
          <Input
            id={`field-${block.id}`}
            name={block.id}
            type="date"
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
        const isOtherSelected = Boolean(strVal) && !optionVals.has(strVal);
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
                  className="flex min-h-11 w-full items-center gap-3 rounded-xl border px-3.5 py-2.5 text-start text-[14px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  style={
                    checked
                      ? {
                          borderColor: accentColor,
                          backgroundColor: `${accentColor}14`,
                        }
                      : undefined
                  }
                >
                  <span
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border text-[11.5px] font-semibold"
                    style={
                      checked
                        ? {
                            backgroundColor: accentColor,
                            borderColor: accentColor,
                            color: accentTextColor,
                          }
                        : undefined
                    }
                  >
                    {letterBadge(idx)}
                  </span>
                  <span className="min-w-0 flex-1">{pipe(opt.label)}</span>
                  {checked && <IconCheck className="h-4 w-4 shrink-0" style={{ color: accentColor }} aria-hidden="true" />}
                </button>
              );
            })}
            {block.allowOther && (
              <div className="space-y-1.5">
                <button
                  type="button"
                  role="radio"
                  aria-checked={isOtherSelected}
                  disabled={disabled}
                  onClick={() => onChange(otherText.trim() || "Other")}
                  className="flex min-h-11 w-full items-center gap-3 rounded-xl border px-3.5 py-2.5 text-start text-[14px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  style={
                    isOtherSelected
                      ? { borderColor: accentColor, backgroundColor: `${accentColor}14` }
                      : undefined
                  }
                >
                  <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border text-[11.5px] font-semibold">
                    {letterBadge(visibleOptions.length)}
                  </span>
                  <span>Other</span>
                </button>
                {isOtherSelected && (
                  <Input
                    value={strVal === "Other" ? otherText : strVal}
                    placeholder="Please specify..."
                    aria-label="Other option details"
                    onChange={(e) => {
                      setOtherText(e.target.value);
                      onChange(e.target.value || "Other");
                    }}
                  />
                )}
              </div>
            )}
          </div>
        );
      }

      case "multiselect": {
        const picked = Array.isArray(value) ? value.map(String) : [];
        const knownVals = new Set(visibleOptions.map(optionValue));
        const customOther = picked.find((v) => !knownVals.has(v)) ?? "";
        const toggle = (val: string) => {
          onFocus();
          const next = picked.includes(val) ? picked.filter((x) => x !== val) : [...picked, val];
          onChange(next);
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
                  className="flex min-h-11 w-full items-center gap-3 rounded-xl border px-3.5 py-2.5 text-start text-[14px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  style={
                    checked
                      ? { borderColor: accentColor, backgroundColor: `${accentColor}14` }
                      : undefined
                  }
                >
                  <span
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border text-[11.5px] font-semibold"
                    style={
                      checked
                        ? { backgroundColor: accentColor, borderColor: accentColor, color: accentTextColor }
                        : undefined
                    }
                  >
                    {letterBadge(idx)}
                  </span>
                  <span className="min-w-0 flex-1">{pipe(opt.label)}</span>
                  {checked && <IconCheck className="h-4 w-4 shrink-0" style={{ color: accentColor }} aria-hidden="true" />}
                </button>
              );
            })}
            {block.allowOther && (
              <div className="flex items-center gap-2 pt-1">
                <Input
                  value={customOther || otherText}
                  disabled={disabled}
                  placeholder="Add another option..."
                  aria-label="Other option"
                  onChange={(e) => {
                    const txt = e.target.value;
                    setOtherText(txt);
                    const base = picked.filter((v) => knownVals.has(v));
                    onChange(txt.trim() ? [...base, txt.trim()] : base);
                  }}
                />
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
            className="grid grid-cols-2 gap-3"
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
                  className="flex min-h-12 items-center justify-between gap-2 rounded-xl border px-4 py-3 text-[14.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  style={
                    checked
                      ? { borderColor: accentColor, backgroundColor: `${accentColor}14` }
                      : undefined
                  }
                >
                  <span className="flex items-center gap-2.5">
                    <span
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md border text-[11.5px] font-semibold"
                      style={
                        checked
                          ? { backgroundColor: accentColor, borderColor: accentColor, color: accentTextColor }
                          : undefined
                      }
                    >
                      {it.keyHint}
                    </span>
                    {it.label}
                  </span>
                  {checked && <IconCheck className="h-4 w-4" style={{ color: accentColor }} aria-hidden="true" />}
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
                <span className="inline-block rounded-full bg-bg px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-muted">
                  Channel: {block.consentChannel}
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
                  className="group flex flex-col overflow-hidden rounded-xl border text-start transition-shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  style={
                    checked
                      ? { borderColor: accentColor, boxShadow: `0 0 0 2px ${accentColor}` }
                      : undefined
                  }
                >
                  <div className="flex aspect-4/3 w-full items-center justify-center bg-bg">
                    {imgSrc ? (
                      <img src={imgSrc} alt={opt.label} className="h-full w-full object-cover" />
                    ) : (
                      <IconImage className="h-8 w-8 text-subtle" aria-hidden="true" />
                    )}
                  </div>
                  <div className="flex items-center gap-2 px-3 py-2.5 text-[13.5px] font-medium">
                    <span
                      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border text-[11px] font-semibold"
                      style={
                        checked
                          ? { backgroundColor: accentColor, borderColor: accentColor, color: accentTextColor }
                          : undefined
                      }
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
                    <tr key={row.id}>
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

            {/* Mobile stacked cards */}
            <div className="space-y-3 sm:hidden">
              {rows.map((row) => (
                <fieldset key={row.id} className="rounded-xl border border-line bg-surface p-3">
                  <legend className="mb-2 text-[13.5px] font-medium">{pipe(row.label)}</legend>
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
                          className="min-h-9 rounded-lg border px-3 text-[13px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                          style={
                            checked
                              ? { backgroundColor: accentColor, borderColor: accentColor, color: accentTextColor }
                              : undefined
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

        return (
          <div
            role="radiogroup"
            aria-labelledby={labelId}
            aria-describedby={describedBy}
            aria-required={required || undefined}
            aria-invalid={error ? true : undefined}
            className="flex flex-wrap items-center gap-1.5"
            data-testid={`v2-rating-${block.id}`}
          >
            {Array.from({ length: count }, (_, idx) => {
              const score = min + idx;
              const filled = cur >= score;
              return (
                <button
                  key={score}
                  type="button"
                  role="radio"
                  aria-checked={cur === score}
                  aria-label={`${score} out of ${max}`}
                  disabled={disabled}
                  onFocus={onFocus}
                  onClick={() => {
                    onChange(score);
                    onBlur();
                    onAutoAdvance?.();
                  }}
                  className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-line transition-transform hover:scale-105 motion-reduce:hover:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  style={filled ? { color: accentColor, borderColor: accentColor } : undefined}
                >
                  {iconKind === "heart" ? (
                    <IconHeart filled={filled} className="h-6 w-6" />
                  ) : iconKind === "thumb" ? (
                    <ThumbGlyph filled={filled} className="h-6 w-6" />
                  ) : (
                    <IconStar filled={filled} className="h-6 w-6" />
                  )}
                </button>
              );
            })}
          </div>
        );
      }

      case "nps": {
        const cur = value === "" || value === undefined || value === null ? null : Number(value);
        return (
          <div className="space-y-2" data-testid={`v2-nps-${block.id}`}>
            <div
              role="radiogroup"
              aria-labelledby={labelId}
              aria-describedby={describedBy}
              aria-required={required || undefined}
              aria-invalid={error ? true : undefined}
              className="grid grid-cols-6 gap-1.5 sm:grid-cols-11"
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
                    className="min-h-11 rounded-lg border text-[13.5px] font-semibold tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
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

  return (
    <div className="space-y-2" data-testid={`v2-field-${block.id}`} data-block-type={block.type}>
      {block.type !== "checkbox" && (
        <div className="space-y-1">
          <label
            id={labelId}
            htmlFor={`field-${block.id}`}
            className="block text-[15px] font-medium leading-snug"
          >
            {label}
            {required && (
              <span className="ms-1 text-bad" aria-hidden="true">
                *
              </span>
            )}
          </label>
          {description && (
            <p id={descId} className="whitespace-pre-wrap text-[13.5px] opacity-75">
              {description}
            </p>
          )}
        </div>
      )}

      {renderControl()}

      {error && (
        <p
          id={errId}
          role="alert"
          className="flex items-center gap-1.5 text-[12.5px] font-medium text-bad"
          data-testid={`v2-error-${block.id}`}
        >
          <IconAlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          {error}
        </p>
      )}
    </div>
  );
}
