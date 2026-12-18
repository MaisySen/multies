import { cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { contactName, dialerCandidates } from "@/lib/contacts";
import Contacts from "@/app/contacts";
import Docs from "@/app/docs";
import DocReader from "@/app/doc/[id]";
import FormResponsesScreen from "@/app/form/[id]";
import Forms from "@/app/forms";
import OneInbox from "@/app/one-inbox";
import { moreShortcuts, type MenuSection } from "@/lib/nav-menu";
import { taskColumns, visibleTaskSelection } from "@/lib/tasks";

const mockOpen = jest.fn();
const mockRefresh = jest.fn();
const mockPush = jest.fn();
const mockOlder = jest.fn();
const mockContacts = jest.fn();
jest.setTimeout(120_000);
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({ id: "record", name: "Intake" }),
  router: { canGoBack: () => true, navigate: (...args: unknown[]) => mockPush(...args), push: (...args: unknown[]) => mockPush(...args) },
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("@/lib/session", () => ({ useSession: () => ({
  me: { organization: {} }, status: "signedIn",
  transport: { request: async (_method: string, path: string) => {
    if (path.startsWith("/contacts?") && mockContacts.getMockImplementation()) return mockContacts(path);
    if (path === "/crm/leads/dedupe/review") throw new Error("Unavailable");
    return { members: [], contacts: [], total: 0 };
  } },
}) }));
jest.mock("@/lib/web-config", () => ({ flagOn: () => false, useWebConfig: () => ({ data: { docsPlus: true } }) }));
jest.mock("@/components/phonebook-modal", () => ({ PhonebookPickerModal: () => null }));
jest.mock("@/lib/offline", () => ({ useOffline: () => false }));
jest.mock("@/lib/web-open", () => ({ openWeb: (path: string) => mockOpen(path) }));
jest.mock("@/lib/docs-queries", () => ({
  useDoc: () => ({ refetch: mockRefresh, data: { id: "record", title: "Checklist", parentId: "parent", text: "Reader fallback", updatedAt: "2026-12-01" } }),
  imageHeaders: () => () => ({}),
  useDocComments: () => ({ data: { team: [{}], public: [] } }),
  openWebPath: (path: string) => mockOpen(path),
  useDocTree: () => ({ data: { count: 3, tree: [
    { id: "folder", title: "Operations", position: 0, children: [
      { id: "parent", title: "Release", position: 0, children: [{ id: "child", title: "Checklist", position: 0 }] },
    ] },
  ] } }),
}));
jest.mock("@/lib/m3-queries", () => ({
  useToggleForm: () => ({ isPending: false }),
  useFormResponses: () => ({
    refetch: mockRefresh,
    data: { pages: [{
      fields: ["a", "b", "c", "d"].map(id => ({ id, label: "Your answer" })), total: 51,
      responses: [{ id: "first", contactId: "lead", createdAt: "2026-12-01", answers: { a: "Long".repeat(65), b: ["Red", "Blue"], c: false, d: "Final note" } }],
    }] },
    hasNextPage: true, isRefetching: false, isFetchingNextPage: false, fetchNextPage: mockOlder,
  }),
  useForms: () => ({ refetch: mockRefresh, data: { forms: [
    { id: "a", name: "Intake", description: "New supplier", enabled: true, submitCount: 3 },
    { id: "b", name: "Feedback", description: null, enabled: false, submitCount: 1 },
  ] } }),
}));
jest.mock("@/lib/mpar3-queries", () => ({
  useOneInbox: (_lane: string, view: string) => ({ data: { items: view === "inbox" ? [
    { id: "work", kind: "note", title: "Check delivery", source: "task", at: "2026-01-01", read: true },
  ] : [] } }),
  useOneAct: () => ({}),
}));

// FlatList schedules batched rendering. Let the testing library advance those timers within act.
beforeEach(() => { jest.useFakeTimers(); });
afterEach(async () => { await cleanup(); jest.useRealTimers(); jest.clearAllMocks(); });

it("offers only available native shortcuts and respects hidden sections", () => {
  const section = (id: string, paths: string[]): MenuSection => ({
    id, label: id, to: "/app/" + id, icon: id,
    pages: paths.map((path) => ({ to: "/app/" + path, label: path, icon: path })),
  });
  const home = section("home", ["one-inbox"]);
  const docs = section("docs", ["docs", "forms"]);
  const contacts = section("contacts", ["contacts"]);
  const mail = section("mail", ["mail"]);
  expect(moreShortcuts([home, docs, mail, contacts], { inboxTd6: true }).map((s) => s.route))
    .toEqual(["/one-inbox", "/docs", "/forms", "/contacts"]);
  expect(moreShortcuts([home, contacts], { inboxTd6: false }).map((s) => s.route)).toEqual(["/contacts"]);
  expect(moreShortcuts([mail], { inboxTd6: true }).map((s) => s.route)).toEqual(["/one-inbox"]);
  expect(moreShortcuts([mail])).toEqual([]);
});

it("never substitutes other people for filtered or uncallable dialer selections", () => {
  const rows = [{ id: "one", phone: "5550100" }, { id: "two", phone: null }, { id: "three", phone: "5550103" }];
  expect(dialerCandidates(rows, null, (r) => r.id === "three")).toEqual([rows[2]]);
  expect(dialerCandidates(rows, new Set(["one"]))).toEqual([rows[0]]);
  expect(dialerCandidates(rows, new Set(["two", "elsewhere"]))).toEqual([]);
  expect(dialerCandidates(rows, new Set())).toEqual([]);
});

it("keeps bulk task actions scoped to the visible results after navigation or filtering", () => {
  expect(visibleTaskSelection(["a", "b"], [{ id: "b" }, { id: "c" }])).toEqual(["b"]);
  expect(visibleTaskSelection(["a"], [{ id: "c" }])).toEqual([]);
  expect(visibleTaskSelection(["b"], [])).toEqual([]);
});

it("groups tasks once even for shared categories, moved tasks and missing statuses", () => {
  const tasks = [
    { statusId: null, status: "todo" }, { statusId: "review", status: "todo" },
    { statusId: "old", status: "todo" }, { statusId: "gone", status: "done" },
  ] as const;
  const project = ["next", "review"].map((id) => ({ id, name: id, color: null, category: "todo" as const }));
  expect(taskColumns(tasks, project).map((col) => col.items)).toEqual([[tasks[0], tasks[2]], [tasks[1]], [tasks[3]]]);
  expect(taskColumns(tasks).map((col) => col.items.length)).toEqual([3, 0, 1]);
});

it("never reports an empty duplicate queue when the request failed", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await render(<QueryClientProvider client={client}><Contacts /></QueryClientProvider>);
  await fireEvent.press(screen.getByText("Dedupe Review"));
  expect(await screen.findByText("Couldn't load duplicate reviews")).toBeTruthy();
  expect(screen.queryByText("No duplicates waiting")).toBeNull();
  expect(screen.queryByTestId("contacts-search")).toBeNull();
  expect(screen.queryByTestId("contacts-power-dialer")).toBeNull();
  await fireEvent.press(screen.getByText("All"));
  expect(screen.getByTestId("contacts-search")).toBeTruthy();
});

it("loads the next contacts page without losing the first page", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const row = { name: "First person", email: "first@example.org", id: "first", phone: null, company: null };
  mockContacts.mockImplementation((path: string) => ({
    contacts: path.includes("offset=1") ? [{ ...row, name: "Second person", id: "second" }] : [row], total: 2,
  }));
  try {
    await render(<QueryClientProvider client={client}><Contacts /></QueryClientProvider>);
    await fireEvent.press(await screen.findByTestId("contacts-load-more"));
    expect(await screen.findByText("Second person")).toBeTruthy();
    expect(screen.getByText("First person")).toBeTruthy();
    expect(screen.queryByTestId("contacts-load-more")).toBeNull();
  } finally { mockContacts.mockReset(); }
});

it("counts matching titles only, shows the parent path and preserves expansion when cleared", async () => {
  await render(<Docs />);
  await fireEvent.press(screen.getByTestId("doc-toggle-folder"));
  await fireEvent.changeText(screen.getByTestId("docs-search"), " release ");
  expect(screen.getByText("1 matching")).toBeTruthy();
  expect(screen.getByText("Operations")).toBeTruthy();
  expect(screen.queryByTestId("doc-row-folder")).toBeNull();
  expect(screen.queryByTestId("doc-toggle-parent")).toBeNull();
  await fireEvent.press(screen.getByTestId("docs-search-clear"));
  expect(screen.getByTestId("doc-toggle-parent")).toBeTruthy();
  expect(screen.queryByTestId("doc-row-child")).toBeNull();
});

it("searches descriptions, recovers from an empty result and hands off to Forms", async () => {
  await render(<Forms />);
  await fireEvent.changeText(screen.getByTestId("forms-search"), " SUPPLIER ");
  expect(screen.getByTestId("form-a")).toBeTruthy();
  expect(screen.queryByTestId("form-b")).toBeNull();
  await fireEvent.changeText(screen.getByTestId("forms-search"), "nothing");
  await fireEvent.press(screen.getByTestId("forms-reset"));
  await fireEvent.press(screen.getByTestId("form-b"));
  expect(mockPush).toHaveBeenCalledWith(expect.objectContaining({ pathname: "/form/[id]", params: expect.objectContaining({ id: "b" }) }));
  await fireEvent.press(screen.getByTestId("forms-web"));
  expect(mockOpen).toHaveBeenCalledWith("/app/forms");
  expect(mockRefresh).toHaveBeenCalledTimes(1);
});

it("opens older responses, discloses long and repeated-label answers, and hands editing to the signed-in web route", async () => {
  await render(<FormResponsesScreen />);
  expect(screen.queryByTestId("form-toggle")).toBeNull();
  expect(screen.getByText("Red, Blue")).toBeTruthy();
  expect(screen.getByText("false")).toBeTruthy();
  expect(screen.queryByText("Final note")).toBeNull();
  await fireEvent.press(screen.getByTestId("response-contact-first"));
  expect(mockPush).toHaveBeenCalledWith({ pathname: "/contact/[id]", params: { id: "lead" } });
  await fireEvent.press(screen.getByTestId("response-review-first"));
  expect(mockOpen).toHaveBeenCalledWith("/app/forms/record/edit?tab=results&response=first");
  await fireEvent.press(screen.getByTestId("expand-first"));
  expect(screen.getByText("Final note")).toBeTruthy();
  expect(screen.getByText("Long".repeat(65))).toBeTruthy();
  await fireEvent.press(screen.getByTestId("form-older"));
  expect(mockOlder).toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId("form-edit-studio"));
  expect(mockOpen).toHaveBeenCalledWith("/app/forms/record/edit");
  expect(mockRefresh).toHaveBeenCalledTimes(2);
});

it("opens the parent, comments, sharing and editing from a nested doc with plain text", async () => {
  await render(<DocReader />);
  expect(screen.getByText("Reader fallback")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("doc-parent"));
  expect(mockPush).toHaveBeenCalledWith({ pathname: "/doc/[id]", params: { id: "parent" } });
  for (const action of ["comments", "share"]) {
    await fireEvent.press(screen.getByTestId("doc-" + action));
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/doc/" + action + "/[id]", params: { id: "record" } });
  }
  await fireEvent.press(screen.getByTestId("doc-web"));
  expect(mockOpen).toHaveBeenCalledWith("/app/docs/record");
  expect(mockRefresh).toHaveBeenCalledTimes(1);
});

it("uses the preferred contact name and a phone fallback", () => {
  expect(contactName({ name: "Long name", displayName: "Rae", email: "" })).toBe("Rae");
  expect(contactName({ name: "", email: "", phone: "+61400000123" })).toBe("+61400000123");
});

it("gets back to Inbox from an empty Later list without changing any items", async () => {
  await render(<OneInbox />);
  expect(screen.getByTestId("one-work")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("one-view-later"));
  expect(screen.queryByTestId("one-work")).toBeNull();
  await fireEvent.press(screen.getByTestId("one-back-to-inbox"));
  expect(screen.getByTestId("one-work")).toBeTruthy();
});
