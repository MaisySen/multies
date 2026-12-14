/**
 * Unified Forms Engine v2 Renderer supporting page, one_at_a_time, and chat layouts,
 * live evaluateFormGraph + fillRecall piping, Typeform keyboard parity, localStorage
 * offline persistence and retry queue, RTL & multilingual switching, embed postMessage
 * ResizeObserver bridge, dwell/error telemetry beacons, WebMCP metadata, and ThemeV2 surfaces.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { api, ApiError, errorMessage } from "@/web/lib/api";
import { useShield } from "@/web/lib/use-shield";
import { Logo } from "@/web/components/logo";
import { Select } from "@/web/components/ui/input";
import {
  IconArrowLeft,
  IconArrowRight,
  IconCheck,
  IconDownload,
  IconExternalLink,
  IconGlobe,
  IconRefresh,
  IconWifiOff,
} from "@/web/components/ui/icon";
import { td7Body } from "../forms-td7/public-td7";
import {
  DEFAULT_SETTINGS_V2,
  DEFAULT_THEME_V2,
  estimateCompletionSeconds,
  evaluateFormGraph,
  fillRecall,
  isInputBlock,
  type FormBlockV2,
  type FormDefinitionV2,
  type OutcomeRuleV2,
  type ThemePreset,
} from "@/shared/form-engine-v2";
import { FormBlockField } from "./blocks/block-registry";

export interface BlockTranslationEntry {
  label?: string;
  description?: string;
  placeholder?: string;
  buttonLabel?: string;
  consentText?: string;
  options?: Record<string, string>;
}

export interface FormTranslationBundle {
  label?: string;
  title?: string;
  description?: string;
  blocks?: Record<string, BlockTranslationEntry>;
}

export type FormTranslationsMap = Record<string, FormTranslationBundle | Record<string, unknown>>;

export interface UnifiedSubmitResult {
  ok?: boolean;
  message?: string;
  variables?: Record<string, number>;
  outcome?: OutcomeRuleV2 | null;
  redirectUrl?: string | null;
  pdfUrl?: string;
}

export interface UnifiedFormRendererProps {
  slug: string;
  definition: FormDefinitionV2;
  hidden?: Record<string, string>;
  translations?: FormTranslationsMap | null;
  locale?: string;
  embed?: boolean;
  previewMode?: boolean;
  shieldEnabled?: boolean;
  workspaceName?: string;
  onSubmitted?: (result: UnifiedSubmitResult) => void;
}

interface QueuedSubmission {
  answers: Record<string, unknown>;
  hidden: Record<string, string>;
  elapsedMs: number;
  queuedAt: number;
}

interface ModelContextLike {
  registerTool?: (tool: {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    execute?: (input: Record<string, unknown>) => Promise<unknown>;
  }) => void;
  unregisterTool?: (name: string) => void;
}

const RTL_LANGS = new Set(["ar", "he", "iw", "fa", "ur"]);

const FONT_STACKS: Record<ThemePreset, string> = {
  editorial_serif: 'Georgia, "Iowan Old Style", "Palatino Linotype", "Times New Roman", serif',
  swiss_sans: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", Inter, system-ui, sans-serif',
  technical_mono: 'ui-monospace, "SF Mono", "JetBrains Mono Variable", Menlo, Consolas, monospace',
  optical_display: '"SF Pro Display", "Segoe UI Variable Display", "Helvetica Neue", Inter, system-ui, sans-serif',
};

function draftStorageKey(slug: string): string {
  return `multies_form_draft_${slug}`;
}

function queueStorageKey(slug: string): string {
  return `multies_form_queue_${slug}`;
}

function readLocalJson<T>(key: string): T | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeLocalJson(key: string, value: unknown): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage quota or private browsing; ignore gracefully.
  }
}

function removeLocalKey(key: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage removal failure.
  }
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (target as HTMLInputElement).type.toLowerCase();
    return type !== "checkbox" && type !== "radio" && type !== "button" && type !== "submit";
  }
  return target.isContentEditable;
}

function safeRedirectUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return /^https?:\/\/[^\s]+$/i.test(trimmed) ? trimmed : null;
}

function isLightHexColor(raw?: string | null): boolean {
  if (!raw) return true;
  const hex = raw.trim().replace(/^#/, "");
  const full = hex.length === 3 ? hex.split("").map((c) => c + c).join("") : hex;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return true;
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.45;
}

function emitParentMessage(payload: Record<string, unknown>): void {
  if (typeof window === "undefined") return;
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ source: "multies-form", ...payload }, "*");
    }
  } catch {
    // Cross-origin frame restriction; ignore cleanly.
  }
}

function applyTranslation(
  def: FormDefinitionV2,
  translations: FormTranslationsMap | null | undefined,
  lang: string,
): FormDefinitionV2 {
  if (!translations || !lang || !translations[lang]) return def;
  const bundle = translations[lang] as FormTranslationBundle;
  if (!bundle || typeof bundle !== "object") return def;

  const blocksMap = bundle.blocks ?? {};
  return {
    ...def,
    title: typeof bundle.title === "string" && bundle.title ? bundle.title : def.title,
    description:
      typeof bundle.description === "string" && bundle.description ? bundle.description : def.description,
    blocks: def.blocks.map((b) => {
      const trBlock = blocksMap[b.id];
      if (!trBlock || typeof trBlock !== "object") return b;
      return {
        ...b,
        label: trBlock.label ?? b.label,
        description: trBlock.description ?? b.description,
        placeholder: trBlock.placeholder ?? b.placeholder,
        buttonLabel: trBlock.buttonLabel ?? b.buttonLabel,
        consentText: trBlock.consentText ?? b.consentText,
        options: b.options?.map((o) => ({
          ...o,
          label: trBlock.options?.[o.id] ?? o.label,
        })),
      };
    }),
  };
}

function formatAnswerSummary(block: FormBlockV2, val: unknown): string {
  if (val === undefined || val === null || val === "") return "Skipped";
  if (typeof val === "boolean") return val ? "Yes" : "No";
  if (Array.isArray(val)) return val.map(String).join(", ");
  if (typeof val === "object") {
    const obj = val as Record<string, unknown>;
    if ("street" in obj || "city" in obj) {
      return [obj.street, obj.street2, obj.city, obj.state, obj.postalCode, obj.country]
        .filter((x) => typeof x === "string" && x.trim())
        .join(", ");
    }
    if ("paymentIntentId" in obj) {
      return `Payment ${String(obj.status ?? "ready")} (${String(obj.paymentIntentId)})`;
    }
    if ("answer" in obj) {
      const base = String(obj.answer ?? "");
      const extra = obj.clarification ? ` / ${String(obj.clarification)}` : "";
      return `${base}${extra}`.trim() || "Answered";
    }
    return Object.entries(obj)
      .map(([k, v]) => `${k}: ${String(v)}`)
      .join(", ");
  }
  const str = String(val);
  if (str.startsWith("data:image/")) return "Signature added";
  if (block.options?.length) {
    const match = block.options.find((o) => o.id === str || o.value === str || o.label === str);
    if (match) return match.label;
  }
  return str;
}

function buildWebMcpSchema(slug: string, def: FormDefinitionV2) {
  const properties: Record<string, { type: string; title: string; enum?: string[] }> = {};
  const required: string[] = [];
  for (const b of def.blocks) {
    if (!isInputBlock(b.type) || b.type === "hidden") continue;
    let type = "string";
    if (
      b.type === "number" ||
      b.type === "currency" ||
      b.type === "rating" ||
      b.type === "nps" ||
      b.type === "opinion_scale"
    ) {
      type = "number";
    } else if (b.type === "checkbox") {
      type = "boolean";
    } else if (b.type === "multiselect" || b.type === "ranking") {
      type = "array";
    }
    properties[b.id] = {
      type,
      title: b.label || b.id,
      ...(b.options?.length && type === "string" ? { enum: b.options.map((o) => o.value ?? o.id) } : {}),
    };
    if (b.required) required.push(b.id);
  }
  return {
    name: `submit_form_${slug}`,
    description: def.description || def.title || slug,
    inputSchema: {
      type: "object",
      properties,
      required,
    },
  };
}

export function UnifiedFormRenderer({
  slug,
  definition,
  hidden: hiddenProp,
  translations,
  locale: initialLocale,
  embed = false,
  previewMode = false,
  shieldEnabled = true,
  workspaceName,
  onSubmitted,
}: UnifiedFormRendererProps) {
  const shield = useShield("fplus", "/pub/forms/shield", !previewMode && shieldEnabled);
  const settings = useMemo(
    () => ({ ...DEFAULT_SETTINGS_V2, ...(definition.settings ?? {}) }),
    [definition.settings],
  );
  const theme = useMemo(
    () => ({ ...DEFAULT_THEME_V2, ...(definition.theme ?? {}) }),
    [definition.theme],
  );

  // Multilingual state
  const availableLocales = useMemo(() => {
    if (!translations || typeof translations !== "object") return [] as string[];
    return Object.keys(translations).filter((k) => Boolean(translations[k]));
  }, [translations]);

  const [selectedLocale, setSelectedLocale] = useState<string>(() => initialLocale || "");

  const effectiveDef = useMemo(
    () => applyTranslation(definition, translations, selectedLocale),
    [definition, translations, selectedLocale],
  );

  // Merge URL hidden values + prop hidden values
  const mergedHidden = useMemo(() => {
    const out: Record<string, string> = {};
    if (typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      for (const b of effectiveDef.blocks) {
        if (b.type === "hidden") {
          const key = b.hiddenKey || b.id;
          const v = sp.get(key);
          if (v !== null) out[key] = v;
        }
      }
      for (const [k, v] of sp.entries()) {
        if (k.toLowerCase().startsWith("utm_") && v) out[k] = v;
      }
    }
    return { ...out, ...(hiddenProp ?? {}) };
  }, [effectiveDef.blocks, hiddenProp]);

  // Initial answers from localStorage draft + URL prefill_<id>
  const [answers, setAnswers] = useState<Record<string, unknown>>(() => {
    const saved = previewMode ? null : readLocalJson<Record<string, unknown>>(draftStorageKey(slug));
    const base: Record<string, unknown> = saved && typeof saved === "object" ? { ...saved } : {};
    if (typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      for (const b of definition.blocks) {
        const pre = sp.get(`prefill_${b.id}`);
        if (pre !== null && base[b.id] === undefined) {
          base[b.id] = pre;
        }
      }
    }
    return base;
  });

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [stepIdx, setStepIdx] = useState(0);
  const [trap, setTrap] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittedResult, setSubmittedResult] = useState<UnifiedSubmitResult | null>(null);
  const [online, setOnline] = useState(() =>
    typeof navigator === "undefined" ? true : navigator.onLine !== false,
  );
  const [queued, setQueued] = useState<QueuedSubmission | null>(() =>
    previewMode ? null : readLocalJson<QueuedSubmission>(queueStorageKey(slug)),
  );
  const [reducedMotion, setReducedMotion] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const openedAtRef = useRef(Date.now());
  const focusTimesRef = useRef<Record<string, number>>({});
  const autoAdvanceTimerRef = useRef<number | null>(null);
  const lastPartialRef = useRef<string | null>(null);

  // Reduced motion listener
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(mq.matches || theme.motion === "none");
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, [theme.motion]);

  // Persist draft answers to localStorage
  useEffect(() => {
    if (previewMode || submittedResult) return;
    writeLocalJson(draftStorageKey(slug), answers);
  }, [answers, previewMode, slug, submittedResult]);

  // Live graph evaluation
  const evaluated = useMemo(
    () => evaluateFormGraph(effectiveDef, answers, mergedHidden),
    [effectiveDef, answers, mergedHidden],
  );

  const visibleSet = useMemo(() => new Set(evaluated.visibleBlockIds), [evaluated.visibleBlockIds]);
  const requiredSet = useMemo(() => new Set(evaluated.requiredBlockIds), [evaluated.requiredBlockIds]);

  const visibleBlocks = useMemo(
    () => effectiveDef.blocks.filter((b) => visibleSet.has(b.id) && b.type !== "end_screen"),
    [effectiveDef.blocks, visibleSet],
  );

  const endScreens = useMemo(
    () => effectiveDef.blocks.filter((b) => b.type === "end_screen"),
    [effectiveDef.blocks],
  );

  const estimatedSeconds = useMemo(() => estimateCompletionSeconds(effectiveDef), [effectiveDef]);

  // Build steps / pages depending on layout
  const pages = useMemo<FormBlockV2[][]>(() => {
    if (settings.layout === "one_at_a_time" || settings.layout === "chat") {
      const steps = visibleBlocks.filter(
        (b) => b.type !== "page" && b.type !== "hidden" && b.type !== "divider",
      );
      return steps.map((b) => [b]);
    }
    // Page layout splits on `page` blocks and isolates welcome_screen as first screen if present
    const out: FormBlockV2[][] = [];
    let current: FormBlockV2[] = [];
    for (let i = 0; i < visibleBlocks.length; i++) {
      const b = visibleBlocks[i];
      if (b.type === "welcome_screen" && i === 0) {
        out.push([b]);
        continue;
      }
      if (b.type === "page") {
        if (current.length > 0) out.push(current);
        current = b.label || b.description ? [b] : [];
        continue;
      }
      current.push(b);
    }
    if (current.length > 0) out.push(current);
    return out.length > 0 ? out : [[]];
  }, [settings.layout, visibleBlocks]);

  const clampedStep = Math.max(0, Math.min(stepIdx, Math.max(0, pages.length - 1)));
  const currentBlocks = useMemo(() => pages[clampedStep] ?? [], [pages, clampedStep]);
  const isLastStep = clampedStep >= pages.length - 1;
  const isWelcomeOnly = currentBlocks.length === 1 && currentBlocks[0]?.type === "welcome_screen";

  // Telemetry beacon helper
  const sendTelemetry = useCallback(
    (fieldId: string, opts: { dwellMs?: number; hasError?: boolean }) => {
      if (previewMode || !online || typeof fetch === "undefined") return;
      const body = JSON.stringify({
        fieldId,
        ...(opts.dwellMs !== undefined ? { dwellMs: Math.min(600_000, Math.max(0, Math.round(opts.dwellMs))) } : {}),
        ...(opts.hasError !== undefined ? { hasError: opts.hasError } : {}),
      });
      try {
        void fetch(`/api/public/forms/${encodeURIComponent(slug)}/v2/telemetry`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
          keepalive: true,
        }).catch(() => {});
      } catch {
        // Ignore telemetry failure.
      }
    },
    [online, previewMode, slug],
  );

  const handleFocusField = useCallback((fieldId: string) => {
    focusTimesRef.current[fieldId] = Date.now();
  }, []);

  const handleBlurField = useCallback(
    (fieldId: string) => {
      const start = focusTimesRef.current[fieldId];
      if (!start) return;
      delete focusTimesRef.current[fieldId];
      const dwellMs = Date.now() - start;
      if (dwellMs >= 200) {
        sendTelemetry(fieldId, { dwellMs });
      }
    },
    [sendTelemetry],
  );

  // Set answer helper
  const setAnswer = useCallback((blockId: string, nextVal: unknown) => {
    setAnswers((prev) => ({ ...prev, [blockId]: nextVal }));
    setErrors((prev) => {
      if (!prev[blockId]) return prev;
      const copy = { ...prev };
      delete copy[blockId];
      return copy;
    });
  }, []);

  // Validate a specific subset of blocks (or entire form)
  const validateScope = useCallback(
    (scopeBlocks?: FormBlockV2[]): Record<string, string> => {
      const checked = evaluateFormGraph(effectiveDef, answers, mergedHidden, {
        validateRequired: true,
      });
      if (!scopeBlocks) return checked.errors;
      const ids = new Set(scopeBlocks.map((b) => b.id));
      const scoped: Record<string, string> = {};
      for (const [k, msg] of Object.entries(checked.errors)) {
        if (ids.has(k)) scoped[k] = msg;
      }
      return scoped;
    },
    [answers, effectiveDef, mergedHidden],
  );

  // Submit implementation (also used for offline retry queue flush)
  const executeSubmission = useCallback(
    async (payload: QueuedSubmission): Promise<boolean> => {
      setSubmitting(true);
      setSubmitError(null);
      try {
        const res = await shield.send((sh) =>
          api.post<UnifiedSubmitResult>(
            `/public/forms/${encodeURIComponent(slug)}`,
            {
              ...td7Body(slug),
              answers: payload.answers,
              hidden: payload.hidden,
              website: trap,
              elapsedMs: payload.elapsedMs,
              shield: sh ? { ...sh, hp: trap } : undefined,
            },
          ),
        );
        removeLocalKey(draftStorageKey(slug));
        removeLocalKey(queueStorageKey(slug));
        setQueued(null);
        setSubmittedResult(res);
        emitParentMessage({
          type: "submission",
          slug,
          outcomeId: res.outcome?.id ?? evaluated.outcome?.id ?? null,
          score: evaluated.score,
          variables: res.variables ?? evaluated.variables,
          redirectUrl: res.redirectUrl ?? evaluated.redirectUrl ?? null,
        });
        onSubmitted?.(res);
        const targetRedirect = safeRedirectUrl(res.redirectUrl ?? evaluated.redirectUrl);
        if (targetRedirect && !embed && !previewMode && typeof window !== "undefined") {
          window.setTimeout(() => {
            window.location.assign(targetRedirect);
          }, 1200);
        }
        return true;
      } catch (err) {
        if (err instanceof ApiError && err.fields && Object.keys(err.fields).length > 0) {
          setErrors(err.fields);
          for (const fieldId of Object.keys(err.fields)) {
            sendTelemetry(fieldId, { hasError: true });
          }
        } else {
          setSubmitError(errorMessage(err, "Could not submit your response. Try again."));
        }
        return false;
      } finally {
        setSubmitting(false);
      }
    },
    [embed, evaluated.outcome?.id, evaluated.redirectUrl, evaluated.score, evaluated.variables, onSubmitted, previewMode, sendTelemetry, shield, slug, trap],
  );

  // Online / offline listeners + automatic queue retry
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleOnline = () => {
      setOnline(true);
      const pending = readLocalJson<QueuedSubmission>(queueStorageKey(slug));
      if (pending && !previewMode) {
        void executeSubmission(pending);
      }
    };
    const handleOffline = () => setOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [executeSubmission, previewMode, slug]);

  // Final submit handler
  const handleSubmit = useCallback(async () => {
    if (submitting) return;
    const allErrors = validateScope();
    if (Object.keys(allErrors).length > 0) {
      setErrors(allErrors);
      for (const fid of Object.keys(allErrors)) {
        sendTelemetry(fid, { hasError: true });
      }
      // Jump to first step containing an error
      const firstErrIdx = pages.findIndex((p) => p.some((b) => allErrors[b.id]));
      if (firstErrIdx >= 0 && firstErrIdx !== clampedStep) {
        setStepIdx(firstErrIdx);
      }
      return;
    }

    const sendable: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(answers)) {
      if (visibleSet.has(k)) sendable[k] = v;
    }

    if (previewMode) {
      const localRes: UnifiedSubmitResult = {
        ok: true,
        message: "Preview response recorded locally.",
        variables: evaluated.variables,
        outcome: evaluated.outcome,
        redirectUrl: evaluated.redirectUrl,
      };
      setSubmittedResult(localRes);
      onSubmitted?.(localRes);
      return;
    }

    const payload: QueuedSubmission = {
      answers: sendable,
      hidden: mergedHidden,
      elapsedMs: Date.now() - openedAtRef.current,
      queuedAt: Date.now(),
    };

    if (!online) {
      if (settings.allowOfflineQueue !== false) {
        writeLocalJson(queueStorageKey(slug), payload);
        setQueued(payload);
        setSubmitError(null);
      } else {
        setSubmitError("You are offline. Reconnect to submit your response.");
      }
      return;
    }

    await executeSubmission(payload);
  }, [
    answers,
    clampedStep,
    evaluated.outcome,
    evaluated.redirectUrl,
    evaluated.variables,
    executeSubmission,
    mergedHidden,
    onSubmitted,
    online,
    pages,
    previewMode,
    sendTelemetry,
    settings.allowOfflineQueue,
    slug,
    submitting,
    validateScope,
    visibleSet,
  ]);

  // Trigger silent partial checkpoint when passing a partial_submit_point
  const maybeRecordPartial = useCallback(
    (passedBlocks: FormBlockV2[]) => {
      if (previewMode || !online) return;
      const point = passedBlocks.find((b) => b.type === "partial_submit_point");
      if (!point || lastPartialRef.current === point.id) return;
      lastPartialRef.current = point.id;
      void api
        .post(`/public/forms/${encodeURIComponent(slug)}/partial`, { ...td7Body(slug), answers }, { background: true })
        .catch(() => {});
    },
    [answers, online, previewMode, slug],
  );

  // Navigation helpers
  const goNext = useCallback(() => {
    if (isLastStep) {
      void handleSubmit();
      return;
    }
    const stepErrors = validateScope(currentBlocks);
    if (Object.keys(stepErrors).length > 0) {
      setErrors((prev) => ({ ...prev, ...stepErrors }));
      for (const fid of Object.keys(stepErrors)) {
        sendTelemetry(fid, { hasError: true });
      }
      return;
    }
    maybeRecordPartial(currentBlocks);
    setStepIdx((prev) => Math.min(pages.length - 1, prev + 1));
  }, [currentBlocks, handleSubmit, isLastStep, maybeRecordPartial, pages.length, sendTelemetry, validateScope]);

  const goBack = useCallback(() => {
    setStepIdx((prev) => Math.max(0, prev - 1));
  }, []);

  const scheduleAutoAdvance = useCallback(() => {
    if (!settings.autoAdvance || settings.layout === "page") return;
    if (autoAdvanceTimerRef.current !== null) {
      window.clearTimeout(autoAdvanceTimerRef.current);
    }
    const delay = reducedMotion ? 40 : 240;
    autoAdvanceTimerRef.current = window.setTimeout(() => {
      autoAdvanceTimerRef.current = null;
      if (isLastStep) {
        void handleSubmit();
      } else {
        setStepIdx((prev) => Math.min(pages.length - 1, prev + 1));
      }
    }, delay);
  }, [handleSubmit, isLastStep, pages.length, reducedMotion, settings.autoAdvance, settings.layout]);

  useEffect(() => {
    return () => {
      if (autoAdvanceTimerRef.current !== null) {
        window.clearTimeout(autoAdvanceTimerRef.current);
      }
    };
  }, []);

  // Typeform-grade keyboard parity for one_at_a_time layout
  useEffect(() => {
    if (settings.layout !== "one_at_a_time" || submittedResult) return;
    const activeBlock = currentBlocks[0];
    if (!activeBlock) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target;
      const editable = isEditableElement(target);
      const isTextarea = target instanceof HTMLElement && target.tagName === "TEXTAREA";

      // Ctrl+Enter / Cmd+Enter always submits
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void handleSubmit();
        return;
      }

      // Shift+Enter goes back (unless inside textarea where Shift+Enter may insert newline)
      if (e.key === "Enter" && e.shiftKey && !isTextarea) {
        e.preventDefault();
        goBack();
        return;
      }

      // Enter advances (skip inside textarea or native buttons/links)
      if (e.key === "Enter" && !e.shiftKey && !e.altKey) {
        if (isTextarea) return;
        if (target instanceof HTMLElement && (target.tagName === "BUTTON" || target.tagName === "A")) return;
        e.preventDefault();
        goNext();
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return;

      // ArrowUp / ArrowDown step navigation when not editing a text input
      if (!editable && e.key === "ArrowUp") {
        e.preventDefault();
        goBack();
        return;
      }
      if (!editable && e.key === "ArrowDown") {
        e.preventDefault();
        goNext();
        return;
      }

      if (editable) return;

      const keyUpper = e.key.toUpperCase();

      // Y / N for yes_no
      if (activeBlock.type === "yes_no" && (keyUpper === "Y" || keyUpper === "N")) {
        e.preventDefault();
        setAnswer(activeBlock.id, keyUpper === "Y" ? "yes" : "no");
        scheduleAutoAdvance();
        return;
      }

      // A-Z for choice blocks
      if (
        (activeBlock.type === "select" ||
          activeBlock.type === "multiselect" ||
          activeBlock.type === "picture_choice") &&
        /^[A-Z]$/.test(keyUpper)
      ) {
        const hiddenOpts = new Set(evaluated.hiddenChoices[activeBlock.id] ?? []);
        const opts = (activeBlock.options ?? []).filter((o) => !hiddenOpts.has(o.id));
        const idx = keyUpper.charCodeAt(0) - 65;
        const picked = opts[idx];
        if (!picked) return;
        e.preventDefault();
        const optVal = picked.value ?? picked.id;
        if (activeBlock.type === "multiselect") {
          const cur = Array.isArray(answers[activeBlock.id])
            ? (answers[activeBlock.id] as unknown[]).map(String)
            : [];
          const next = cur.includes(optVal) ? cur.filter((x) => x !== optVal) : [...cur, optVal];
          setAnswer(activeBlock.id, next);
        } else {
          setAnswer(activeBlock.id, optVal);
          scheduleAutoAdvance();
        }
        return;
      }

      // 0-9 for rating / NPS / opinion_scale
      if (
        (activeBlock.type === "rating" ||
          activeBlock.type === "nps" ||
          activeBlock.type === "opinion_scale") &&
        /^[0-9]$/.test(e.key)
      ) {
        const digit = Number(e.key);
        const min = activeBlock.type === "nps" ? 0 : (activeBlock.min ?? 1);
        const max =
          activeBlock.type === "nps"
            ? 10
            : (activeBlock.max ?? (activeBlock.type === "rating" ? 5 : 7));
        if (digit >= min && digit <= max) {
          e.preventDefault();
          setAnswer(activeBlock.id, digit);
          scheduleAutoAdvance();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    answers,
    currentBlocks,
    evaluated.hiddenChoices,
    goBack,
    goNext,
    handleSubmit,
    scheduleAutoAdvance,
    setAnswer,
    settings.layout,
    submittedResult,
  ]);

  // Chat layout scroll to latest message
  useEffect(() => {
    if (settings.layout !== "chat") return;
    chatEndRef.current?.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "end" });
  }, [clampedStep, reducedMotion, settings.layout, submittedResult]);

  // Embed SDK postMessage bridge: load + ResizeObserver + page-navigation
  useEffect(() => {
    emitParentMessage({
      type: "load",
      slug,
      title: effectiveDef.title,
      layout: settings.layout,
    });
  }, [effectiveDef.title, settings.layout, slug]);

  useEffect(() => {
    emitParentMessage({
      type: "page-navigation",
      slug,
      stepIndex: clampedStep,
      totalSteps: pages.length,
      blockId: currentBlocks[0]?.id ?? null,
    });
  }, [clampedStep, currentBlocks, pages.length, slug]);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const emitHeight = () => {
      const height = Math.ceil(el.getBoundingClientRect().height);
      if (height > 0) {
        emitParentMessage({ type: "resize", slug, height });
      }
    };
    emitHeight();
    const ro = new ResizeObserver(emitHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, [slug]);

  // WebMCP registration when enabled
  const webMcpSchema = useMemo(
    () => (settings.enableWebMcp ? buildWebMcpSchema(slug, effectiveDef) : null),
    [effectiveDef, settings.enableWebMcp, slug],
  );

  useEffect(() => {
    if (!webMcpSchema || typeof navigator === "undefined") return;
    const nav = navigator as Navigator & { modelContext?: ModelContextLike };
    if (!nav.modelContext?.registerTool) return;
    nav.modelContext.registerTool({
      name: webMcpSchema.name,
      description: webMcpSchema.description,
      inputSchema: webMcpSchema.inputSchema,
      execute: async (input) => {
        setAnswers((prev) => ({ ...prev, ...input }));
        return { accepted: true, fieldsUpdated: Object.keys(input) };
      },
    });
    return () => {
      nav.modelContext?.unregisterTool?.(webMcpSchema.name);
    };
  }, [webMcpSchema]);

  // RTL direction
  const activeLangPrefix = (selectedLocale || initialLocale || "").split(/[-_]/)[0]?.toLowerCase() ?? "";
  const isRtl = Boolean(settings.rtl || RTL_LANGS.has(activeLangPrefix));

  // Recall context for title/description/end screens
  const recallCtx = useMemo(
    () => ({
      answers,
      hidden: mergedHidden,
      variables: submittedResult?.variables ?? evaluated.variables,
      blocks: effectiveDef.blocks,
    }),
    [answers, effectiveDef.blocks, evaluated.variables, mergedHidden, submittedResult?.variables],
  );

  const formTitle = fillRecall(effectiveDef.title || "Form", recallCtx);
  const formDescription = effectiveDef.description ? fillRecall(effectiveDef.description, recallCtx) : "";
  const fontFamily = theme.fontFamily?.trim() || FONT_STACKS[theme.preset] || FONT_STACKS.swiss_sans;
  const radiusPx = theme.borderRadiusPx ?? 10;
  const progressPct = pages.length > 0 ? Math.round(((clampedStep + 1) / pages.length) * 100) : 100;

  // Resolve end screen / outcome on submission
  const matchedOutcome = submittedResult?.outcome ?? evaluated.outcome;
  const matchedEndScreen = useMemo(() => {
    if (matchedOutcome?.endScreenBlockId) {
      const found = endScreens.find((b) => b.id === matchedOutcome.endScreenBlockId);
      if (found) return found;
    }
    return endScreens[0] ?? null;
  }, [endScreens, matchedOutcome]);

  const cardStyle: React.CSSProperties = {
    backgroundColor: theme.cardColor,
    color: theme.textColor,
    borderRadius: `${radiusPx}px`,
  };

  const renderField = (block: FormBlockV2, onContinue?: () => void) => (
    <FormBlockField
      key={block.id}
      slug={slug}
      block={block}
      allBlocks={effectiveDef.blocks}
      value={answers[block.id]}
      answers={answers}
      hidden={mergedHidden}
      variables={evaluated.variables}
      priceCents={evaluated.priceCents}
      required={requiredSet.has(block.id)}
      error={errors[block.id]}
      hiddenOptionIds={evaluated.hiddenChoices[block.id]}
      accentColor={theme.accentColor}
      accentTextColor={theme.accentTextColor}
      defaultCurrency={settings.defaultCurrency}
      estimatedSeconds={estimatedSeconds}
      disabled={submitting}
      previewMode={previewMode}
      onChange={(nextVal) => setAnswer(block.id, nextVal)}
      onAutoAdvance={scheduleAutoAdvance}
      onActionContinue={onContinue}
      onFocusField={handleFocusField}
      onBlurField={handleBlurField}
    />
  );

  const renderCompletedView = () => {
    const title = matchedOutcome?.title
      ? fillRecall(matchedOutcome.title, recallCtx)
      : matchedEndScreen?.label
        ? fillRecall(matchedEndScreen.label, recallCtx)
        : "Thank you";
    const body = matchedOutcome?.description
      ? fillRecall(matchedOutcome.description, recallCtx)
      : matchedEndScreen?.description
        ? fillRecall(matchedEndScreen.description, recallCtx)
        : submittedResult?.message || "Your response has been submitted.";
    const ctaHref = safeRedirectUrl(matchedOutcome?.ctaUrl ?? matchedEndScreen?.redirectUrl ?? submittedResult?.redirectUrl);
    const ctaLabel = matchedOutcome?.ctaLabel || matchedEndScreen?.buttonLabel || "Continue";

    return (
      <div className="space-y-4 py-8 text-center" data-testid="v2-form-completed">
        <div
          className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full"
          style={{ backgroundColor: theme.accentColor, color: theme.accentTextColor }}
        >
          <IconCheck className="h-6 w-6" aria-hidden="true" />
        </div>
        <h2 className="text-2xl font-semibold tracking-tight">{title}</h2>
        <p className="mx-auto max-w-prose whitespace-pre-wrap text-[14.5px] opacity-80">{body}</p>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          {ctaHref && (
            <a
              href={ctaHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-5 text-[14px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              style={{ backgroundColor: theme.accentColor, color: theme.accentTextColor }}
            >
              {ctaLabel}
              <IconExternalLink className="h-4 w-4" aria-hidden="true" />
            </a>
          )}
          {submittedResult?.pdfUrl && (
            <a
              href={submittedResult.pdfUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-line px-4 text-[13.5px] font-medium hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <IconDownload className="h-4 w-4" aria-hidden="true" />
              Download PDF copy
            </a>
          )}
        </div>
      </div>
    );
  };

  const renderFormBody = () => {
    if (submittedResult) {
      return renderCompletedView();
    }

    // Chat conversational layout
    if (settings.layout === "chat") {
      const historySteps = pages.slice(0, clampedStep);
      const activeBlock = currentBlocks[0];
      return (
        <div className="space-y-4" data-testid="v2-layout-chat">
          <div className="space-y-3" aria-live="polite">
            <div className="max-w-[85%] rounded-2xl rounded-ts-sm border border-line bg-bg px-4 py-3 text-[14px]">
              <div className="font-semibold">{formTitle}</div>
              {formDescription && <p className="mt-1 opacity-80">{formDescription}</p>}
            </div>

            {historySteps.map((stepBlocks, idx) => {
              const blk = stepBlocks[0];
              if (!blk) return null;
              const qText = fillRecall(blk.label || blk.type, recallCtx);
              const aText = isInputBlock(blk.type)
                ? formatAnswerSummary(blk, answers[blk.id])
                : blk.buttonLabel || "Continued";
              return (
                <div key={`${blk.id}-${idx}`} className="space-y-2">
                  <div className="max-w-[85%] rounded-2xl rounded-ts-sm border border-line bg-bg px-4 py-2.5 text-[14px]">
                    {qText}
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => setStepIdx(idx)}
                      className="max-w-[85%] rounded-2xl rounded-te-sm px-4 py-2 text-start text-[13.5px] font-medium transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                      style={{ backgroundColor: theme.accentColor, color: theme.accentTextColor }}
                      title="Click to edit answer"
                    >
                      {aText}
                    </button>
                  </div>
                </div>
              );
            })}

            {activeBlock && (
              <div
                className={`rounded-2xl border border-line p-4 ${
                  reducedMotion ? "" : "animate-fade-in"
                }`}
                style={{ backgroundColor: theme.cardColor }}
              >
                {renderField(activeBlock, goNext)}
                {activeBlock.type !== "welcome_screen" && (
                  <div className="mt-4 flex items-center justify-between gap-2">
                    {clampedStep > 0 ? (
                      <button
                        type="button"
                        onClick={goBack}
                        className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-line px-3.5 text-[13.5px] font-medium hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                      >
                        <IconArrowLeft className="h-4 w-4" aria-hidden="true" />
                        Back
                      </button>
                    ) : (
                      <span />
                    )}
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={goNext}
                      className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-5 text-[14px] font-medium disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                      style={{ backgroundColor: theme.accentColor, color: theme.accentTextColor }}
                      data-testid={isLastStep ? "v2-submit-btn" : "v2-next-btn"}
                    >
                      {submitting ? "Sending..." : isLastStep ? "Submit" : "Send"}
                      {!isLastStep && <IconArrowRight className="h-4 w-4" aria-hidden="true" />}
                    </button>
                  </div>
                )}
              </div>
            )}
            <div ref={chatEndRef} />
          </div>
        </div>
      );
    }

    // One-at-a-time layout
    if (settings.layout === "one_at_a_time") {
      const activeBlock = currentBlocks[0];
      return (
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            goNext();
          }}
          className="space-y-6"
          data-testid="v2-layout-one-at-a-time"
        >
          {!isWelcomeOnly && (
            <div className="flex items-center justify-between gap-2 text-[12.5px] opacity-70">
              <span>
                Step {clampedStep + 1} of {pages.length}
              </span>
              {evaluated.score !== 0 && <span>Score: {evaluated.score}</span>}
            </div>
          )}

          {activeBlock && (
            <div
              key={activeBlock.id}
              className={reducedMotion ? "" : "animate-fade-in"}
            >
              {renderField(activeBlock, goNext)}
            </div>
          )}

          {/* Hidden honeypot for spam defense */}
          <div aria-hidden="true" style={{ position: "absolute", left: "-10000px", width: 1, height: 1, overflow: "hidden" }}>
            <label>
              Website
              <input
                tabIndex={-1}
                autoComplete="off"
                value={trap}
                onChange={(e) => setTrap(e.target.value)}
                name="website"
              />
            </label>
          </div>

          {!isWelcomeOnly && (
            <div className="space-y-3 pt-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={clampedStep === 0 || submitting}
                  onClick={goBack}
                  className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-line px-3.5 text-[13.5px] font-medium hover:bg-hover disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  data-testid="v2-back-btn"
                >
                  <IconArrowLeft className="h-4 w-4" aria-hidden="true" />
                  Back
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-5 text-[14px] font-semibold disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  style={{ backgroundColor: theme.accentColor, color: theme.accentTextColor }}
                  data-testid={isLastStep ? "v2-submit-btn" : "v2-next-btn"}
                >
                  {submitting ? "Sending..." : isLastStep ? "Submit" : "Next"}
                  {!isLastStep && <IconArrowRight className="h-4 w-4" aria-hidden="true" />}
                </button>
              </div>
              <p className="text-[11.5px] opacity-60">
                Press <kbd className="rounded border border-line px-1 py-0.5 font-mono text-[10.5px]">Enter</kbd> to
                continue,{" "}
                <kbd className="rounded border border-line px-1 py-0.5 font-mono text-[10.5px]">Shift+Enter</kbd> to go
                back, or{" "}
                <kbd className="rounded border border-line px-1 py-0.5 font-mono text-[10.5px]">Ctrl+Enter</kbd> to
                submit.
              </p>
            </div>
          )}
        </form>
      );
    }

    // Standard multi-page / single-page document layout
    return (
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          goNext();
        }}
        className="space-y-5"
        data-testid="v2-layout-page"
      >
        {!isWelcomeOnly && (
          <div className="space-y-1.5">
            {workspaceName && <p className="text-[12.5px] opacity-70">{workspaceName}</p>}
            <h1 className="text-2xl font-semibold tracking-tight">{formTitle}</h1>
            {formDescription && (
              <p className="whitespace-pre-wrap text-[14.5px] leading-relaxed opacity-80">{formDescription}</p>
            )}
          </div>
        )}

        <div className="space-y-5">
          {currentBlocks.map((block) => renderField(block, goNext))}
        </div>

        {/* Hidden honeypot for spam defense */}
        <div aria-hidden="true" style={{ position: "absolute", left: "-10000px", width: 1, height: 1, overflow: "hidden" }}>
          <label>
            Website
            <input
              tabIndex={-1}
              autoComplete="off"
              value={trap}
              onChange={(e) => setTrap(e.target.value)}
              name="website"
            />
          </label>
        </div>

        {!isWelcomeOnly && (
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            {pages.length > 1 && clampedStep > 0 ? (
              <button
                type="button"
                disabled={submitting}
                onClick={goBack}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-line px-4 text-[14px] font-medium hover:bg-hover disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                data-testid="v2-back-btn"
              >
                <IconArrowLeft className="h-4 w-4" aria-hidden="true" />
                Back
              </button>
            ) : (
              <span />
            )}
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg px-6 text-[14.5px] font-semibold disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              style={{ backgroundColor: theme.accentColor, color: theme.accentTextColor }}
              data-testid={isLastStep ? "v2-submit-btn" : "v2-next-btn"}
            >
              {submitting ? "Submitting..." : isLastStep ? "Submit" : "Continue"}
              {!isLastStep && <IconArrowRight className="h-4 w-4" aria-hidden="true" />}
            </button>
          </div>
        )}
      </form>
    );
  };

  const surface = theme.surface ?? "minimal_doc";
  const backdropUrl = safeRedirectUrl(theme.backdropImageUrl);
  const isSplit = surface === "split_left" || surface === "split_right";
  const isLightSurface = isLightHexColor(theme.cardColor || theme.backgroundColor);
  const surfaceThemeVars = (
    isLightSurface
      ? {
          colorScheme: "light",
          "--color-bg": theme.backgroundColor || "#f8fafc",
          "--color-surface": theme.cardColor || "#ffffff",
          "--color-elevated": "#ffffff",
          "--color-hover": "#ebebef",
          "--color-fill": "#e8e8ed",
          "--color-line": "rgb(0 0 0 / 0.12)",
          "--color-line-strong": "rgb(0 0 0 / 0.22)",
          "--color-fg": theme.textColor || "#1d1d1f",
          "--color-muted": "#52525b",
          "--color-subtle": "#606065",
        }
      : {
          colorScheme: "dark",
          "--color-bg": theme.backgroundColor || "#0f172a",
          "--color-surface": theme.cardColor || "#1e293b",
          "--color-elevated": "#273549",
          "--color-hover": "#334155",
          "--color-fill": "#334155",
          "--color-line": "rgb(255 255 255 / 0.14)",
          "--color-line-strong": "rgb(255 255 255 / 0.24)",
          "--color-fg": theme.textColor || "#f8fafc",
          "--color-muted": "#cbd5e1",
          "--color-subtle": "#94a3b8",
        }
  ) as unknown as CSSProperties;

  const mainCard = (
    <div
      className={
        surface === "minimal_doc"
          ? "w-full p-5 sm:p-8"
          : "w-full border border-line p-5 shadow-e2 sm:p-8"
      }
      style={cardStyle}
    >
      {/* Top utility row: progress bar + language switcher */}
      <div className="mb-4 space-y-2.5">
        {availableLocales.length > 0 && (
          <div className="flex justify-end">
            <label className="inline-flex items-center gap-1.5 text-[12.5px] opacity-80">
              <IconGlobe className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="sr-only">Language</span>
              <Select
                value={selectedLocale}
                onChange={(e) => setSelectedLocale(e.target.value)}
                aria-label="Choose form language"
                className="h-8 w-auto rounded-md border border-line bg-surface px-2 py-1 text-[12.5px] text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                data-testid="v2-locale-switcher"
              >
                <option value="">Default</option>
                {availableLocales.map((code) => {
                  const bundle = translations?.[code] as FormTranslationBundle | undefined;
                  return (
                    <option key={code} value={code}>
                      {bundle?.label || code.toUpperCase()}
                    </option>
                  );
                })}
              </Select>
            </label>
          </div>
        )}

        {settings.showProgressBar && !submittedResult && pages.length > 1 && (
          <div className="space-y-1">
            <div
              className="h-1.5 w-full overflow-hidden rounded-full bg-fill"
              role="progressbar"
              aria-label="Form progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPct}
            >
              <div
                className={reducedMotion ? "h-full" : "h-full transition-[width] duration-200"}
                style={{ width: `${progressPct}%`, backgroundColor: theme.accentColor }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Offline and queued retry banner */}
      {(!online || queued) && (
        <div
          role="status"
          className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-warn-soft px-3.5 py-2.5 text-[13px] text-warn"
          data-testid="v2-offline-banner"
        >
          <span className="flex items-center gap-2">
            <IconWifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
            {!online
              ? queued
                ? "You are offline. Your response is saved and queued to send when you reconnect."
                : "You are offline. Your answers are saved locally and can be queued when you submit."
              : "You are back online. Ready to send your queued response."}
          </span>
          {online && queued && (
            <button
              type="button"
              onClick={() => void executeSubmission(queued)}
              disabled={submitting}
              className="inline-flex items-center gap-1 rounded-md bg-surface px-2.5 py-1 text-[12px] font-medium text-fg shadow-sm hover:bg-hover"
            >
              <IconRefresh className="h-3.5 w-3.5" aria-hidden="true" />
              Retry now
            </button>
          )}
        </div>
      )}

      {submitError && (
        <div
          role="alert"
          className="mb-4 rounded-xl bg-bad-soft px-3.5 py-2.5 text-[13px] font-medium text-bad"
          data-testid="v2-submit-error"
        >
          {submitError}
        </div>
      )}

      {renderFormBody()}

      {settings.showMultiesBranding && !embed && (
        <div className="mt-8 flex items-center justify-center gap-2 border-t border-line pt-4 text-[12px] opacity-65">
          <span>Form by</span>
          <Logo className="h-4" />
        </div>
      )}
    </div>
  );

  return (
    <div
      ref={rootRef}
      dir={isRtl ? "rtl" : "ltr"}
      data-theme={isLightSurface ? "light" : "dark"}
      data-testid="unified-form-renderer"
      data-surface={surface}
      data-layout={settings.layout}
      className={embed ? "w-full p-2 sm:p-4" : "min-h-dvh w-full"}
      style={{
        ...surfaceThemeVars,
        backgroundColor: theme.backgroundColor,
        color: theme.textColor,
        fontFamily,
        ...(surface === "full_bleed" && backdropUrl
          ? {
              backgroundImage: `linear-gradient(rgb(0 0 0 / 0.35), rgb(0 0 0 / 0.35)), url("${backdropUrl}")`,
              backgroundSize: "cover",
              backgroundPosition: "center",
            }
          : {}),
      }}
    >
      {webMcpSchema && (
        <script
          type="application/ld+json"
          data-testid="v2-webmcp-jsonld"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@type": "WebAPI",
              name: webMcpSchema.name,
              description: webMcpSchema.description,
              potentialAction: {
                "@type": "InteractAction",
                name: webMcpSchema.name,
                object: webMcpSchema.inputSchema,
              },
            }),
          }}
        />
      )}

      {isSplit ? (
        <div className="mx-auto grid min-h-dvh max-w-6xl lg:grid-cols-2">
          <div
            className={`hidden flex-col justify-between p-10 lg:flex ${
              surface === "split_right" ? "order-2" : "order-1"
            }`}
            style={{
              backgroundColor: theme.accentColor,
              color: theme.accentTextColor,
              ...(backdropUrl
                ? {
                    backgroundImage: `linear-gradient(rgb(0 0 0 / 0.35), rgb(0 0 0 / 0.55)), url("${backdropUrl}")`,
                    backgroundSize: "cover",
                    backgroundPosition: "center",
                  }
                : {}),
            }}
          >
            <div className="text-sm font-medium opacity-85">{workspaceName || "Multies Forms"}</div>
            <div className="space-y-2">
              <h2 className="text-3xl font-semibold tracking-tight">{formTitle}</h2>
              {formDescription && <p className="max-w-md text-[15px] opacity-90">{formDescription}</p>}
            </div>
            <div className="text-xs opacity-75">
              {estimatedSeconds ? `Estimated time: ${Math.max(1, Math.round(estimatedSeconds / 60))} min` : ""}
            </div>
          </div>
          <div
            className={`flex items-center justify-center px-4 py-8 sm:px-8 ${
              surface === "split_right" ? "order-1" : "order-2"
            }`}
          >
            <div className="w-full max-w-xl">{mainCard}</div>
          </div>
        </div>
      ) : (
        <main
          className={`mx-auto flex w-full flex-col justify-center ${
            surface === "floating_card" || surface === "full_bleed"
              ? "max-w-2xl px-4 py-10 sm:py-14"
              : "max-w-2xl px-4 py-8 sm:py-12"
          }`}
        >
          {mainCard}
        </main>
      )}
    </div>
  );
}
