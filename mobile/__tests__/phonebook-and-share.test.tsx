/**
 * Wave 2 Mobile Parity tests:
 * - Native OS Share Sheet payload parsing & route mapping (share-intent-capture.ts)
 * - Native Phonebook Sync normalization, fetching, filtering & batch intake (phonebook-sync.ts)
 * - PhonebookPickerModal UI flows (granted single-pick + batch import, denied, unavailable)
 * - LeadsScreen Share Sheet param hydration (`sharedText`)
 */
import type { ReactNode } from "react";
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Alert, Linking } from "react-native";
import { SessionProvider } from "@/lib/session";
import { SampleTransport } from "@/sample/transport";
import type { Transport } from "@/api/transport";
import {
  fetchPhonebookContacts,
  filterPhonebookContacts,
  importPhonebookContacts,
  normalizePhoneToE164,
  type ExpoContactsModuleLike,
  type PhonebookContact,
} from "@/lib/phonebook-sync";
import { parseSharedLeadPayload, routeForSharedLeadUrl } from "@/lib/share-intent-capture";
import { PhonebookPickerModal } from "@/components/phonebook-modal";
import LeadsScreen from "@/app/leads";
import ShareRedirectScreen from "@/app/share";

const { applyAndroidShareText } = require("../plugins/with-android-share-text") as {
  applyAndroidShareText: (src: string) => string;
};

let mockParams: Record<string, string> = {};
let lastRedirectHref: string | null = null;
const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  router: { push: (...a: unknown[]) => mockPush(...a), back: jest.fn(), replace: jest.fn(), navigate: jest.fn() },
  Redirect: ({ href }: { href: string }) => {
    lastRedirectHref = href;
    return null;
  },
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (cb: () => void) => {
    require("react").useEffect(cb, [cb]);
  },
  Stack: { Screen: () => null },
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
  SafeAreaView: ({ children }: { children: ReactNode }) => children,
}));

configure({ asyncUtilTimeout: 10_000 });
jest.setTimeout(60_000);

const alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
const settingsSpy = jest.spyOn(Linking, "openSettings").mockResolvedValue(undefined);

function mockTransport(
  handler?: (method: string, path: string, body?: unknown) => unknown | undefined,
): Transport & { calls: { method: string; path: string; body?: unknown }[] } {
  const sample = new SampleTransport();
  const calls: { method: string; path: string; body?: unknown }[] = [];
  return {
    kind: "sample",
    calls,
    request: async <T,>(method: Parameters<Transport["request"]>[0], path: string, body?: unknown) => {
      calls.push({ method, path, body });
      const res = handler?.(method, path, body);
      if (res !== undefined) return res as T;
      return sample.request<T>(method, path, body);
    },
  };
}

async function wrap(ui: ReactNode, transport: Transport) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={qc}>
      <SessionProvider initialMode="sample" transportOverride={transport}>
        {ui}
      </SessionProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockParams = {};
  lastRedirectHref = null;
  mockPush.mockClear();
  alertSpy.mockClear();
  settingsSpy.mockClear();
});

afterEach(async () => {
  await cleanup();
});

describe("share-intent-capture", () => {
  it("normalizes AU phone strings and parses WhatsApp-style shared notes", () => {
    expect(parseSharedLeadPayload("0412 345 678")).toEqual({
      phone: "+61412345678",
    });

    expect(
      parseSharedLeadPayload("Priya Nair\n0412 345 678\npriya@acmecorp.com.au\nAsked about Q2 rollout pricing"),
    ).toEqual({
      name: "Priya Nair",
      displayName: "Priya",
      phone: "+61412345678",
      email: "priya@acmecorp.com.au",
      notes: "Asked about Q2 rollout pricing",
    });
  });

  it("parses vCard 3.0 blocks with FN, TEL, EMAIL, and ORG", () => {
    const vcard = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      "FN:Dr. Jonathan Smith",
      "ORG:Harbour Dental;",
      "TEL;TYPE=CELL:0422 900 111",
      "EMAIL:jon@harbourdental.com.au",
      "END:VCARD",
    ].join("\n");

    expect(parseSharedLeadPayload(vcard)).toEqual({
      name: "Dr. Jonathan Smith",
      displayName: "Dr.",
      phone: "+61422900111",
      email: "jon@harbourdental.com.au",
      company: "Harbour Dental",
      notes: "Company: Harbour Dental",
    });
  });

  it("does not mistake numeric URL segments for phone numbers and preserves shared URLs in notes", () => {
    const parsed = parseSharedLeadPayload(
      "Jordan Blake\nCheck this listing https://example.com/listings/9876543210/detail",
    );
    expect(parsed.name).toBe("Jordan Blake");
    expect(parsed.phone).toBeUndefined();
    expect(parsed.notes).toContain("https://example.com/listings/9876543210/detail");
  });

  it("parses multies://share, tel: URIs, and returns empty object for blank input", () => {
    expect(
      parseSharedLeadPayload("multies://share?text=Alex%20Rivera%0A%2B61411222333"),
    ).toEqual({
      name: "Alex Rivera",
      displayName: "Alex",
      phone: "+61411222333",
    });

    expect(parseSharedLeadPayload("tel:0499888777")).toEqual({
      phone: "+61499888777",
      source: "phone_call",
    });

    expect(parseSharedLeadPayload("   ")).toEqual({});
    expect(parseSharedLeadPayload(null)).toEqual({});
  });

  it("maps OS Share Sheet URLs to /leads?quickAdd=1&sharedText=... and ignores ordinary routes", () => {
    expect(routeForSharedLeadUrl("multies://share?text=0412%20345%20678")).toBe(
      "/leads?quickAdd=1&sharedText=0412%20345%20678",
    );
    expect(routeForSharedLeadUrl("mymail://share?text=Hi%20Lead")).toBe(
      "/leads?quickAdd=1&sharedText=Hi%20Lead",
    );
    expect(routeForSharedLeadUrl("tel:+61412345678")).toBe(
      `/leads?quickAdd=1&sharedText=${encodeURIComponent("tel:+61412345678")}`,
    );
    expect(routeForSharedLeadUrl("BEGIN:VCARD\nFN:Sam\nEND:VCARD")).toBe(
      `/leads?quickAdd=1&sharedText=${encodeURIComponent("BEGIN:VCARD\nFN:Sam\nEND:VCARD")}`,
    );
    expect(routeForSharedLeadUrl("multies://inbox/thread/123")).toBeNull();
    expect(routeForSharedLeadUrl("https://multies.si/app/leads")).toBeNull();
  });
});

describe("phonebook-sync", () => {
  it("normalizes international, trunk-0, and local numbers to E.164", () => {
    expect(normalizePhoneToE164("+61 412 345 678")).toBe("+61412345678");
    expect(normalizePhoneToE164("0412 345 678", "61")).toBe("+61412345678");
    expect(normalizePhoneToE164("0044 7700 900123")).toBe("+447700900123");
    expect(normalizePhoneToE164("123")).toBeNull();
    expect(normalizePhoneToE164("")).toBeNull();
  });

  it("fetches, deduplicates, sorts, and filters contacts cleanly across permission states", async () => {
    expect(await fetchPhonebookContacts("61", null)).toEqual({ status: "unavailable", contacts: [] });

    const deniedMod: ExpoContactsModuleLike = {
      requestPermissionsAsync: async () => ({ status: "denied" }),
      getContactsAsync: async () => ({ data: [] }),
    };
    expect(await fetchPhonebookContacts("61", deniedMod)).toEqual({ status: "denied", contacts: [] });

    const grantedMod: ExpoContactsModuleLike = {
      requestPermissionsAsync: async () => ({ status: "granted" }),
      getContactsAsync: async () => ({
        data: [
          { id: "c2", name: "Zoe Patel", firstName: "Zoe", phoneNumbers: [{ number: "0411 222 333" }], company: "Northside" },
          { id: "c3", name: "Zoe Duplicate", phoneNumbers: [{ number: "+61 411 222 333" }] },
          { id: "c1", name: "Aaron Brooks", firstName: "Aaron", emails: [{ email: "aaron@studio.au" }] },
          { id: "c4", name: "Empty Contact" },
        ],
      }),
    };

    const res = await fetchPhonebookContacts("61", grantedMod);
    expect(res.status).toBe("granted");
    expect(res.contacts.map((c) => c.name)).toEqual(["Aaron Brooks", "Zoe Patel"]);
    expect(res.contacts[1]?.phoneE164).toBe("+61411222333");
    expect(filterPhonebookContacts(res.contacts, "northside").map((c) => c.id)).toEqual(["c2"]);
  });

  it("reports created, merged, review, skipped, and failed counts during batch import", async () => {
    const items: PhonebookContact[] = [
      { id: "1", name: "New Lead", displayName: "New", phone: "0411000111", phoneE164: "+61411000111", email: null, company: null },
      { id: "2", name: "Existing Phone", displayName: "Existing", phone: "0411000222", phoneE164: "+61411000222", email: null, company: null },
      { id: "3", name: "Email Match", displayName: "Email", phone: null, phoneE164: null, email: "match@co.au", company: "Co" },
      { id: "4", name: "No Info", displayName: "No", phone: null, phoneE164: null, email: null, company: null },
      { id: "5", name: "Server Error", displayName: "Server", phone: "0411000555", phoneE164: "+61411000555", email: null, company: null },
    ];

    const summary = await importPhonebookContacts(
      {
        request: async <T,>(_m: "POST", _p: string, body: Record<string, unknown>) => {
          const name = String(body.name);
          if (name === "New Lead") return { dedupeOutcome: "NEW", contactId: "ct_1" } as T;
          if (name === "Existing Phone") return { dedupeOutcome: "MERGED", duplicate: true } as T;
          if (name === "Email Match") return { dedupeOutcome: "REVIEW" } as T;
          throw new Error("network");
        },
      },
      items,
    );

    expect(summary).toEqual({ created: 1, merged: 1, review: 1, skipped: 1, failed: 1 });
  });
});

describe("PhonebookPickerModal", () => {
  it("supports single-pick Use action and multi-select batch import", async () => {
    const onClose = jest.fn();
    const onPickSingle = jest.fn();
    const onImported = jest.fn();
    const t = mockTransport((method, path) => {
      if (method === "POST" && path === "/crm/leads/intake") {
        return { dedupeOutcome: "NEW", contactId: "ct_new" };
      }
      return undefined;
    });
    const mod: ExpoContactsModuleLike = {
      requestPermissionsAsync: async () => ({ status: "granted" }),
      getContactsAsync: async () => ({
        data: [
          { id: "pb1", name: "Maya Lin", firstName: "Maya", phoneNumbers: [{ number: "0412 000 999" }], company: "Studio L" },
        ],
      }),
    };

    await render(
      <PhonebookPickerModal
        visible
        onClose={onClose}
        transport={t}
        onPickSingle={onPickSingle}
        onImported={onImported}
        contactsModuleOverride={mod}
      />,
    );

    await waitFor(() => expect(screen.getByTestId("phonebook-row-pb1")).toBeTruthy());

    await fireEvent.press(screen.getByTestId("phonebook-use-pb1"));
    expect(onPickSingle).toHaveBeenCalledWith(expect.objectContaining({ name: "Maya Lin", phoneE164: "+61412000999" }));
    expect(onClose).toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId("phonebook-row-pb1"));
    await fireEvent.press(screen.getByTestId("phonebook-import-btn"));

    await waitFor(() => expect(onImported).toHaveBeenCalledWith({ created: 1, merged: 0, review: 0, skipped: 0, failed: 0 }));
    expect(alertSpy).toHaveBeenCalledWith("Phonebook import complete", "1 created");
  });

  it("shows Open Settings button when Contacts permission is denied", async () => {
    const t = mockTransport();
    const deniedMod: ExpoContactsModuleLike = {
      requestPermissionsAsync: async () => ({ status: "denied" }),
      getContactsAsync: async () => ({ data: [] }),
    };

    await render(
      <PhonebookPickerModal
        visible
        onClose={jest.fn()}
        transport={t}
        contactsModuleOverride={deniedMod}
      />,
    );

    await waitFor(() => expect(screen.getByTestId("phonebook-open-settings")).toBeTruthy());
    await fireEvent.press(screen.getByTestId("phonebook-open-settings"));
    expect(settingsSpy).toHaveBeenCalled();
  });
});

describe("LeadsScreen Share Sheet hydration", () => {
  it("opens Quick Add & Send prefilled when sharedText param is passed", async () => {
    mockParams = {
      quickAdd: "1",
      sharedText: "Elena Vance\n0433 111 222\nelena@vance.io\nInterested in annual plan",
    };

    const t = mockTransport((method, path) => {
      if (method === "GET" && path.startsWith("/crm/leads/contacts")) {
        return { contacts: [], total: 0 };
      }
      if (method === "GET" && path === "/crm/leads/duty") {
        return { members: [] };
      }
      return undefined;
    });

    await wrap(<LeadsScreen />, t);

    await waitFor(() => expect(screen.getByTestId("leads-quick-add-modal")).toBeTruthy());
    expect(screen.getByTestId("qa-name").props.value).toBe("Elena Vance");
    expect(screen.getByTestId("qa-display-name").props.value).toBe("Elena");
    expect(screen.getByTestId("qa-phone").props.value).toBe("+61433111222");
    expect(screen.getByTestId("qa-email").props.value).toBe("elena@vance.io");
    expect(screen.getByTestId("qa-notes").props.value).toBe("Interested in annual plan");
    expect(screen.getByTestId("qa-import-phonebook")).toBeTruthy();
  });
});

describe("ShareRedirectScreen and Android ACTION_SEND config plugin", () => {
  it("redirects mymail://share?text=... directly to /leads?quickAdd=1&sharedText=...", async () => {
    mockParams = { text: "Priya Nair\n0412 345 678" };
    await render(<ShareRedirectScreen />);
    expect(lastRedirectHref).toBe(
      `/leads?quickAdd=1&sharedText=${encodeURIComponent("Priya Nair\n0412 345 678")}`,
    );

    mockParams = {};
    await render(<ShareRedirectScreen />);
    expect(lastRedirectHref).toBe("/leads?quickAdd=1");
  });

  it("injects idempotent ACTION_SEND EXTRA_TEXT rewriting into Kotlin MainActivity", () => {
    const sampleMainActivity = [
      "package au.fintex.multies",
      "",
      "import android.os.Bundle",
      "import com.facebook.react.ReactActivity",
      "",
      "class MainActivity : ReactActivity() {",
      "  override fun onCreate(savedInstanceState: Bundle?) {",
      "    super.onCreate(null)",
      "  }",
      "}",
    ].join("\n");

    const patched = applyAndroidShareText(sampleMainActivity);
    expect(patched).toContain("import android.content.Intent");
    expect(patched).toContain("import android.net.Uri");
    expect(patched).toContain("rewriteShareIntent(intent)");
    expect(patched).toContain("override fun onNewIntent(intent: Intent)");
    expect(patched).toContain('Uri.parse("mymail://share?text=" + Uri.encode(combined))');
    // Idempotent on second application
    expect(applyAndroidShareText(patched)).toBe(patched);
  });
});
