/**
 * Lazy-loaded heavy block components for Forms Engine v2:
 * SignatureBlock, SchedulerBlock, PaymentBlock, AddressBlock, AiClarifyBlock, AiFaqBlock.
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
  IconPenLine,
  IconSparkle,
} from "@/web/components/ui/icon";
import type { FormBlockV2 } from "@/shared/form-engine-v2";

export interface HeavyBlockCommonProps {
  slug: string;
  block: FormBlockV2;
  value: unknown;
  onChange: (next: unknown) => void;
  onBlur?: () => void;
  onFocus?: () => void;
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

export function SignatureBlock({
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
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawingRef = useRef(false);
  const lastRef = useRef<{ x: number; y: number } | null>(null);
  const [mode, setMode] = useState<"draw" | "type">("draw");
  const [inked, setInked] = useState(false);
  const [typedName, setTypedName] = useState("");
  const savedDataUrl = typeof value === "string" && value.startsWith("data:image/") ? value : "";

  useEffect(() => {
    const c = canvasRef.current;
    const box = wrapRef.current;
    if (!c || !box) return;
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
            if (!drawingRef.current && !savedDataUrl) resize();
          })
        : null;
    ro?.observe(box);
    return () => ro?.disconnect();
  }, [mode, savedDataUrl]);

  const toPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = canvasRef.current!;
    const rect = c.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * c.width,
      y: ((e.clientY - rect.top) / rect.height) * c.height,
    };
  };

  const handleDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled) return;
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
    onChange("");
  };

  const handleApply = () => {
    const c = canvasRef.current;
    if (!c) return;
    if (mode === "type") {
      if (!typedName.trim()) return;
      drawTypedSignature(c, typedName.trim());
    }
    try {
      const dataUrl = c.toDataURL("image/png");
      onChange(dataUrl);
      onBlur?.();
    } catch {
      onChange(typedName.trim() ? `typed:${typedName.trim()}` : "");
    }
  };

  const ready = mode === "type" ? typedName.trim().length > 1 : inked;

  return (
    <div className="space-y-2.5" data-testid={`v2-signature-${block.id}`}>
      {savedDataUrl ? (
        <div className="rounded-lg border border-line bg-surface p-3">
          <img
            src={savedDataUrl}
            alt="Captured signature"
            className="mx-auto max-h-36 rounded border border-line bg-white object-contain"
          />
          <div className="mt-2 flex items-center justify-between gap-2 text-[12.5px] text-ok">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <IconCheckCircle className="h-4 w-4" aria-hidden="true" />
              Signature saved
            </span>
            <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={handleClear}>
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
              style={{ cursor: disabled ? "not-allowed" : "crosshair" }}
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
                disabled={disabled}
                autoComplete="name"
                placeholder="Type your full name"
                onFocus={onFocus}
                onBlur={onBlur}
                onChange={(e) => setTypedName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && ready) {
                    e.preventDefault();
                    e.stopPropagation();
                    handleApply();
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
              onClick={handleApply}
              disabled={disabled || !ready}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3.5 text-[13.5px] font-medium transition-opacity disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              style={{ backgroundColor: accentColor, color: accentTextColor }}
              data-testid={`v2-signature-save-${block.id}`}
            >
              <IconPenLine className="h-4 w-4" aria-hidden="true" />
              Save signature
            </button>
            <Button type="button" size="sm" variant="ghost" onClick={handleClear} disabled={disabled}>
              Clear
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={disabled}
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

interface ClarifyStoredValue {
  answer: string;
  probeQuestion?: string;
  clarification?: string;
}

function parseClarifyValue(value: unknown): ClarifyStoredValue {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const v = value as Partial<ClarifyStoredValue>;
    return {
      answer: String(v.answer ?? ""),
      probeQuestion: v.probeQuestion ? String(v.probeQuestion) : undefined,
      clarification: v.clarification ? String(v.clarification) : undefined,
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
  previewMode,
}: HeavyBlockCommonProps) {
  const parsed = parseClarifyValue(value);
  const [probing, setProbing] = useState(false);
  const [probeQuestion, setProbeQuestion] = useState<string | null>(parsed.probeQuestion ?? null);
  const probedOnceRef = useRef(Boolean(parsed.probeQuestion));

  const updateAnswer = (nextAnswer: string) => {
    if (probeQuestion || parsed.clarification) {
      onChange({
        answer: nextAnswer,
        probeQuestion: probeQuestion ?? undefined,
        clarification: parsed.clarification ?? "",
      } satisfies ClarifyStoredValue);
    } else {
      onChange(nextAnswer);
    }
  };

  const updateClarification = (nextClarification: string) => {
    onChange({
      answer: parsed.answer,
      probeQuestion: probeQuestion ?? undefined,
      clarification: nextClarification,
    } satisfies ClarifyStoredValue);
  };

  const handlePrimaryBlur = async () => {
    onBlur?.();
    const trimmed = parsed.answer.trim();
    if (probedOnceRef.current || !trimmed || disabled) return;
    probedOnceRef.current = true;

    if (previewMode) {
      if (trimmed.length < 40) {
        const q = `Could you share a bit more detail about "${block.label || "your answer"}"?`;
        setProbeQuestion(q);
      }
      return;
    }

    setProbing(true);
    try {
      const res = await api.post<AiClarifyResponse>(
        `/public/forms/${encodeURIComponent(slug)}/v2/ai/clarify`,
        { blockId: block.id, answer: trimmed, priorProbes: 0 },
        { background: true },
      );
      if (res.needsClarification && res.question) {
        setProbeQuestion(res.question);
      }
    } catch {
      // Optional follow-up probe silently skips on network or flag failure.
    } finally {
      setProbing(false);
    }
  };

  return (
    <div className="space-y-3" data-testid={`v2-ai-clarify-${block.id}`}>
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

      {probing && (
        <p className="flex items-center gap-1.5 text-[12.5px] text-muted" role="status">
          <IconSparkle className="h-3.5 w-3.5" aria-hidden="true" />
          Checking if a quick follow-up would help...
        </p>
      )}

      {probeQuestion && (
        <div
          className="space-y-2 rounded-lg border border-line bg-surface p-3 animate-fade-in motion-reduce:animate-none"
          data-testid={`v2-ai-clarify-probe-${block.id}`}
        >
          <div className="flex items-start gap-2 text-[13px] font-medium">
            <IconSparkle className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
            <span>{probeQuestion}</span>
          </div>
          <Input
            value={parsed.clarification ?? ""}
            disabled={disabled}
            placeholder="Optional extra detail"
            aria-label={probeQuestion}
            onChange={(e) => updateClarification(e.target.value)}
          />
        </div>
      )}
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
