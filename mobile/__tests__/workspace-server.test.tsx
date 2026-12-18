import { randomUUID } from "node:crypto";
import { request } from "node:http";
import { Alert } from "react-native";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HttpTransport } from "@/api/transport";
import type { Jar } from "@/lib/cookies";
import Contacts from "@/app/contacts";
import Contact from "@/app/contact/[id]";
import Docs from "@/app/docs";
import Doc from "@/app/doc/[id]";
import Forms from "@/app/forms";
import Form from "@/app/form/[id]";

// Optional local integration test. Point only at a local development app with
// outbound delivery set to log. The native screens use their normal HTTP queries.
const base = process.env.MULTIES_NATIVE_TEST_ORIGIN;
const local = base && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(base) ? it : it.skip;
let mockParams: { id?: string; name?: string } = {};
const mockSession: Record<string, unknown> = { mode: "live", status: "signedIn" };
jest.mock("@/lib/session", () => ({ useSession: () => mockSession }));
jest.mock("@/lib/offline", () => ({ useOffline: () => false }));
jest.mock("@/components/phonebook-modal", () => ({ PhonebookPickerModal: () => null }));
jest.mock("expo-router", () => ({
  useIsFocused: () => true,
  Stack: { Screen: () => null },
  router: { canGoBack: () => true },
  useLocalSearchParams: () => mockParams,
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

// Jest has no platform networking layer. Restrict requests to this one local server.
const localFetch = ((url: string, options: RequestInit) => new Promise((resolve, reject) => {
  if (!url.startsWith(base + "/api/")) return reject(new Error("Expected the local app API"));
  const req = request(url, { method: options.method, headers: options.headers as Record<string, string> }, res => {
    let text = "";
    res.setEncoding("utf8");
    res.on("data", data => { text += data; });
    res.on("end", () => {
      const headers = new Headers();
      for (const [name, value] of Object.entries(res.headers)) {
        if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      }
      resolve(new Response(text, { status: res.statusCode ?? 500, headers }));
    });
  });
  req.on("error", reject);
  req.end(options.body ?? undefined);
})) as typeof fetch;

local("signed-in HTTP requests populate the native directories and detail screens", async () => {
  let jar: Jar = {};
  const transport = new HttpTransport({ get: () => jar, set: next => { jar = next; } }, undefined, base, localFetch);
  await transport.request("POST", "/auth/sign-up/email", {
    name: "Native reviewer", email: randomUUID() + "@example.com", password: randomUUID(),
  });
  mockSession.transport = transport;
  mockSession.me = await transport.request("GET", "/account/me");
  const { contact } = await transport.request<{ contact: { id: string } }>("POST", "/contacts",
    { name: "Rae Lee", email: "rae@example.org", phone: "+61400000123" });
  await transport.request("POST", "/crm/next-step",
    { entityType: "contact", entityId: contact.id, title: "Confirm the delivery", due: "2027-04-16" });
  const { doc } = await transport.request<{ doc: { id: string } }>("POST", "/docs",
    { title: "Project notes", text: "Check the delivery date", links: [{ type: "contact", id: contact.id }] });
  const { form } = await transport.request<{ form: { id: string; name: string } }>("POST", "/forms",
    { name: "Delivery survey", target: "task", fields: [{ label: "How was the delivery?", type: "text" }] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  async function check(element: React.ReactElement, id: string, params = {}) {
    mockParams = params;
    await render(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
    await screen.findByTestId(id, {}, { timeout: 12_000 });
    if (id === "form-edit-studio") {
      const prompt = jest.spyOn(Alert, "alert").mockImplementation(() => {});
      try {
        for (const label of ["Pause form", "Resume form"]) {
          await fireEvent.press(await screen.findByText(label));
          const action = prompt.mock.calls.at(-1)?.[2]?.find(button => button.text === label);
          expect(action).toBeDefined();
          await act(async () => { action?.onPress?.(); });
          await screen.findByText(label === "Pause form" ? "Resume form" : "Pause form");
          const live = await transport.request<{ enabled: boolean }>("GET", `/forms/${form.id}/response-head`);
          expect(live.enabled).toBe(label === "Resume form");
        }
      } finally {
        prompt.mockRestore();
      }
    }
    if (id === "contact-name") {
      expect(screen.getByTestId("contact-next-task")).toBeTruthy();
      await fireEvent.press(screen.getByTestId("toggle-contact-docs"));
      await screen.findByTestId("linked-doc-" + doc.id, {}, { timeout: 12_000 });
    }
    await cleanup();
  }
  try {
    await check(<Forms />, "form-" + form.id);
    await check(<Form />, "form-edit-studio", { id: form.id, name: form.name });
    await check(<Docs />, "doc-row-" + doc.id);
    await check(<Doc />, "doc-reader", { id: doc.id });
    await check(<Contacts />, "contact-" + contact.id);
    await check(<Contact />, "contact-name", { id: contact.id });
  } finally {
    await cleanup();
    client.clear();
  }
}, 120_000);
