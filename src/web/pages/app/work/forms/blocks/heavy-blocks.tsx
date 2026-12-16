/**
 * Lazy-loaded heavy block components for Forms Engine v2:
 * SignatureBlock, SchedulerBlock, PaymentBlock, AddressBlock, AiClarifyBlock, AiFaqBlock, MediaResponseBlock.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { api, errorMessage } from "@/web/lib/api";
import { Button } from "@/web/components/ui/button";
import { Input, Textarea } from "@/web/components/ui/input";
import {
  IconAlertCircle,
  IconCalendarClock,
  IconCheckCircle,
  IconCreditCard,
  IconHelp,
  IconMapPin,
  IconMic,
  IconPenLine,
  IconRotate,
  IconSparkle,
  IconSquare,
  IconTrash,
  IconUpload,
  IconVideo,
} from "@/web/components/ui/icon";
import { td7Access } from "../../forms-td7/public-td7";
import type { FormBlockV2 } from "@/shared/form-engine-v2";

export interface HeavyBlockCommonProps {
  slug: string;
  block: FormBlockV2;
  value: unknown;
  onChange: (next: unknown) => void;
  onBlur?: () => void;
  onFocus?: () => void;
  onUploadingChange?: (busy: boolean) => void;
  disabled?: boolean;
  required?: boolean;
  error?: string;
  labelId: string;
  describedBy?: string;
  accentColor: string;
  accentTextColor: string;
  defaultCurrency?: string;
  priceCents?: number;
  answers?: Record<string, unknown>;
  hidden?: Record<string, string>;
  previewMode?: boolean;
}

/* ---------- SignatureBlock ---------- */

const SIG_HEIGHT = 160;

function drawTypedSignature(canvas: HTMLCanvasElement, name: string) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#111827";
  let size = Math.round(h * 0.42);
  const font = (s: number) =>
    `italic ${s}px "Brush Script MT", "Segoe Script", "Snell Roundhand", cursive, serif`;
  ctx.font = font(size);
  while (size > 14 && ctx.measureText(name).width > w * 0.88) {
    size -= 2;
    ctx.font = font(size);
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(name, w / 2, h / 2);
}

function canvasToPngBlob(canvas: HTMLCanvasElement, fallbackDataUrl: string): Promise<Blob | null> {
  return new Promise((resolve) => {
    if (typeof canvas.toBlob === "function") {
      canvas.toBlob((blob) => {
        if (blob) {
          resolve(blob);
          return;
        }
        resolve(dataUrlToBlob(fallbackDataUrl));
      }, "image/png");
      return;
    }
    resolve(dataUrlToBlob(fallbackDataUrl));
  });
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  try {
    const parts = dataUrl.split(",");
    if (parts.length !== 2) return null;
    const bin = atob(parts[1]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: "image/png" });
  } catch {
    return null;
  }
}

async function uploadSignaturePng(slug: string, blockId: string, blob: Blob): Promise<string | null> {
  if (typeof fetch === "undefined") return null;
  const headers: Record<string, string> = {
    "x-multies-upload": "1",
    "x-file-name": encodeURIComponent("signature.png"),
    "content-type": "application/octet-stream",
  };
  const access = td7Access(slug);
  if (access) headers["x-form-access"] = access;

  const res = await fetch(
    `/api/public/forms/${encodeURIComponent(slug)}/uploads?field=${encodeURIComponent(blockId)}`,
    {
      method: "POST",
      headers,
      body: blob,
    },
  );
  if (!res.ok) return null;
  const body = (await res.json().catch(() => null)) as { id?: string } | null;
  return typeof body?.id === "string" && body.id ? body.id : null;
}

export function SignatureBlock({
  slug,
  block,
  value,
  onChange,
  onBlur,
  onFocus,
  onUploadingChange,
  disabled,
  required,
  error,
  labelId,
  describedBy,
  accentColor,
  accentTextColor,
  previewMode,
}: HeavyBlockCommonProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawingRef = useRef(false);
  const lastRef = useRef<{ x: number; y: number } | null>(null);
  const [mode, setMode] = useState<"draw" | "type">("draw");
  const [inked, setInked] = useState(false);
  const [typedName, setTypedName] = useState("");
  const [uploading, setUploading] = useState(false);
  const [previewDataUrl, setPreviewDataUrl] = useState<string>("");

  const strValue = typeof value === "string" ? value.trim() : "";
  const isSaved = Boolean(strValue);
  const displayPreviewUrl = strValue.startsWith("data:image/") ? strValue : previewDataUrl;

  useEffect(() => {
    return () => {
      onUploadingChange?.(false);
    };
  }, [onUploadingChange]);

  useEffect(() => {
    const c = canvasRef.current;
    const box = wrapRef.current;
    if (!c || !box || isSaved) return;
    const resize = () => {
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(240, box.clientWidth);
      c.width = Math.round(w * ratio);
      c.height = Math.round(SIG_HEIGHT * ratio);
      c.style.width = `${w}px`;
      c.style.height = `${SIG_HEIGHT}px`;
      const ctx = c.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, c.width, c.height);
      }
      setInked(false);
    };
    resize();
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (!drawingRef.current && !isSaved) resize();
          })
        : null;
    ro?.observe(box);
    return () => ro?.disconnect();
  }, [mode, isSaved]);

  const toPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = canvasRef.current!;
    const rect = c.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * c.width,
      y: ((e.clientY - rect.top) / rect.height) * c.height,
    };
  };

  const handleDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled || uploading) return;
    e.preventDefault();
    onFocus?.();
    canvasRef.current?.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    lastRef.current = toPoint(e);
  };

  const handleMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || !lastRef.current || !canvasRef.current) return;
    const ctx = canvasRef.current.getContext("2d");
    if (!ctx) return;
    const pt = toPoint(e);
    ctx.strokeStyle = "#111827";
    ctx.lineWidth = Math.max(2, (canvasRef.current.width / 400) * 1.7);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(lastRef.current.x, lastRef.current.y);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
    lastRef.current = pt;
    setInked(true);
  };

  const handleUp = () => {
    drawingRef.current = false;
    lastRef.current = null;
  };

  const handleClear = () => {
    const c = canvasRef.current;
    const ctx = c?.getContext("2d");
    if (c && ctx) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, c.width, c.height);
    }
    setInked(false);
    setTypedName("");
    setPreviewDataUrl("");
    onChange("");
  };

  const handleApply = async () => {
    const c = canvasRef.current;
    if (!c || uploading) return;
    if (mode === "type") {
      if (!typedName.trim()) return;
      drawTypedSignature(c, typedName.trim());
    }
    let dataUrl: string;
    try {
      dataUrl = c.toDataURL("image/png");
    } catch {
      onChange(typedName.trim() ? `typed:${typedName.trim()}` : "");
      return;
    }

    setPreviewDataUrl(dataUrl);
    const isOnline = typeof navigator === "undefined" ? true : navigator.onLine !== false;
    if (previewMode || !isOnline) {
      onChange(dataUrl);
      onBlur?.();
      return;
    }

    setUploading(true);
    onUploadingChange?.(true);
    try {
      const blob = await canvasToPngBlob(c, dataUrl);
      const uploadedId = blob ? await uploadSignaturePng(slug, block.id, blob) : null;
      onChange(uploadedId || dataUrl);
    } catch {
      onChange(dataUrl);
    } finally {
      setUploading(false);
      onUploadingChange?.(false);
      onBlur?.();
    }
  };

  const ready = mode === "type" ? typedName.trim().length > 1 : inked;

  return (
    <div className="space-y-2.5" data-testid={`v2-signature-${block.id}`}>
      {isSaved ? (
        <div className="rounded-lg border border-line bg-surface p-3">
          {displayPreviewUrl && (
            <img
              src={displayPreviewUrl}
              alt="Captured signature"
              className="mx-auto max-h-36 rounded border border-line bg-white object-contain"
            />
          )}
          <div className={`${displayPreviewUrl ? "mt-2" : ""} flex items-center justify-between gap-2 text-[12.5px] text-ok`}>
            <span className="inline-flex items-center gap-1.5 font-medium">
              <IconCheckCircle className="h-4 w-4" aria-hidden="true" />
              Signature saved
            </span>
            <Button type="button" size="sm" variant="ghost" disabled={disabled || uploading} onClick={handleClear}>
              Replace signature
            </Button>
          </div>
        </div>
      ) : (
        <>
          <div
            ref={wrapRef}
            className={`overflow-hidden rounded-lg border border-line bg-white ${mode === "type" ? "hidden" : ""}`}
          >
            <canvas
              ref={canvasRef}
              id={`field-${block.id}`}
              role="img"
              aria-labelledby={labelId}
              aria-describedby={describedBy}
              aria-required={required || undefined}
              aria-invalid={error ? true : undefined}
              aria-label="Signature canvas. Draw with a mouse, touch, or pen, or switch to Type signature."
              className="block touch-none select-none"
              style={{ cursor: disabled || uploading ? "not-allowed" : "crosshair" }}
              onPointerDown={handleDown}
              onPointerMove={handleMove}
              onPointerUp={handleUp}
              onPointerCancel={handleUp}
              onPointerLeave={handleUp}
            />
          </div>
          {mode === "type" && (
            <div className="space-y-2">
              <Input
                id={`field-${block.id}`}
                aria-labelledby={labelId}
                aria-describedby={describedBy}
                aria-required={required || undefined}
                aria-invalid={error ? true : undefined}
                value={typedName}
                maxLength={80}
                disabled={disabled || uploading}
                autoComplete="name"
                placeholder="Type your full name"
                onFocus={onFocus}
                onBlur={onBlur}
                onChange={(e) => setTypedName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && ready) {
                    e.preventDefault();
                    e.stopPropagation();
                    void handleApply();
                  }
                }}
              />
              {typedName.trim() && (
                <div
                  className="flex h-20 items-center justify-center rounded-lg border border-line bg-white px-4 text-3xl italic text-[#111827]"
                  style={{ fontFamily: '"Brush Script MT", "Segoe Script", "Snell Roundhand", cursive, serif' }}
                >
                  {typedName.trim()}
                </div>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleApply()}
              disabled={disabled || uploading || !ready}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3.5 text-[13.5px] font-medium transition-opacity disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              style={{ backgroundColor: accentColor, color: accentTextColor }}
              data-testid={`v2-signature-save-${block.id}`}
            >
              <IconPenLine className="h-4 w-4" aria-hidden="true" />
              {uploading ? "Saving signature..." : "Save signature"}
            </button>
            <Button type="button" size="sm" variant="ghost" onClick={handleClear} disabled={disabled || uploading}>
              Clear
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={disabled || uploading}
              aria-pressed={mode === "type"}
              onClick={() => {
                setMode((m) => (m === "draw" ? "type" : "draw"));
                setInked(false);
              }}
            >
              {mode === "draw" ? "Type signature" : "Draw signature"}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/* ---------- SchedulerBlock ---------- */

interface BookingSlotItem {
  value: string;
  label: string;
  day: string;
}

function normalizeSlots(raw: unknown): BookingSlotItem[] {
  if (!raw || typeof raw !== "object") return [];
  const obj = raw as Record<string, unknown>;
  const out: BookingSlotItem[] = [];

  const pushIso = (iso: string, label?: string) => {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) {
      out.push({ value: iso, label: label || iso, day: "Available times" });
      return;
    }
    const day = dt.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
    const time = dt.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    out.push({ value: iso, label: label || time, day });
  };

  if (Array.isArray(obj.slots)) {
    for (const item of obj.slots) {
      if (typeof item === "string") {
        pushIso(item);
      } else if (item && typeof item === "object") {
        const s = item as { start?: string; startsAt?: string; value?: string; label?: string };
        const v = s.startsAt || s.start || s.value;
        if (v) pushIso(v, s.label);
      }
    }
  } else if (Array.isArray(obj.days)) {
    for (const d of obj.days) {
      if (!d || typeof d !== "object") continue;
      const dayObj = d as { date?: string; slots?: unknown[] };
      for (const s of dayObj.slots ?? []) {
        if (typeof s === "string") pushIso(s);
        else if (s && typeof s === "object") {
          const item = s as { startsAt?: string; start?: string; label?: string };
          if (item.startsAt || item.start) pushIso((item.startsAt || item.start)!, item.label);
        }
      }
    }
  }
  return out.slice(0, 36);
}

export function SchedulerBlock({
  block,
  value,
  onChange,
  onBlur,
  onFocus,
  disabled,
  required,
  error,
  labelId,
  describedBy,
  accentColor,
  accentTextColor,
}: HeavyBlockCommonProps) {
  const bookingSlug = block.bookingSlug?.trim() || "";
  const [slots, setSlots] = useState<BookingSlotItem[]>([]);
  const [loading, setLoading] = useState(Boolean(bookingSlug));
  const [manualMode, setManualMode] = useState(!bookingSlug);
  const [fetchNote, setFetchNote] = useState<string | null>(null);
  const selected = typeof value === "string" ? value : "";

  useEffect(() => {
    if (!bookingSlug) {
      setLoading(false);
      setManualMode(true);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setFetchNote(null);

    const load = async () => {
      try {
        const data = await api.get<unknown>(`/public/booking/${encodeURIComponent(bookingSlug)}/slots`, {
          background: true,
        });
        const parsed = normalizeSlots(data);
        if (!cancelled) {
          setSlots(parsed);
          if (parsed.length === 0) {
            setManualMode(true);
            setFetchNote("No open slots were returned. Pick a preferred date and time below.");
          }
        }
      } catch {
        try {
          const fallback = await api.get<unknown>(`/book/${encodeURIComponent(bookingSlug)}?days=14`, {
            background: true,
          });
          const parsed = normalizeSlots(fallback);
          if (!cancelled) {
            setSlots(parsed);
            if (parsed.length === 0) {
              setManualMode(true);
              setFetchNote("Enter your preferred date and time below.");
            }
          }
        } catch {
          if (!cancelled) {
            setSlots([]);
            setManualMode(true);
            setFetchNote("Live calendar slots are unavailable. Enter a preferred date and time below.");
          }
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [bookingSlug]);

  const grouped = useMemo(() => {
    const map = new Map<string, BookingSlotItem[]>();
    for (const s of slots) {
      const list = map.get(s.day) ?? [];
      list.push(s);
      map.set(s.day, list);
    }
    return [...map.entries()];
  }, [slots]);

  return (
    <div className="space-y-3" data-testid={`v2-scheduler-${block.id}`}>
      {loading && (
        <div className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3.5 py-3 text-[13px] text-muted">
          <IconCalendarClock className="h-4 w-4 shrink-0" aria-hidden="true" />
          Loading available time slots...
        </div>
      )}

      {!loading && !manualMode && grouped.length > 0 && (
        <div className="space-y-3" role="radiogroup" aria-labelledby={labelId} aria-describedby={describedBy}>
          {grouped.map(([day, items]) => (
            <div key={day} className="space-y-1.5">
              <div className="text-[12.5px] font-medium text-muted">{day}</div>
              <div className="flex flex-wrap gap-2">
                {items.map((slot) => {
                  const active = selected === slot.value;
                  return (
                    <button
                      key={slot.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      disabled={disabled}
                      onFocus={onFocus}
                      onClick={() => {
                        onChange(slot.value);
                        onBlur?.();
                      }}
                      className="min-h-10 rounded-lg border px-3 py-1.5 text-[13.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                      style={
                        active
                          ? { backgroundColor: accentColor, borderColor: accentColor, color: accentTextColor }
                          : undefined
                      }
                    >
                      {slot.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
          <button
            type="button"
            className="text-[12.5px] text-muted underline hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            onClick={() => setManualMode(true)}
          >
            Enter a custom date and time instead
          </button>
        </div>
      )}

      {!loading && manualMode && (
        <div className="space-y-2">
          {fetchNote && <p className="text-[12.5px] text-muted">{fetchNote}</p>}
          <Input
            id={`field-${block.id}`}
            type="datetime-local"
            value={selected}
            disabled={disabled}
            aria-labelledby={labelId}
            aria-describedby={describedBy}
            aria-required={required || undefined}
            aria-invalid={error ? true : undefined}
            onFocus={onFocus}
            onBlur={onBlur}
            onChange={(e) => onChange(e.target.value)}
          />
          {slots.length > 0 && (
            <button
              type="button"
              className="text-[12.5px] text-muted underline hover:text-fg"
              onClick={() => setManualMode(false)}
            >
              Choose from available slots
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/* ---------- PaymentBlock ---------- */

interface PaymentIntentResponse {
  paymentIntentId: string;
  clientSecret: string;
  amountCents: number;
  currency: string;
  testMode: boolean;
  applicationFeeCents: 0;
}

interface StoredPaymentValue {
  paymentIntentId: string;
  amountCents: number;
  currency: string;
  testMode: boolean;
  status: "ready" | "confirmed";
}

function formatMoney(amountCents: number, currency: string): string {
  const code = (currency || "AUD").trim().toUpperCase();
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: code,
    }).format(amountCents / 100);
  } catch {
    return `${code} ${(amountCents / 100).toFixed(2)}`;
  }
}

export function PaymentBlock({
  slug,
  block,
  value,
  onChange,
  onBlur,
  onFocus,
  disabled,
  labelId,
  describedBy,
  accentColor,
  accentTextColor,
  defaultCurrency,
  priceCents = 0,
  answers = {},
  hidden = {},
  previewMode,
}: HeavyBlockCommonProps) {
  const currency = (block.paymentCurrency || defaultCurrency || "AUD").trim().toUpperCase();
  const [busy, setBusy] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);
  const [intent, setIntent] = useState<PaymentIntentResponse | null>(null);

  const stored =
    value && typeof value === "object" && "paymentIntentId" in (value as Record<string, unknown>)
      ? (value as StoredPaymentValue)
      : null;

  const displayAmountCents = intent?.amountCents ?? stored?.amountCents ?? priceCents;
  const displayCurrency = intent?.currency ?? stored?.currency ?? currency;

  const startPayment = async () => {
    if (disabled || busy) return;
    onFocus?.();
    setPayError(null);
    if (previewMode) {
      const mock: StoredPaymentValue = {
        paymentIntentId: "pi_preview_test",
        amountCents: Math.max(0, priceCents),
        currency,
        testMode: true,
        status: "confirmed",
      };
      onChange(mock);
      onBlur?.();
      return;
    }
    setBusy(true);
    try {
      const res = await api.post<PaymentIntentResponse>(
        `/public/forms/${encodeURIComponent(slug)}/v2/payment-intent`,
        { answers, hidden },
      );
      setIntent(res);
      if (res.testMode) {
        onChange({
          paymentIntentId: res.paymentIntentId,
          amountCents: res.amountCents,
          currency: res.currency,
          testMode: true,
          status: "ready",
        } satisfies StoredPaymentValue);
      }
    } catch (err) {
      setPayError(errorMessage(err, "Could not start payment right now."));
    } finally {
      setBusy(false);
    }
  };

  const confirmPayment = () => {
    if (!intent) return;
    onChange({
      paymentIntentId: intent.paymentIntentId,
      amountCents: intent.amountCents,
      currency: intent.currency,
      testMode: intent.testMode,
      status: "confirmed",
    } satisfies StoredPaymentValue);
    onBlur?.();
  };

  const isConfirmed = stored?.status === "confirmed";

  return (
    <div
      id={`field-${block.id}`}
      aria-labelledby={labelId}
      aria-describedby={describedBy}
      className="rounded-xl border border-line bg-surface p-4 space-y-3"
      data-testid={`v2-payment-${block.id}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <IconCreditCard className="h-5 w-5 text-muted" aria-hidden="true" />
          <span className="text-[14px] font-medium">{block.paymentLabel || "Payment summary"}</span>
        </div>
        <div className="flex items-center gap-2">
          {(intent || stored) && (
            <span
              className={`rounded-full px-2.5 py-0.5 text-[11.5px] font-medium ${
                (intent?.testMode ?? stored?.testMode)
                  ? "bg-warn-soft text-warn"
                  : "bg-ok-soft text-ok"
              }`}
              data-testid={`v2-payment-mode-${block.id}`}
            >
              {(intent?.testMode ?? stored?.testMode) ? "Test mode" : "Live"}
            </span>
          )}
          <span className="text-lg font-semibold tabular-nums" data-testid={`v2-payment-amount-${block.id}`}>
            {formatMoney(displayAmountCents, displayCurrency)}
          </span>
        </div>
      </div>

      {isConfirmed ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-ok-soft px-3 py-2 text-[13px] text-ok">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <IconCheckCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            Payment confirmed ({stored.paymentIntentId})
          </span>
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              setIntent(null);
              onChange("");
            }}
            className="text-[12px] underline hover:opacity-80"
          >
            Reset
          </button>
        </div>
      ) : intent ? (
        <div className="space-y-2.5 rounded-lg border border-line bg-bg p-3 text-[13px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-muted">Payment reference</span>
            <code className="font-mono text-[12px]">{intent.paymentIntentId}</code>
          </div>
          <p className="text-[12.5px] text-muted">
            {intent.testMode
              ? "Test payment intent created with server-verified total. Confirm below to attach it to your submission."
              : "Payment intent created with server-verified total. Confirm to attach this payment reference to your submission."}
          </p>
          <button
            type="button"
            disabled={disabled}
            onClick={confirmPayment}
            className="inline-flex min-h-10 items-center justify-center rounded-lg px-4 text-[13.5px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            style={{ backgroundColor: accentColor, color: accentTextColor }}
            data-testid={`v2-payment-confirm-${block.id}`}
          >
            Confirm {formatMoney(intent.amountCents, intent.currency)}
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[12.5px] text-muted">
            {displayAmountCents > 0
              ? "Total is verified by the server before charging."
              : "Select priced items above to calculate a payment total."}
          </p>
          <button
            type="button"
            disabled={disabled || busy || displayAmountCents <= 0}
            onClick={() => void startPayment()}
            className="inline-flex min-h-10 items-center justify-center rounded-lg px-4 text-[13.5px] font-medium transition-opacity disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            style={{ backgroundColor: accentColor, color: accentTextColor }}
            data-testid={`v2-payment-start-${block.id}`}
          >
            {busy ? "Preparing..." : `Pay ${formatMoney(displayAmountCents, displayCurrency)}`}
          </button>
        </div>
      )}

      {payError && (
        <p role="alert" className="flex items-center gap-1.5 text-[12.5px] text-bad">
          <IconAlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          {payError}
        </p>
      )}
    </div>
  );
}

/* ---------- AddressBlock ---------- */

export interface AddressValue {
  street: string;
  street2: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
}

function parseAddress(value: unknown): AddressValue {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const v = value as Partial<AddressValue>;
    return {
      street: String(v.street ?? ""),
      street2: String(v.street2 ?? ""),
      city: String(v.city ?? ""),
      state: String(v.state ?? ""),
      postalCode: String(v.postalCode ?? ""),
      country: String(v.country ?? ""),
    };
  }
  if (typeof value === "string" && value.trim()) {
    return { street: value, street2: "", city: "", state: "", postalCode: "", country: "" };
  }
  return { street: "", street2: "", city: "", state: "", postalCode: "", country: "" };
}

export function AddressBlock({
  block,
  value,
  onChange,
  onBlur,
  onFocus,
  disabled,
  required,
  error,
  labelId,
  describedBy,
}: HeavyBlockCommonProps) {
  const addr = parseAddress(value);

  const patch = (key: keyof AddressValue, nextVal: string) => {
    const updated: AddressValue = { ...addr, [key]: nextVal };
    const hasAny = Object.values(updated).some((v) => v.trim().length > 0);
    onChange(hasAny ? updated : "");
  };

  return (
    <fieldset
      className="space-y-2.5"
      aria-labelledby={labelId}
      aria-describedby={describedBy}
      data-testid={`v2-address-${block.id}`}
    >
      <div className="flex items-center gap-1.5 text-[12px] text-muted">
        <IconMapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>Mailing address</span>
      </div>
      <Input
        id={`field-${block.id}`}
        value={addr.street}
        disabled={disabled}
        autoComplete="street-address"
        placeholder="Street address"
        aria-label="Street address"
        aria-required={required || undefined}
        aria-invalid={error ? true : undefined}
        onFocus={onFocus}
        onBlur={onBlur}
        onChange={(e) => patch("street", e.target.value)}
      />
      <Input
        value={addr.street2}
        disabled={disabled}
        autoComplete="address-line2"
        placeholder="Apartment, suite, unit (optional)"
        aria-label="Apartment, suite, or unit"
        onFocus={onFocus}
        onBlur={onBlur}
        onChange={(e) => patch("street2", e.target.value)}
      />
      <div className="grid gap-2.5 sm:grid-cols-2">
        <Input
          value={addr.city}
          disabled={disabled}
          autoComplete="address-level2"
          placeholder="City"
          aria-label="City"
          aria-required={required || undefined}
          onFocus={onFocus}
          onBlur={onBlur}
          onChange={(e) => patch("city", e.target.value)}
        />
        <Input
          value={addr.state}
          disabled={disabled}
          autoComplete="address-level1"
          placeholder="State / Province"
          aria-label="State or province"
          onFocus={onFocus}
          onBlur={onBlur}
          onChange={(e) => patch("state", e.target.value)}
        />
      </div>
      <div className="grid gap-2.5 sm:grid-cols-2">
        <Input
          value={addr.postalCode}
          disabled={disabled}
          autoComplete="postal-code"
          placeholder="Postal / ZIP code"
          aria-label="Postal or ZIP code"
          onFocus={onFocus}
          onBlur={onBlur}
          onChange={(e) => patch("postalCode", e.target.value)}
        />
        <Input
          value={addr.country}
          disabled={disabled}
          autoComplete="country-name"
          placeholder="Country"
          aria-label="Country"
          onFocus={onFocus}
          onBlur={onBlur}
          onChange={(e) => patch("country", e.target.value)}
        />
      </div>
    </fieldset>
  );
}

/* ---------- AiClarifyBlock ---------- */

interface AiClarifyResponse {
  needsClarification: boolean;
  question: string | null;
  source: "ai" | "heuristic" | "skipped";
}

interface ClarifyProbeItem {
  question: string;
  response: string;
}

interface ClarifyStoredValue {
  answer: string;
  probeQuestion?: string;
  clarification?: string;
  probes?: ClarifyProbeItem[];
}

function formatSourceAnswer(val: unknown): string {
  if (val === undefined || val === null) return "";
  if (typeof val === "string") return val.trim();
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  if (Array.isArray(val)) return val.map(String).join(", ").trim();
  if (typeof val === "object") {
    const obj = val as Record<string, unknown>;
    if (typeof obj.answer === "string") return obj.answer.trim();
    return Object.values(obj)
      .filter((x) => typeof x === "string" && x.trim())
      .join(", ")
      .trim();
  }
  return "";
}

function parseClarifyValue(value: unknown): ClarifyStoredValue {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const v = value as Partial<ClarifyStoredValue>;
    const rawProbes = Array.isArray(v.probes)
      ? v.probes
          .filter((p): p is ClarifyProbeItem => Boolean(p && typeof p.question === "string"))
          .map((p) => ({ question: String(p.question), response: String(p.response ?? "") }))
      : undefined;
    return {
      answer: String(v.answer ?? ""),
      probeQuestion: v.probeQuestion ? String(v.probeQuestion) : undefined,
      clarification: v.clarification ? String(v.clarification) : undefined,
      probes: rawProbes,
    };
  }
  return { answer: typeof value === "string" ? value : "" };
}

export function AiClarifyBlock({
  slug,
  block,
  value,
  onChange,
  onBlur,
  onFocus,
  disabled,
  required,
  error,
  labelId,
  describedBy,
  answers,
  previewMode,
}: HeavyBlockCommonProps) {
  const parsed = parseClarifyValue(value);
  const maxProbes = Math.max(0, Math.min(3, Math.round(block.aiMaxProbes ?? 1)));
  const sourceBlockId = block.aiSourceBlockId?.trim() || "";
  const sourceAnswerText = sourceBlockId ? formatSourceAnswer(answers?.[sourceBlockId]) : "";

  const [probing, setProbing] = useState(false);
  const [probes, setProbes] = useState<ClarifyProbeItem[]>(() => {
    if (parsed.probes && parsed.probes.length > 0) return parsed.probes;
    if (parsed.probeQuestion) {
      return [{ question: parsed.probeQuestion, response: parsed.clarification ?? "" }];
    }
    return [];
  });
  const lastProbedSourceRef = useRef<string>("");

  const emitCombined = (nextAnswer: string, nextProbes: ClarifyProbeItem[]) => {
    if (nextProbes.length > 0) {
      const first = nextProbes[0];
      const joinedClarifications = nextProbes
        .map((p) => p.response.trim())
        .filter(Boolean)
        .join(" / ");
      onChange({
        answer: nextAnswer,
        probeQuestion: first.question,
        clarification: joinedClarifications,
        probes: nextProbes,
      } satisfies ClarifyStoredValue);
    } else {
      onChange(nextAnswer);
    }
  };

  const updateAnswer = (nextAnswer: string) => {
    emitCombined(nextAnswer, probes);
  };

  const updateProbeResponse = (index: number, nextResponse: string) => {
    const nextProbes = probes.map((p, i) => (i === index ? { ...p, response: nextResponse } : p));
    setProbes(nextProbes);
    emitCombined(sourceBlockId ? sourceAnswerText || parsed.answer : parsed.answer, nextProbes);
  };

  const runProbe = async (candidateAnswer: string, priorCount: number) => {
    const trimmed = candidateAnswer.trim();
    if (maxProbes === 0 || priorCount >= maxProbes || !trimmed || disabled || probing) return;

    if (previewMode) {
      if (trimmed.length < 40 && priorCount < maxProbes) {
        const q =
          priorCount === 0
            ? `Could you share a bit more detail about "${block.label || "your answer"}"?`
            : "Is there any additional context you would like to add?";
        setProbes((prev) => {
          if (prev.length >= maxProbes) return prev;
          const next = [...prev, { question: q, response: "" }];
          emitCombined(sourceBlockId ? sourceAnswerText || parsed.answer : parsed.answer, next);
          return next;
        });
      }
      return;
    }

    setProbing(true);
    try {
      const res = await api.post<AiClarifyResponse>(
        `/public/forms/${encodeURIComponent(slug)}/v2/ai/clarify`,
        { blockId: block.id, answer: trimmed, priorProbes: priorCount },
        { background: true },
      );
      if (res.needsClarification && res.question) {
        setProbes((prev) => {
          if (prev.length >= maxProbes) return prev;
          const next = [...prev, { question: res.question!, response: "" }];
          emitCombined(sourceBlockId ? sourceAnswerText || parsed.answer : parsed.answer, next);
          return next;
        });
      }
    } catch {
      // Optional follow-up probe silently skips on network or flag failure.
    } finally {
      setProbing(false);
    }
  };

  // When linked to an upstream source block, automatically probe based on that block's answer.
  useEffect(() => {
    if (!sourceBlockId || maxProbes === 0 || !sourceAnswerText) return;
    if (lastProbedSourceRef.current === sourceAnswerText) return;
    if (probes.length > 0) return;
    lastProbedSourceRef.current = sourceAnswerText;
    void runProbe(sourceAnswerText, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceBlockId, sourceAnswerText, maxProbes]);

  const handlePrimaryBlur = async () => {
    onBlur?.();
    if (maxProbes === 0 || probes.length > 0) return;
    const candidate = sourceBlockId ? sourceAnswerText || parsed.answer : parsed.answer;
    await runProbe(candidate, 0);
  };

  const handleProbeBlur = async (index: number) => {
    onBlur?.();
    if (index !== probes.length - 1 || probes.length >= maxProbes) return;
    const lastResp = probes[index]?.response?.trim() ?? "";
    if (!lastResp) return;
    const combined = [sourceBlockId ? sourceAnswerText : parsed.answer, ...probes.map((p) => p.response)]
      .filter((s) => s.trim())
      .join("\n");
    await runProbe(combined, probes.length);
  };

  return (
    <div className="space-y-3" data-testid={`v2-ai-clarify-${block.id}`}>
      {!sourceBlockId ? (
        <Textarea
          id={`field-${block.id}`}
          value={parsed.answer}
          disabled={disabled}
          placeholder={block.placeholder || "Share your answer..."}
          aria-labelledby={labelId}
          aria-describedby={describedBy}
          aria-required={required || undefined}
          aria-invalid={error ? true : undefined}
          className="min-h-24"
          onFocus={onFocus}
          onBlur={() => void handlePrimaryBlur()}
          onChange={(e) => updateAnswer(e.target.value)}
        />
      ) : sourceAnswerText ? (
        <div className="rounded-lg border border-line bg-surface/60 px-3.5 py-2.5 text-[13px] text-muted">
          Based on your answer: <span className="font-medium text-fg">{sourceAnswerText}</span>
        </div>
      ) : (
        <Textarea
          id={`field-${block.id}`}
          value={parsed.answer}
          disabled={disabled}
          placeholder={block.placeholder || "Share any additional context..."}
          aria-labelledby={labelId}
          aria-describedby={describedBy}
          aria-required={required || undefined}
          aria-invalid={error ? true : undefined}
          className="min-h-24"
          onFocus={onFocus}
          onBlur={() => void handlePrimaryBlur()}
          onChange={(e) => updateAnswer(e.target.value)}
        />
      )}

      {probing && (
        <p className="flex items-center gap-1.5 text-[12.5px] text-muted" role="status">
          <IconSparkle className="h-3.5 w-3.5" aria-hidden="true" />
          Checking if a quick follow-up would help...
        </p>
      )}

      {probes.map((probe, idx) => (
        <div
          key={`${idx}-${probe.question.slice(0, 24)}`}
          className="space-y-2 rounded-lg border border-line bg-surface p-3 animate-fade-in motion-reduce:animate-none"
          data-testid={idx === 0 ? `v2-ai-clarify-probe-${block.id}` : `v2-ai-clarify-probe-${block.id}-${idx}`}
        >
          <div className="flex items-start gap-2 text-[13px] font-medium">
            <IconSparkle className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
            <span>{probe.question}</span>
          </div>
          <Input
            id={sourceBlockId && idx === 0 ? `field-${block.id}` : undefined}
            value={probe.response}
            disabled={disabled}
            placeholder="Optional extra detail"
            aria-label={probe.question}
            onFocus={onFocus}
            onBlur={() => void handleProbeBlur(idx)}
            onChange={(e) => updateProbeResponse(idx, e.target.value)}
          />
        </div>
      ))}
    </div>
  );
}

/* ---------- AiFaqBlock ---------- */

interface AiFaqResponse {
  answer: string;
  grounded: boolean;
  source: "ai" | "context_fallback";
}

export function AiFaqBlock({
  slug,
  block,
  disabled,
  accentColor,
  accentTextColor,
  previewMode,
}: HeavyBlockCommonProps) {
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<AiFaqResponse | null>(null);
  const [faqError, setFaqError] = useState<string | null>(null);

  const ask = async () => {
    const q = question.trim();
    if (!q || busy || disabled) return;
    setFaqError(null);
    if (previewMode) {
      setReply({
        answer:
          block.aiKnowledgeContext?.trim().slice(0, 260) ||
          "Add knowledge context in the block inspector so respondents get grounded answers here.",
        grounded: Boolean(block.aiKnowledgeContext?.trim()),
        source: "context_fallback",
      });
      return;
    }
    setBusy(true);
    try {
      const res = await api.post<AiFaqResponse>(
        `/public/forms/${encodeURIComponent(slug)}/v2/ai/faq`,
        { blockId: block.id, question: q },
      );
      setReply(res);
    } catch (err) {
      setFaqError(errorMessage(err, "Could not answer that question right now."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="space-y-2.5 rounded-xl border border-line bg-surface p-4"
      data-testid={`v2-ai-faq-${block.id}`}
    >
      <div className="flex items-center gap-2 text-[13.5px] font-medium">
        <IconHelp className="h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
        <span>{block.label || "Have a question?"}</span>
      </div>
      {block.description && <p className="text-[12.5px] text-muted">{block.description}</p>}
      <div className="flex flex-wrap gap-2">
        <Input
          value={question}
          disabled={disabled || busy}
          placeholder={block.placeholder || "Ask a question about this form..."}
          aria-label="Ask a question about this form"
          className="min-w-0 flex-1"
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              void ask();
            }
          }}
        />
        <button
          type="button"
          disabled={disabled || busy || !question.trim()}
          onClick={() => void ask()}
          className="inline-flex min-h-10 shrink-0 items-center justify-center rounded-lg px-3.5 text-[13.5px] font-medium disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          style={{ backgroundColor: accentColor, color: accentTextColor }}
        >
          {busy ? "Checking..." : "Ask"}
        </button>
      </div>
      {reply && (
        <div
          className="rounded-lg bg-bg px-3.5 py-2.5 text-[13px] leading-relaxed"
          aria-live="polite"
          data-testid={`v2-ai-faq-answer-${block.id}`}
        >
          <p>{reply.answer}</p>
          <p className="mt-1 text-[11.5px] text-subtle">
            {reply.grounded ? "Grounded in form details" : "General guidance"}
          </p>
        </div>
      )}
      {faqError && (
        <p role="alert" className="text-[12.5px] text-bad">
          {faqError}
        </p>
      )}
    </div>
  );
}

/* ---------- MediaResponseBlock ---------- */

export interface StoredMediaResponseValue {
  id: string;
  kind: "video" | "audio";
  name: string;
  url?: string;
  durationSec?: number;
  size?: number;
}

function parseMediaResponseValue(value: unknown): StoredMediaResponseValue | null {
  if (!value) return null;
  if (typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Partial<StoredMediaResponseValue>;
    if (typeof obj.id === "string" && obj.id.trim()) {
      return {
        id: obj.id,
        kind: obj.kind === "audio" ? "audio" : "video",
        name: typeof obj.name === "string" && obj.name ? obj.name : obj.id,
        url: typeof obj.url === "string" ? obj.url : undefined,
        durationSec: typeof obj.durationSec === "number" ? obj.durationSec : undefined,
        size: typeof obj.size === "number" ? obj.size : undefined,
      };
    }
  }
  if (typeof value === "string" && value.trim()) {
    const trimmed = value.trim();
    const isAudio = /\.(mp3|wav|m4a|ogg|oga|webm-audio)$/i.test(trimmed);
    return {
      id: trimmed,
      kind: isAudio ? "audio" : "video",
      name: trimmed,
      url: /^https?:\/\/|^\//i.test(trimmed) ? trimmed : undefined,
    };
  }
  return null;
}

function formatTimerSeconds(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec));
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

async function uploadMediaBlob(
  slug: string,
  blockId: string,
  blob: Blob,
  fileName: string,
): Promise<{ id: string; name: string; size: number } | null> {
  if (typeof fetch === "undefined") return null;
  const headers: Record<string, string> = {
    "x-multies-upload": "1",
    "x-file-name": encodeURIComponent(fileName),
    "content-type": "application/octet-stream",
  };
  const access = td7Access(slug);
  if (access) headers["x-form-access"] = access;

  const res = await fetch(
    `/api/public/forms/${encodeURIComponent(slug)}/uploads?field=${encodeURIComponent(blockId)}`,
    {
      method: "POST",
      headers,
      body: blob,
    },
  );
  if (!res.ok) return null;
  const body = (await res.json().catch(() => null)) as { id?: string; name?: string; size?: number } | null;
  if (!body?.id) return null;
  return {
    id: body.id,
    name: body.name ?? fileName,
    size: body.size ?? blob.size,
  };
}

export function MediaResponseBlock({
  slug,
  block,
  value,
  onChange,
  onBlur,
  onFocus,
  onUploadingChange,
  disabled,
  required,
  error,
  labelId,
  describedBy,
  accentColor,
  accentTextColor,
  previewMode,
}: HeavyBlockCommonProps) {
  const allowVideo = block.allowVideoAnswer !== false;
  const allowAudio = block.allowAudioAnswer !== false || !allowVideo;
  const defaultMode: "video" | "audio" = allowVideo ? "video" : "audio";

  const stored = parseMediaResponseValue(value);
  const [mode, setMode] = useState<"video" | "audio">(stored?.kind ?? defaultMode);
  const [recording, setRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
  const [localPreviewKind, setLocalPreviewKind] = useState<"video" | "audio">(defaultMode);

  const liveVideoRef = useRef<HTMLVideoElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const elapsedRef = useRef(0);

  const canRecordInBrowser =
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== "undefined";

  const stopTracks = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track cleanup errors.
        }
      }
      streamRef.current = null;
    }
    if (liveVideoRef.current) {
      liveVideoRef.current.srcObject = null;
    }
  };

  useEffect(() => {
    return () => {
      stopTracks();
      onUploadingChange?.(false);
    };
  }, [onUploadingChange]);

  useEffect(() => {
    return () => {
      if (localPreviewUrl) {
        URL.revokeObjectURL(localPreviewUrl);
      }
    };
  }, [localPreviewUrl]);

  const setPreviewObjectUrl = (blob: Blob, kind: "video" | "audio") => {
    setLocalPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return URL.createObjectURL(blob);
    });
    setLocalPreviewKind(kind);
  };

  const persistClip = async (blob: Blob, kind: "video" | "audio", fileName: string, durationSec?: number) => {
    setPreviewObjectUrl(blob, kind);
    const isOnline = typeof navigator === "undefined" ? true : navigator.onLine !== false;
    if (previewMode || !isOnline) {
      onChange({
        id: `preview_${kind}_${Date.now()}`,
        kind,
        name: fileName,
        durationSec,
        size: blob.size,
      } satisfies StoredMediaResponseValue);
      onBlur?.();
      return;
    }

    setUploading(true);
    onUploadingChange?.(true);
    setMediaError(null);
    try {
      const uploaded = await uploadMediaBlob(slug, block.id, blob, fileName);
      if (uploaded) {
        onChange({
          id: uploaded.id,
          kind,
          name: uploaded.name,
          url: `/api/public/forms/${encodeURIComponent(slug)}/uploads/${encodeURIComponent(uploaded.id)}`,
          durationSec,
          size: uploaded.size,
        } satisfies StoredMediaResponseValue);
      } else {
        setMediaError("Could not upload your clip. Try recording or uploading again.");
      }
    } catch {
      setMediaError("Upload failed. Check your connection and try again.");
    } finally {
      setUploading(false);
      onUploadingChange?.(false);
      onBlur?.();
    }
  };

  const startRecording = async () => {
    if (disabled || uploading || recording) return;
    onFocus?.();
    setMediaError(null);

    if (!canRecordInBrowser) {
      setMediaError("Camera or microphone recording is not available in this browser. Upload a clip instead.");
      return;
    }

    try {
      const constraints: MediaStreamConstraints =
        mode === "video" ? { video: true, audio: true } : { audio: true, video: false };
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      streamRef.current = stream;

      if (mode === "video" && liveVideoRef.current) {
        liveVideoRef.current.srcObject = stream;
        void liveVideoRef.current.play().catch(() => {});
      }

      const preferredMime =
        mode === "video"
          ? ["video/webm;codecs=vp9,opus", "video/webm", "video/mp4"].find((m) =>
              typeof MediaRecorder.isTypeSupported === "function" ? MediaRecorder.isTypeSupported(m) : false,
            )
          : ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((m) =>
              typeof MediaRecorder.isTypeSupported === "function" ? MediaRecorder.isTypeSupported(m) : false,
            );

      const recorder = preferredMime ? new MediaRecorder(stream, { mimeType: preferredMime }) : new MediaRecorder(stream);
      recorderRef.current = recorder;
      chunksRef.current = [];
      elapsedRef.current = 0;
      setElapsedSec(0);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      const activeKind = mode;
      recorder.onstop = () => {
        const duration = Math.max(1, elapsedRef.current);
        const mime = recorder.mimeType || (activeKind === "video" ? "video/webm" : "audio/webm");
        const ext = mime.includes("mp4") ? (activeKind === "video" ? "mp4" : "m4a") : "webm";
        const blob = new Blob(chunksRef.current, { type: mime });
        stopTracks();
        setRecording(false);
        if (blob.size > 0) {
          void persistClip(blob, activeKind, `${activeKind}-response.${ext}`, duration);
        }
      };

      recorder.start(250);
      setRecording(true);
      timerRef.current = window.setInterval(() => {
        elapsedRef.current += 1;
        setElapsedSec(elapsedRef.current);
      }, 1000);
    } catch {
      stopTracks();
      setRecording(false);
      setMediaError(
        mode === "video"
          ? "Camera or microphone permission was denied. Allow access or upload a video file instead."
          : "Microphone permission was denied. Allow access or upload an audio file instead.",
      );
    }
  };

  const stopRecording = () => {
    const rec = recorderRef.current;
    if (rec && rec.state !== "inactive") {
      try {
        rec.stop();
      } catch {
        stopTracks();
        setRecording(false);
      }
    } else {
      stopTracks();
      setRecording(false);
    }
  };

  const handleFilePicked = (files: FileList | null) => {
    const file = files?.[0];
    if (!file || disabled || uploading) return;
    onFocus?.();
    const maxMb = Math.max(5, block.maxFileSizeMb ?? block.maxFileMb ?? 50);
    if (file.size > maxMb * 1024 * 1024) {
      setMediaError(`File exceeds the ${maxMb} MB limit.`);
      return;
    }
    const kind: "video" | "audio" =
      file.type.startsWith("audio/") || (!allowVideo && allowAudio) ? "audio" : "video";
    setMode(kind);
    void persistClip(file, kind, file.name);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const clearRecording = () => {
    if (recording) stopRecording();
    if (localPreviewUrl) {
      URL.revokeObjectURL(localPreviewUrl);
      setLocalPreviewUrl(null);
    }
    setMediaError(null);
    setElapsedSec(0);
    onChange("");
  };

  const acceptAttr =
    allowVideo && allowAudio ? "video/*,audio/*" : allowVideo ? "video/*" : "audio/*";
  const playbackUrl = localPreviewUrl || stored?.url || null;
  const playbackKind = localPreviewUrl ? localPreviewKind : (stored?.kind ?? mode);

  return (
    <div
      id={`field-${block.id}`}
      aria-labelledby={labelId}
      aria-describedby={describedBy}
      aria-required={required || undefined}
      aria-invalid={error ? true : undefined}
      className="space-y-3 rounded-xl border border-line bg-surface p-4"
      data-testid={`v2-media-response-${block.id}`}
    >
      {/* Mode toggle when both video and audio answers are enabled */}
      {allowVideo && allowAudio && !stored && !recording && (
        <div className="inline-flex rounded-lg border border-line bg-bg p-1" role="tablist" aria-label="Recording mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "video"}
            disabled={disabled || uploading}
            onClick={() => setMode("video")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
              mode === "video" ? "shadow-xs" : "text-muted hover:text-fg"
            }`}
            style={
              mode === "video"
                ? { backgroundColor: accentColor, color: accentTextColor }
                : undefined
            }
          >
            <IconVideo className="h-4 w-4" aria-hidden="true" />
            Video
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "audio"}
            disabled={disabled || uploading}
            onClick={() => setMode("audio")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
              mode === "audio" ? "shadow-xs" : "text-muted hover:text-fg"
            }`}
            style={
              mode === "audio"
                ? { backgroundColor: accentColor, color: accentTextColor }
                : undefined
            }
          >
            <IconMic className="h-4 w-4" aria-hidden="true" />
            Audio
          </button>
        </div>
      )}

      {/* Live recording viewfinder / meter */}
      {recording && (
        <div className="space-y-3">
          {mode === "video" ? (
            <div className="relative overflow-hidden rounded-xl border border-line bg-black">
              <video
                ref={liveVideoRef}
                muted
                playsInline
                autoPlay
                className="aspect-video w-full object-cover"
              />
              <div className="absolute start-3 top-3 inline-flex items-center gap-2 rounded-full bg-black/70 px-3 py-1 text-[12px] font-semibold tabular-nums text-white backdrop-blur-sm">
                <span className="h-2 w-2 rounded-full bg-[#ef4444] animate-pulse motion-reduce:animate-none" />
                REC {formatTimerSeconds(elapsedSec)}
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-line bg-bg px-4 py-4">
              <div className="flex items-center gap-2.5">
                <span className="h-2.5 w-2.5 rounded-full bg-[#ef4444] animate-pulse motion-reduce:animate-none" />
                <span className="text-[13.5px] font-medium">Recording audio</span>
              </div>
              <span className="font-mono text-[14px] font-semibold tabular-nums">
                {formatTimerSeconds(elapsedSec)}
              </span>
            </div>
          )}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={stopRecording}
              className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#dc2626] px-4 text-[13.5px] font-semibold text-white transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              data-testid={`v2-media-stop-${block.id}`}
            >
              <IconSquare className="h-3.5 w-3.5" aria-hidden="true" />
              Stop recording
            </button>
          </div>
        </div>
      )}

      {/* Recorded / uploaded playback preview */}
      {!recording && stored && (
        <div className="space-y-3">
          {playbackUrl && playbackKind === "video" && (
            <video
              src={playbackUrl}
              controls
              playsInline
              className="aspect-video w-full rounded-xl border border-line bg-black object-contain"
            />
          )}
          {playbackUrl && playbackKind === "audio" && (
            <audio src={playbackUrl} controls className="w-full" />
          )}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-ok-soft px-3 py-2 text-[13px] text-ok">
            <span className="inline-flex min-w-0 items-center gap-1.5 font-medium">
              <IconCheckCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="truncate">
                {stored.kind === "video" ? "Video response attached" : "Audio response attached"}
                {stored.durationSec ? ` (${formatTimerSeconds(stored.durationSec)})` : ""}
              </span>
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={disabled || uploading}
                onClick={clearRecording}
              >
                <IconRotate className="h-3.5 w-3.5" aria-hidden="true" />
                Re-record
              </Button>
              <button
                type="button"
                disabled={disabled || uploading}
                onClick={clearRecording}
                aria-label="Remove recording"
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              >
                <IconTrash className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Idle capture controls + upload fallback */}
      {!recording && !stored && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2.5">
            {canRecordInBrowser && (
              <button
                type="button"
                disabled={disabled || uploading}
                onClick={() => void startRecording()}
                className="inline-flex min-h-10 items-center gap-2 rounded-lg px-4 text-[13.5px] font-semibold transition-opacity hover:opacity-95 disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                style={{ backgroundColor: accentColor, color: accentTextColor }}
                data-testid={`v2-media-record-${block.id}`}
              >
                {mode === "video" ? (
                  <IconVideo className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <IconMic className="h-4 w-4" aria-hidden="true" />
                )}
                {uploading ? "Uploading..." : mode === "video" ? "Record video" : "Record audio"}
              </button>
            )}

            <input
              ref={fileInputRef}
              type="file"
              accept={acceptAttr}
              disabled={disabled || uploading}
              className="sr-only"
              id={`media-upload-${block.id}`}
              onChange={(e) => handleFilePicked(e.target.files)}
            />
            <label
              htmlFor={`media-upload-${block.id}`}
              className={`inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border border-line bg-bg px-3.5 text-[13.5px] font-medium hover:bg-hover ${
                disabled || uploading ? "pointer-events-none opacity-50" : ""
              }`}
              data-testid={`v2-media-upload-${block.id}`}
            >
              <IconUpload className="h-4 w-4" aria-hidden="true" />
              {uploading ? "Uploading clip..." : "Upload clip"}
            </label>
          </div>
          <p className="text-[12px] text-muted">
            {canRecordInBrowser
              ? `Record directly in your browser or upload an existing ${allowVideo && allowAudio ? "video or audio" : allowVideo ? "video" : "audio"} clip.`
              : `Upload a ${allowVideo && allowAudio ? "video or audio" : allowVideo ? "video" : "audio"} clip from your device.`}
          </p>
        </div>
      )}

      {mediaError && (
        <p role="alert" className="flex items-center gap-1.5 text-[12.5px] text-bad">
          <IconAlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          {mediaError}
        </p>
      )}
    </div>
  );
}
