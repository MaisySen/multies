/**
 * Unified Forms Engine v2 Renderer supporting Typeform-grade one_at_a_time,
 * Tally-grade page document sheets, and conversational chat layouts, with
 * live evaluateFormGraph + fillRecall piping, Typeform keyboard parity,
 * localStorage offline persistence and retry queue, Save & Resume links,
 * RTL & multilingual switching, embed SDK postMessage ResizeObserver bridge,
 * funnel & telemetry beacons, WebMCP metadata, scoped custom CSS, and ThemeV2 surfaces.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { api, ApiError, errorMessage } from "@/web/lib/api";
import { formClosure } from "@/shared/form-availability";
import { formElapsedMs, useShield } from "@/web/lib/use-shield";
import { Logo } from "@/web/components/logo";
import { Button } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";
import { Select, Textarea } from "@/web/components/ui/input";
import {
  IconArrowLeft,
  IconArrowRight,
  IconBookmark,
  IconCheck,
  IconChevronDown,
  IconChevronUp,
  IconDownload,
  IconExternalLink,
  IconFlag,
  IconGlobe,
  IconLock,
  IconRefresh,
  IconRotate,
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
import {
  computeBackdropScrim,
  deterministicShuffle,
  FormBlockField,
  resolveBlockMediaUrl,
  resolveCtaGeometry,
  resolveFocalPointPosition,
} from "./blocks/block-registry";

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
  submitCount?: number;
  isClosed?: boolean;
  locked?: boolean;
  hasPassword?: boolean;
  onUnlocked?: (res: { definition: FormDefinitionV2; translations?: FormTranslationsMap; password: string }) => void;
  onSubmitted?: (result: UnifiedSubmitResult) => void;
  onEditQuestion?: (id: string) => void;
}

function answerForProgress(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.some(answerForProgress);
  if (typeof value === "object") return Object.values(value).some(answerForProgress);
  return true;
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

const STEP_MOTION_CSS = `
@keyframes multiesStepForward {
  from { opacity: 0; transform: translateY(20px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes multiesStepBackward {
  from { opacity: 0; transform: translateY(-20px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes multiesStepForwardSubtle {
  from { opacity: 0; transform: translateY(12px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes multiesStepBackwardSubtle {
  from { opacity: 0; transform: translateY(-12px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes multiesStepFade {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes multiesCheckPulse {
  0% { opacity: 0; transform: scale(0.75); }
  60% { opacity: 1; transform: scale(1.12); }
  100% { opacity: 1; transform: scale(1); }
}
.multies-check-pulse {
  animation: multiesCheckPulse 200ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
@media (prefers-reduced-motion: reduce) {
  .multies-check-pulse {
    animation: none;
  }
}
`;

const ABUSE_REASONS = [
  "Spam or phishing",
  "Harassment or illegal content",
  "Impersonation",
  "Other",
] as const;

const COVER_HEIGHT_MAP: Record<"compact" | "medium" | "tall", number> = {
  compact: 140,
  medium: 220,
  tall: 320,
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

function writeLocalJson(key: string, value: unknown): boolean {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

// Keep uploads, signatures, payments and inactive branches out of shareable drafts.
function resumableAnswers(blocks: FormBlockV2[], answers: Record<string, unknown>) {
  const result: Record<string, unknown> = {};
  for (const block of blocks) {
    if (["file", "signature", "payment", "hidden"].includes(block.type)) continue;
    for (const key of [block.id, block.id + "__other"]) {
      if (Object.hasOwn(answers, key)) result[key] = answers[key];
    }
  }
  return result;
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

function safeMediaUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^https?:\/\/[^\s]+$/i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  return null;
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

function parseBoolParam(raw: string | null): boolean {
  return raw === "1" || raw === "true";
}

function parseHashParams(hash: string): URLSearchParams {
  const clean = hash.replace(/^#/, "").trim();
  if (!clean || !clean.includes("=")) return new URLSearchParams();
  try {
    return new URLSearchParams(clean);
  } catch {
    return new URLSearchParams();
  }
}

function encodeResumePayload(data: Record<string, unknown>): string | null {
  try {
    const json = JSON.stringify(data);
    const bytes = new TextEncoder().encode(json);
    let binary = "";
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  } catch {
    return null;
  }
}

function decodeResumePayload(encoded: string): Record<string, unknown> | null {
  try {
    const b64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const json = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(json) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function buildScopedCustomCss(slug: string, rawCss?: string): string {
  if (!rawCss || !rawCss.trim()) return "";
  const safeSlug = slug.replace(/[^A-Za-z0-9_-]/g, "");
  if (!safeSlug) return "";
  const sanitized = rawCss
    .replace(/<\/?style[^>]*>/gi, "")
    .replace(/@import[^;]*;?/gi, "")
    .replace(/expression\s*\(/gi, "")
    .replace(/javascript\s*:/gi, "")
    .trim();
  if (!sanitized) return "";
  return `[data-multies-form-root="${safeSlug}"] {\n${sanitized}\n}`;
}

function resolveMatchingLocale(
  requested: string,
  translations: FormTranslationsMap | null | undefined,
): string {
  if (!requested || !translations || typeof translations !== "object") return "";
  const keys = Object.keys(translations).filter((k) => Boolean(translations[k]));
  if (keys.length === 0) return "";
  const reqLower = requested.trim().toLowerCase();
  const exact = keys.find((k) => k.toLowerCase() === reqLower);
  if (exact) return exact;
  const prefix = reqLower.split(/[-_]/)[0];
  if (!prefix) return "";
  const byPrefix = keys.find((k) => k.toLowerCase().split(/[-_]/)[0] === prefix);
  return byPrefix ?? "";
}

function formatSmartTimeEstimate(seconds: number): string {
  const sec = Math.max(5, Math.round(seconds));
  if (sec < 60) return `Estimated time: ${sec} sec`;
  const min = Math.max(1, Math.round(sec / 60));
  return `Estimated time: ${min} min`;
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
    if ("kind" in obj && (obj.kind === "video" || obj.kind === "audio")) {
      return obj.kind === "video" ? "Video response" : "Audio response";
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
  if (block.type === "captcha") return "Verified";
  if (block.type === "media_response") return "Media response";
  if (block.type === "signature" || str.startsWith("data:image/")) return "Signature added";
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

interface DocumentRowGroup {
  key: string;
  columnGroupId?: string;
  blocks: FormBlockV2[];
}

function groupBlocksIntoRows(blocks: FormBlockV2[]): DocumentRowGroup[] {
  const rows: DocumentRowGroup[] = [];
  for (const block of blocks) {
    const cg = block.columnGroupId?.trim();
    if (cg) {
      const prev = rows[rows.length - 1];
      if (prev && prev.columnGroupId === cg) {
        prev.blocks.push(block);
        continue;
      }
      rows.push({ key: `cg-${cg}-${block.id}`, columnGroupId: cg, blocks: [block] });
    } else {
      rows.push({ key: block.id, blocks: [block] });
    }
  }
  return rows;
}

// Reminder links carry a signed server token. Resolve it before mounting the
// editor so an outstanding restore can never replace a respondent's edits.
export function UnifiedFormRenderer(props: UnifiedFormRendererProps) {
  const [token, setToken] = useState(() => {
    if (typeof window === "undefined" || props.previewMode || props.locked || props.hasPassword || props.isClosed) return null;
    const value = parseHashParams(window.location.hash).get("resume");
    return value?.startsWith("fpt_") && value.includes(".") ? value : null;
  });
  const [restored, setRestored] = useState<Record<string, unknown> | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { slug } = props;
  useEffect(() => {
    if (!token) return;
    let active = true;
    void api.post<{ answers: Record<string, unknown> }>(
      `/public/forms/${encodeURIComponent(slug)}/v2/partial/load`, { resume: token }, { background: true },
    ).then(({ answers }) => { if (active) setRestored(answers); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [attempt, slug, token]);

  if (token && !restored) {
    return <div className="mx-auto max-w-lg space-y-4 p-6 text-fg">
      {failed ? <>
        <p role="alert">Could not restore your answers. Check your connection or try a newer link.</p>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => { setFailed(false); setAttempt((n) => n + 1); }}>Try again</Button>
          <Button variant="secondary" onClick={() => {
            const url = new URL(window.location.href);
            const params = parseHashParams(url.hash);
            params.delete("resume");
            url.hash = params.toString();
            window.history.replaceState(window.history.state, "", url);
            setRestored({});
            setToken(null);
          }}>Start fresh</Button>
        </div>
      </> : <p role="status">Restoring your answers…</p>}
    </div>;
  }
  return <FormSession {...props} restored={restored} resumeToken={token} />;
}

function FormSession({
  restored: savedProgress,
  resumeToken,
  slug,
  definition,
  hidden: hiddenProp,
  translations,
  locale: initialLocale,
  embed = false,
  previewMode = false,
  shieldEnabled = true,
  workspaceName,
  submitCount,
  isClosed: isClosedProp,
  locked: lockedProp,
  hasPassword: hasPasswordProp,
  onUnlocked,
  onSubmitted,
  onEditQuestion,
}: UnifiedFormRendererProps & { restored: Record<string, unknown> | null; resumeToken: string | null }) {
  const [unlockedDef, setUnlockedDef] = useState<FormDefinitionV2 | null>(null);
  const [verifiedPassword, setVerifiedPassword] = useState<string | null>(null);
  const [passwordInput, setPasswordInput] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const activeDefinition = unlockedDef ?? definition;
  const isPasswordLocked = Boolean(lockedProp && hasPasswordProp && !unlockedDef && !previewMode);

  const shield = useShield("fplus", "/pub/forms/shield", !previewMode && shieldEnabled);
  const settings = useMemo(
    () => ({ ...DEFAULT_SETTINGS_V2, ...(activeDefinition.settings ?? {}) }),
    [activeDefinition.settings],
  );
  const theme = useMemo(
    () => ({ ...DEFAULT_THEME_V2, ...(activeDefinition.theme ?? {}) }),
    [activeDefinition.theme],
  );

  // Per-session deterministic seed for randomizeOptions (consistent between keyboard and tiles)
  const sessionSeed = useMemo(
    () => `${slug}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    [slug],
  );

  // Embed and URL query options (?hideHeaders=1, ?transparentBackground=1, ?fullScreenMobile=1, ?lang=...)
  const urlOptions = useMemo(() => {
    if (typeof window === "undefined") {
      return {
        hideHeaders: false,
        transparentBackground: false,
        fullScreenMobile: false,
        urlLang: "",
      };
    }
    const sp = new URLSearchParams(window.location.search);
    return {
      hideHeaders: parseBoolParam(sp.get("hideHeaders")),
      transparentBackground: parseBoolParam(sp.get("transparentBackground")),
      fullScreenMobile: parseBoolParam(sp.get("fullScreenMobile")),
      urlLang: (sp.get("lang") || sp.get("language") || "").trim(),
    };
  }, []);

  // Multilingual state
  const availableLocales = useMemo(() => {
    if (!translations || typeof translations !== "object") return [] as string[];
    return Object.keys(translations).filter((k) => Boolean(translations[k]));
  }, [translations]);

  const [selectedLocale, setSelectedLocale] = useState<string>(() => {
    if (initialLocale) return initialLocale;
    return resolveMatchingLocale(urlOptions.urlLang, translations);
  });

  // Sync URL ?lang= when translations arrive asynchronously
  useEffect(() => {
    if (initialLocale || selectedLocale || !urlOptions.urlLang) return;
    const match = resolveMatchingLocale(urlOptions.urlLang, translations);
    if (match) setSelectedLocale(match);
  }, [initialLocale, selectedLocale, translations, urlOptions.urlLang]);

  const [unlockedTranslations, setUnlockedTranslations] = useState<FormTranslationsMap | undefined>(undefined);
  const effectiveTranslations = unlockedTranslations ?? translations;

  const effectiveDef = useMemo(
    () => applyTranslation(activeDefinition, effectiveTranslations, selectedLocale),
    [activeDefinition, effectiveTranslations, selectedLocale],
  );

  // Merge URL #hash params + ?query params + prop hidden values
  const mergedHidden = useMemo(() => {
    const out: Record<string, string> = {};
    if (typeof window !== "undefined") {
      const hashParams = parseHashParams(window.location.hash);
      for (const [k, v] of hashParams.entries()) {
        if (k && k !== "resume" && v !== "") {
          out[k] = v;
        }
      }
      const sp = new URLSearchParams(window.location.search);
      for (const b of effectiveDef.blocks) {
        if (b.type === "hidden") {
          const key = b.hiddenKey || b.id;
          const qv = sp.get(key);
          if (qv !== null) out[key] = qv;
          else if (hashParams.has(key)) out[key] = hashParams.get(key) ?? "";
        }
      }
      for (const [k, v] of sp.entries()) {
        if (k.toLowerCase().startsWith("utm_") && v) out[k] = v;
      }
    }
    return { ...out, ...(hiddenProp ?? {}) };
  }, [effectiveDef.blocks, hiddenProp]);

  // Initial answers from #resume= hash, localStorage draft, and URL prefill_<id>
  const allowResume = settings.allowSaveResume && !previewMode && !hasPasswordProp && !lockedProp;
  const [answers, setAnswers] = useState<Record<string, unknown>>(() => {
    const base: Record<string, unknown> = {};
    if (typeof window !== "undefined" && !previewMode) {
      if (savedProgress) {
        Object.assign(base, resumableAnswers(definition.blocks, savedProgress));
      } else if (allowResume) {
        const token = parseHashParams(window.location.hash).get("resume");
        const restored = token ? decodeResumePayload(token) : readLocalJson<Record<string, unknown>>(draftStorageKey(slug));
        if (restored && typeof restored === "object") Object.assign(base, resumableAnswers(definition.blocks, restored));
      }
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
  const [navDir, setNavDir] = useState<"forward" | "backward">("forward");
  const [trap, setTrap] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittedResult, setSubmittedResult] = useState<UnifiedSubmitResult | null>(null);
  const [online, setOnline] = useState(() =>
    typeof navigator === "undefined" ? true : navigator.onLine !== false,
  );
  const [queued, setQueued] = useState<QueuedSubmission | null>(() =>
    previewMode || lockedProp || !settings.allowOfflineQueue ? null : readLocalJson<QueuedSubmission>(queueStorageKey(slug)),
  );
  const [reducedMotion, setReducedMotion] = useState(false);
  const [uploadingBlocks, setUploadingBlocks] = useState<Record<string, boolean>>({});
  const [verifiedEmails, setVerifiedEmails] = useState<Record<string, string>>({});
  const [resumeCopied, setResumeCopied] = useState(false);
  const [resumeFallback, setResumeFallback] = useState<string | null>(null);
  useEffect(() => {
    setResumeFallback(null);
    setResumeCopied(false);
  }, [answers]);
  const sending = useRef(false);
  const [abuseOpen, setAbuseOpen] = useState(false);
  const [abuseReason, setAbuseReason] = useState<string>(ABUSE_REASONS[0]);
  const [abuseDetails, setAbuseDetails] = useState("");
  const [abuseSubmitting, setAbuseSubmitting] = useState(false);
  const [abuseSubmitted, setAbuseSubmitted] = useState(false);
  const [abuseError, setAbuseError] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const openedAtRef = useRef(Date.now());
  const focusTimesRef = useRef<Record<string, number>>({});
  const autoAdvanceTimerRef = useRef<number | null>(null);
  const resumeTimerRef = useRef<number | null>(null);
  const partialToken = useRef(resumeToken);
  const checkpoint = useRef<Promise<void> | null>(null);
  const [checkpointFailed, setCheckpointFailed] = useState(false);
  const funnelSentRef = useRef<{ view: boolean; start: boolean; reached: Set<string> }>({
    view: false,
    start: false,
    reached: new Set(),
  });

  const [closedOnServer, setClosedOnServer] = useState<string | null>(null);
  const [, refreshDeadline] = useState(0);
  const isFormClosed = !!isClosedProp || (!previewMode && (!!closedOnServer ||
    formClosure(settings, submitCount ?? 0, Date.now()) !== null));
  // A respondent may leave the page open past a deadline. Avoid a polling loop
  // and recheck on tab return in case the browser suspended background timers.
  useEffect(() => {
    if (previewMode || !settings.closeAt || isFormClosed || submittedResult) return;
    const end = Date.parse(settings.closeAt);
    if (!Number.isFinite(end)) return;
    let timer: number;
    const check = () => {
      window.clearTimeout(timer);
      const delay = end - Date.now();
      if (delay <= 0) refreshDeadline(n => n + 1);
      else timer = window.setTimeout(check, Math.min(delay, 2_147_483_647));
    };
    check();
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [settings.closeAt, previewMode, isFormClosed, submittedResult]);

  // Reduced motion listener
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(mq.matches || theme.motion === "none");
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, [theme.motion]);

  // Search indexing control: dynamically inject/cleanup <meta name="robots" content="noindex, nofollow" />
  const blockSearchIndexing =
    settings.allowSearchIndexing === false || settings.allowIndexing === false;
  useEffect(() => {
    if (previewMode || !blockSearchIndexing || typeof document === "undefined") return;
    const meta = document.createElement("meta");
    meta.setAttribute("name", "robots");
    meta.setAttribute("content", "noindex, nofollow");
    meta.setAttribute("data-multies-robots", "1");
    document.head.appendChild(meta);
    return () => {
      meta.remove();
    };
  }, [blockSearchIndexing, previewMode]);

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

  useEffect(() => {
    if (previewMode || isPasswordLocked) return;
    const key = draftStorageKey(slug);
    if (!allowResume || submittedResult || isFormClosed) {
      removeLocalKey(key);
      return;
    }
    // Defer both serialization and storage until the respondent pauses typing.
    const persist = () => {
      const draft = resumableAnswers(visibleBlocks, answers);
      if (Object.keys(draft).length) writeLocalJson(key, draft);
      else removeLocalKey(key);
    };
    const timer = window.setTimeout(persist, 350);
    window.addEventListener("pagehide", persist);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pagehide", persist);
    };
  }, [allowResume, answers, isFormClosed, isPasswordLocked, previewMode, slug, submittedResult, visibleBlocks]);

  const endScreens = useMemo(
    () => effectiveDef.blocks.filter((b) => b.type === "end_screen"),
    [effectiveDef.blocks],
  );

  const estimatedSeconds = useMemo(() => estimateCompletionSeconds(effectiveDef), [effectiveDef]);

  // 1-based question numbering for input blocks (used by Typeform hanging gutter badge)
  const questionNumbers = useMemo(() => {
    const map = new Map<string, number>();
    let n = 0;
    for (const b of visibleBlocks) {
      if (isInputBlock(b.type) && b.type !== "hidden") {
        n += 1;
        map.set(b.id, n);
      }
    }
    return map;
  }, [visibleBlocks]);

  // Build steps / pages depending on layout (grouping question_group children in one_at_a_time)
  const pages = useMemo<FormBlockV2[][]>(() => {
    if (settings.layout === "one_at_a_time") {
      const flow = visibleBlocks.filter(
        (b) => b.type !== "page" && b.type !== "hidden" && b.type !== "divider",
      );
      const groupIds = new Set(flow.filter((b) => b.type === "question_group").map((b) => b.id));
      const childrenByGroup = new Map<string, FormBlockV2[]>();
      for (const b of flow) {
        if (b.type !== "question_group" && b.groupId && groupIds.has(b.groupId)) {
          const list = childrenByGroup.get(b.groupId) ?? [];
          list.push(b);
          childrenByGroup.set(b.groupId, list);
        }
      }
      const steps: FormBlockV2[][] = [];
      for (const b of flow) {
        if (b.type === "question_group") {
          steps.push([b, ...(childrenByGroup.get(b.id) ?? [])]);
          continue;
        }
        if (b.groupId && groupIds.has(b.groupId)) continue;
        steps.push([b]);
      }
      return steps.length > 0 ? steps : [[]];
    }

    if (settings.layout === "chat") {
      const steps = visibleBlocks.filter(
        (b) => b.type !== "page" && b.type !== "hidden" && b.type !== "divider",
      );
      return steps.length > 0 ? steps.map((b) => [b]) : [[]];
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

  // Non-blocking funnel beacon helper (/api/public/forms/:slug/v2/funnel)
  const sendFunnel = useCallback(
    (event: "view" | "start" | "reach", fieldId?: string) => {
      if (previewMode || !online || isFormClosed || typeof fetch === "undefined") return;
      try {
        void fetch(`/api/public/forms/${encodeURIComponent(slug)}/v2/funnel`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(fieldId ? { event, fieldId } : { event }),
          keepalive: true,
        }).catch(() => {});
      } catch {
        // Ignore funnel beacon failure.
      }
    },
    [isFormClosed, online, previewMode, slug],
  );

  // Emit `view` once on mount
  useEffect(() => {
    if (funnelSentRef.current.view || previewMode || !online || isFormClosed) return;
    funnelSentRef.current.view = true;
    sendFunnel("view");
  }, [isFormClosed, online, previewMode, sendFunnel]);

  // Emit `reach` when entering a step
  useEffect(() => {
    if (previewMode || !online || isFormClosed || submittedResult) return;
    for (const blk of currentBlocks) {
      if (!blk.id || !isInputBlock(blk.type) || blk.type === "hidden") continue;
      if (funnelSentRef.current.reached.has(blk.id)) continue;
      funnelSentRef.current.reached.add(blk.id);
      sendFunnel("reach", blk.id);
    }
  }, [currentBlocks, isFormClosed, online, previewMode, sendFunnel, submittedResult]);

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

  const handleUploadingChange = useCallback((blockId: string, busy: boolean) => {
    setUploadingBlocks((prev) => {
      if (Boolean(prev[blockId]) === busy) return prev;
      return { ...prev, [blockId]: busy };
    });
  }, []);

  const handleEmailVerified = useCallback((blockId: string, proof: { email: string; token: string }) => {
    setVerifiedEmails((prev) => ({ ...prev, [blockId]: proof.email }));
    setErrors((prev) => {
      if (!prev[blockId]) return prev;
      const copy = { ...prev };
      delete copy[blockId];
      return copy;
    });
  }, []);

  // Set answer helper (emits `start` funnel beacon once on first answer change for ALL block types)
  const setAnswer = useCallback(
    (blockId: string, nextVal: unknown) => {
      if (!funnelSentRef.current.start) {
        funnelSentRef.current.start = true;
        sendFunnel("start");
      }
      setAnswers((prev) => ({ ...prev, [blockId]: nextVal }));
      setErrors((prev) => {
        if (!prev[blockId]) return prev;
        const copy = { ...prev };
        delete copy[blockId];
        return copy;
      });
    },
    [sendFunnel],
  );

  const setOtherAnswer = useCallback(
    (blockId: string, nextText: string) => {
      if (!funnelSentRef.current.start) {
        funnelSentRef.current.start = true;
        sendFunnel("start");
      }
      setAnswers((prev) => ({ ...prev, [`${blockId}__other`]: nextText }));
      setErrors((prev) => {
        if (!prev[blockId]) return prev;
        const copy = { ...prev };
        delete copy[blockId];
        return copy;
      });
    },
    [sendFunnel],
  );

  // Validate a specific subset of blocks (or entire form), enforcing email OTP verification
  const validateScope = useCallback(
    (scopeBlocks?: FormBlockV2[]): Record<string, string> => {
      const checked = evaluateFormGraph(effectiveDef, answers, mergedHidden, {
        validateRequired: true,
      });
      const out: Record<string, string> = {};
      const scopeIds = scopeBlocks ? new Set(scopeBlocks.map((b) => b.id)) : null;

      for (const [k, msg] of Object.entries(checked.errors)) {
        if (!scopeIds || scopeIds.has(k)) out[k] = msg;
      }

      if (!previewMode) {
        const blocksToCheck = scopeBlocks ?? visibleBlocks;
        for (const b of blocksToCheck) {
          if (b.type !== "email" || !b.verifyOtp || out[b.id]) continue;
          const rawAnswer = answers[b.id];
          const rawVal = typeof rawAnswer === "string" ? rawAnswer.trim().toLowerCase() : "";
          const mustVerify = Boolean(rawVal) || requiredSet.has(b.id);
          if (mustVerify && verifiedEmails[b.id] !== rawVal) {
            out[b.id] = "Verify your email address before continuing.";
          }
        }
      }

      return out;
    },
    [answers, effectiveDef, mergedHidden, previewMode, requiredSet, verifiedEmails, visibleBlocks],
  );

  const revealQuestion = useCallback((fields: Record<string, string>) => {
    const focusQuestion = () => {
      const groups = rootRef.current?.querySelectorAll<HTMLElement>("[data-question-id]");
      const group = groups && Array.from(groups).find(el => Object.hasOwn(fields, el.dataset.questionId ?? ""));
      if (!group) return;
      const control = group.querySelector<HTMLElement>('input:not([type="hidden"],[disabled]),textarea:not([disabled]),select:not([disabled]),button:not([disabled])');
      (control ?? group).focus({ preventScroll: true });
      group.scrollIntoView({ block: "center" });
    };
    const page = pages.findIndex((blocks) => blocks.some((b) => fields[b.id]));
    if (page >= 0 && page !== clampedStep) {
      setNavDir(page < clampedStep ? "backward" : "forward");
      setStepIdx(page);
      window.requestAnimationFrame(focusQuestion);
    } else {
      // The field is already mounted. Do not let a deferred focus steal the
      // next correction on this page.
      focusQuestion();
    }
  }, [clampedStep, pages]);

  const cancelAdvance = useCallback(() => {
    if (autoAdvanceTimerRef.current !== null) window.clearTimeout(autoAdvanceTimerRef.current);
    autoAdvanceTimerRef.current = null;
  }, []);

  // Submit implementation (also used for offline retry queue flush)
  const executeSubmission = useCallback(
    async (payload: QueuedSubmission): Promise<boolean> => {
      if (sending.current || previewMode || isPasswordLocked || isFormClosed || submittedResult) return false;
      sending.current = true;
      setSubmitting(true);
      setSubmitError(null);
      try {
        // Complete any checkpoint first so a fast submit can cancel its reminder.
        if (checkpoint.current) await checkpoint.current;
        const deviceTag =
          typeof window === "undefined"
            ? "desktop"
            : window.innerWidth < 768
              ? "mobile"
              : window.innerWidth < 1024
                ? "tablet"
                : "desktop";
        const enrichedHidden = {
          ...payload.hidden,
          _device: deviceTag,
          _locale: selectedLocale || "en",
        };
        const res = await shield.send(async (sh) =>
          api.post<UnifiedSubmitResult>(
            `/public/forms/${encodeURIComponent(slug)}`,
            {
              ...td7Body(slug),
              ...(partialToken.current ? { td7Resume: partialToken.current } : {}),
              answers: payload.answers,
              hidden: enrichedHidden,
              website: trap,
              elapsedMs: await formElapsedMs(payload.queuedAt - payload.elapsedMs),
              password: verifiedPassword ?? undefined,
              shield: sh ? { ...sh, hp: trap } : undefined,
            },
          ),
        );
        removeLocalKey(draftStorageKey(slug));
        removeLocalKey(queueStorageKey(slug));
        setQueued(null);
        setSubmittedResult(res);
        emitParentMessage({
          type: "multies:form:submission",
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
        if (err instanceof ApiError && err.status === 404) {
          setClosedOnServer("This form is no longer available. Check with the person who shared it.");
        } else if (err instanceof ApiError && err.code === "form_closed") {
          setClosedOnServer(err.message);
        } else if (err instanceof ApiError && err.fields && Object.keys(err.fields).length > 0) {
          setErrors(err.fields);
          revealQuestion(err.fields);
          for (const fieldId of Object.keys(err.fields)) {
            sendTelemetry(fieldId, { hasError: true });
          }
        } else {
          setSubmitError(errorMessage(err, "Could not submit your response. Try again."));
        }
        return false;
      } finally {
        sending.current = false;
        setSubmitting(false);
      }
    },
    [
      embed,
      evaluated.outcome?.id,
      evaluated.redirectUrl,
      evaluated.score,
      evaluated.variables,
      onSubmitted,
      previewMode,
      revealQuestion,
      isPasswordLocked,
      isFormClosed,
      submittedResult,
      selectedLocale,
      sendTelemetry,
      shield,
      slug,
      trap,
      verifiedPassword,
    ],
  );

  // Online / offline listeners + automatic queue retry
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleOnline = () => {
      setOnline(true);
      if (queued && !previewMode && settings.allowOfflineQueue) void executeSubmission(queued);
    };
    const handleOffline = () => setOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [executeSubmission, previewMode, queued, settings.allowOfflineQueue]);

  // Final submit handler
  const handleSubmit = useCallback(async () => {
    cancelAdvance();
    if (submitting) return;
    if (evaluated.submissionBlock) return;
    if (Object.values(uploadingBlocks).some(Boolean)) {
      setSubmitError("Wait for file uploads to finish before submitting.");
      return;
    }
    setSubmitError(null);

    const allErrors = validateScope();
    if (Object.keys(allErrors).length > 0) {
      setErrors(allErrors);
      for (const fid of Object.keys(allErrors)) {
        sendTelemetry(fid, { hasError: true });
      }
      revealQuestion(allErrors);
      return;
    }

    const sendable: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(answers)) {
      if (visibleSet.has(k) || (k.endsWith("__other") && visibleSet.has(k.slice(0, -7)))) {
        sendable[k] = v;
      }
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
        if (!writeLocalJson(queueStorageKey(slug), payload)) {
          setSubmitError("Could not save offline. Keep this page open and submit when you reconnect.");
          return;
        }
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
    cancelAdvance,
    evaluated.submissionBlock,
    evaluated.outcome,
    evaluated.redirectUrl,
    evaluated.variables,
    executeSubmission,
    mergedHidden,
    onSubmitted,
    online,
    revealQuestion,
    previewMode,
    sendTelemetry,
    settings.allowOfflineQueue,
    slug,
    submitting,
    uploadingBlocks,
    validateScope,
    visibleSet,
  ]);

  // Only the visible answers before an explicit checkpoint belong in its draft.
  // Reuse its signed token when the respondent goes back and changes a branch.
  const maybeRecordPartial = useCallback(
    (passedBlocks: FormBlockV2[]) => {
      if (previewMode || lockedProp || hasPasswordProp || isFormClosed) return;
      const point = [...passedBlocks].reverse().find((b) => b.type === "partial_submit_point");
      if (!point) return;
      if (!online) { setCheckpointFailed(true); return; }
      const draft = resumableAnswers(visibleBlocks.slice(0, visibleBlocks.indexOf(point)), answers);
      const previous = checkpoint.current;
      checkpoint.current = (async () => {
        if (previous) await previous;
        try {
          const saved = await api.post<{ resume: string }>(
            `/public/forms/${encodeURIComponent(slug)}/v2/partial`,
            { answers: draft, resume: partialToken.current }, { background: true },
          );
          partialToken.current = saved.resume;
          setCheckpointFailed(false);
        } catch {
          setCheckpointFailed(true);
        }
      })();
    },
    [answers, hasPasswordProp, isFormClosed, lockedProp, online, previewMode, slug, visibleBlocks],
  );

  // Navigation helpers
  const goNext = useCallback(() => {
    cancelAdvance();
    if (isLastStep) {
      void handleSubmit();
      return;
    }
    const stepErrors = validateScope(currentBlocks);
    if (Object.keys(stepErrors).length > 0) {
      setErrors((prev) => ({ ...prev, ...stepErrors }));
      revealQuestion(stepErrors);
      for (const fid of Object.keys(stepErrors)) {
        sendTelemetry(fid, { hasError: true });
      }
      return;
    }
    maybeRecordPartial(currentBlocks);
    setNavDir("forward");
    setStepIdx((prev) => Math.min(pages.length - 1, prev + 1));
  }, [cancelAdvance, currentBlocks, handleSubmit, isLastStep, maybeRecordPartial, pages.length, revealQuestion, sendTelemetry, validateScope]);

  const goBack = useCallback(() => {
    cancelAdvance();
    setNavDir("backward");
    setStepIdx((prev) => Math.max(0, prev - 1));
  }, [cancelAdvance]);

  const handleRetake = useCallback(() => {
    partialToken.current = null;
    checkpoint.current = null;
    setCheckpointFailed(false);
    if (!previewMode) removeLocalKey(draftStorageKey(slug));
    setAnswers({});
    setErrors({});
    setVerifiedEmails({});
    setSubmitError(null);
    setSubmittedResult(null);
    setNavDir("forward");
    setStepIdx(0);
    openedAtRef.current = Date.now();
  }, [previewMode, slug]);

  const handleSaveAndResume = useCallback(async () => {
    if (!allowResume) return;
    const encoded = encodeResumePayload(resumableAnswers(visibleBlocks, answers));
    if (!encoded) {
      setSubmitError("Could not create a resume link. Keep this page open to continue.");
      return;
    }
    const resumeUrl = `${window.location.origin}${window.location.pathname}#resume=${encoded}`;
    try {
      await navigator.clipboard.writeText(resumeUrl);
    } catch {
      setResumeFallback(resumeUrl);
      setResumeCopied(false);
      return;
    }
    setResumeFallback(null);
    setResumeCopied(true);
    if (resumeTimerRef.current !== null) {
      window.clearTimeout(resumeTimerRef.current);
    }
    resumeTimerRef.current = window.setTimeout(() => {
      setResumeCopied(false);
      resumeTimerRef.current = null;
    }, 3000);
  }, [allowResume, answers, visibleBlocks]);

  // A choice schedules before React has committed the new answer. Validate the latest step.
  const nextStep = useRef(goNext);
  useEffect(() => { nextStep.current = goNext; }, [goNext]);
  const scheduleAutoAdvance = useCallback(() => {
    if (!settings.autoAdvance || settings.layout === "page" || currentBlocks.length !== 1) return;
    cancelAdvance();
    autoAdvanceTimerRef.current = window.setTimeout(() => {
      autoAdvanceTimerRef.current = null;
      nextStep.current();
    }, reducedMotion ? 40 : 240);
  }, [cancelAdvance, currentBlocks.length, reducedMotion, settings.autoAdvance, settings.layout]);

  useEffect(() => {
    return () => {
      if (autoAdvanceTimerRef.current !== null) {
        window.clearTimeout(autoAdvanceTimerRef.current);
      }
      if (resumeTimerRef.current !== null) {
        window.clearTimeout(resumeTimerRef.current);
      }
    };
  }, []);

  // Typeform-grade keyboard parity for one_at_a_time layout
  useEffect(() => {
    if (settings.layout !== "one_at_a_time" || submittedResult || isFormClosed || isPasswordLocked || abuseOpen) return;
    const activeBlock = currentBlocks.length === 1 ? currentBlocks[0] : null;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target;
      if (e.isComposing || e.defaultPrevented || !(target instanceof HTMLElement)) return;
      if (!rootRef.current?.contains(target) && (previewMode || target !== document.body)) return;
      if (target.closest("[data-resume-controls], [role=dialog], [contenteditable=true], select")) return;
      const editable = isEditableElement(target);
      const isTextarea = target instanceof HTMLElement && target.tagName === "TEXTAREA";

      // With a conditional block, keep navigating until the explanation is visible.
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        if (evaluated.submissionBlock) goNext();
        else void handleSubmit();
        return;
      }

      // Shift+Enter goes back (unless inside textarea where Shift+Enter inserts newline)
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

      if (editable || !activeBlock) return;

      const keyUpper = e.key.toUpperCase();

      // Y / N for yes_no
      if (activeBlock.type === "yes_no" && (keyUpper === "Y" || keyUpper === "N")) {
        e.preventDefault();
        setAnswer(activeBlock.id, keyUpper === "Y" ? "yes" : "no");
        scheduleAutoAdvance();
        return;
      }

      // A-Z for choice blocks (matching deterministic shuffle order if randomizeOptions is enabled)
      if (
        (activeBlock.type === "select" ||
          activeBlock.type === "multiselect" ||
          activeBlock.type === "picture_choice") &&
        /^[A-Z]$/.test(keyUpper)
      ) {
        const hiddenOpts = new Set(evaluated.hiddenChoices[activeBlock.id] ?? []);
        const filtered = (activeBlock.options ?? []).filter((o) => !hiddenOpts.has(o.id));
        const opts = activeBlock.randomizeOptions
          ? deterministicShuffle(filtered, `${sessionSeed}:${activeBlock.id}`)
          : filtered;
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
    abuseOpen,
    isPasswordLocked,
    previewMode,
    currentBlocks,
    evaluated.hiddenChoices,
    evaluated.submissionBlock,
    goBack,
    goNext,
    handleSubmit,
    isFormClosed,
    scheduleAutoAdvance,
    sessionSeed,
    setAnswer,
    settings.layout,
    submittedResult,
  ]);

  // Chat layout scroll to latest message
  useEffect(() => {
    if (settings.layout !== "chat") return;
    chatEndRef.current?.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "end" });
  }, [clampedStep, reducedMotion, settings.layout, submittedResult]);

  // Embed SDK postMessage bridge aligned with forms-embed-script.ts
  useEffect(() => {
    emitParentMessage({
      type: "multies:form:load",
      slug,
      title: effectiveDef.title,
      layout: settings.layout,
    });
  }, [effectiveDef.title, settings.layout, slug]);

  useEffect(() => {
    emitParentMessage({
      type: "multies:form:page-navigation",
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
        emitParentMessage({ type: "multies:form:height", slug, height });
      }
    };
    emitHeight();
    const ro = new ResizeObserver(emitHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, [slug]);

  // Mobile Chrome shrinks the visual viewport, but not the layout viewport,
  // when the keyboard opens. Keep the active control above the keyboard.
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    let frame = 0;
    const adjust = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const active = document.activeElement;
        if (!(active instanceof HTMLElement) || !rootRef.current?.contains(active) ||
            !active.matches("input, textarea, [contenteditable=true]")) return;
        const bottom = viewport.offsetTop + viewport.height;
        if (bottom >= window.innerHeight - 80) return;
        const overflow = active.getBoundingClientRect().bottom + 20 - bottom;
        if (overflow <= 0) return;
        const scroller = active.closest('[data-testid="form-studio-full-preview"]');
        (scroller ?? window).scrollBy({ top: overflow, behavior: "instant" });
      });
    };
    viewport.addEventListener("resize", adjust);
    return () => { viewport.removeEventListener("resize", adjust); cancelAnimationFrame(frame); };
  }, []);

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

  // Scoped custom CSS
  const scopedCustomCss = useMemo(
    () => buildScopedCustomCss(slug, theme.customCss),
    [slug, theme.customCss],
  );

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
  const visibleQuestions = visibleBlocks.filter((b) => b.type !== "hidden" && isInputBlock(b.type));
  const answeredQuestions = visibleQuestions.filter((b) => answerForProgress(answers[b.id])).length;
  const steppedProgress = pages.length > 1;
  const progressMax = steppedProgress ? pages.length : visibleQuestions.length;
  const progressDone = steppedProgress ? clampedStep + 1 : answeredQuestions;
  const progressPct = progressMax > 0 ? Math.round((progressDone / progressMax) * 100) : 0;
  const progressLabel = steppedProgress ? `Step ${progressDone} of ${progressMax}` : `${progressDone} of ${progressMax} questions answered`;
  const showProgress = settings.showProgressBar && !submittedResult && !isFormClosed && !isPasswordLocked && progressMax > 0;

  const surface = theme.surface ?? "minimal_doc";
  const backdropUrl = safeMediaUrl(theme.backdropImageUrl);
  const coverUrl = !urlOptions.hideHeaders ? safeMediaUrl(theme.coverImageUrl) : null;
  const logoUrl = !urlOptions.hideHeaders ? safeMediaUrl(theme.logoUrl) : null;
  const coverHeightPx =
    theme.coverHeight && COVER_HEIGHT_MAP[theme.coverHeight]
      ? COVER_HEIGHT_MAP[theme.coverHeight]
      : Math.max(80, Math.min(480, theme.coverHeightPx ?? 200));
  const isSplit = surface === "split_left" || surface === "split_right";
  const isTypeformLayout = settings.layout === "one_at_a_time";
  const isTypeformStage = isTypeformLayout && surface === "minimal_doc";
  const isPageMinimal = settings.layout === "page" && surface === "minimal_doc";
  const isLightSurface = isLightHexColor(
    isTypeformStage ? theme.backgroundColor : theme.cardColor || theme.backgroundColor,
  );

  const effectiveButtonWidthMode =
    theme.buttonWidthMode ?? (theme.buttonAlign === "full" ? "full" : "auto");
  const primaryCtaGeom = resolveCtaGeometry({
    buttonStyle: theme.buttonStyle,
    buttonVariant: theme.buttonVariant as "solid" | "outline" | "ghost" | "soft" | undefined,
    buttonHeight: theme.buttonHeight,
    buttonWidthMode: effectiveButtonWidthMode,
    buttonFontSize: theme.buttonFontSize,
    accentColor: theme.accentColor,
    accentTextColor: theme.accentTextColor,
  });
  const primaryCta = { shapeClass: primaryCtaGeom.className, style: primaryCtaGeom.style };

  // Resolve active step stage media for Typeform Experience-Mode (split_left, split_right, backdrop, wallpaper)
  const activeStepPrimaryBlock =
    isTypeformStage && !submittedResult && !isFormClosed && !isPasswordLocked
      ? currentBlocks[0] ?? null
      : null;
  const stageMediaUrl =
    activeStepPrimaryBlock &&
    activeStepPrimaryBlock.type !== "image" &&
    activeStepPrimaryBlock.type !== "embed_media"
      ? resolveBlockMediaUrl(activeStepPrimaryBlock)
      : null;
  const stageMediaLayout = stageMediaUrl ? (activeStepPrimaryBlock?.mediaLayout ?? "inline") : null;
  const isStageFullMediaLayout = Boolean(
    stageMediaUrl &&
      (stageMediaLayout === "split_left" ||
        stageMediaLayout === "split_right" ||
        stageMediaLayout === "backdrop" ||
        stageMediaLayout === "wallpaper"),
  );
  const stageMediaFocal = resolveFocalPointPosition(activeStepPrimaryBlock?.mediaFocalPoint);
  const stageMediaBrightnessFilter =
    typeof activeStepPrimaryBlock?.mediaBrightness === "number" &&
    Number.isFinite(activeStepPrimaryBlock.mediaBrightness)
      ? `brightness(${(0.55 + (Math.max(0, Math.min(100, activeStepPrimaryBlock.mediaBrightness)) / 100) * 0.55).toFixed(2)})`
      : undefined;
  const stageBackdropScrim =
    stageMediaLayout === "backdrop" ? computeBackdropScrim(activeStepPrimaryBlock?.mediaBrightness) : null;

  // Resolve end screen / outcome on submission
  const matchedOutcome = submittedResult?.outcome ?? evaluated.outcome;
  const matchedEndScreen = useMemo(() => {
    if (matchedOutcome?.endScreenBlockId) {
      const found = endScreens.find((b) => b.id === matchedOutcome.endScreenBlockId);
      if (found) return found;
    }
    return endScreens[0] ?? null;
  }, [endScreens, matchedOutcome]);

  const stepAnimationStyle: CSSProperties | undefined = useMemo(() => {
    if (reducedMotion || theme.motion === "none") return undefined;
    if (theme.motion === "kinetic") {
      return {
        animation: `${navDir === "backward" ? "multiesStepBackward" : "multiesStepForward"} 220ms cubic-bezier(0.22, 1, 0.36, 1) both`,
      };
    }
    return {
      animation: `${navDir === "backward" ? "multiesStepBackwardSubtle" : "multiesStepForwardSubtle"} 220ms cubic-bezier(0.22, 1, 0.36, 1) both`,
    };
  }, [navDir, reducedMotion, theme.motion]);

  const cardStyle: CSSProperties = {
    backgroundColor: urlOptions.transparentBackground ? "transparent" : theme.cardColor,
    color: theme.textColor,
    borderRadius: `${radiusPx}px`,
  };

  const renderField = (
    block: FormBlockV2,
    opts: {
      onContinue?: () => void;
      stageVariant: "typeform" | "document";
      questionNumber?: number;
      autoFocus?: boolean;
      suppressStageMedia?: boolean;
    },
  ) => (
    <FormBlockField
      key={block.id}
      slug={slug}
      block={block.type === "partial_submit_point" && !hasPasswordProp && !lockedProp && !isLastStep
        ? { ...block, label: `${block.label || "Progress checkpoint"}. Continuing saves the answers above with the form owner.${settings.partialReminderDelayMinutes ? " You may receive a reminder by email." : ""}` }
        : block}
      allBlocks={effectiveDef.blocks}
      value={answers[block.id]}
      otherValue={typeof answers[`${block.id}__other`] === "string" ? String(answers[`${block.id}__other`]) : undefined}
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
      submitCount={submitCount}
      stageVariant={opts.stageVariant}
      questionNumber={opts.questionNumber}
      autoFocus={opts.autoFocus}
      buttonStyle={theme.buttonStyle}
      buttonVariant={theme.buttonVariant as "solid" | "outline" | "ghost" | "soft" | undefined}
      buttonHeight={theme.buttonHeight}
      buttonWidthMode={effectiveButtonWidthMode}
      buttonFontSize={theme.buttonFontSize}
      suppressStageMedia={opts.suppressStageMedia}
      shuffleSeed={sessionSeed}
      verifiedEmail={verifiedEmails[block.id] ?? null}
      disabled={submitting}
      previewMode={previewMode}
      onChange={(nextVal) => setAnswer(block.id, nextVal)}
      onOtherChange={(nextText) => setOtherAnswer(block.id, nextText)}
      onAutoAdvance={scheduleAutoAdvance}
      onActionContinue={opts.onContinue}
      onFocusField={handleFocusField}
      onBlurField={handleBlurField}
      onUploadingChange={handleUploadingChange}
      onEmailVerified={handleEmailVerified}
    />
  );

  const showAbuseReport = settings.enableAbuseReport !== false && !previewMode && Boolean(slug);

  const blocked = isLastStep && evaluated.submissionBlock;
  const blockingQuestion = blocked && visibleBlocks.find(b => b.id === blocked.sourceId && isInputBlock(b.type));
  const submissionNotice = blocked && (
    <div role="status" data-testid="v2-submit-blocked" className="min-w-0 flex-1 basis-full rounded-lg border border-current/20 px-4 py-3 text-sm [overflow-wrap:anywhere]">
      <p>{blocked.message}</p>
      {blockingQuestion && (
        <button type="button" className="mt-1 min-h-11 text-start font-semibold underline underline-offset-4"
          aria-label={blockingQuestion.label ? `Review answer to “${blockingQuestion.label}”` : "Review answer"}
          onClick={() => {
            cancelAdvance();
            revealQuestion({ [blockingQuestion.id]: blocked.message });
          }}>
          Review answer
        </button>
      )}
    </div>
  );

  const handleSubmitAbuse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (abuseSubmitting || !slug) return;
    setAbuseSubmitting(true);
    setAbuseError(null);
    try {
      await api.post(`/public/forms/${encodeURIComponent(slug)}/v2/report-abuse`, {
        reason: abuseReason,
        details: abuseDetails.trim() || undefined,
      });
      setAbuseSubmitted(true);
    } catch (err) {
      setAbuseError(errorMessage(err, "Could not send your report right now. Try again."));
    } finally {
      setAbuseSubmitting(false);
    }
  };

  const renderAbuseReportButton = () => {
    if (!showAbuseReport) return null;
    return (
      <button
        type="button"
        onClick={() => {
          setAbuseSubmitted(false);
          setAbuseError(null);
          setAbuseOpen(true);
        }}
        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] opacity-55 transition-opacity hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        data-testid="v2-report-abuse-btn"
      >
        <IconFlag className="h-3 w-3" aria-hidden="true" />
        Report abuse
      </button>
    );
  };

  const renderClosedView = () => (
    <div className="space-y-4 py-10 text-center" data-testid="v2-form-closed">
      {logoUrl && (
        <img
          src={logoUrl}
          alt={workspaceName ? `${workspaceName} logo` : "Form logo"}
          className="mx-auto h-14 w-14 rounded-xl object-cover shadow-sm"
        />
      )}
      <div
        className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full"
        style={{
          backgroundColor: `color-mix(in srgb, ${theme.accentColor} 14%, transparent)`,
          color: theme.accentColor,
        }}
      >
        <IconLock className="h-5 w-5" aria-hidden="true" />
      </div>
      {!urlOptions.hideHeaders && <h1 className="text-2xl font-semibold tracking-tight">{formTitle}</h1>}
      <p className="mx-auto max-w-prose whitespace-pre-wrap text-[15px] leading-relaxed opacity-75" role="status">
        {closedOnServer || settings.closedMessage?.trim() || "This form is no longer accepting responses."}
      </p>
    </div>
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
        <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h2>
        <p className="mx-auto max-w-prose whitespace-pre-wrap text-[15px] leading-relaxed opacity-75">{body}</p>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-3">
          {ctaHref && (
            <a
              href={ctaHref}
              target="_blank"
              rel="noopener noreferrer"
              className={`inline-flex items-center gap-1.5 text-[14px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${primaryCta.shapeClass}`}
              style={primaryCta.style}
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
          <button
            type="button"
            onClick={handleRetake}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-line px-4 text-[13.5px] font-medium opacity-80 transition-opacity hover:bg-hover hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            data-testid="v2-retake-btn"
          >
            <IconRotate className="h-3.5 w-3.5" aria-hidden="true" />
            Start again
          </button>
        </div>
      </div>
    );
  };

  const renderSaveResumeButton = () => {
    if (!allowResume || submittedResult || isFormClosed || isWelcomeOnly) {
      return null;
    }
    return (
      <div data-resume-controls="" className="max-w-xs text-[12px]">
      <button
        type="button"
        onClick={() => void handleSaveAndResume()}
        className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[12.5px] opacity-65 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        data-testid="v2-save-resume-btn"
      >
        <IconBookmark className="h-3.5 w-3.5" aria-hidden="true" />
        {resumeCopied ? "Resume link copied" : "Save and resume later"}
      </button>
      <p>Keep this link private. It contains your answers, except files, signatures and payments.</p>
      {resumeFallback && <label className="mt-1 block" role="status">Copy your private resume link
        <input readOnly value={resumeFallback} onFocus={(e) => e.target.select()} className="block w-full rounded border p-2 text-base" />
      </label>}
      </div>
    );
  };

  const renderLocaleSwitcher = () => {
    if (availableLocales.length === 0) return null;
    return (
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
    );
  };

  const renderBanners = () => (
    <>
      {checkpointFailed && !submittedResult && <p role="alert" className="mb-4 text-sm text-warn">Progress could not be saved. Keep this page open to finish your response.</p>}
      {(!online || queued) && (
        <div
          role="status"
          className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-warn-soft px-3.5 py-2.5 text-[13px] text-warn"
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
          className="mb-5 rounded-[6px] bg-[#fdeceb] px-3.5 py-2.5 text-[13px] font-medium text-[#b42318]"
          data-testid="v2-submit-error"
        >
          {submitError}
        </div>
      )}
    </>
  );

  const handleUnlockForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passwordInput.trim() || unlocking) return;
    setUnlocking(true);
    setPasswordError(null);
    try {
      const res = await api.post<{
        definition: FormDefinitionV2;
        translations?: FormTranslationsMap;
      }>(`/public/forms/${encodeURIComponent(slug)}/v2/access`, {
        password: passwordInput,
      });
      setUnlockedDef(res.definition);
      if (res.translations) setUnlockedTranslations(res.translations);
      setVerifiedPassword(passwordInput);
      onUnlocked?.({
        definition: res.definition,
        translations: res.translations,
        password: passwordInput,
      });
    } catch (err) {
      setPasswordError(errorMessage(err, "Incorrect password. Please try again."));
    } finally {
      setUnlocking(false);
    }
  };

  const renderFormBody = () => {
    if (submittedResult) return renderCompletedView();
    if (isFormClosed) return renderClosedView();
    if (isPasswordLocked) {
      return (
        <form
          onSubmit={(e) => void handleUnlockForm(e)}
          className="mx-auto max-w-md space-y-5 py-10"
          data-testid="v2-password-gate"
        >
          <div className="space-y-1.5">
            <h2 className="text-2xl font-bold tracking-tight">
              {activeDefinition.title || "Protected form"}
            </h2>
            <p className="text-sm opacity-75">
              Enter the password shared by the form owner to continue.
            </p>
          </div>
          {passwordError && (
            <div
              role="alert"
              className="rounded-[6px] bg-[#fdeceb] px-3.5 py-2.5 text-[13px] font-medium text-[#b42318]"
              data-testid="v2-password-error"
            >
              {passwordError}
            </div>
          )}
          <input
            type="password"
            value={passwordInput}
            onChange={(e) => setPasswordInput(e.target.value)}
            placeholder="Enter password..."
            aria-label="Form password"
            autoFocus
            className="w-full border-0 border-b-2 bg-transparent py-2.5 text-lg outline-none"
            style={{ borderColor: theme.accentColor }}
            data-testid="v2-password-input"
          />
          <button
            type="submit"
            disabled={unlocking || !passwordInput.trim()}
            className={`inline-flex items-center justify-center gap-2 text-[14.5px] font-semibold shadow-sm transition-opacity hover:opacity-95 disabled:opacity-50 ${primaryCta.shapeClass}`}
            style={primaryCta.style}
            data-testid="v2-password-submit"
          >
            {unlocking ? "Checking..." : "Open form"}
            <IconArrowRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </form>
      );
    }
    // Chat conversational layout
    if (settings.layout === "chat") {
      const historySteps = pages.slice(0, clampedStep);
      const activeBlock = currentBlocks[0];
      return (
        <div className="space-y-4" data-testid="v2-layout-chat">
          <div className="space-y-3" aria-live="polite">
            {!urlOptions.hideHeaders && (
              <div className="max-w-[85%] rounded-2xl rounded-ts-sm border border-line bg-bg px-4 py-3 text-[14px]">
                <div className="font-semibold">{formTitle}</div>
                {formDescription && <p className="mt-1 opacity-80">{formDescription}</p>}
              </div>
            )}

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
                      onClick={() => {
                        setNavDir("backward");
                        setStepIdx(idx);
                      }}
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
                className={`rounded-2xl border border-line p-4 ${reducedMotion ? "" : "animate-fade-in"}`}
                style={{ backgroundColor: urlOptions.transparentBackground ? "transparent" : theme.cardColor }}
              >
                {renderField(activeBlock, {
                  onContinue: activeBlock.type === "welcome_screen" ? goNext : undefined,
                  stageVariant: "document",
                })}
                {activeBlock.type !== "welcome_screen" && (
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                    {submissionNotice}
                    {clampedStep > 0 ? (
                      <button
                        type="button"
                        onClick={goBack}
                        className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-line px-3.5 text-[13.5px] font-medium hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                        data-testid="v2-back-btn"
                      >
                        <IconArrowLeft className="h-4 w-4" aria-hidden="true" />
                        Back
                      </button>
                    ) : (
                      <span />
                    )}
                    {!blocked && <button
                      type="button"
                      disabled={submitting}
                      onClick={goNext}
                      className={`inline-flex items-center gap-1.5 text-[14px] font-medium disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${primaryCta.shapeClass}`}
                      style={primaryCta.style}
                      data-testid={isLastStep ? "v2-submit-btn" : "v2-next-btn"}
                    >
                      {submitting ? "Sending..." : isLastStep ? settings.submitButtonText?.trim() || "Submit" : "Send"}
                      {!isLastStep && <IconArrowRight className="h-4 w-4" aria-hidden="true" />}
                    </button>}
                  </div>
                )}
              </div>
            )}
            <div ref={chatEndRef} />
          </div>
          {renderSaveResumeButton() && <div className="pt-1">{renderSaveResumeButton()}</div>}
        </div>
      );
    }

    // Typeform-grade one-at-a-time layout
    if (isTypeformLayout) {
      const primaryBlock = currentBlocks[0];
      const stepKey = `${clampedStep}-${primaryBlock?.id ?? "step"}`;
      const isTextareaPrimary = currentBlocks.length === 1 && primaryBlock?.type === "textarea";
      const okLabel = submitting
        ? "Sending..."
        : isLastStep
          ? settings.submitButtonText?.trim() || "Submit"
          : primaryBlock?.type === "statement" && primaryBlock.buttonLabel
            ? primaryBlock.buttonLabel
            : "OK";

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
          <div key={stepKey} style={stepAnimationStyle} className="space-y-7">
            {currentBlocks.map((blk, idx) =>
              renderField(blk, {
                onContinue: blk.type === "welcome_screen" ? goNext : undefined,
                stageVariant: "typeform",
                questionNumber: questionNumbers.get(blk.id),
                autoFocus: idx === (primaryBlock?.type === "question_group" ? 1 : 0) && (!previewMode || clampedStep > 0),
                suppressStageMedia: idx === 0 && isStageFullMediaLayout,
              }),
            )}
          </div>

          {!isWelcomeOnly && (
            <div className="flex flex-wrap items-center gap-3.5 pt-2">
              {submissionNotice || <button
                type="submit"
                disabled={submitting}
                className={`inline-flex items-center gap-2 text-[15px] font-semibold shadow-sm transition-opacity hover:opacity-95 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${primaryCta.shapeClass}`}
                style={primaryCta.style}
                data-testid={isLastStep ? "v2-submit-btn" : "v2-next-btn"}
              >
                <span>{okLabel}</span>
                {!submitting && !isLastStep && <IconCheck className="h-4 w-4" aria-hidden="true" />}
              </button>}

              {!blocked && effectiveButtonWidthMode !== "full" && (
                <span className="hidden items-center gap-1 text-[12.5px] opacity-60 sm:inline-flex">
                  <span>press</span>
                  <strong className="font-semibold">{isTextareaPrimary ? "Ctrl + Enter" : "Enter"}</strong>
                  <span aria-hidden="true">&#8629;</span>
                </span>
              )}

              {renderSaveResumeButton() && <div className="ms-auto">{renderSaveResumeButton()}</div>}
            </div>
          )}
        </form>
      );
    }

    // Tally-grade page / multi-page document sheet layout
    const documentRows = groupBlocksIntoRows(currentBlocks);
    const buttonAlign = theme.buttonAlign ?? "start";
    const hasBackButton = pages.length > 1 && clampedStep > 0;
    const footerAlignClass =
      hasBackButton
        ? "flex flex-wrap items-center justify-between gap-3 pt-4"
        : buttonAlign === "center"
          ? "flex flex-col items-center gap-3 pt-4"
          : buttonAlign === "full"
            ? "flex flex-col gap-3 pt-4"
            : "flex flex-wrap items-center justify-between gap-3 pt-4";

    const issues = currentBlocks.filter(block => errors[block.id]);
    return (
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          goNext();
        }}
        className="space-y-8"
        data-testid="v2-layout-page"
      >
        {!isWelcomeOnly && !urlOptions.hideHeaders && (
          <div className="space-y-3">
            {logoUrl && (
              <img
                src={logoUrl}
                alt={workspaceName ? `${workspaceName} logo` : "Form logo"}
                className={`h-16 w-16 rounded-2xl border-4 object-cover shadow-md sm:h-20 sm:w-20 ${
                  coverUrl ? "relative z-10 -mt-10" : ""
                }`}
                style={{ borderColor: urlOptions.transparentBackground ? "transparent" : theme.cardColor || theme.backgroundColor }}
              />
            )}
            {workspaceName && !logoUrl && (
              <p className="text-[13px] font-medium tracking-wide opacity-60">{workspaceName}</p>
            )}
            <h1 className="text-3xl font-extrabold leading-[1.15] tracking-tight sm:text-[38px]">{formTitle}</h1>
            {formDescription && (
              <p className="whitespace-pre-wrap text-[15.5px] leading-relaxed opacity-75">{formDescription}</p>
            )}
          </div>
        )}

        {issues.length > 0 && (
          <div className="rounded-xl border border-bad/35 bg-bad-soft px-4 py-3 text-sm text-bad" data-testid="form-error-summary">
            <p role="status" className="font-semibold">
              {issues.length === 1 ? "1 question needs attention" : `${issues.length} questions need attention`}
            </p>
            <ul className="mt-1 max-h-[30dvh] overflow-y-auto">
              {issues.map(block => (
                <li key={block.id}>
                  <button type="button" className="min-h-11 w-full break-words py-2 text-left underline underline-offset-4"
                    onClick={() => revealQuestion({ [block.id]: errors[block.id] })}>
                    {block.label || errors[block.id]}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="space-y-7">
          {documentRows.map((row) =>
            row.columnGroupId && row.blocks.length > 1 ? (
              <div key={row.key} className="grid grid-cols-1 gap-5 md:grid-cols-2">
                {row.blocks.map((block) => (
                  <div key={block.id} className={block.columnSpan === 2 ? "md:col-span-2" : ""}>
                    {renderField(block, {
                      onContinue: block.type === "welcome_screen" ? goNext : undefined,
                      stageVariant: "document",
                    })}
                  </div>
                ))}
              </div>
            ) : (
              row.blocks.map((block) =>
                renderField(block, {
                  onContinue: block.type === "welcome_screen" ? goNext : undefined,
                  stageVariant: "document",
                }),
              )
            ),
          )}
        </div>

        {!isWelcomeOnly && (
          <div className={footerAlignClass}>
            {submissionNotice}
            {hasBackButton && (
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
            )}
            {!blocked && <button
              type="submit"
              disabled={submitting}
              className={`inline-flex items-center justify-center gap-2 text-[14.5px] font-semibold shadow-sm transition-opacity hover:opacity-95 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                primaryCta.shapeClass
              } ${!hasBackButton && (buttonAlign === "full" || effectiveButtonWidthMode === "full") ? "w-full" : ""}`}
              style={primaryCta.style}
              data-testid={isLastStep ? "v2-submit-btn" : "v2-next-btn"}
            >
              {submitting ? "Submitting..." : isLastStep ? (settings.submitButtonText?.trim() || "Submit") : "Continue"}
              {!isLastStep && <IconArrowRight className="h-4 w-4" aria-hidden="true" />}
            </button>}
            {renderSaveResumeButton()}
          </div>
        )}
      </form>
    );
  };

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

  // Clean hairline 2px top progress bar pinned flush to top
  const renderTopEdgeProgressBar = () => {
    if (!isTypeformLayout || !showProgress) {
      return null;
    }
    const posClass = !embed && !previewMode ? "fixed top-0 inset-x-0 z-30" : "sticky top-0 inset-x-0 z-20";
    return (
      <div
        className={`${posClass} h-1 w-full overflow-hidden`}
        style={{ backgroundColor: `color-mix(in srgb, ${theme.accentColor} 18%, transparent)` }}
        role="progressbar"
        aria-label="Form progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progressPct}
        aria-valuetext={progressLabel}
      >
        <div
          className={reducedMotion ? "h-full" : "h-full transition-[width] duration-300 ease-out"}
          style={{ width: `${progressPct}%`, backgroundColor: theme.accentColor }}
        />
      </div>
    );
  };

  // Quiet bottom-left abuse link for Typeform mode (balances docked stepper on bottom-right)
  const renderDockedAbuseCorner = () => {
    if (!isTypeformLayout || !showAbuseReport) return null;
    const posClass = !embed && !previewMode ? "fixed bottom-5 start-5 z-20" : "absolute bottom-4 start-4 z-20";
    return <div className={posClass}>{renderAbuseReportButton()}</div>;
  };

  // Docked bottom-right [▲ | ▼] joined chevron capsule for Typeform mode
  const renderDockedStepper = () => {
    if (!isTypeformLayout || submittedResult || isFormClosed || isWelcomeOnly) return null;
    const posClass = !embed && !previewMode ? "fixed bottom-5 right-5 z-20" : "absolute bottom-4 right-4 z-20";
    return (
      <div className={`${posClass} flex items-center gap-2.5`}>
        {settings.showMultiesBranding && !embed && (
          <div className="hidden items-center gap-1.5 rounded-[6px] border border-line bg-surface/90 px-2.5 py-1.5 text-[11.5px] opacity-75 backdrop-blur-sm sm:inline-flex">
            <span>Form by</span>
            <Logo className="h-3.5" />
          </div>
        )}
        <div
          className="inline-flex items-center overflow-hidden rounded-[6px] shadow-sm"
          style={{ backgroundColor: theme.accentColor, color: theme.accentTextColor }}
        >
          <button
            type="button"
            disabled={clampedStep === 0 || submitting}
            onClick={goBack}
            aria-label="Previous question"
            className="inline-flex h-9 w-9 items-center justify-center transition-opacity hover:opacity-90 disabled:opacity-35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white"
            data-testid="v2-back-btn"
          >
            <IconChevronUp className="h-4 w-4" aria-hidden="true" />
          </button>
          <span
            aria-hidden="true"
            className="h-5 w-px opacity-25"
            style={{ backgroundColor: theme.accentTextColor }}
          />
          <button
            type="button"
            disabled={submitting || !!blocked}
            onClick={goNext}
            aria-label="Next question"
            className="inline-flex h-9 w-9 items-center justify-center transition-opacity hover:opacity-90 disabled:opacity-35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white"
          >
            <IconChevronDown className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  };

  // Standard card container for non-stage layouts (floating_card, full_bleed, split, chat)
  const mainCard = (
    <div
      className={
        surface === "minimal_doc"
          ? "w-full overflow-hidden p-5 sm:p-8"
          : "w-full overflow-hidden border border-line shadow-e2"
      }
      style={cardStyle}
    >
      {settings.layout === "page" && coverUrl && surface !== "minimal_doc" && (
        <img
          src={coverUrl}
          alt={formTitle}
          className="w-full object-cover"
          style={{ height: `${coverHeightPx}px` }}
        />
      )}

      <div className={surface === "minimal_doc" ? "" : "p-5 sm:p-8"}>
        {/* Top utility row: language switcher + non-typeform progress bar */}
        {(availableLocales.length > 0 ||
          (!isTypeformLayout && showProgress)) && (
          <div className="mb-5 space-y-2.5">
            {availableLocales.length > 0 && <div className="flex justify-end">{renderLocaleSwitcher()}</div>}
            {!isTypeformLayout && showProgress && (
              <div
                className="h-1.5 w-full overflow-hidden rounded-full bg-fill"
                role="progressbar"
                aria-label="Form progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progressPct}
                aria-valuetext={progressLabel}
              >
                <div
                  className={reducedMotion ? "h-full" : "h-full transition-[width] duration-200"}
                  style={{ width: `${progressPct}%`, backgroundColor: theme.accentColor }}
                />
              </div>
            )}
          </div>
        )}

        {renderBanners()}
        {renderFormBody()}

        {((settings.showMultiesBranding && !embed && !isTypeformLayout) || (showAbuseReport && !isTypeformLayout)) && (
          <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4 text-[12px]">
            {settings.showMultiesBranding && !embed ? (
              <div className="flex items-center gap-2 opacity-65">
                <span>Form by</span>
                <Logo className="h-4" />
              </div>
            ) : (
              <span />
            )}
            {renderAbuseReportButton()}
          </div>
        )}
      </div>
    </div>
  );

  const rootBgColor = urlOptions.transparentBackground ? "transparent" : theme.backgroundColor;

  const questions = previewMode && onEditQuestion
    ? effectiveDef.blocks.filter(b => isInputBlock(b.type) && b.type !== "hidden")
    : [];
  const shown = questions.filter(b => visibleSet.has(b.id));
  const complete = shown.filter(b => {
    const value = answers[b.id];
    return Array.isArray(value) ? value.length > 0 : value != null && String(value).trim() !== "";
  }).length;

  return (
    <>
    {!!questions.length && onEditQuestion && <details data-testid="preview-path" className="border-b border-line bg-surface text-sm text-fg">
      <summary className="min-h-11 cursor-pointer px-4 py-3 font-medium hover:bg-hover">
        Test path <span aria-live="polite" className="ml-2 text-xs font-normal text-muted">{complete} of {shown.length} answered · {questions.length - shown.length} skipped{evaluated.submissionBlock && " · Submit hidden"}</span>
      </summary>
      <div className="max-h-[36dvh] overflow-auto border-t border-line px-4">
        {questions.map(b => {
          const label = b.label || b.ref || b.id;
          const skip = !visibleSet.has(b.id);
          return <div key={b.id} className="flex min-h-11 items-center gap-3 border-b border-line last:border-0">
            <div className="min-w-0 flex-1 py-2 [overflow-wrap:anywhere]">
              <p className={skip ? "text-muted" : "font-medium"}>{label}</p>
              <p className="text-xs text-muted">{skip ? "Skipped by logic" : requiredSet.has(b.id) ? "Required" : "Optional"}
                {!skip && !!errors[b.id] && <span className="text-bad"> · {errors[b.id]}</span>}</p>
            </div>
            <button type="button" className="min-h-11 px-2 font-medium text-brand hover:underline"
              aria-label={`Edit ${label}`} onClick={() => onEditQuestion(b.id)}>Edit</button>
          </div>;
        })}
      </div>
    </details>}
    <div
      ref={rootRef}
      dir={isRtl ? "rtl" : "ltr"}
      data-multies-form-root={slug}
      data-theme={isLightSurface ? "light" : "dark"}
      data-testid="unified-form-renderer"
      data-surface={surface}
      data-layout={settings.layout}
      className={`relative w-full ${
        embed
          ? urlOptions.fullScreenMobile
            ? "p-2 sm:p-4 max-sm:min-h-dvh max-sm:p-0"
            : "p-2 sm:p-4"
          : previewMode
            ? "min-h-[540px]"
            : "min-h-dvh"
      }`}
      style={{
        ...surfaceThemeVars,
        backgroundColor: rootBgColor,
        color: theme.textColor,
        fontFamily,
        ...(surface === "full_bleed" && backdropUrl && !urlOptions.transparentBackground
          ? {
              backgroundImage: `linear-gradient(rgb(0 0 0 / 0.35), rgb(0 0 0 / 0.35)), url("${backdropUrl}")`,
              backgroundSize: "cover",
              backgroundPosition: "center",
            }
          : {}),
      }}
    >
      <style>{STEP_MOTION_CSS}</style>
      {scopedCustomCss && <style data-testid="v2-custom-css">{scopedCustomCss}</style>}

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

      {/* Submit still sends the trap value for every layout, including chat. */}
      <input hidden aria-hidden="true" style={{ display: "none" }} tabIndex={-1} autoComplete="off" value={trap} onChange={(e) => setTrap(e.target.value)} name="website" />
      {renderTopEdgeProgressBar()}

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
            <div className="flex items-center gap-2.5 text-sm font-medium opacity-90">
              {logoUrl && <img src={logoUrl} alt="" className="max-h-9 rounded-md object-contain" />}
              <span>{workspaceName || "Multies Forms"}</span>
            </div>
            <div className="space-y-2">
              {!urlOptions.hideHeaders && <h2 className="text-3xl font-semibold tracking-tight">{formTitle}</h2>}
              {!urlOptions.hideHeaders && formDescription && (
                <p className="max-w-md text-[15px] opacity-90">{formDescription}</p>
              )}
            </div>
            <div className="text-xs opacity-75">
              {estimatedSeconds ? formatSmartTimeEstimate(estimatedSeconds) : ""}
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
      ) : isTypeformStage ? (
        /* True full-viewport Experience-Mode Typeform stage with 6 per-question media layouts */
        <div
          className={`relative flex w-full flex-col ${
            !embed && !previewMode ? "min-h-dvh" : previewMode ? "min-h-[340px] sm:min-h-[540px]" : "min-h-[540px]"
          }`}
          data-media-layout={stageMediaLayout ?? undefined}
          style={stageBackdropScrim ? stageBackdropScrim.surfaceStyle : undefined}
        >
          {/* Full-bleed Backdrop or Wallpaper ambient layer */}
          {stageMediaUrl && (stageMediaLayout === "backdrop" || stageMediaLayout === "wallpaper") && (
            <>
              <img
                src={stageMediaUrl}
                alt=""
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 h-full w-full object-cover"
                style={{
                  objectPosition: stageMediaFocal,
                  filter: stageBackdropScrim ? stageBackdropScrim.imageFilter : stageMediaBrightnessFilter,
                }}
              />
              {stageBackdropScrim && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0"
                  style={{ backgroundImage: stageBackdropScrim.overlayCss }}
                />
              )}
            </>
          )}

          {(!urlOptions.hideHeaders && (logoUrl || workspaceName)) || availableLocales.length > 0 ? (
            <header className="relative z-10 flex items-center justify-between gap-4 px-6 pt-5 sm:px-10 sm:pt-6">
              <div className="flex items-center gap-2.5">
                {!urlOptions.hideHeaders && logoUrl ? (
                  <img
                    src={logoUrl}
                    alt={workspaceName ? `${workspaceName} logo` : "Form logo"}
                    className="max-h-9 rounded-md object-contain"
                  />
                ) : !urlOptions.hideHeaders && workspaceName ? (
                  <span className="text-[13px] font-medium opacity-65">{workspaceName}</span>
                ) : null}
              </div>
              <div>{renderLocaleSwitcher()}</div>
            </header>
          ) : null}

          {stageMediaUrl && (stageMediaLayout === "split_left" || stageMediaLayout === "split_right") ? (
            <div className="relative z-10 grid flex-1 grid-cols-1 lg:min-h-[420px] lg:grid-cols-2">
              <div
                className={`relative h-56 w-full overflow-hidden bg-bg sm:h-72 lg:h-auto lg:min-h-[420px] ${
                  stageMediaLayout === "split_right" ? "lg:order-2" : "lg:order-1"
                }`}
              >
                <img
                  src={stageMediaUrl}
                  alt={activeStepPrimaryBlock?.mediaAlt || activeStepPrimaryBlock?.label || "Question visual"}
                  className="h-full w-full object-cover"
                  style={{
                    objectPosition: stageMediaFocal,
                    filter: stageMediaBrightnessFilter,
                  }}
                />
              </div>
              <main
                className={`mx-auto flex w-full max-w-[640px] flex-col justify-center px-6 py-10 sm:px-12 lg:py-14 ${
                  stageMediaLayout === "split_right" ? "lg:order-1" : "lg:order-2"
                }`}
              >
                {renderBanners()}
                {renderFormBody()}
              </main>
            </div>
          ) : stageMediaUrl && stageMediaLayout === "wallpaper" ? (
            <main className="relative z-10 mx-auto flex w-full max-w-[740px] flex-1 flex-col justify-center px-4 py-10 sm:px-8 sm:py-14">
              <div
                className="rounded-2xl border border-line p-6 shadow-e2 backdrop-blur-md sm:p-10"
                style={{ backgroundColor: "color-mix(in srgb, var(--color-surface) 90%, transparent)" }}
              >
                {renderBanners()}
                {renderFormBody()}
              </div>
            </main>
          ) : (
            <main className={`relative z-10 mx-auto flex w-full max-w-[720px] flex-1 flex-col px-6 sm:px-14 ${previewMode ? "justify-start py-5 sm:justify-center sm:py-12" : "justify-center py-12"}`}>
              {renderBanners()}
              {renderFormBody()}
            </main>
          )}
        </div>
      ) : isPageMinimal ? (
        /* Tally-grade document sheet with full-bleed cover banner and spacious 680px column */
        <div className="w-full">
          {coverUrl && (
            <div className="w-full overflow-hidden">
              <img
                src={coverUrl}
                alt={formTitle}
                className="w-full object-cover"
                style={{ height: `${coverHeightPx}px` }}
              />
            </div>
          )}
          <main className="mx-auto w-full max-w-[680px] px-5 py-10 sm:px-8 sm:py-14">
            {(availableLocales.length > 0 ||
              (showProgress)) && (
              <div className="mb-6 space-y-2.5">
                {availableLocales.length > 0 && <div className="flex justify-end">{renderLocaleSwitcher()}</div>}
                {showProgress && (
                  <div
                    className="h-1.5 w-full overflow-hidden rounded-full bg-fill"
                    role="progressbar"
                    aria-label="Form progress"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={progressPct}
                    aria-valuetext={progressLabel}
                  >
                    <div
                      className={reducedMotion ? "h-full" : "h-full transition-[width] duration-200"}
                      style={{ width: `${progressPct}%`, backgroundColor: theme.accentColor }}
                    />
                  </div>
                )}
              </div>
            )}

            {renderBanners()}
            {renderFormBody()}

            {((settings.showMultiesBranding && !embed) || showAbuseReport) && (
              <div className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5 text-[12px]">
                {settings.showMultiesBranding && !embed ? (
                  <div className="flex items-center gap-2 opacity-60">
                    <span>Form by</span>
                    <Logo className="h-4" />
                  </div>
                ) : (
                  <span />
                )}
                {renderAbuseReportButton()}
              </div>
            )}
          </main>
        </div>
      ) : (
        <main
          className={`mx-auto flex w-full flex-col justify-center ${
            surface === "floating_card" || surface === "full_bleed"
              ? "max-w-[720px] px-4 py-10 sm:py-14"
              : "max-w-[720px] px-4 py-8 sm:py-12"
          }`}
        >
          {mainCard}
        </main>
      )}

      {renderDockedAbuseCorner()}
      {renderDockedStepper()}

      {showAbuseReport && (
        <Dialog
          open={abuseOpen}
          onClose={() => setAbuseOpen(false)}
          title="Report abuse"
          description="Let our safety team know why this form should be reviewed."
          size="sm"
        >
          {abuseSubmitted ? (
            <div className="space-y-4" data-testid="v2-report-abuse-done">
              <p className="text-[14px] leading-relaxed text-muted" role="status">
                Thank you. Your report has been received and will be reviewed shortly.
              </p>
              <div className="flex justify-end">
                <Button type="button" size="sm" onClick={() => setAbuseOpen(false)}>
                  Close
                </Button>
              </div>
            </div>
          ) : (
            <form onSubmit={(e) => void handleSubmitAbuse(e)} className="space-y-4" data-testid="v2-report-abuse-form">
              <fieldset className="space-y-2">
                <legend className="mb-1.5 text-[13px] font-medium">Reason</legend>
                {ABUSE_REASONS.map((reason) => (
                  <label
                    key={reason}
                    className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-line bg-surface px-3 py-2 text-[13.5px] transition-colors hover:bg-hover/50"
                  >
                    <input
                      type="radio"
                      name="abuse-reason"
                      value={reason}
                      checked={abuseReason === reason}
                      onChange={() => setAbuseReason(reason)}
                      className="h-4 w-4 shrink-0"
                      style={{ accentColor: theme.accentColor }}
                    />
                    <span>{reason}</span>
                  </label>
                ))}
              </fieldset>
              <div className="space-y-1.5">
                <label htmlFor="abuse-details" className="block text-[13px] font-medium">
                  Additional details (optional)
                </label>
                <Textarea
                  id="abuse-details"
                  value={abuseDetails}
                  onChange={(e) => setAbuseDetails(e.target.value)}
                  maxLength={1000}
                  rows={3}
                  placeholder="Share any context that helps our review..."
                />
              </div>
              {abuseError && (
                <p role="alert" className="text-[12.5px] text-bad">
                  {abuseError}
                </p>
              )}
              <div className="flex justify-end gap-2 pt-1">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={abuseSubmitting}
                  onClick={() => setAbuseOpen(false)}
                >
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={abuseSubmitting} data-testid="v2-report-abuse-submit">
                  {abuseSubmitting ? "Sending..." : "Submit report"}
                </Button>
              </div>
            </form>
          )}
        </Dialog>
      )}
    </div>
    </>
  );
}
