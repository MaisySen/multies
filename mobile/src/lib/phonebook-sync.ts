/**
 * Native Phonebook Sync & Picker helper backed by expo-contacts.
 * Degrades cleanly on web, permission-denied, or builds lacking the native module.
 */
import { Platform } from "react-native";

export interface PhonebookContact {
  id: string;
  name: string;
  displayName: string;
  phone: string | null;
  phoneE164: string | null;
  email: string | null;
  company: string | null;
}

export type PhonebookFetchResult =
  | { status: "granted"; contacts: PhonebookContact[] }
  | { status: "denied"; contacts: [] }
  | { status: "unavailable"; contacts: [] };

export interface PhonebookImportSummary {
  created: number;
  merged: number;
  review: number;
  skipped: number;
  failed: number;
}

export interface ExpoContactsModuleLike {
  requestPermissionsAsync: () => Promise<{ status: string }>;
  getContactsAsync: (opts?: { fields?: string[]; pageSize?: number }) => Promise<{
    data: Array<{
      id?: string;
      name?: string;
      firstName?: string;
      lastName?: string;
      company?: string;
      phoneNumbers?: Array<{ number?: string; digits?: string }>;
      emails?: Array<{ email?: string }>;
    }>;
  }>;
  Fields?: {
    PhoneNumbers?: string;
    Emails?: string;
    Company?: string;
    FirstName?: string;
    LastName?: string;
  };
}

export interface LeadIntakeTransportLike {
  request: <T>(method: "POST", path: string, body: Record<string, unknown>) => Promise<T>;
}

/**
 * Normalizes a raw phone string to E.164 using a default country code (default AU "61").
 * Returns null if the string has fewer than 6 digits.
 */
export function normalizePhoneToE164(raw: string | null | undefined, defaultCountryCode = "61"): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const cc = defaultCountryCode.replace(/\D/g, "") || "61";

  if (trimmed.startsWith("+")) {
    const digits = trimmed.slice(1).replace(/\D/g, "");
    return digits.length >= 6 && digits.length <= 15 ? `+${digits}` : null;
  }

  if (trimmed.startsWith("00")) {
    const digits = trimmed.slice(2).replace(/\D/g, "");
    return digits.length >= 6 && digits.length <= 15 ? `+${digits}` : null;
  }

  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 6) return null;

  // Strip leading trunk 0 (e.g. 0412 345 678 -> +61412345678)
  if (digits.startsWith("0")) {
    const national = digits.replace(/^0+/, "");
    const combined = `${cc}${national}`;
    return combined.length >= 6 && combined.length <= 15 ? `+${combined}` : null;
  }

  // Already begins with country code (e.g. 61412345678)
  if (digits.startsWith(cc) && digits.length >= cc.length + 7 && digits.length <= 15) {
    return `+${digits}`;
  }

  const combined = `${cc}${digits}`;
  return combined.length >= 6 && combined.length <= 15 ? `+${combined}` : null;
}

function loadNativeContactsModule(): ExpoContactsModuleLike | null {
  if (Platform.OS === "web") return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("expo-contacts") as ExpoContactsModuleLike | undefined;
    if (mod && typeof mod.requestPermissionsAsync === "function" && typeof mod.getContactsAsync === "function") {
      return mod;
    }
    return null;
  } catch {
    return null;
  }
}

export async function fetchPhonebookContacts(
  defaultCountryCode = "61",
  moduleOverride?: ExpoContactsModuleLike | null,
): Promise<PhonebookFetchResult> {
  const mod = moduleOverride !== undefined ? moduleOverride : loadNativeContactsModule();
  if (!mod) {
    return { status: "unavailable", contacts: [] };
  }

  try {
    const perm = await mod.requestPermissionsAsync();
    if (perm.status !== "granted") {
      return { status: "denied", contacts: [] };
    }

    const fields = [
      mod.Fields?.PhoneNumbers ?? "phoneNumbers",
      mod.Fields?.Emails ?? "emails",
      mod.Fields?.Company ?? "company",
      mod.Fields?.FirstName ?? "firstName",
      mod.Fields?.LastName ?? "lastName",
    ];
    const res = await mod.getContactsAsync({ fields, pageSize: 500 });
    const mapped: PhonebookContact[] = [];
    const seenKeys = new Set<string>();

    for (let i = 0; i < (res.data ?? []).length; i++) {
      const c = res.data[i]!;
      const rawPhone = c.phoneNumbers?.find((p) => (p.number || p.digits || "").trim())?.number?.trim()
        ?? c.phoneNumbers?.find((p) => (p.digits || "").trim())?.digits?.trim()
        ?? null;
      const phoneE164 = normalizePhoneToE164(rawPhone, defaultCountryCode);
      const email = c.emails?.find((e) => (e.email || "").trim())?.email?.trim() ?? null;
      if (!rawPhone && !email) continue;

      const fullName = (c.name || `${c.firstName ?? ""} ${c.lastName ?? ""}`.trim() || rawPhone || email || "").trim();
      if (!fullName) continue;
      const displayName = (c.firstName || fullName.split(/\s+/)[0] || fullName).trim();
      const dedupeKey = phoneE164 || email?.toLowerCase() || fullName.toLowerCase();
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      mapped.push({
        id: c.id || `pb_${i}_${dedupeKey}`,
        name: fullName,
        displayName,
        phone: rawPhone,
        phoneE164,
        email,
        company: c.company?.trim() || null,
      });
    }

    mapped.sort((a, b) => a.name.localeCompare(b.name));
    return { status: "granted", contacts: mapped };
  } catch {
    return { status: "unavailable", contacts: [] };
  }
}

export function filterPhonebookContacts(contacts: PhonebookContact[], query: string): PhonebookContact[] {
  const q = query.trim().toLowerCase();
  if (!q) return contacts;
  return contacts.filter((c) =>
    [c.name, c.phone, c.phoneE164, c.email, c.company].some((field) =>
      (field ?? "").toLowerCase().includes(q),
    ),
  );
}

export async function importPhonebookContacts(
  transport: LeadIntakeTransportLike,
  selected: PhonebookContact[],
  defaultCountryCode = "61",
): Promise<PhonebookImportSummary> {
  const summary: PhonebookImportSummary = {
    created: 0,
    merged: 0,
    review: 0,
    skipped: 0,
    failed: 0,
  };
  const cc = defaultCountryCode.replace(/\D/g, "") || "61";

  for (const item of selected) {
    if (!item.phone && !item.email) {
      summary.skipped += 1;
      continue;
    }
    try {
      const res = await transport.request<{
        duplicate?: boolean;
        dedupeOutcome?: string;
        contactId?: string;
      }>("POST", "/crm/leads/intake", {
        source: "phonebook_sync",
        externalEventId: `mobile-pb-${item.id}-${Date.now()}`,
        name: item.name,
        displayName: item.displayName || null,
        phone: item.phoneE164 || item.phone,
        defaultCountryCode: cc,
        email: item.email,
        company: item.company || undefined,
      });

      const outcome = (res.dedupeOutcome ?? "").toUpperCase();
      if (outcome === "MERGED" || res.duplicate) {
        summary.merged += 1;
      } else if (outcome === "REVIEW") {
        summary.review += 1;
      } else {
        summary.created += 1;
      }
    } catch {
      summary.failed += 1;
    }
  }

  return summary;
}
