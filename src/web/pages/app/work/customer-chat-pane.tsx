import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, errorMessage } from "@/web/lib/api";
import { cn } from "@/web/lib/cn";
import { mailDate, timeAgo } from "@/web/lib/format";
import { Button, ButtonLink } from "@/web/components/ui/button";
import { Avatar, Badge, Skeleton } from "@/web/components/ui/misc";
import { Textarea } from "@/web/components/ui/input";
import {
  IconBack, IconCheck, IconClock, IconContacts, IconLock, IconPlus, IconSend, IconTasks, IconUndo,
} from "@/web/components/ui/icon";
import { BrandGlyph, BrandTile } from "@/web/components/ui/brand-icons";
import { PROVIDER_LABEL, type ChannelProvider, type ConversationSummary } from "@/shared/channels";
import {
  NOTE_MAX, REPLY_MAX, replyWindow as socialReplyWindow,
  type InboxItemView, type InboxListResponse, type InboxNoteView, type InboxThreadResponse,
} from "@/shared/social-p2b";
import { ChatView, useChatConversations } from "../inbox-chat";
import { ChannelChip, useChannelsStatus } from "../channels-ui";
import { useConfig } from "@/web/lib/queries";
import { LoadError } from "@/web/components/load-error-t1g";

export type CustomerProviderFilter = "all" | "whatsapp" | "instagram" | "facebook" | "messenger" | "mock";

export type CustomerRowItem =
  | { kind: "channel"; at: number; conv: ConversationSummary }
  | { kind: "social"; at: number; item: InboxItemView };

const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";

export function useCustomerThreads() {
  const channels = useChannelsStatus();
  const chatOn = !!channels.data?.enabled;
  const convs = useChatConversations(chatOn, "open", null);
  const cfg = useConfig();
  const socialOn = !!(cfg.data?.socialP2 && cfg.data?.socialP2b !== false);
  const social = useQuery({
    queryKey: ["social-inbox", "list", "customer-dms"],
    queryFn: () => api.get<InboxListResponse>("/social/inbox?status=open"),
    enabled: socialOn,
    staleTime: 30_000,
    retry: false,
  });

  const rows = useMemo<CustomerRowItem[]>(() => {
    const out: CustomerRowItem[] = [];
    for (const conv of convs.data ?? []) {
      out.push({ kind: "channel", at: Date.parse(conv.lastMessageAt) || 0, conv });
    }
    for (const item of social.data?.items ?? []) {
      if (item.kind !== "message") continue;
      out.push({ kind: "social", at: Date.parse(item.receivedAt) || 0, item });
    }
    return out.sort((a, b) => b.at - a.at);
  }, [convs.data, social.data]);

  const unreadCount = useMemo(() => {
    let total = 0;
    for (const c of convs.data ?? []) total += c.unreadCount || 0;
    for (const it of social.data?.items ?? []) {
      if (it.kind === "message" && !it.repliedAt) total += 1;
    }
    return total;
  }, [convs.data, social.data]);

  return {
    channels,
    chatOn,
    convs,
    social,
    rows,
    unreadCount,
    isPending: (chatOn && convs.isPending && !convs.data) || (socialOn && social.isPending && !social.data),
  };
}

export function CustomerSidebar({
  filter,
  onFilter,
  selectedConv,
  selectedSocial,
  onSelectConv,
  onSelectSocial,
}: {
  filter: CustomerProviderFilter;
  onFilter: (f: CustomerProviderFilter) => void;
  selectedConv: string | null;
  selectedSocial: string | null;
  onSelectConv: (id: string) => void;
  onSelectSocial: (id: string) => void;
}) {
  const { channels, chatOn, rows, isPending } = useCustomerThreads();
  const activeWa = (channels.data?.channels ?? []).filter((c) => c.status === "active");
  const pairedWa = activeWa.some(
    (c) => c.bridgeMode !== "linked_device" || c.healthStatus === "connected" || c.healthStatus === "ok",
  );

  const visible = useMemo(() => {
    if (filter === "all") return rows;
    return rows.filter((r) => (r.kind === "channel" ? r.conv.provider === filter : r.item.app === filter));
  }, [rows, filter]);

  const filterButtons: { id: CustomerProviderFilter; label: string; brand?: string }[] = [
    { id: "all", label: "All" },
    { id: "whatsapp", label: "WhatsApp", brand: "whatsapp" },
    { id: "instagram", label: "Instagram", brand: "instagram" },
    { id: "facebook", label: "Facebook", brand: "facebook" },
  ];

  return (
    <div className="flex flex-col gap-2" data-testid="customer-chat-sidebar">
      <div className="flex items-center justify-between gap-1 px-1">
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter customer channels">
          {filterButtons.map((b) => {
            const active = filter === b.id;
            return (
              <button
                key={b.id}
                type="button"
                aria-label={b.label}
                aria-pressed={active}
                title={b.label}
                onClick={() => onFilter(b.id)}
                data-testid={`customer-filter-${b.id}`}
                className={cn(
                  "inline-flex h-7 items-center justify-center rounded-md border text-[12px] font-medium transition-colors",
                  b.brand ? "w-7 px-0" : "px-2",
                  active
                    ? "border-brand bg-brand-soft text-fg"
                    : "border-line bg-surface text-muted hover:bg-hover hover:text-fg",
                )}
              >
                {b.brand ? <BrandGlyph brand={b.brand} className="h-3.5 w-3.5" /> : b.label}
              </button>
            );
          })}
        </div>
        <Link
          to="/app/settings/channels"
          aria-label="Customer channel settings"
          title={pairedWa ? "WhatsApp connected" : "Customer channel settings"}
          data-testid="customer-connect-link"
          className="inline-flex h-7 items-center gap-1 rounded-md border border-line px-1.5 text-[11.5px] font-medium text-muted hover:bg-hover hover:text-fg"
        >
          <span className={cn("h-2 w-2 rounded-full", pairedWa ? "bg-ok" : "bg-warn")} />
          <IconPlus className="h-3 w-3" aria-hidden />
        </Link>
      </div>

      {isPending ? (
        <div className="space-y-2 px-1">
          <Skeleton className="h-12 rounded-lg" />
          <Skeleton className="h-12 rounded-lg" />
        </div>
      ) : !visible.length ? (
        <div className="rounded-lg border border-dashed border-line p-3 text-center">
          <p className="text-[12.5px] font-medium text-fg">
            {filter === "all" ? "No messages yet" : "No conversations match this filter"}
          </p>
          {filter !== "all" ? <button type="button" className="mt-2 text-[12px] text-brand-hover underline" onClick={() => onFilter("all")}>Show all conversations</button>
            : !pairedWa && <>
              {!chatOn && <p className="mt-1 text-[12px] text-subtle">Connect a channel to receive customer messages.</p>}
              <ButtonLink to="/app/settings/channels" size="sm" variant="secondary" className="mt-2 sm:hidden">Connect WhatsApp</ButtonLink>
            </>}
        </div>
      ) : (
        <ul className="space-y-0.5" aria-label="Customer conversations">
          {visible.map((r) => {
            if (r.kind === "channel") {
              const c = r.conv;
              const active = selectedConv === c.id;
              return (
                <li key={`c-${c.id}`}>
                  <button
                    type="button"
                    onClick={() => onSelectConv(c.id)}
                    aria-current={active ? "page" : undefined}
                    data-testid="chat-row"
                    data-conv={c.id}
                    className={cn(
                      "flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors",
                      active ? "bg-fill text-fg" : "hover:bg-hover",
                    )}
                  >
                    <span className="relative shrink-0">
                      <Avatar label={initials(c.contactName)} className="h-8 w-8 text-[11px]" />
                      <BrandTile brand={c.provider} size="xs" rounded="full" className="absolute -bottom-0.5 -right-0.5 h-4 w-4 ring-2 ring-bg" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-1">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <ChannelChip provider={c.provider} compact />
                          <span className={cn("truncate text-[13px]", c.unreadCount ? "font-semibold text-fg" : "font-medium text-fg")}>
                            {c.contactName}
                          </span>
                        </span>
                        <span className="shrink-0 text-[11px] text-subtle">{mailDate(c.lastMessageAt)}</span>
                      </span>
                      <span className="flex items-center gap-1">
                        <span className={cn("min-w-0 flex-1 truncate text-[12px]", c.unreadCount ? "text-fg" : "text-muted")}>
                          {c.snippet || PROVIDER_LABEL[c.provider as ChannelProvider]}
                        </span>
                        {c.unreadCount > 0 && (
                          <span className="grid h-4 min-w-4 shrink-0 place-items-center rounded-full bg-brand px-1 text-[10px] font-semibold text-white">
                            {c.unreadCount}
                          </span>
                        )}
                      </span>
                    </span>
                  </button>
                </li>
              );
            }
            const it = r.item;
            const active = selectedSocial === it.id;
            const who = it.authorName ?? it.authorHandle ?? "Contact";
            return (
              <li key={`s-${it.id}`}>
                <button
                  type="button"
                  onClick={() => onSelectSocial(it.id)}
                  aria-current={active ? "page" : undefined}
                  data-testid={`customer-row-social-${it.id}`}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors",
                    active ? "bg-fill text-fg" : "hover:bg-hover",
                  )}
                >
                  <span className="relative shrink-0">
                    <Avatar label={initials(who)} className="h-8 w-8 text-[11px]" />
                    <BrandTile brand={it.app} size="xs" rounded="full" className="absolute -bottom-0.5 -right-0.5 h-4 w-4 ring-2 ring-bg" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-1">
                      <span className={cn("truncate text-[13px]", !it.repliedAt ? "font-semibold text-fg" : "font-medium text-fg")}>
                        {who}
                      </span>
                      <span className="shrink-0 text-[11px] text-subtle">{timeAgo(it.receivedAt)}</span>
                    </span>
                    <span className="flex items-center gap-1">
                      <span className={cn("min-w-0 flex-1 truncate text-[12px]", !it.repliedAt ? "text-fg" : "text-muted")}>
                        {it.text}
                      </span>
                      {!it.repliedAt && <span className="h-2 w-2 shrink-0 rounded-full bg-brand" aria-hidden />}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function SocialDmThread({ id, onBack }: { id: string; onBack: () => void }) {
  const qc = useQueryClient();
  const thread = useQuery({
    queryKey: ["social-inbox", "item", id],
    queryFn: () => api.get<InboxThreadResponse>(`/social/inbox/${encodeURIComponent(id)}`),
  });
  const [text, setText] = useState("");
  const [mode, setMode] = useState<"reply" | "note">("reply");
  const now = Date.now();

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["social-inbox"] });
  };

  const patch = useMutation({
    mutationFn: (body: { status?: "open" | "done" }) =>
      api.patch<{ item: InboxItemView }>(`/social/inbox/${encodeURIComponent(id)}`, body),
    onSuccess: () => {
      toast.success("Updated");
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e, "Couldn't update")),
  });

  const send = useMutation({
    mutationFn: () =>
      mode === "note"
        ? api.post<{ note: InboxNoteView }>(`/social/inbox/${encodeURIComponent(id)}/notes`, { text })
        : api.post<{ note: InboxNoteView }>(`/social/inbox/${encodeURIComponent(id)}/reply`, { text }),
    onSuccess: (r) => {
      if (r.note.status === "failed") toast.error(r.note.error ?? "Reply didn't send.");
      else {
        toast.success(mode === "note" ? "Note added" : "Sent");
        setText("");
      }
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e, "Couldn't send")),
  });

  const task = useMutation({
    mutationFn: () => api.post<{ taskId: string }>(`/social/inbox/${encodeURIComponent(id)}/task`, {}),
    onSuccess: () => {
      toast.success("Task created");
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e, "Couldn't make task")),
  });

  if (thread.isPending) {
    return (
      <div className="space-y-3 p-5">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-24 rounded-xl" />
      </div>
    );
  }
  if (thread.error) {
    return (
      <div className="p-5">
        <LoadError onRetry={() => void thread.refetch()} />
      </div>
    );
  }

  const { item, notes } = thread.data;
  const w = socialReplyWindow(item.app, item.kind, item.lastInboundAt, now);
  const closedMsg = w.state === "closed" ? w.text : null;
  const limit = mode === "note" ? NOTE_MAX : REPLY_MAX;

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="social-dm-thread">
      <header className="flex items-center gap-2.5 border-b border-line px-4 py-3">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back"
          className="grid h-9 w-9 place-items-center rounded-lg text-muted hover:bg-hover sm:hidden"
        >
          <IconBack className="h-5 w-5" />
        </button>
        <BrandTile brand={item.app} size="sm" rounded="full" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-semibold">{item.authorName ?? item.authorHandle ?? "Contact"}</h2>
          <p className="truncate text-[12px] text-subtle">{item.accountLabel}</p>
        </div>
        {item.taskId ? (
          <ButtonLink to={`/app/tasks?task=${encodeURIComponent(item.taskId)}`} size="sm" variant="ghost">
            <IconTasks className="h-4 w-4" aria-hidden />Task
          </ButtonLink>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => task.mutate()} loading={task.isPending}>
            <IconTasks className="h-4 w-4" aria-hidden />Task
          </Button>
        )}
        {item.status === "open" ? (
          <Button size="sm" variant="outline" onClick={() => patch.mutate({ status: "done" })} loading={patch.isPending}>
            <IconCheck className="h-4 w-4" aria-hidden />Done
          </Button>
        ) : (
          <Button size="sm" variant="outline" onClick={() => patch.mutate({ status: "open" })} loading={patch.isPending}>
            <IconUndo className="h-4 w-4" aria-hidden />Reopen
          </Button>
        )}
      </header>

      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        <div className="max-w-[85%] rounded-2xl rounded-tl-md border border-line bg-fill/50 px-3.5 py-2.5">
          <p className="whitespace-pre-line break-words text-[14px]">{item.text}</p>
          <p className="mt-1 text-[11.5px] text-subtle">{timeAgo(item.receivedAt)}</p>
        </div>
        {notes.map((n) =>
          n.kind === "note" ? (
            <div key={n.id} className="rounded-xl border border-dashed border-line-strong bg-fill/50 px-3 py-2">
              <p className="flex items-center gap-1 text-[11.5px] font-medium text-muted">
                <IconLock className="h-3 w-3" />Note · {n.authorName ?? "Team"} · {timeAgo(n.createdAt)}
              </p>
              <p className="mt-1 whitespace-pre-line text-[13.5px]">{n.text}</p>
            </div>
          ) : (
            <div key={n.id} className="ml-auto max-w-[85%] rounded-2xl rounded-br-md bg-brand px-3.5 py-2.5 text-white">
              <p className="whitespace-pre-line break-words text-[14px]">{n.text}</p>
              <p className="mt-1 text-[11px] text-white/75">{timeAgo(n.createdAt)}</p>
            </div>
          ),
        )}
      </div>

      <div className="border-t border-line p-3">
        <div className="mb-2 flex items-center gap-2">
          <div className="inline-flex rounded-lg bg-fill p-0.5">
            {(["reply", "note"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={cn(
                  "rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors",
                  mode === m ? "bg-surface text-fg shadow-card" : "text-muted hover:text-fg",
                )}
              >
                {m === "reply" ? "Reply" : "Note"}
              </button>
            ))}
          </div>
          {w.state === "open" && mode === "reply" && (
            <Badge tone={w.leftMs < 3 * 3_600_000 ? "warn" : "neutral"}>
              <IconClock className="h-3 w-3" aria-hidden />{w.text}
            </Badge>
          )}
          {item.contactName && (
            <Badge tone="neutral" className="ml-auto">
              <IconContacts className="h-3 w-3" aria-hidden />{item.contactName}
            </Badge>
          )}
        </div>
        {mode === "reply" && closedMsg ? (
          <p className="rounded-lg bg-fill px-3 py-2 text-[12.5px] text-muted">{closedMsg}</p>
        ) : (
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim() && !send.isPending) send.mutate();
            }}
          >
            <Textarea
              rows={1}
              value={text}
              maxLength={limit}
              onChange={(e) => setText(e.target.value)}
              placeholder={mode === "note" ? "Team note..." : "Write a reply..."}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (text.trim() && !send.isPending) send.mutate();
                }
              }}
              className="max-h-36 min-h-10 flex-1 resize-none rounded-2xl py-2 text-[14px]"
            />
            <Button type="submit" size="icon" loading={send.isPending} disabled={!text.trim()} aria-label="Send">
              <IconSend className="h-4 w-4" />
            </Button>
          </form>
        )}
      </div>
    </div>
  );
}

export function CustomerMainPane({
  selectedConv,
  selectedSocial,
  onBack,
}: {
  selectedConv: string | null;
  selectedSocial: string | null;
  onBack: () => void;
}) {
  if (selectedConv) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <ChatView id={selectedConv} onBack={onBack} />
      </div>
    );
  }
  if (selectedSocial) {
    return <SocialDmThread id={selectedSocial} onBack={onBack} />;
  }
  return (
    <div className="m-auto max-w-sm p-6 text-center" data-testid="customer-chat-empty">
      <div className="mx-auto mb-3 flex items-center justify-center -space-x-1.5">
        <BrandTile brand="whatsapp" size="md" className="ring-2 ring-bg" />
        <BrandTile brand="instagram" size="md" className="ring-2 ring-bg" />
        <BrandTile brand="facebook" size="md" className="ring-2 ring-bg" />
      </div>
      <p className="text-[15px] font-semibold text-fg">Customer chats</p>
      <p className="mt-1 text-[13px] text-muted">Pick a thread or connect WhatsApp, Instagram, or Facebook.</p>
      <div className="mt-4 flex justify-center gap-2">
        <ButtonLink to="/app/settings/channels" size="sm">Connect WhatsApp</ButtonLink>
        <ButtonLink to="/app/social/accounts" size="sm" variant="secondary">Social accounts</ButtonLink>
      </div>
    </div>
  );
}
