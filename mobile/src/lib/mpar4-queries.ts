/**
 * MPAR4: React Query hooks for Ask Workspace AI, Contracts, Booking Plus, Tables, Sites, Helpdesk, and Help Center.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "./session";
import type {
  AskMessage,
  AskMode,
  AskState,
  AskThreadSummary,
  BookingEventDetail,
  BookingEventSummary,
  BookingResource,
  ContractRunSummary,
  ContractTemplateDetail,
  ContractTemplateSummary,
  HelpCenterArticle,
  HelpCenterInfo,
  HelpCenterQuestion,
  HelpdeskMacro,
  ResourceInbox,
  SiteComment,
  SitePageDetail,
  SitePageSummary,
  SiteState,
  SiteStats,
  TableDetail,
  TableRow,
  TableSummary,
  TicketDetailResponse,
  TicketListResponse,
  TicketPriority,
  TicketStatus,
  TicketView,
  TimePollDetail,
  TimePollSummary,
  WebChatMessage,
} from "./mpar4";

const status = (e: unknown) => (e as { status?: number } | null)?.status;
const retry = (k: number, e: unknown) => {
  const s = status(e);
  return !(s && s >= 400 && s < 500) && k < 2;
};
const enc = encodeURIComponent;

export const mpar4Keys = {
  askState: ["ask", "state"] as const,
  askThreads: (q: string) => ["ask", "threads", q] as const,
  askThread: (id: string) => ["ask", "thread", id] as const,
  contracts: ["contracts", "list"] as const,
  contractTpl: (id: string) => ["contracts", "template", id] as const,
  bookingResources: ["booking", "resources"] as const,
  bookingInbox: ["booking", "inbox"] as const,
  bookingPolls: ["booking", "polls"] as const,
  bookingPoll: (id: string) => ["booking", "poll", id] as const,
  bookingEvents: ["booking", "events"] as const,
  bookingEvent: (id: string) => ["booking", "event", id] as const,
  tables: ["tables", "list"] as const,
  tableDetail: (id: string) => ["tables", "detail", id] as const,
  tableRows: (id: string, view: string, q: string) => ["tables", "rows", id, view, q] as const,
  site: ["sites", "info"] as const,
  sitePages: ["sites", "pages"] as const,
  sitePage: (id: string) => ["sites", "page", id] as const,
  siteComments: (st: string) => ["sites", "comments", st] as const,
  siteStats: ["sites", "stats"] as const,
  hdTickets: (view: TicketView) => ["helpdesk", "tickets", view] as const,
  hdTicket: (id: string) => ["helpdesk", "ticket", id] as const,
  hdWeb: (id: string) => ["helpdesk", "web", id] as const,
  hdMacros: ["helpdesk", "macros"] as const,
  hcInfo: ["help-center", "info"] as const,
  hcArticles: ["help-center", "articles"] as const,
  hcQuestions: ["help-center", "questions"] as const,
};

// ---------------------------------------------------------------- Ask Workspace AI

export function useAskState() {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.askState, mode],
    retry,
    networkMode: "always",
    queryFn: () => transport.request<AskState>("GET", "/ask/state"),
  });
}

export function useAskThreads(q = "") {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.askThreads(q), mode],
    retry,
    networkMode: "always",
    queryFn: async () => (await transport.request<{ threads: AskThreadSummary[] }>("GET", q ? `/ask/threads?q=${enc(q)}` : "/ask/threads")).threads,
  });
}

export function useAskThread(id: string | null) {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.askThread(id ?? ""), mode],
    retry,
    networkMode: "always",
    enabled: !!id,
    queryFn: () => transport.request<{ thread: AskThreadSummary; messages: AskMessage[] }>("GET", `/ask/threads/${enc(id!)}`),
  });
}

export function useAskActions() {
  const { transport } = useSession();
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["ask"] });
  };
  return {
    ask: useMutation({
      mutationFn: (b: { mode?: AskMode; records?: {type: string; id: string}[]; question: string; threadId?: string | null; skillId?: string | null }) =>
        transport.request<{ thread: AskThreadSummary; message: AskMessage; usage?: AskState["usage"] }>("POST", "/ask", {
          question: b.question,
          ...(b.mode ? { mode: b.mode } : {}),
          ...(b.mode === "selected" ? { records: b.records } : {}),
          ...(b.threadId ? { threadId: b.threadId } : {}),
          ...(b.skillId ? { skillId: b.skillId } : {}),
        }),
      onSettled: refresh,
    }),
    applyProposal: useMutation({
      mutationFn: (p: { id: string; projectId?: string; confirmed?: boolean }) =>
        transport.request<{ proposal: unknown }>("POST", `/ask/proposals/${enc(p.id)}/apply`, {
          ...(p.projectId ? { projectId: p.projectId } : {}),
          ...(p.confirmed === true ? { confirmed: true } : {}),
        }),
      onSettled: refresh,
    }),
    dismissProposal: useMutation({
      mutationFn: (id: string) => transport.request<unknown>("POST", `/ask/proposals/${enc(id)}/dismiss`, {}),
      onSettled: refresh,
    }),
    applyCard: useMutation({
      mutationFn: (p: { id: string; projectId?: string }) =>
        transport.request<unknown>("POST", `/ask/cards/${enc(p.id)}/apply`, p.projectId ? { projectId: p.projectId } : {}),
      onSettled: refresh,
    }),
    dismissCard: useMutation({
      mutationFn: (id: string) => transport.request<unknown>("POST", `/ask/cards/${enc(id)}/dismiss`, {}),
      onSettled: refresh,
    }),
    saveToDoc: useMutation({
      mutationFn: (p: { messageId: string; share?: boolean }) =>
        transport.request<{ docId: string }>("POST", `/ask/messages/${enc(p.messageId)}/doc`, p.share ? { share: true } : {}),
      onSettled: () => {
        void qc.invalidateQueries({ queryKey: ["docs"] });
      },
    }),
    deleteThread: useMutation({
      mutationFn: (id: string) => transport.request<unknown>("DELETE", `/ask/threads/${enc(id)}`),
      onSettled: refresh,
    }),
  };
}

// ---------------------------------------------------------------- Contracts

export function useContracts() {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.contracts, mode],
    retry,
    networkMode: "always",
    queryFn: () =>
      transport.request<{ templates: ContractTemplateSummary[]; canManage: boolean; note: string; recent: ContractRunSummary[] }>(
        "GET",
        "/contracts",
      ),
  });
}

export function useContractTemplate(id: string) {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.contractTpl(id), mode],
    retry,
    networkMode: "always",
    enabled: !!id,
    queryFn: () => transport.request<ContractTemplateDetail>("GET", `/contracts/templates/${enc(id)}`),
  });
}

export function useContractActions() {
  const { transport } = useSession();
  const qc = useQueryClient();
  return {
    generate: useMutation({
      mutationFn: (b: { templateId: string; answers: Record<string, string | number>; reminders: boolean }) =>
        transport.request<{ id: string; doc: { id: string; title: string }; tasks: { id: string; title: string; due: string }[] }>(
          "POST",
          "/contracts/generate",
          b,
        ),
      onSettled: () => {
        void qc.invalidateQueries({ queryKey: ["contracts"] });
        void qc.invalidateQueries({ queryKey: ["docs"] });
        void qc.invalidateQueries({ queryKey: ["tasks"] });
      },
    }),
  };
}

// ---------------------------------------------------------------- Booking Plus

export function useBookingResources(enabled = true) {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.bookingResources, mode],
    retry,
    networkMode: "always",
    enabled,
    queryFn: async () => (await transport.request<{ resources: BookingResource[] }>("GET", "/booking/resources")).resources,
  });
}

export function useResourceInbox(enabled = true) {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.bookingInbox, mode],
    retry,
    networkMode: "always",
    enabled,
    queryFn: () => transport.request<ResourceInbox>("GET", "/booking/inbox"),
  });
}

export function useBookingPolls(enabled = true) {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.bookingPolls, mode],
    retry,
    networkMode: "always",
    enabled,
    queryFn: async () => (await transport.request<{ polls: TimePollSummary[] }>("GET", "/booking/polls")).polls,
  });
}

export function useBookingPoll(id: string) {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.bookingPoll(id), mode],
    retry,
    networkMode: "always",
    enabled: !!id,
    queryFn: async () => (await transport.request<{ poll: TimePollDetail }>("GET", `/booking/polls/${enc(id)}`)).poll,
  });
}

export function useBookingEvents(enabled = true) {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.bookingEvents, mode],
    retry,
    networkMode: "always",
    enabled,
    queryFn: async () => (await transport.request<{ events: BookingEventSummary[] }>("GET", "/booking/events")).events,
  });
}

export function useBookingEvent(id: string) {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.bookingEvent(id), mode],
    retry,
    networkMode: "always",
    enabled: !!id,
    queryFn: () => transport.request<BookingEventDetail>("GET", `/booking/events/${enc(id)}`),
  });
}

export function useBookingPlusActions() {
  const { transport } = useSession();
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["booking"] });
  };
  return {
    bookResource: useMutation({
      mutationFn: (b: { resourceId: string; startsAt: string; endsAt: string; title?: string }) =>
        transport.request<unknown>("POST", "/booking/resource-bookings", b),
      onSettled: refresh,
    }),
    cancelResourceBooking: useMutation({
      mutationFn: (id: string) => transport.request<unknown>("POST", `/booking/resource-bookings/${enc(id)}/cancel`, {}),
      onSettled: refresh,
    }),
    decideResourceBooking: useMutation({
      mutationFn: (p: { id: string; approve: boolean }) =>
        transport.request<unknown>("POST", `/booking/resource-bookings/${enc(p.id)}/decide`, { approve: p.approve }),
      onSettled: refresh,
    }),
    createPoll: useMutation({
      mutationFn: (b: { title: string; durationMin?: number; options: string[] }) =>
        transport.request<{ poll: TimePollSummary }>("POST", "/booking/polls", b),
      onSettled: refresh,
    }),
    togglePoll: useMutation({
      mutationFn: (p: { id: string; open: boolean }) =>
        transport.request<unknown>("PATCH", `/booking/polls/${enc(p.id)}`, { open: p.open }),
      onSettled: refresh,
    }),
    pickPollWinner: useMutation({
      mutationFn: (p: { id: string; optionId: string }) =>
        transport.request<unknown>("POST", `/booking/polls/${enc(p.id)}/pick`, { optionId: p.optionId }),
      onSettled: refresh,
    }),
    checkInTicket: useMutation({
      mutationFn: (p: { eventId: string; code: string; ticketId?: string; undo?: boolean }) =>
        transport.request<unknown>("POST", `/booking/events/${enc(p.eventId)}/check-in`, {
          code: p.code,
          ticketId: p.ticketId ?? null,
          undo: !!p.undo,
        }),
      onSettled: refresh,
    }),
    cancelEvent: useMutation({
      mutationFn: (id: string) => transport.request<unknown>("POST", `/booking/events/${enc(id)}/cancel`, {}),
      onSettled: refresh,
    }),
  };
}

// ---------------------------------------------------------------- Tables

export function useTables() {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.tables, mode],
    retry,
    networkMode: "always",
    queryFn: async () => (await transport.request<{ tables: TableSummary[] }>("GET", "/tables")).tables,
  });
}

export function useTableDetail(id: string) {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.tableDetail(id), mode],
    retry,
    networkMode: "always",
    enabled: !!id,
    queryFn: () => transport.request<TableDetail>("GET", `/tables/${enc(id)}`),
  });
}

export function useTableRows(id: string, opts: { view?: string; q?: string } = {}) {
  const { transport, mode } = useSession();
  const view = opts.view ?? "";
  const q = opts.q ?? "";
  const qs = [view ? `view=${enc(view)}` : "", q ? `q=${enc(q)}` : ""].filter(Boolean).join("&");
  return useQuery({
    queryKey: [...mpar4Keys.tableRows(id, view, q), mode],
    retry,
    networkMode: "always",
    enabled: !!id,
    queryFn: () => transport.request<{ rows: TableRow[]; nextCursor?: string | null }>("GET", `/tables/${enc(id)}/rows${qs ? `?${qs}` : ""}`),
  });
}

export function useTableActions(tableId?: string) {
  const { transport } = useSession();
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["tables"] });
  };
  return {
    createTable: useMutation({
      mutationFn: (b: { title?: string; template?: "clients" | "stock" | "jobs" | null }) =>
        transport.request<{ table: TableSummary }>("POST", "/tables", b),
      onSettled: refresh,
    }),
    createRow: useMutation({
      mutationFn: (cells: Record<string, unknown>) =>
        transport.request<{ rows: TableRow[] }>("POST", `/tables/${enc(tableId!)}/rows`, { rows: [cells] }),
      onSettled: refresh,
    }),
    updateRow: useMutation({
      mutationFn: (p: { id: string; cells: Record<string, unknown>; version?: number }) =>
        transport.request<{ rows: TableRow[] }>("PATCH", `/tables/${enc(tableId!)}/rows`, { rows: [p] }),
      onSettled: refresh,
    }),
    deleteRows: useMutation({
      mutationFn: (ids: string[]) =>
        transport.request<unknown>("POST", `/tables/${enc(tableId!)}/rows/delete`, { ids }),
      onSettled: refresh,
    }),
  };
}

// ---------------------------------------------------------------- Sites

export function useSite() {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.site, mode],
    retry,
    networkMode: "always",
    queryFn: () => transport.request<SiteState>("GET", "/sites"),
  });
}

export function useSitePages(enabled = true) {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.sitePages, mode],
    retry,
    networkMode: "always",
    enabled,
    queryFn: async () => (await transport.request<{ pages: SitePageSummary[] }>("GET", "/sites/pages")).pages,
  });
}

export function useSitePage(id: string) {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.sitePage(id), mode],
    retry,
    networkMode: "always",
    enabled: !!id,
    queryFn: () => transport.request<{ page: SitePageDetail; site: SiteState["site"] }>("GET", `/sites/pages/${enc(id)}`),
  });
}

export function useSiteComments(st: "pending" | "approved" | "rejected", enabled = true) {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.siteComments(st), mode],
    retry,
    networkMode: "always",
    enabled,
    queryFn: async () => (await transport.request<{ comments: SiteComment[] }>("GET", `/sites/comments?status=${st}`)).comments,
  });
}

export function useSiteStats(enabled = true) {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.siteStats, mode],
    retry,
    networkMode: "always",
    enabled,
    queryFn: async (): Promise<SiteStats> => {
      const raw = await transport.request<{ total?: number; totalViews?: number; pages?: { id: string; title: string; views: number }[] }>(
        "GET",
        "/sites/stats?days=30",
      );
      return {
        totalViews: raw.total ?? raw.totalViews ?? 0,
        pages: raw.pages ?? [],
      };
    },
  });
}

export function useSiteActions() {
  const { transport } = useSession();
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["sites"] });
  };
  return {
    startSite: useMutation({
      mutationFn: (b: { name: string; slug: string }) => transport.request<SiteState>("POST", "/sites", b),
      onSettled: refresh,
    }),
    createPage: useMutation({
      mutationFn: (b: { title: string; slug?: string }) => transport.request<{ page: SitePageDetail }>("POST", "/sites/pages", b),
      onSettled: refresh,
    }),
    savePage: useMutation({
      mutationFn: (p: { id: string; title?: string; description?: string; membersCanView?: boolean; commentsOn?: boolean }) =>
        transport.request<{ page: SitePageDetail }>("PATCH", `/sites/pages/${enc(p.id)}`, {
          ...(p.title !== undefined ? { title: p.title } : {}),
          ...(p.description !== undefined ? { description: p.description } : {}),
          ...(p.membersCanView !== undefined ? { membersCanView: p.membersCanView } : {}),
          ...(p.commentsOn !== undefined ? { commentsOn: p.commentsOn } : {}),
        }),
      onSettled: refresh,
    }),
    publishPage: useMutation({
      mutationFn: (id: string) => transport.request<{ page: SitePageDetail }>("POST", `/sites/pages/${enc(id)}/publish`, {}),
      onSettled: refresh,
    }),
    unpublishPage: useMutation({
      mutationFn: (id: string) => transport.request<{ page: SitePageDetail }>("POST", `/sites/pages/${enc(id)}/unpublish`, {}),
      onSettled: refresh,
    }),
    moderateComment: useMutation({
      mutationFn: (p: { id: string; status: "approved" | "rejected" | "pending" | "delete" }) =>
        transport.request<unknown>("PATCH", `/sites/comments/${enc(p.id)}`, { status: p.status }),
      onSettled: refresh,
    }),
  };
}

// ---------------------------------------------------------------- Helpdesk & Help Center

export function useHelpdeskTickets(view: TicketView, opts?: { priority?: string; kind?: string }) {
  const { transport, mode } = useSession();
  const params = new URLSearchParams({ view });
  if (opts?.priority) params.set("priority", opts.priority);
  if (opts?.kind) params.set("kind", opts.kind);
  const qs = params.toString();
  return useQuery({
    queryKey: [...mpar4Keys.hdTickets(view), opts?.priority ?? "", opts?.kind ?? "", mode],
    retry,
    networkMode: "always",
    queryFn: () => transport.request<TicketListResponse>("GET", `/helpdesk/tickets?${qs}`),
  });
}

export function useHelpdeskTicket(id: string) {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.hdTicket(id), mode],
    retry,
    networkMode: "always",
    enabled: !!id,
    queryFn: () => transport.request<TicketDetailResponse>("GET", `/helpdesk/tickets/${enc(id)}`),
  });
}

export function useHelpdeskWebThread(id: string, enabled: boolean) {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.hdWeb(id), mode],
    retry,
    networkMode: "always",
    enabled: !!id && enabled,
    queryFn: async (): Promise<WebChatMessage[]> => {
      const raw = await transport.request<{
        messages: {
          id: string;
          sender?: string;
          author?: string;
          authorName?: string | null;
          name?: string | null;
          text: string;
          createdAt?: string | number;
          at?: string | number;
        }[];
      }>("GET", `/helpdesk/tickets/${enc(id)}/web`);
      return (raw.messages ?? []).map((m) => ({
        id: m.id,
        sender: m.sender ?? m.author ?? "visitor",
        authorName: m.authorName ?? m.name ?? null,
        text: m.text,
        createdAt: m.createdAt ?? m.at ?? "",
      }));
    },
  });
}

export function useHelpdeskMacros() {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.hdMacros, mode],
    retry,
    networkMode: "always",
    queryFn: async () => (await transport.request<{ macros: HelpdeskMacro[] }>("GET", "/helpdesk/macros")).macros,
  });
}

export function useHelpdeskActions(ticketId?: string) {
  const { transport } = useSession();
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["helpdesk"] });
  };
  return {
    patchTicket: useMutation({
      mutationFn: (p: { status?: TicketStatus; priority?: TicketPriority; assigneeUserId?: string | null }) =>
        transport.request<TicketDetailResponse>("PATCH", `/helpdesk/tickets/${enc(ticketId!)}`, p),
      onSettled: refresh,
    }),
    markRead: useMutation({
      mutationFn: (id: string) => transport.request<unknown>("POST", `/helpdesk/tickets/${enc(id)}/read`, {}),
      onSettled: refresh,
    }),
    replyWeb: useMutation({
      mutationFn: (p: { text: string; note?: boolean }) =>
        transport.request<unknown>("POST", `/helpdesk/tickets/${enc(ticketId!)}/web`, p),
      onSettled: refresh,
    }),
    runMacro: useMutation({
      mutationFn: (macroId: string) =>
        transport.request<TicketDetailResponse & { reply?: string | null }>("POST", `/helpdesk/tickets/${enc(ticketId!)}/macros/${enc(macroId)}`, {}),
      onSettled: refresh,
    }),
  };
}

export function useHelpCenter() {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.hcInfo, mode],
    retry,
    networkMode: "always",
    queryFn: async (): Promise<HelpCenterInfo> => {
      const raw = await transport.request<
        | {
            settings: { on: boolean; slug: string; name: string } | null;
            suggestedSlug?: string;
            orgName?: string;
            canEdit?: boolean;
            url?: string | null;
          }
        | HelpCenterInfo
      >("GET", "/help-center");
      if ("settings" in raw) {
        return {
          on: !!raw.settings?.on,
          name: raw.settings?.name || raw.orgName || "Help Center",
          slug: raw.settings?.slug || raw.suggestedSlug || "help",
          url: raw.url ?? null,
          canManage: !!raw.canEdit,
        };
      }
      return raw;
    },
  });
}

export function useHelpCenterArticles() {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.hcArticles, mode],
    retry,
    networkMode: "always",
    queryFn: async () => (await transport.request<{ articles: HelpCenterArticle[] }>("GET", "/help-center/articles")).articles,
  });
}

export function useHelpCenterQuestions() {
  const { transport, mode } = useSession();
  return useQuery({
    queryKey: [...mpar4Keys.hcQuestions, mode],
    retry,
    networkMode: "always",
    queryFn: async () => (await transport.request<{ questions: HelpCenterQuestion[] }>("GET", "/help-center/questions")).questions,
  });
}

export function useHelpCenterActions() {
  const { transport } = useSession();
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["help-center"] });
  };
  return {
    updateArticle: useMutation({
      mutationFn: (p: { id: string; status: "draft" | "published" }) =>
        transport.request<{ article: HelpCenterArticle }>("PATCH", `/help-center/articles/${enc(p.id)}`, { status: p.status }),
      onSettled: refresh,
    }),
    answerQuestion: useMutation({
      mutationFn: (p: { id: string; body: string }) =>
        transport.request<{ question: HelpCenterQuestion }>("POST", `/help-center/questions/${enc(p.id)}/answers`, { body: p.body }),
      onSettled: refresh,
    }),
    moderateQuestion: useMutation({
      mutationFn: (p: { id: string; status: "pending" | "published" | "hidden" }) =>
        transport.request<{ question: HelpCenterQuestion }>("PATCH", `/help-center/questions/${enc(p.id)}`, { status: p.status }),
      onSettled: refresh,
    }),
  };
}
