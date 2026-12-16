/**
 * SSRF-safe 1-Click Live Form URL Importer (Forms Engine v2).
 * Fetches a public form page (Tally, Typeform, Google Forms, or general HTML page),
 * extracts embedded canonical form definitions without a headless browser, and maps
 * them into FormDefinitionV2 via our existing Tally/Typeform/Google Forms mappers.
 */
import {
  DEFAULT_SETTINGS_V2,
  DEFAULT_THEME_V2,
  type ChoiceOption,
  type FormBlockType,
  type FormBlockV2,
  type FormDefinitionV2,
} from "@/shared/form-engine-v2";
import { HttpError } from "../../lib/errors";
import { isPrivateAddress } from "../../lib/safe-fetch";
import { isPublicHost } from "../../lib/ssrf";
import {
  PDF_IMAGE_REVIEW_NOTICE,
  importTallyJson,
  importTypeformJson,
  type ImportFormResult,
} from "./importer";

const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_MAX_BYTES = 1_500_000;
const MAX_REDIRECTS = 3;

const CHALLENGE_MARKERS = [
  "cf-turnstile",
  "challenge-platform",
  "just a moment...",
  "verify you are human",
  "g-recaptcha",
  "hcaptcha.com/1/api.js",
];

type UnknownRecord = Record<string, unknown>;

function isRecord(v: unknown): v is UnknownRecord {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isIpLiteral(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, "");
  return /^[0-9.]+$/.test(clean) || clean.includes(":");
}

export function validatePublicFormUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    throw new HttpError(400, "invalid_url", "Enter a valid public https:// form URL.");
  }
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new HttpError(400, "invalid_url", "Enter a valid public https:// form URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new HttpError(400, "invalid_url", "Only http and https URLs are supported.");
  }
  if (parsed.username || parsed.password) {
    throw new HttpError(422, "unsafe_url", "URLs with embedded credentials are not allowed.");
  }

  const host = parsed.hostname.toLowerCase();
  if (/^[0-9.]+$/.test(host) || /^(0x[0-9a-f]+\.?)+$/i.test(host)) {
    if (!isIpLiteral(host) || isPrivateAddress(host)) {
      throw new HttpError(422, "unsafe_url", "Private or loopback network addresses are not allowed.");
    }
  }
  if (isIpLiteral(host) && isPrivateAddress(host)) {
    throw new HttpError(422, "unsafe_url", "Private or loopback network addresses are not allowed.");
  }
  if (!isPublicHost(host)) {
    throw new HttpError(422, "unsafe_url", "Private or local hostnames are not allowed.");
  }
  return parsed;
}

async function readLimitedText(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) {
    const full = await res.text();
    return full.length > maxBytes ? full.slice(0, maxBytes) : full;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - total;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(slice);
      total += slice.byteLength;
      if (total >= maxBytes) break;
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Ignore cancel errors on already-closed streams
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

export async function fetchPublicFormHtml(
  rawUrl: string,
  opts: { fetcher?: typeof fetch; timeoutMs?: number; maxBytes?: number } = {},
): Promise<{ finalUrl: string; html: string }> {
  const doFetch = opts.fetcher ?? globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;

  let current = validatePublicFormUrl(rawUrl);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await doFetch(current.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
          "User-Agent": "MultiesFormImporter/1.0 (+https://multies.si)",
        },
      });
    } catch (err) {
      clearTimeout(timer);
      const isAbort = err instanceof Error && err.name === "AbortError";
      throw new HttpError(
        400,
        "fetch_failed",
        isAbort
          ? "Timed out while fetching the form URL. Try again or paste the form JSON export instead."
          : "Could not reach that form URL. Check the link or paste the form JSON export instead.",
      );
    }
    clearTimeout(timer);

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) {
        throw new HttpError(400, "fetch_failed", "Form URL returned an incomplete redirect.");
      }
      if (hop === MAX_REDIRECTS) {
        throw new HttpError(400, "fetch_failed", "Too many redirects while loading that form URL.");
      }
      const nextUrl = new URL(location, current).toString();
      current = validatePublicFormUrl(nextUrl);
      continue;
    }

    if (res.status === 401 || res.status === 403 || res.status === 429) {
      throw new HttpError(
        400,
        "import_blocked",
        "This form could not be fetched directly (private, password-protected, or blocked by anti-bot verification). Export its JSON and paste it in the Typeform JSON or Tally JSON tab instead.",
      );
    }
    if (!res.ok) {
      throw new HttpError(
        400,
        "fetch_failed",
        `Could not load the form URL (HTTP ${res.status}). Make sure the form is public and published.`,
      );
    }

    const html = await readLimitedText(res, maxBytes);
    const lower = html.slice(0, 12_000).toLowerCase();
    const looksLikeChallenge =
      CHALLENGE_MARKERS.some((marker) => lower.includes(marker)) &&
      !html.includes("__NEXT_DATA__") &&
      !html.includes("rendererData") &&
      !html.includes("FB_PUBLIC_LOAD_DATA_");
    if (looksLikeChallenge) {
      throw new HttpError(
        400,
        "import_blocked",
        "This form is gated by anti-bot verification and cannot be fetched automatically. Export its JSON and paste it in the Typeform JSON or Tally JSON tab instead.",
      );
    }

    return { finalUrl: current.toString(), html };
  }

  throw new HttpError(400, "fetch_failed", "Could not load that form URL.");
}

/**
 * Extracts a balanced JSON object (`{...}`) or array (`[...]`) starting at `startIndex`,
 * respecting double-quoted strings and backslash escapes.
 */
export function extractBalancedJson(
  source: string,
  startIndex: number,
  openChar: "{" | "[",
  closeChar: "}" | "]",
): string | null {
  let idx = startIndex;
  while (idx < source.length && source[idx] !== openChar) {
    if (!/\s/.test(source[idx])) return null;
    idx++;
  }
  if (idx >= source.length || source[idx] !== openChar) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = idx; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === openChar) {
      depth++;
    } else if (ch === closeChar) {
      depth--;
      if (depth === 0) {
        return source.slice(idx, i + 1);
      }
    }
  }
  return null;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " "));
}

function findTallyFormObject(node: unknown, depth = 0): UnknownRecord | null {
  if (depth > 6 || !isRecord(node)) return null;
  if (Array.isArray(node.blocks) && node.blocks.length > 0) {
    return node;
  }
  for (const key of ["form", "initialForm", "data", "pageProps", "props"]) {
    if (key in node) {
      const found = findTallyFormObject(node[key], depth + 1);
      if (found) return found;
    }
  }
  for (const val of Object.values(node)) {
    if (isRecord(val)) {
      const found = findTallyFormObject(val, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function tryExtractTallyFromHtml(html: string): ImportFormResult | null {
  const match = /<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!match?.[1]) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[1].trim());
  } catch {
    return null;
  }
  const tallyObj = findTallyFormObject(parsed);
  if (!tallyObj) return null;
  const imported = importTallyJson(tallyObj);
  return {
    ...imported,
    sourceFormat: "tally_url",
  };
}

function tryExtractTypeformFromHtml(html: string): ImportFormResult | null {
  const patterns = [
    /window\.rendererData\s*=\s*/g,
    /\brendererData\s*=\s*/g,
    /window\.__INITIAL_STATE__\s*=\s*/g,
  ];
  for (const rx of patterns) {
    let m: RegExpExecArray | null;
    while ((m = rx.exec(html)) !== null) {
      const jsonText = extractBalancedJson(html, m.index + m[0].length, "{", "}");
      if (!jsonText) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(jsonText);
      } catch {
        continue;
      }
      if (!isRecord(parsed)) continue;
      const candidate = isRecord(parsed.form) ? parsed.form : parsed;
      if (
        Array.isArray(candidate.fields) ||
        Array.isArray(candidate.welcome_screens) ||
        Array.isArray(candidate.thankyou_screens)
      ) {
        const imported = importTypeformJson(candidate);
        return {
          ...imported,
          sourceFormat: "typeform_url",
        };
      }
    }
  }
  return null;
}

function mapGoogleFormsType(code: number): FormBlockType {
  switch (code) {
    case 0:
      return "text";
    case 1:
      return "textarea";
    case 2:
    case 3:
      return "select";
    case 4:
      return "multiselect";
    case 5:
      return "opinion_scale";
    case 7:
      return "matrix";
    case 9:
      return "date";
    case 10:
      return "time";
    case 11:
      return "heading";
    case 13:
      return "file";
    case 18:
      return "rating";
    default:
      return "text";
  }
}

function tryExtractGoogleFormsFromHtml(html: string): ImportFormResult | null {
  const rx = /FB_PUBLIC_LOAD_DATA_\s*=\s*/g;
  const m = rx.exec(html);
  if (!m) return null;
  const jsonText = extractBalancedJson(html, m.index + m[0].length, "[", "]");
  if (!jsonText) return null;

  let data: unknown;
  try {
    data = JSON.parse(jsonText);
  } catch {
    return null;
  }
  if (!Array.isArray(data) || !Array.isArray(data[1])) return null;

  const formMeta = data[1] as unknown[];
  const description = typeof formMeta[0] === "string" ? formMeta[0].trim() : "";
  const title =
    (typeof formMeta[8] === "string" && formMeta[8].trim()) ||
    (typeof data[3] === "string" && data[3].trim()) ||
    "Imported Google Form";
  const rawItems = Array.isArray(formMeta[1]) ? (formMeta[1] as unknown[]) : [];

  const blocks: FormBlockV2[] = [];
  const warnings: string[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < rawItems.length; i++) {
    const item = rawItems[i];
    if (!Array.isArray(item)) continue;
    const label = typeof item[1] === "string" ? item[1].trim() : "";
    const helpText = typeof item[2] === "string" ? item[2].trim() : "";
    const typeCode = typeof item[3] === "number" ? item[3] : -1;
    if (!label && typeCode !== 8) continue;

    if (typeCode === 8) {
      const id = `page_${blocks.length + 1}`;
      seenIds.add(id);
      blocks.push({ id, ref: id, type: "page", label: label || `Page ${blocks.length + 1}` });
      continue;
    }
    if (typeCode === 6) {
      const id = `section_${blocks.length + 1}`;
      seenIds.add(id);
      blocks.push({
        id,
        ref: id,
        type: "heading",
        label: label || "Section",
        ...(helpText ? { description: helpText } : {}),
      });
      continue;
    }

    const mappedType = mapGoogleFormsType(typeCode);
    const inputSpecs = Array.isArray(item[4]) && Array.isArray(item[4][0]) ? (item[4][0] as unknown[]) : [];
    const required = Boolean(inputSpecs[2] === 1 || inputSpecs[2] === true);
    const rawOptions = Array.isArray(inputSpecs[1]) ? (inputSpecs[1] as unknown[]) : [];

    let baseId = label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 48);
    if (!baseId) baseId = `q_${i + 1}`;
    let id = baseId;
    let suffix = 2;
    while (seenIds.has(id)) {
      id = `${baseId}_${suffix++}`;
    }
    seenIds.add(id);

    const options: ChoiceOption[] = [];
    for (let j = 0; j < rawOptions.length; j++) {
      const opt = rawOptions[j];
      const optLabel = Array.isArray(opt) && typeof opt[0] === "string" ? opt[0].trim() : "";
      if (!optLabel) continue;
      options.push({ id: `${id}_opt_${j + 1}`, label: optLabel, value: optLabel });
    }

    const inferredType: FormBlockType =
      mappedType === "text" && /\bemail\b/i.test(label)
        ? "email"
        : mappedType === "text" && /\bphone|mobile|whatsapp\b/i.test(label)
          ? "phone"
          : mappedType;

    blocks.push({
      id,
      ref: id,
      type: inferredType,
      label: label || `Question ${blocks.length + 1}`,
      ...(helpText ? { description: helpText } : {}),
      ...(required ? { required: true } : {}),
      ...(options.length > 0 ? { options } : {}),
    });
  }

  if (blocks.length === 0) {
    warnings.push("Google Form loaded, but no public questions were found.");
  }

  const definition: FormDefinitionV2 = {
    schemaVersion: 2,
    title,
    ...(description ? { description } : {}),
    blocks,
    logic: [],
    outcomes: [],
    variables: {},
    actions: [],
    theme: { ...DEFAULT_THEME_V2 },
    settings: { ...DEFAULT_SETTINGS_V2 },
  };

  return {
    definition,
    sourceFormat: "google_forms_url",
    warnings,
  };
}

function inferHtmlInputType(typeAttr: string, nameOrLabel: string): FormBlockType {
  const t = typeAttr.toLowerCase();
  if (t === "email" || /\bemail\b/i.test(nameOrLabel)) return "email";
  if (t === "tel" || /\bphone|mobile|whatsapp\b/i.test(nameOrLabel)) return "phone";
  if (t === "url" || /\bwebsite|url\b/i.test(nameOrLabel)) return "url";
  if (t === "number") return "number";
  if (t === "date") return "date";
  if (t === "time") return "time";
  if (t === "checkbox") return "checkbox";
  if (t === "file") return "file";
  return "text";
}

function extractFallbackWebForm(html: string, finalUrl: string): ImportFormResult {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const descMatch =
    /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i.exec(html) ||
    /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i.exec(html);
  const title = (titleMatch?.[1] ? stripTags(titleMatch[1]) : "") || new URL(finalUrl).hostname;
  const description = descMatch?.[1] ? decodeHtmlEntities(descMatch[1]) : "";

  const labelByFor = new Map<string, string>();
  const labelRx = /<label[^>]*for=["']([^"']+)["'][^>]*>([\s\S]*?)<\/label>/gi;
  let lm: RegExpExecArray | null;
  while ((lm = labelRx.exec(html)) !== null) {
    const clean = stripTags(lm[2]);
    if (clean) labelByFor.set(lm[1], clean);
  }

  const blocks: FormBlockV2[] = [];
  const seenIds = new Set<string>();
  const fieldRx = /<(input|textarea|select)\b([^>]*)>([\s\S]*?<\/\1>)?/gi;
  let fm: RegExpExecArray | null;
  while ((fm = fieldRx.exec(html)) !== null && blocks.length < 40) {
    const tag = fm[1].toLowerCase();
    const attrs = fm[2] ?? "";
    const inner = fm[3] ?? "";
    const typeAttr = (/type=["']([^"']+)["']/i.exec(attrs)?.[1] ?? "text").toLowerCase();
    if (tag === "input" && ["hidden", "submit", "button", "reset", "image"].includes(typeAttr)) {
      continue;
    }

    const idAttr = /id=["']([^"']+)["']/i.exec(attrs)?.[1] ?? "";
    const nameAttr = /name=["']([^"']+)["']/i.exec(attrs)?.[1] ?? "";
    const placeholder = /placeholder=["']([^"']+)["']/i.exec(attrs)?.[1] ?? "";
    const ariaLabel = /aria-label=["']([^"']+)["']/i.exec(attrs)?.[1] ?? "";
    const required = /\brequired\b/i.test(attrs);
    const label =
      (idAttr ? labelByFor.get(idAttr) : undefined) ||
      decodeHtmlEntities(ariaLabel || placeholder || nameAttr.replace(/[_-]+/g, " ")) ||
      `Question ${blocks.length + 1}`;

    let baseId = (nameAttr || idAttr || label)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 48);
    if (!baseId) baseId = `field_${blocks.length + 1}`;
    let id = baseId;
    let n = 2;
    while (seenIds.has(id)) {
      id = `${baseId}_${n++}`;
    }
    seenIds.add(id);

    let blockType: FormBlockType =
      tag === "textarea"
        ? "textarea"
        : tag === "select"
          ? "select"
          : inferHtmlInputType(typeAttr, `${nameAttr} ${label}`);

    const options: ChoiceOption[] = [];
    if (tag === "select") {
      const optRx = /<option[^>]*>([\s\S]*?)<\/option>/gi;
      let om: RegExpExecArray | null;
      while ((om = optRx.exec(inner)) !== null) {
        const optText = stripTags(om[1]);
        if (!optText || /^select\b/i.test(optText)) continue;
        options.push({ id: `${id}_opt_${options.length + 1}`, label: optText, value: optText });
      }
      if (options.length === 0) blockType = "text";
    }

    blocks.push({
      id,
      ref: id,
      type: blockType,
      label,
      ...(placeholder ? { placeholder: decodeHtmlEntities(placeholder) } : {}),
      ...(required ? { required: true } : {}),
      ...(options.length > 0 ? { options } : {}),
    });
  }

  const warnings: string[] = [];
  if (blocks.length === 0) {
    warnings.push(
      "No native Tally, Typeform, Google Form schema, or HTML form inputs were found at this URL. Created a starter contact draft for review.",
    );
    blocks.push(
      { id: "full_name", ref: "full_name", type: "text", label: "Full name", required: true },
      { id: "email", ref: "email", type: "email", label: "Email address", required: true },
      { id: "details", ref: "details", type: "textarea", label: "How can we help?" },
    );
  } else {
    warnings.push(
      "No native Tally, Typeform, or Google Forms schema was detected; imported visible HTML form fields as a draft.",
    );
  }

  return {
    definition: {
      schemaVersion: 2,
      title,
      ...(description ? { description } : {}),
      blocks,
      logic: [],
      outcomes: [],
      variables: {},
      actions: [],
      theme: { ...DEFAULT_THEME_V2 },
      settings: { ...DEFAULT_SETTINGS_V2 },
    },
    sourceFormat: "web_url",
    warnings,
    reviewNotice: PDF_IMAGE_REVIEW_NOTICE,
  };
}

export async function importFormFromUrl(input: {
  url: string;
  title?: string;
  fetcher?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
}): Promise<ImportFormResult> {
  const { finalUrl, html } = await fetchPublicFormHtml(input.url, {
    fetcher: input.fetcher,
    timeoutMs: input.timeoutMs,
    maxBytes: input.maxBytes,
  });

  // Detect raw JSON URLs (e.g. direct Typeform or Tally JSON endpoints)
  const trimmed = html.trim();
  let result: ImportFormResult | null = null;
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (isRecord(parsed)) {
        const inner = isRecord(parsed.data) ? parsed.data : parsed;
        if (Array.isArray(inner.blocks)) {
          result = { ...importTallyJson(parsed), sourceFormat: "tally_url" };
        } else if (Array.isArray(parsed.fields) || Array.isArray(parsed.welcome_screens)) {
          result = { ...importTypeformJson(parsed), sourceFormat: "typeform_url" };
        }
      }
    } catch {
      // Fall through to HTML extractors
    }
  }

  if (!result) result = tryExtractTallyFromHtml(html);
  if (!result) result = tryExtractTypeformFromHtml(html);
  if (!result) result = tryExtractGoogleFormsFromHtml(html);
  if (!result) result = extractFallbackWebForm(html, finalUrl);

  if (input.title?.trim()) {
    result.definition.title = input.title.trim();
  }
  return result;
}
