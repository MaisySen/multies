/**
 * Pure parser and deep-link router for native OS Share Sheet & lead capture payloads.
 * Supports plain phone numbers, WhatsApp shared messages, vCard 3.0 blocks, URLs, and
 * `multies://share?text=...` / `mymail://create-lead?...` deep links.
 */
import { normalizePhoneToE164 } from "./phonebook-sync";

export interface SharedLeadCapture {
  name?: string;
  displayName?: string;
  phone?: string;
  email?: string;
  company?: string;
  notes?: string;
  source?: string;
}

function parseQueryMap(search: string): Record<string, string> {
  const out: Record<string, string> = {};
  const stripped = search.replace(/^\?/, "");
  if (!stripped) return out;
  for (const part of stripped.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const rawKey = eq >= 0 ? part.slice(0, eq) : part;
    const rawVal = eq >= 0 ? part.slice(eq + 1) : "";
    try {
      const k = decodeURIComponent(rawKey.replace(/\+/g, " ")).trim().toLowerCase();
      const v = decodeURIComponent(rawVal.replace(/\+/g, " ")).trim();
      if (k && v) out[k] = v;
    } catch {
      // Ignore malformed percent-encoding cleanly
    }
  }
  return out;
}

function parseVCard(text: string, defaultCountryCode: string): SharedLeadCapture {
  const out: SharedLeadCapture = {};
  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).toUpperCase();
    const val = line.slice(colon + 1).trim();
    if (!val) continue;

    if ((key === "FN" || key.startsWith("FN;")) && !out.name) {
      out.name = val;
      out.displayName = val.split(/\s+/)[0] || val;
    } else if ((key === "TEL" || key.startsWith("TEL;")) && !out.phone) {
      out.phone = normalizePhoneToE164(val, defaultCountryCode) ?? val;
    } else if ((key === "EMAIL" || key.startsWith("EMAIL;")) && !out.email) {
      out.email = val;
    } else if ((key === "ORG" || key.startsWith("ORG;")) && !out.company) {
      out.company = val.replace(/;+$/, "").trim();
    } else if ((key === "NOTE" || key.startsWith("NOTE;")) && !out.notes) {
      out.notes = val.replace(/\\n/g, "\n");
    }
  }
  if (out.company && !out.notes) {
    out.notes = `Company: ${out.company}`;
  }
  return out;
}

/**
 * Extracts structured lead fields from any shared OS text, vCard, phone string, or deep link.
 */
export function parseSharedLeadPayload(
  rawTextOrUrl: string | null | undefined,
  defaultCountryCode = "61",
): SharedLeadCapture {
  if (!rawTextOrUrl || typeof rawTextOrUrl !== "string") return {};
  const trimmed = rawTextOrUrl.trim();
  if (!trimmed) return {};

  // 1. Deep link URL carrying query parameters (multies://share?text=..., mymail://create-lead?...)
  if (/^(?:multies|mymail):\/\/(?:share|create-lead|create-client)(?:\/|\?|$)/i.test(trimmed)) {
    const qIdx = trimmed.indexOf("?");
    const params = qIdx >= 0 ? parseQueryMap(trimmed.slice(qIdx + 1)) : {};
    const nested = params.text || params.sharedtext || params.vcard
      ? parseSharedLeadPayload(params.text || params.sharedtext || params.vcard, defaultCountryCode)
      : {};
    const rawPhone = params.phone || params.tel || nested.phone;
    const name = params.name || nested.name;
    const displayName = params.displayname || nested.displayName || (name ? name.split(/\s+/)[0] : undefined);
    const email = params.email || nested.email;
    const notes = params.notes || params.note || nested.notes;
    const phone = rawPhone ? (normalizePhoneToE164(rawPhone, defaultCountryCode) ?? rawPhone) : undefined;
    return {
      ...(name ? { name } : {}),
      ...(displayName ? { displayName } : {}),
      ...(phone ? { phone } : {}),
      ...(email ? { email } : {}),
      ...(notes ? { notes } : {}),
      ...(params.source ? { source: params.source } : {}),
    };
  }

  // 2. tel: URI
  if (/^tel:/i.test(trimmed)) {
    const rawTel = trimmed.slice(4).trim();
    const phone = normalizePhoneToE164(rawTel, defaultCountryCode) ?? rawTel;
    return phone ? { phone, source: "phone_call" } : {};
  }

  // 3. vCard 2.1 / 3.0 / 4.0 block
  if (/BEGIN:VCARD/i.test(trimmed) || /^FN(?:;[^:]*)?:/im.test(trimmed)) {
    return parseVCard(trimmed, defaultCountryCode);
  }

  // 4. Freeform shared text (WhatsApp message, Safari/Chrome page + note, plain phone)
  const emailMatch = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.exec(trimmed);
  const email = emailMatch?.[0]?.trim();

  const urlMatch = /https?:\/\/\S+/i.exec(trimmed);
  const sharedUrl = urlMatch?.[0]?.trim();

  // Strip URLs before scanning for phone digits so numeric path IDs aren't mistaken for phones
  const textWithoutUrls = sharedUrl ? trimmed.replace(/https?:\/\/\S+/gi, " ") : trimmed;
  const phoneMatch = /(?:\+?\d[\d\s\-().]{6,}\d)/.exec(textWithoutUrls);
  const rawPhone = phoneMatch?.[0]?.trim();
  const phone = rawPhone ? (normalizePhoneToE164(rawPhone, defaultCountryCode) ?? rawPhone) : undefined;

  const lines = textWithoutUrls
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l.length >= 2 &&
        !l.includes("@") &&
        !/^\+?\d[\d\s\-().]{6,}$/.test(l),
    );

  let name: string | undefined;
  let notes: string | undefined;

  if (lines.length > 0) {
    const first = lines[0]!.replace(/^(?:name|contact|from)\s*:\s*/i, "").trim();
    // Treat first line as name if it looks like a short person/company label
    const words = first.split(/\s+/);
    if (words.length <= 5 && first.length <= 60 && !/[!?]/.test(first)) {
      name = first;
      if (lines.length > 1) {
        notes = lines.slice(1).join("\n");
      }
    } else {
      notes = lines.join("\n");
    }
  }

  if (sharedUrl) {
    notes = notes ? `${notes}\n${sharedUrl}` : sharedUrl;
  }

  const displayName = name ? name.split(/\s+/)[0] : undefined;

  return {
    ...(name ? { name } : {}),
    ...(displayName ? { displayName } : {}),
    ...(phone ? { phone } : {}),
    ...(email ? { email } : {}),
    ...(notes ? { notes } : {}),
  };
}

/**
 * Inspects an incoming OS Linking URL and returns `/leads?sharedText=...` if it is a
 * shared lead payload (`multies://share?...`, `mymail://share?...`, `tel:...`, or raw vCard).
 * Returns null for ordinary app navigation URLs.
 */
export function routeForSharedLeadUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  if (/^(?:multies|mymail):\/\/share(?:\/|\?|$)/i.test(trimmed)) {
    const qIdx = trimmed.indexOf("?");
    const params = qIdx >= 0 ? parseQueryMap(trimmed.slice(qIdx + 1)) : {};
    const payload = params.text || params.sharedtext || params.vcard || trimmed;
    return `/leads?quickAdd=1&sharedText=${encodeURIComponent(payload)}`;
  }

  if (/^tel:/i.test(trimmed)) {
    return `/leads?quickAdd=1&sharedText=${encodeURIComponent(trimmed)}`;
  }

  if (/BEGIN:VCARD/i.test(trimmed)) {
    return `/leads?quickAdd=1&sharedText=${encodeURIComponent(trimmed)}`;
  }

  return null;
}
