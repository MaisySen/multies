import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { fullDate, initials, timeAgo } from "@/web/lib/format";
import { Button } from "@/web/components/ui/button";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { Avatar, Badge, Card, EmptyState, Skeleton } from "@/web/components/ui/misc";
import {
  IconActivity,
  IconCheck,
  IconClose,
  IconExternalLink,
  IconEye,
  IconFilePdf,
  IconMail,
  IconPhone,
  IconPlus,
  IconShieldCheck,
  IconSparkle,
  IconTag,
  IconWhatsapp,
} from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";
import {
  OutreachComposer,
  type ConsentRecordRow,
  type OutreachContact,
} from "./outreach-composer";

export interface LeadRecord extends OutreachContact {
  title?: string | null;
  source?: string;
  leadSourceRef?: string | null;
  ownerUserId?: string | null;
  assignedAt?: string | null;
  firstResponseAt?: string | null;
  followUpAt?: string | null;
  lastViewedContentAt?: string | null;
  lastContactAt?: string | null;
  messageCount?: number;
}

interface LeadStage {
  id: string;
  key: string;
  label: string;
  color: string;
  position: number;
  isDefault: boolean;
}

interface GroupItem {
  id: string;
  name: string;
  color: string;
}

interface CustomFieldDef {
  id: string;
  entityType: "contact" | "deal";
  key: string;
  label: string;
  fieldType: "text" | "number" | "date" | "select" | "boolean";
  options: string[];
  position: number;
}

interface CustomFieldValueRow {
  fieldId: string;
  entityId: string;
  key: string;
  label: string;
  fieldType: "text" | "number" | "date" | "select" | "boolean";
  value: unknown;
}

interface AiDraftRow {
  id: string;
  contactId: string;
  channel: "whatsapp" | "email" | "sms";
  subject: string;
  body: string;
  suggestedAssetId: string | null;
  suggestedSlotsJson?: string;
  suggestedSlots?: string[];
  status: "pending" | "approved" | "dismissed";
  source: "ai" | "deterministic";
  createdAt: string;
}

interface TrackedViewSummary {
  linkId: string;
  token: string;
  path?: string;
  assetId: string;
  assetTitle: string;
  assetKind: "pdf" | "page" | "link";
  pageCount: number | null;
  viewCount: number;
  totalDwellMs: number;
  lastViewedAt: string | null;
  pageDwellMs?: Record<string, number>;
  pageDwell?: Record<string, number>;
}

interface TimelineEventRow {
  id: string;
  kind: string;
  title: string;
  summary: string;
  metadata: Record<string, unknown>;
  actorId: string | null;
  occurredAt: string;
}

export interface LeadDetailPanelProps {
  contact: LeadRecord;
  onClose?: () => void;
  onUpdated?: () => void;
  className?: string;
}

function parseSuggestedSlots(draft: AiDraftRow): string[] {
  if (Array.isArray(draft.suggestedSlots)) return draft.suggestedSlots;
  if (!draft.suggestedSlotsJson) return [];
  try {
    const parsed: unknown = JSON.parse(draft.suggestedSlotsJson);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function formatDwellSeconds(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `${m}m ${rem}s` : `${m}m`;
}

function leadStateTone(state?: string): "ok" | "brand" | "warn" | "neutral" {
  if (state === "ENGAGED") return "ok";
  if (state === "CONTACTED") return "brand";
  if (state === "DEDUPE_REVIEW" || state === "RECEIVED") return "warn";
  return "neutral";
}

export function LeadDetailPanel({
  contact,
  onClose,
  onUpdated,
  className,
}: LeadDetailPanelProps) {
  const qc = useQueryClient();
  const [selectedStage, setSelectedStage] = useState(contact.leadStatus || "new");
  const [newGroupName, setNewGroupName] = useState("");
  const [showNewFieldForm, setShowNewFieldForm] = useState(false);
  const [newFieldLabel, setNewFieldLabel] = useState("");
  const [newFieldType, setNewFieldType] = useState<"text" | "number" | "date" | "select" | "boolean">("text");
  const [fieldDrafts, setFieldDrafts] = useState<Record<string, string>>({});
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});

  useEffect(() => {
    setSelectedStage(contact.leadStatus || "new");
    setFieldDrafts({});
    setDraftEdits({});
  }, [contact.id, contact.leadStatus]);

  const stagesQuery = useQuery({
    queryKey: ["crm-lead-stages"],
    queryFn: async () => (await api.get<{ stages: LeadStage[] }>("/crm/leads/stages")).stages,
    staleTime: 60_000,
  });

  const allGroupsQuery = useQuery({
    queryKey: ["crm-groups"],
    queryFn: async () => (await api.get<{ groups: GroupItem[] }>("/crm/leads/groups")).groups,
    staleTime: 30_000,
  });

  const contactGroupsQuery = useQuery({
    queryKey: ["crm-contact-groups", contact.id],
    queryFn: async () =>
      (await api.get<{ groups: GroupItem[] }>(`/crm/leads/contacts/${encodeURIComponent(contact.id)}/groups`)).groups,
  });

  const customFieldDefsQuery = useQuery({
    queryKey: ["crm-custom-fields", "contact"],
    queryFn: async () =>
      (await api.get<{ fields: CustomFieldDef[] }>("/crm/leads/custom-fields?entityType=contact")).fields,
    staleTime: 30_000,
  });

  const customFieldValuesQuery = useQuery({
    queryKey: ["crm-contact-custom-fields", contact.id],
    queryFn: async () =>
      (
        await api.get<{ values: CustomFieldValueRow[] }>(
          `/crm/leads/contacts/${encodeURIComponent(contact.id)}/custom-fields`,
        )
      ).values,
  });

  const aiDraftsQuery = useQuery({
    queryKey: ["crm-ai-drafts", contact.id],
    queryFn: async () => {
      const res = await api.get<{ drafts?: AiDraftRow[]; items?: AiDraftRow[] }>(
        `/crm/engage/ai-drafts?contactId=${encodeURIComponent(contact.id)}`,
      );
      const list = res.drafts ?? res.items ?? [];
      return list.filter((d) => d.contactId === contact.id && d.status === "pending");
    },
  });

  const trackedViewsQuery = useQuery({
    queryKey: ["crm-contact-tracked-views", contact.id],
    queryFn: async () => {
      const res = await api.get<{ views?: TrackedViewSummary[]; items?: TrackedViewSummary[] }>(
        `/crm/engage/contacts/${encodeURIComponent(contact.id)}/tracked-views`,
      );
      return res.views ?? res.items ?? [];
    },
  });

  const consentsQuery = useQuery({
    queryKey: ["crm-contact-consents", contact.id],
    queryFn: async () =>
      (
        await api.get<{ consents: ConsentRecordRow[] }>(
          `/crm/leads/contacts/${encodeURIComponent(contact.id)}/consents`,
        )
      ).consents,
  });

  const timelineQuery = useQuery({
    queryKey: ["crm-contact-timeline", contact.id],
    queryFn: async () =>
      (
        await api.get<{ events: TimelineEventRow[] }>(
          `/crm/leads/contacts/${encodeURIComponent(contact.id)}/timeline?limit=50`,
        )
      ).events,
  });

  const stageMutation = useMutation({
    mutationFn: (leadStatus: string) =>
      api.put(`/crm/leads/contacts/${encodeURIComponent(contact.id)}/status`, { leadStatus }),
    onSuccess: (_data, leadStatus) => {
      setSelectedStage(leadStatus);
      toast.success("Lead stage updated.");
      void qc.invalidateQueries({ queryKey: ["crm-contact-timeline", contact.id] });
      void qc.invalidateQueries({ queryKey: ["crm-leads"] });
      void qc.invalidateQueries({ queryKey: ["contacts"] });
      onUpdated?.();
    },
    onError: (err) => showError(err as Error),
  });

  const assignGroupMutation = useMutation({
    mutationFn: (groupId: string) =>
      api.post(`/crm/leads/contacts/${encodeURIComponent(contact.id)}/groups/${encodeURIComponent(groupId)}`, {}),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["crm-contact-groups", contact.id] });
    },
    onError: (err) => showError(err as Error),
  });

  const removeGroupMutation = useMutation({
    mutationFn: (groupId: string) =>
      api.del(`/crm/leads/contacts/${encodeURIComponent(contact.id)}/groups/${encodeURIComponent(groupId)}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["crm-contact-groups", contact.id] });
    },
    onError: (err) => showError(err as Error),
  });

  const createGroupMutation = useMutation({
    mutationFn: async (name: string) => {
      const created = await api.post<{ group: GroupItem }>("/crm/leads/groups", { name });
      await api.post(
        `/crm/leads/contacts/${encodeURIComponent(contact.id)}/groups/${encodeURIComponent(created.group.id)}`,
        {},
      );
      return created.group;
    },
    onSuccess: () => {
      setNewGroupName("");
      toast.success("Tag created and assigned.");
      void qc.invalidateQueries({ queryKey: ["crm-groups"] });
      void qc.invalidateQueries({ queryKey: ["crm-contact-groups", contact.id] });
    },
    onError: (err) => showError(err as Error),
  });

  const saveFieldValueMutation = useMutation({
    mutationFn: ({ fieldId, value }: { fieldId: string; value: unknown }) =>
      api.put(
        `/crm/leads/contacts/${encodeURIComponent(contact.id)}/custom-fields/${encodeURIComponent(fieldId)}`,
        { value },
      ),
    onSuccess: () => {
      toast.success("Custom field saved.");
      void qc.invalidateQueries({ queryKey: ["crm-contact-custom-fields", contact.id] });
    },
    onError: (err) => showError(err as Error),
  });

  const createCustomFieldMutation = useMutation({
    mutationFn: () => {
      const key = newFieldLabel
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");
      return api.post<{ field: CustomFieldDef }>("/crm/leads/custom-fields", {
        entityType: "contact",
        key: key || `field_${Date.now()}`,
        label: newFieldLabel.trim(),
        fieldType: newFieldType,
      });
    },
    onSuccess: () => {
      setNewFieldLabel("");
      setShowNewFieldForm(false);
      toast.success("Custom field created.");
      void qc.invalidateQueries({ queryKey: ["crm-custom-fields", "contact"] });
    },
    onError: (err) => showError(err as Error),
  });

  const approveDraftMutation = useMutation({
    mutationFn: ({ draftId, editedBody }: { draftId: string; editedBody?: string }) =>
      api.post<{ ok: true; outboundId?: string; handoffUrl?: string | null }>(
        `/crm/engage/ai-drafts/${encodeURIComponent(draftId)}/approve`,
        editedBody ? { editedBody } : {},
      ),
    onSuccess: (res) => {
      if (res.handoffUrl && typeof window !== "undefined") {
        window.open(res.handoffUrl, "_blank", "noopener,noreferrer");
      }
      toast.success("AI draft approved and sent.");
      void qc.invalidateQueries({ queryKey: ["crm-ai-drafts", contact.id] });
      void qc.invalidateQueries({ queryKey: ["crm-contact-timeline", contact.id] });
      onUpdated?.();
    },
    onError: (err) => showError(err as Error),
  });

  const dismissDraftMutation = useMutation({
    mutationFn: (draftId: string) =>
      api.post<{ ok: true }>(`/crm/engage/ai-drafts/${encodeURIComponent(draftId)}/dismiss`, {}),
    onSuccess: () => {
      toast.success("AI draft dismissed.");
      void qc.invalidateQueries({ queryKey: ["crm-ai-drafts", contact.id] });
    },
    onError: (err) => showError(err as Error),
  });

  const valueByFieldId = useMemo(() => {
    const map = new Map<string, unknown>();
    for (const row of customFieldValuesQuery.data ?? []) {
      map.set(row.fieldId, row.value);
    }
    return map;
  }, [customFieldValuesQuery.data]);

  const assignedGroupIds = useMemo(
    () => new Set((contactGroupsQuery.data ?? []).map((g) => g.id)),
    [contactGroupsQuery.data],
  );
  const unassignedGroups = useMemo(
    () => (allGroupsQuery.data ?? []).filter((g) => !assignedGroupIds.has(g.id)),
    [allGroupsQuery.data, assignedGroupIds],
  );

  const displayName = contact.name?.trim() || contact.phoneE164 || contact.phone || contact.email || "Unnamed lead";
  const stages = stagesQuery.data ?? [];
  const pendingDrafts = aiDraftsQuery.data ?? [];
  const trackedViews = trackedViewsQuery.data ?? [];
  const consents = Array.isArray(consentsQuery.data) ? consentsQuery.data : [];
  const timelineEvents = timelineQuery.data ?? [];

  return (
    <div className={cn("space-y-4", className)} data-testid="lead-detail-panel">
      {/* Header card with stage selector & quick info */}
      <Card className="p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <Avatar label={initials(displayName)} className="h-10 w-10 text-xs" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-base font-semibold text-fg">{displayName}</h2>
                {contact.leadState && (
                  <Badge tone={leadStateTone(contact.leadState)}>{contact.leadState}</Badge>
                )}
                {contact.leadSource && <Badge tone="neutral">{contact.leadSource}</Badge>}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                {(contact.phoneE164 || contact.phone) && (
                  <a
                    href={`tel:${contact.phoneE164 || contact.phone}`}
                    className="inline-flex items-center gap-1 hover:text-fg"
                  >
                    <IconPhone className="h-3.5 w-3.5" />
                    {contact.phoneE164 || contact.phone}
                  </a>
                )}
                {contact.whatsappId && (
                  <span className="inline-flex items-center gap-1">
                    <IconWhatsapp className="h-3.5 w-3.5 text-ok" />
                    {contact.whatsappId}
                  </span>
                )}
                {contact.email && (
                  <a href={`mailto:${contact.email}`} className="inline-flex items-center gap-1 hover:text-fg">
                    <IconMail className="h-3.5 w-3.5" />
                    {contact.email}
                  </a>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor={`lead-stage-${contact.id}`} className="sr-only">
              Lead stage
            </label>
            <Select
              id={`lead-stage-${contact.id}`}
              value={selectedStage}
              disabled={stageMutation.isPending}
              onChange={(e) => stageMutation.mutate(e.target.value)}
              className="h-9 min-w-[140px]"
              data-testid="lead-stage-select"
            >
              {stages.length > 0 ? (
                stages.map((s) => (
                  <option key={s.id} value={s.key}>
                    {s.label}
                  </option>
                ))
              ) : (
                <>
                  <option value="new">New</option>
                  <option value="contacted">Contacted</option>
                  <option value="qualified">Qualified</option>
                  <option value="proposal">Proposal</option>
                  <option value="won">Won</option>
                  <option value="lost">Lost</option>
                </>
              )}
            </Select>
            {onClose && (
              <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close lead details">
                <IconClose className="h-4 w-4" />
              </Button>
            )}
          </div>
        </div>

        {/* Groups / Tags Manager */}
        <div className="mt-4 border-t border-line pt-3" data-testid="lead-groups-manager">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 inline-flex items-center gap-1 text-xs font-medium text-muted">
              <IconTag className="h-3.5 w-3.5" />
              Tags:
            </span>
            {(contactGroupsQuery.data ?? []).map((group) => (
              <span
                key={group.id}
                className="inline-flex items-center gap-1.5 rounded-full border border-line bg-fill px-2.5 py-0.5 text-xs font-medium text-fg"
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: group.color || "#2563eb" }}
                  aria-hidden
                />
                {group.name}
                <button
                  type="button"
                  onClick={() => removeGroupMutation.mutate(group.id)}
                  className="text-subtle hover:text-fg"
                  aria-label={`Remove tag ${group.name}`}
                >
                  <IconClose className="h-3 w-3" />
                </button>
              </span>
            ))}

            {unassignedGroups.length > 0 && (
              <Select
                aria-label="Assign existing tag"
                value=""
                onChange={(e) => {
                  if (e.target.value) assignGroupMutation.mutate(e.target.value);
                }}
                className="h-7 w-auto min-w-[110px] py-0 text-xs"
              >
                <option value="">+ Assign tag</option>
                {unassignedGroups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </Select>
            )}

            <form
              className="inline-flex items-center gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                if (newGroupName.trim()) createGroupMutation.mutate(newGroupName.trim());
              }}
            >
              <Input
                aria-label="New tag name"
                placeholder="New tag..."
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                className="h-7 w-28 px-2 text-xs"
              />
              {newGroupName.trim() && (
                <Button size="sm" variant="secondary" type="submit" loading={createGroupMutation.isPending} className="h-7 px-2 text-xs">
                  Add
                </Button>
              )}
            </form>
          </div>
        </div>
      </Card>

      {/* AI SDR Co-Pilot 1-Tap Approval Card */}
      {pendingDrafts.length > 0 && (
        <div className="space-y-3" data-testid="ai-copilot-approval-section">
          {pendingDrafts.map((draft) => {
            const slots = parseSuggestedSlots(draft);
            const editedText = draftEdits[draft.id] ?? draft.body;
            return (
              <Card
                key={draft.id}
                className="border-brand/35 bg-brand-soft/20 p-4"
                data-testid={`ai-draft-card-${draft.id}`}
              >
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="grid h-7 w-7 place-items-center rounded-lg bg-brand-soft text-brand-hover">
                      <IconSparkle className="h-4 w-4" />
                    </span>
                    <div>
                      <h3 className="text-sm font-semibold text-fg">AI SDR Co-Pilot Draft</h3>
                      <p className="text-xs text-muted">
                        Human approval required before sending ({draft.channel})
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Badge tone="brand">{draft.channel}</Badge>
                    <Badge tone="neutral">{draft.source === "ai" ? "BYO AI" : "Template"}</Badge>
                  </div>
                </div>

                {draft.subject && (
                  <p className="mb-2 text-xs font-medium text-fg">Subject: {draft.subject}</p>
                )}

                <Textarea
                  aria-label="Edit AI draft message before approving"
                  rows={3}
                  value={editedText}
                  onChange={(e) =>
                    setDraftEdits((prev) => ({ ...prev, [draft.id]: e.target.value }))
                  }
                  className="bg-surface text-[13px]"
                />

                {slots.length > 0 && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                    <span>Suggested slots:</span>
                    {slots.map((slot) => (
                      <Badge key={slot} tone="neutral">
                        {slot}
                      </Badge>
                    ))}
                  </div>
                )}

                <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={dismissDraftMutation.isPending || approveDraftMutation.isPending}
                    onClick={() => dismissDraftMutation.mutate(draft.id)}
                    data-testid={`ai-draft-dismiss-${draft.id}`}
                  >
                    Dismiss
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    loading={approveDraftMutation.isPending}
                    onClick={() =>
                      approveDraftMutation.mutate({
                        draftId: draft.id,
                        editedBody: editedText !== draft.body ? editedText : undefined,
                      })
                    }
                    data-testid={`ai-draft-approve-${draft.id}`}
                  >
                    <IconCheck className="h-3.5 w-3.5" />
                    Approve and send
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Embedded Omnichannel Outreach Composer */}
      <OutreachComposer contact={contact} onSent={onUpdated} />

      {/* Tracked PDF Page-Dwell Heatmap */}
      <Card className="p-4" data-testid="tracked-pdf-heatmap">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <IconEye className="h-4 w-4 text-brand-hover" />
            <h3 className="text-sm font-semibold text-fg">Tracked PDF and page dwell heatmap</h3>
          </div>
          {trackedViews.length > 0 && (
            <Badge tone="brand">{trackedViews.length} tracked {trackedViews.length === 1 ? "link" : "links"}</Badge>
          )}
        </div>

        {trackedViewsQuery.isPending ? (
          <Skeleton className="h-24" />
        ) : trackedViews.length === 0 ? (
          <p className="text-[13px] text-muted">
            No tracked PDFs or micro-pages viewed yet. Attach a tracked asset in the Outreach Composer above to monitor page-by-page dwell time.
          </p>
        ) : (
          <div className="space-y-4">
            {trackedViews.map((item) => {
              const dwellMap = item.pageDwellMs ?? item.pageDwell ?? {};
              const pageEntries = Object.entries(dwellMap)
                .map(([page, ms]) => ({ page: Number(page) || 1, label: page, ms }))
                .sort((a, b) => a.page - b.page);
              const maxMs = Math.max(1000, ...pageEntries.map((p) => p.ms));

              return (
                <div key={item.linkId} className="rounded-lg border border-line bg-fill/30 p-3">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <IconFilePdf className="h-4 w-4 text-brand-hover" />
                      <span className="text-[13px] font-semibold text-fg">{item.assetTitle}</span>
                      <Badge tone="neutral">{item.assetKind.toUpperCase()}</Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                      <span>{item.viewCount} {item.viewCount === 1 ? "view" : "views"}</span>
                      <span>Total: {formatDwellSeconds(item.totalDwellMs)}</span>
                      {item.lastViewedAt && <span>Viewed {timeAgo(item.lastViewedAt)}</span>}
                      {item.path && (
                        <a
                          href={item.path}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-brand-hover hover:underline"
                        >
                          <IconExternalLink className="h-3 w-3" />
                          Open
                        </a>
                      )}
                    </div>
                  </div>

                  {pageEntries.length === 0 ? (
                    <p className="text-xs text-subtle">Link shared, awaiting first page-dwell beacon.</p>
                  ) : (
                    <div className="space-y-1.5" aria-label={`Per-page dwell times for ${item.assetTitle}`}>
                      {pageEntries.map((entry) => {
                        const pct = Math.max(6, Math.round((entry.ms / maxMs) * 100));
                        const sec = Math.round(entry.ms / 1000);
                        const hot = entry.ms >= maxMs * 0.7 && sec >= 10;
                        return (
                          <div
                            key={entry.label}
                            className="grid grid-cols-[64px_1fr_56px] items-center gap-2 text-xs"
                          >
                            <span className="font-medium text-muted">Page {entry.label}</span>
                            <div className="h-2.5 overflow-hidden rounded-full bg-fill">
                              <div
                                className={cn(
                                  "h-full rounded-full transition-[width] duration-300",
                                  hot ? "bg-warn" : "bg-brand",
                                )}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <span className="text-right font-mono tabular-nums text-fg">
                              {sec}s
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* Custom Fields Editor */}
      <Card className="p-4" data-testid="lead-custom-fields">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-fg">Custom fields</h3>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setShowNewFieldForm((v) => !v)}
          >
            <IconPlus className="h-3.5 w-3.5" />
            Add field
          </Button>
        </div>

        {showNewFieldForm && (
          <form
            className="mb-3 flex flex-wrap items-end gap-2 rounded-lg border border-line bg-fill/40 p-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (newFieldLabel.trim()) createCustomFieldMutation.mutate();
            }}
          >
            <Field label="Field label" className="min-w-[160px] flex-1">
              {(props) => (
                <Input
                  {...props}
                  placeholder="e.g. Budget, Property type"
                  value={newFieldLabel}
                  onChange={(e) => setNewFieldLabel(e.target.value)}
                />
              )}
            </Field>
            <Field label="Type" className="w-32">
              {(props) => (
                <Select
                  {...props}
                  value={newFieldType}
                  onChange={(e) =>
                    setNewFieldType(e.target.value as "text" | "number" | "date" | "select" | "boolean")
                  }
                >
                  <option value="text">Text</option>
                  <option value="number">Number</option>
                  <option value="date">Date</option>
                  <option value="boolean">Yes / No</option>
                </Select>
              )}
            </Field>
            <Button size="sm" type="submit" loading={createCustomFieldMutation.isPending}>
              Create
            </Button>
          </form>
        )}

        {(customFieldDefsQuery.data ?? []).length === 0 ? (
          <p className="text-[13px] text-muted">
            No custom fields defined yet. Add fields like Budget, Location, or Property Type.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {(customFieldDefsQuery.data ?? []).map((def) => {
              const stored = valueByFieldId.get(def.id);
              const draft = fieldDrafts[def.id] ?? (stored === null || stored === undefined ? "" : String(stored));

              if (def.fieldType === "boolean") {
                const boolVal = draft === "true";
                return (
                  <div key={def.id} className="flex items-center justify-between rounded-lg border border-line px-3 py-2">
                    <span className="text-[13px] font-medium text-fg">{def.label}</span>
                    <Button
                      size="sm"
                      variant={boolVal ? "primary" : "secondary"}
                      onClick={() => {
                        const next = !boolVal;
                        setFieldDrafts((p) => ({ ...p, [def.id]: String(next) }));
                        saveFieldValueMutation.mutate({ fieldId: def.id, value: next });
                      }}
                    >
                      {boolVal ? "Yes" : "No"}
                    </Button>
                  </div>
                );
              }

              return (
                <Field key={def.id} label={def.label}>
                  {(props) =>
                    def.fieldType === "select" ? (
                      <Select
                        {...props}
                        value={draft}
                        onChange={(e) => {
                          setFieldDrafts((p) => ({ ...p, [def.id]: e.target.value }));
                          saveFieldValueMutation.mutate({ fieldId: def.id, value: e.target.value || null });
                        }}
                      >
                        <option value="">Not set</option>
                        {def.options.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </Select>
                    ) : (
                      <Input
                        {...props}
                        type={def.fieldType === "number" ? "number" : def.fieldType === "date" ? "date" : "text"}
                        value={draft}
                        onChange={(e) => setFieldDrafts((p) => ({ ...p, [def.id]: e.target.value }))}
                        onBlur={() => {
                          const prevStr = stored === null || stored === undefined ? "" : String(stored);
                          if (draft !== prevStr) {
                            saveFieldValueMutation.mutate({
                              fieldId: def.id,
                              value: draft === "" ? null : def.fieldType === "number" ? Number(draft) : draft,
                            });
                          }
                        }}
                      />
                    )
                  }
                </Field>
              );
            })}
          </div>
        )}
      </Card>

      {/* Consent History Ledger */}
      <Card className="p-4" data-testid="lead-consent-ledger">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <IconShieldCheck className="h-4 w-4 text-ok" />
            <h3 className="text-sm font-semibold text-fg">Consent history ledger</h3>
          </div>
          <span className="text-xs text-subtle">Append-only audit trail</span>
        </div>

        {consentsQuery.isPending ? (
          <Skeleton className="h-20" />
        ) : consents.length === 0 ? (
          <p className="text-[13px] text-muted">
            No consent records captured yet. Use the Outreach Composer above to log an opt-in or withdrawal.
          </p>
        ) : (
          <div className="divide-y divide-line rounded-lg border border-line">
            {consents.map((row) => (
              <div key={row.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={row.status === "GRANTED" ? "ok" : "bad"}>{row.status}</Badge>
                  <Badge tone="neutral">{row.channel}</Badge>
                  <span className="font-medium text-fg">{row.method.replace(/_/g, " ")}</span>
                  {row.sourceRef && <span className="text-muted">({row.sourceRef})</span>}
                  {row.supersedesConsentId && (
                    <span className="font-mono text-[11px] text-subtle">
                      supersedes {row.supersedesConsentId}
                    </span>
                  )}
                </div>
                <span className="text-subtle" title={fullDate(row.recordedAt)}>
                  {timeAgo(row.recordedAt)}
                </span>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Canonical Timeline */}
      <Card className="p-4" data-testid="lead-canonical-timeline">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <IconActivity className="h-4 w-4 text-muted" />
            <h3 className="text-sm font-semibold text-fg">Canonical timeline</h3>
          </div>
          <span className="text-xs text-subtle">{timelineEvents.length} events</span>
        </div>

        {timelineQuery.isPending ? (
          <Skeleton className="h-28" />
        ) : timelineEvents.length === 0 ? (
          <EmptyState
            icon={<IconActivity />}
            title="No timeline events yet"
            body="Lead intake, merges, assignments, outreach messages, calls, and content views appear here in order."
            className="py-8"
          />
        ) : (
          <ol className="space-y-2.5">
            {timelineEvents.map((ev) => (
              <li
                key={ev.id}
                className="flex items-start justify-between gap-3 rounded-lg border border-line bg-fill/25 px-3 py-2.5"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[13px] font-medium text-fg">{ev.title}</span>
                    <Badge tone="neutral" className="text-[10.5px]">
                      {ev.kind}
                    </Badge>
                  </div>
                  {ev.summary && (
                    <p className="mt-0.5 text-xs leading-relaxed text-muted [overflow-wrap:anywhere]">
                      {ev.summary}
                    </p>
                  )}
                </div>
                <time
                  dateTime={ev.occurredAt}
                  title={fullDate(ev.occurredAt)}
                  className="shrink-0 text-[11.5px] text-subtle"
                >
                  {timeAgo(ev.occurredAt)}
                </time>
              </li>
            ))}
          </ol>
        )}
      </Card>
    </div>
  );
}
