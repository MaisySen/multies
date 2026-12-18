import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  normalizePhoneE164,
  type ConsentChannel,
  type ConsentMethod,
} from "@/shared/lead-contracts";
import { randomUuid } from "@/shared/random";
import { api } from "@/web/lib/api";
import { useMe } from "@/web/lib/queries";
import { showError } from "@/web/lib/show-error";
import { initials, timeAgo } from "@/web/lib/format";
import { Button } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { Menu, MenuItem } from "@/web/components/ui/menu";
import {
  Avatar,
  EmptyState,
  Skeleton,
  Switch,
  tableStyles,
} from "@/web/components/ui/misc";
import { Popover } from "@/web/components/ui/popover";
import { ScrollRow } from "@/web/components/ui/scroll-row";
import {
  FloatingBulkDock,
  ListShell,
  QuietMetricStrip,
} from "@/web/components/ui/studio-primitives";
import {
  IconCheck,
  IconColumns,
  IconDownload,
  IconFilter,
  IconInbox,
  IconMore,
  IconPhone,
  IconPlugZap,
  IconPlus,
  IconSearch,
  IconSend,
  IconTable,
  IconUser,
  IconWhatsapp,
  IconZap,
} from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";
import { DedupeReviewCard, type DedupeReviewItem } from "./dedupe-review";
import { LeadDetailPanel, type GroupItem, type LeadRecord } from "./lead-detail-panel";
import {
  buildWhatsAppUrl,
  followUpPresets,
  formatFollowUpLabel,
  formatLeadPhone,
  humanLeadSource,
  humanLeadStage,
  humanLeadState,
} from "./lead-format";
import { LeadSourcesModal } from "./lead-sources-modal";
import { PowerDialerDrawer, type DialerChannel } from "./power-dialer";

type InboxTab = "all" | "uncontacted" | "follow_ups" | "hot_views" | "dedupe";
type SortOption = "newest" | "last_activity" | "follow_up" | "name";
type ViewMode = "split" | "table";

interface DutyMemberRow {
  orgId: string;
  userId: string;
  onDuty: boolean;
  subteamId: string | null;
  timezone: string;
}

interface DueActionSummary {
  overdue: Array<{ contactId: string; nextDueAt: string }>;
  dueNow: Array<{ contactId: string; nextDueAt: string }>;
  upcoming: Array<{ contactId: string; nextDueAt: string }>;
}

interface LeadStage {
  id: string;
  key: string;
  label: string;
  color: string;
}

interface SequenceOption {
  id: string;
  name: string;
  status: string;
}

interface CustomFieldOption {
  id: string;
  key: string;
  label: string;
  fieldType: string;
}

interface SourceStatsResponse {
  sources: Array<{
    source: string;
    total: number;
    uncontacted: number;
    contacted: number;
    contactedPct: number;
  }>;
  reportCard: {
    totalLeads: number;
    todayLeads: number;
    contactedLeads: number;
    uncontactedLeads: number;
    contactedPct: number;
    dueFollowUps: number;
    hotViews24h: number;
  };
}

interface SavedLeadFilterPreset {
  id: string;
  name: string;
  source: string;
  stage: string;
  groupId: string;
  contacted: string;
  customFieldId: string;
  customFieldValue: string;
}

const SAVED_FILTERS_KEY = "multies.leads.savedFilters.v1";

function loadSavedFilterPresets(): SavedLeadFilterPreset[] {
  try {
    const raw = window.localStorage.getItem(SAVED_FILTERS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SavedLeadFilterPreset[]) : [];
  } catch {
    return [];
  }
}

const MAX_DIALER_SELECTION = 50;

/** Upward-opening More panel for the fixed bottom FloatingBulkDock so options never clip off-screen. */
function BulkOverflowMenu({
  stages,
  groups,
  sequences,
  presets,
  busy,
  onSetStage,
  onSetFollowUp,
  onAddGroup,
  onEnrollSequence,
  onRoundRobin,
  onMarkUncontacted,
  onArchive,
}: {
  stages: LeadStage[];
  groups: GroupItem[];
  sequences: SequenceOption[];
  presets: ReturnType<typeof followUpPresets>;
  busy: boolean;
  onSetStage: (stageKey: string) => void;
  onSetFollowUp: (iso: string) => void;
  onAddGroup: (groupId: string) => void;
  onEnrollSequence: (sequenceId: string) => void;
  onRoundRobin: () => void;
  onMarkUncontacted: () => void;
  onArchive: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <Button
        size="sm"
        variant="secondary"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid="bulk-more-menu-btn"
      >
        <IconMore className="h-3.5 w-3.5" />
        More
      </Button>
      {open && (
        <div
          role="dialog"
          aria-label="More bulk lead actions"
          className="absolute bottom-full right-0 z-50 mb-2 w-72 space-y-3 rounded-2xl border border-line bg-elevated p-3.5 shadow-pop"
        >
          <div className="space-y-2">
            <Select
              aria-label="Bulk set stage"
              value=""
              disabled={busy}
              onChange={(e) => {
                if (e.target.value) {
                  onSetStage(e.target.value);
                  setOpen(false);
                }
              }}
              className="h-8 text-xs"
            >
              <option value="">Set Stage...</option>
              {stages.map((s) => (
                <option key={s.id} value={s.key}>
                  {s.label}
                </option>
              ))}
            </Select>

            <Select
              aria-label="Bulk set follow-up"
              value=""
              disabled={busy}
              onChange={(e) => {
                if (e.target.value) {
                  onSetFollowUp(e.target.value);
                  setOpen(false);
                }
              }}
              className="h-8 text-xs"
            >
              <option value="">Set Follow-Up...</option>
              {presets.slice(0, 5).map((p) => (
                <option key={p.id} value={p.iso}>
                  {p.label}
                </option>
              ))}
            </Select>

            {groups.length > 0 && (
              <Select
                aria-label="Bulk add to group"
                value=""
                disabled={busy}
                onChange={(e) => {
                  if (e.target.value) {
                    onAddGroup(e.target.value);
                    setOpen(false);
                  }
                }}
                className="h-8 text-xs"
              >
                <option value="">Add Group...</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </Select>
            )}

            {sequences.length > 0 && (
              <Select
                aria-label="Bulk enroll in sequence"
                value=""
                disabled={busy}
                onChange={(e) => {
                  if (e.target.value) {
                    onEnrollSequence(e.target.value);
                    setOpen(false);
                  }
                }}
                className="h-8 text-xs"
              >
                <option value="">Enroll Sequence...</option>
                {sequences.map((seq) => (
                  <option key={seq.id} value={seq.id}>
                    {seq.name}
                  </option>
                ))}
              </Select>
            )}
          </div>

          <div className="space-y-0.5 border-t border-line pt-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                onRoundRobin();
                setOpen(false);
              }}
              className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-fg transition-colors hover:bg-hover"
              data-testid="bulk-round-robin-btn"
            >
              Round-Robin Assign
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                onMarkUncontacted();
                setOpen(false);
              }}
              className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-fg transition-colors hover:bg-hover"
              data-testid="bulk-mark-uncontacted-btn"
            >
              Mark Uncontacted
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                onArchive();
                setOpen(false);
              }}
              className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-bad transition-colors hover:bg-bad-soft"
              data-testid="bulk-archive-btn"
            >
              Archive
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function LeadInboxPage() {
  const qc = useQueryClient();
  const me = useMe();
  const myUserId = me.data?.user?.id ?? "";
  const [searchParams, setSearchParams] = useSearchParams();

  const [tab, setTab] = useState<InboxTab>(() => searchParams.get("review") ? "dedupe" : "all");
  const [viewMode, setViewMode] = useState<ViewMode>("split");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<SortOption>("newest");
  const [filterSource, setFilterSource] = useState("");
  const [filterStage, setFilterStage] = useState("");
  const [filterGroupId, setFilterGroupId] = useState("");
  const [filterContacted, setFilterContacted] = useState("");
  const [filterDateFrom, setFilterDateFrom] = useState("");
  const [filterDateTo, setFilterDateTo] = useState("");
  const [filterCustomFieldId, setFilterCustomFieldId] = useState("");
  const [filterCustomFieldValue, setFilterCustomFieldValue] = useState("");
  const [savedPresets, setSavedPresets] = useState<SavedLeadFilterPreset[]>(loadSavedFilterPresets);
  const [presetNameDraft, setPresetNameDraft] = useState("");

  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(
    () => searchParams.get("contact"),
  );
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [dialerOpen, setDialerOpen] = useState(false);
  const [dialerInitialChannel, setDialerInitialChannel] = useState<DialerChannel>("call");
  const [dialerAutoContacts, setDialerAutoContacts] = useState<LeadRecord[] | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);

  // Quick Add Lead modal state
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const draft = location.state?.addLead;
    if (!draft || typeof draft.name !== "string" || typeof draft.phone !== "string") return;
    setNewName(draft.name);
    setNewPhone(draft.phone);
    setQuickAddOpen(true);
    void navigate(location.pathname + location.search, { replace: true, state: null });
  }, [location, navigate]);
  const [newName, setNewName] = useState("");
  const [newDisplayName, setNewDisplayName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newCountryCode, setNewCountryCode] = useState("61");
  const [newEmail, setNewEmail] = useState("");
  const [newSource, setNewSource] = useState("manual");
  const [newNotes, setNewNotes] = useState("");
  const [sendWhatsAppNow, setSendWhatsAppNow] = useState(false);
  const [quickWhatsAppBody, setQuickWhatsAppBody] = useState(
    "Hi @clientName, thanks for reaching out. How can I help today?",
  );
  const [recordInitialConsent, setRecordInitialConsent] = useState(false);
  const [initialConsentChannel, setInitialConsentChannel] = useState<ConsentChannel>("whatsapp");
  const [initialConsentMethod, setInitialConsentMethod] = useState<ConsentMethod>("in_person");

  useEffect(() => {
    const paramContact = searchParams.get("contact");
    if (paramContact) {
      setSelectedLeadId(paramContact);
      setViewMode("split");
    }
  }, [searchParams]);

  const filterQueryString = useMemo(() => {
    const params = new URLSearchParams();
    params.set("limit", "200");
    params.set("sort", sort);
    if (search.trim()) params.set("q", search.trim());
    if (filterSource) params.set("source", filterSource);
    if (filterStage) params.set("stage", filterStage);
    if (filterGroupId) params.set("groupId", filterGroupId);
    if (filterContacted) params.set("contactedStatus", filterContacted);
    if (filterDateFrom) params.set("dateFrom", filterDateFrom);
    if (filterDateTo) params.set("dateTo", filterDateTo);
    if (filterCustomFieldId) params.set("customFieldId", filterCustomFieldId);
    if (filterCustomFieldId && filterCustomFieldValue.trim()) {
      params.set("customFieldValue", filterCustomFieldValue.trim());
    }
    return params.toString();
  }, [
    search,
    sort,
    filterSource,
    filterStage,
    filterGroupId,
    filterContacted,
    filterDateFrom,
    filterDateTo,
    filterCustomFieldId,
    filterCustomFieldValue,
  ]);

  const activeFilterCount = [
    filterSource,
    filterStage,
    filterGroupId,
    filterContacted,
    filterDateFrom,
    filterDateTo,
    filterCustomFieldId,
  ].filter(Boolean).length;

  const leadsQuery = useQuery({
    queryKey: ["crm-leads", filterQueryString],
    queryFn: () =>
      api.get<{ contacts: LeadRecord[]; total: number }>(`/crm/leads/contacts?${filterQueryString}`),
  });

  const selectedLeadQuery = useQuery({
    queryKey: ["crm-leads", "detail", selectedLeadId],
    enabled: !!selectedLeadId,
    retry: false,
    queryFn: () => api.get<{ contact: LeadRecord }>(`/crm/leads/contacts/${encodeURIComponent(selectedLeadId!)}`),
  });

  const stagesQuery = useQuery({
    queryKey: ["crm-lead-stages"],
    queryFn: async () => (await api.get<{ stages: LeadStage[] }>("/crm/leads/stages")).stages,
    staleTime: 60_000,
  });

  const groupsQuery = useQuery({
    queryKey: ["crm-groups"],
    queryFn: async () => (await api.get<{ groups: GroupItem[] }>("/crm/leads/groups")).groups,
    staleTime: 30_000,
  });

  const sequencesQuery = useQuery({
    queryKey: ["crm-engage-sequences"],
    queryFn: async () =>
      (await api.get<{ sequences: SequenceOption[] }>("/crm/engage/sequences")).sequences,
    staleTime: 60_000,
  });

  const dutyQuery = useQuery({
    queryKey: ["crm-leads-duty"],
    queryFn: () => api.get<{ members: DutyMemberRow[] }>("/crm/leads/duty"),
    staleTime: 30_000,
  });

  const dedupeQuery = useQuery({
    queryKey: ["crm-dedupe-review"],
    queryFn: () => api.get<{ items: DedupeReviewItem[] }>("/crm/leads/dedupe/review"),
    staleTime: 30_000,
  });

  const actionsQuery = useQuery({
    queryKey: ["crm-engage-actions", false],
    queryFn: () => api.get<DueActionSummary>("/crm/engage/actions"),
    staleTime: 30_000,
  });

  const statsBySourceQuery = useQuery({
    queryKey: ["crm-leads-stats-by-source"],
    queryFn: () => api.get<SourceStatsResponse>("/crm/leads/stats/by-source"),
    staleTime: 30_000,
  });

  const customFieldsQuery = useQuery({
    queryKey: ["crm-custom-fields", "contact"],
    queryFn: async () =>
      (await api.get<{ fields: CustomFieldOption[] }>("/crm/leads/custom-fields?entityType=contact"))
        .fields,
    staleTime: 60_000,
  });

  const bulkServerActionMutation = useMutation({
    mutationFn: (payload: {
      contactIds: string[];
      action: "round_robin_reassign" | "mark_uncontacted" | "add_group" | "archive";
      groupId?: string;
    }) => api.post<{ ok: true; updated: number; failed: number }>("/crm/leads/contacts/bulk", payload),
    onSuccess: (res, vars) => {
      const labelMap: Record<typeof vars.action, string> = {
        round_robin_reassign: "reassigned via round-robin",
        mark_uncontacted: "marked as uncontacted",
        add_group: "added to group",
        archive: "archived",
      };
      if (res.updated) toast.success(`${res.updated} leads ${labelMap[vars.action]}.`);
      if (res.failed) toast.message(vars.action === "mark_uncontacted" ? `${res.failed} leads kept their recorded outreach.` : `${res.failed} leads could not be updated.`);
      setCheckedIds([]);
      void qc.invalidateQueries({ queryKey: ["crm-leads"] });
      void qc.invalidateQueries({ queryKey: ["crm-leads-stats-by-source"] });
    },
    onError: (err) => showError(err as Error),
  });

  const myDutyRow = useMemo(
    () => (dutyQuery.data?.members ?? []).find((m) => m.userId === myUserId),
    [dutyQuery.data?.members, myUserId],
  );
  const onDuty = myDutyRow ? myDutyRow.onDuty : true;

  const dutyMutation = useMutation({
    mutationFn: (nextOnDuty: boolean) =>
      api.put<{ ok: true; onDuty: boolean }>("/crm/leads/duty", {
        onDuty: nextOnDuty,
        timezone: me.data?.user?.timezone || me.data?.organization?.timezone || "UTC",
      }),
    onSuccess: (res) => {
      toast.success(
        res.onDuty
          ? "You are now On Duty for automatic lead assignment."
          : "You are now Off Duty. New leads will route to available teammates.",
      );
      void qc.invalidateQueries({ queryKey: ["crm-leads-duty"] });
    },
    onError: (err) => showError(err as Error),
  });

  const quickAddMutation = useMutation({
    mutationFn: async () => {
      const emailTrimmed = newEmail.trim();
      const phoneTrimmed = newPhone.trim();
      const effectiveName = newName.trim() || newDisplayName.trim() || undefined;
      const res = await api.post<{
        duplicate: boolean;
        contactId: string;
        canonicalContactId: string;
        dedupeOutcome?: string;
      }>("/crm/leads/intake", {
        source: newSource,
        externalEventId: `manual-${randomUuid()}`,
        name: effectiveName,
        phone: phoneTrimmed || null,
        defaultCountryCode: newCountryCode.replace(/\D/g, "") || "61",
        email: emailTrimmed || null,
        notes: newNotes.trim() || undefined,
        payload: newDisplayName.trim() ? { displayName: newDisplayName.trim() } : undefined,
        consent: recordInitialConsent
          ? {
              channel: initialConsentChannel,
              method: initialConsentMethod,
              sourceRef: "Quick Add Lead",
            }
          : undefined,
      });

      const targetId = res.canonicalContactId || res.contactId;
      let handoffUrl: string | null = null;
      if (sendWhatsAppNow && phoneTrimmed) {
        const greetingName = newDisplayName.trim() || newName.trim() || "there";
        const mergedMsg = quickWhatsAppBody.replace(/@clientName\b/gi, greetingName);
        try {
          const sent = await api.post<{ handoffUrl?: string | null }>("/crm/engage/outreach/send", {
            requestId: `qadd-${randomUuid()}`,
            contactId: targetId,
            channel: "whatsapp_link",
            body: mergedMsg,
            humanInitiated: true,
          });
          handoffUrl = sent.handoffUrl ?? null;
        } catch {
          const normalized = normalizePhoneE164(
            phoneTrimmed,
            newCountryCode.replace(/\D/g, "") || "61",
          );
          handoffUrl = buildWhatsAppUrl(normalized || phoneTrimmed, mergedMsg);
        }
      }
      return { ...res, targetId, handoffUrl };
    },
    onSuccess: (res) => {
      if (res.handoffUrl && typeof window !== "undefined") {
        window.open(res.handoffUrl, "_blank", "noopener,noreferrer");
      }
      if (res.dedupeOutcome === "MERGED") {
        toast.success("Phone matched an existing contact and merged cleanly.");
      } else if (res.dedupeOutcome === "REVIEW") {
        toast.info("Email matched an existing contact. Added to Dedupe Review queue.");
      } else {
        toast.success(sendWhatsAppNow ? "Lead saved and WhatsApp opened." : "Lead added to inbox.");
      }
      setNewName("");
      setNewDisplayName("");
      setNewPhone("");
      setNewEmail("");
      setNewNotes("");
      setSendWhatsAppNow(false);
      setRecordInitialConsent(false);
      setQuickAddOpen(false);
      setSelectedLeadId(res.targetId);
      void qc.invalidateQueries({ queryKey: ["crm-leads"] });
      void qc.invalidateQueries({ queryKey: ["contacts"] });
      void qc.invalidateQueries({ queryKey: ["crm-dedupe-review"] });
    },
    onError: (err) => showError(err as Error),
  });

  const bulkStageMutation = useMutation({
    mutationFn: async ({ ids, leadStatus }: { ids: string[]; leadStatus: string }) => {
      await Promise.all(
        ids.map((id) =>
          api.put(`/crm/leads/contacts/${encodeURIComponent(id)}/status`, { leadStatus }),
        ),
      );
    },
    onSuccess: (_d, vars) => {
      toast.success(`Updated stage for ${vars.ids.length} leads.`);
      setCheckedIds([]);
      void qc.invalidateQueries({ queryKey: ["crm-leads"] });
      void qc.invalidateQueries({ queryKey: ["crm-leads-stats-by-source"] });
    },
    onError: (err) => showError(err as Error),
  });

  const bulkFollowUpMutation = useMutation({
    mutationFn: async ({ ids, followUpAt }: { ids: string[]; followUpAt: string }) => {
      await Promise.all(
        ids.map((id) =>
          api.put(`/crm/leads/contacts/${encodeURIComponent(id)}/follow-up`, { followUpAt }),
        ),
      );
    },
    onSuccess: (_d, vars) => {
      toast.success(`Scheduled follow-up for ${vars.ids.length} leads.`);
      setCheckedIds([]);
      void qc.invalidateQueries({ queryKey: ["crm-leads"] });
    },
    onError: (err) => showError(err as Error),
  });

  const bulkMarkContactedMutation = useMutation({
    mutationFn: (contactIds: string[]) => api.post<{ updated: number }>("/crm/leads/contacts/bulk", { contactIds, action: "mark_contacted" }),
    onSuccess: ({ updated }) => {
      toast.success(`Marked ${updated} leads as contacted.`);
      setCheckedIds([]);
      void qc.invalidateQueries({ queryKey: ["crm-leads"] });
      void qc.invalidateQueries({ queryKey: ["crm-leads-stats-by-source"] });
    },
    onError: (err) => showError(err as Error),
  });

  const bulkEnrollMutation = useMutation({
    mutationFn: async ({ ids, sequenceId }: { ids: string[]; sequenceId: string }) => {
      await Promise.allSettled(
        ids.map((contactId) =>
          api.post(`/crm/engage/sequences/${encodeURIComponent(sequenceId)}/enroll`, {
            contactId,
          }),
        ),
      );
    },
    onSuccess: (_d, vars) => {
      toast.success(`Enrolled ${vars.ids.length} leads into sequence.`);
      setCheckedIds([]);
      void qc.invalidateQueries({ queryKey: ["crm-engage-actions"] });
      void qc.invalidateQueries({ queryKey: ["crm-leads"] });
    },
    onError: (err) => showError(err as Error),
  });

  const allLeads = useMemo(() => leadsQuery.data?.contacts ?? [], [leadsQuery.data?.contacts]);
  const stages = stagesQuery.data ?? [];
  const groups = groupsQuery.data ?? [];
  const activeSequences = useMemo(
    () => (sequencesQuery.data ?? []).filter((s) => s.status !== "archived"),
    [sequencesQuery.data],
  );

  const dueContactIds = useMemo(() => {
    const ids = new Set<string>();
    const data = actionsQuery.data;
    if (!data) return ids;
    for (const item of [
      ...(data.overdue ?? []),
      ...(data.dueNow ?? []),
      ...(data.upcoming ?? []),
    ]) {
      ids.add(item.contactId);
    }
    return ids;
  }, [actionsQuery.data]);

  const uncontactedLeads = useMemo(
    () =>
      allLeads.filter(
        (c) => humanLeadState(c.leadState, c.firstResponseAt, c.leadStatus).isUncontacted,
      ),
    [allLeads],
  );
  const followUpLeads = useMemo(
    () => allLeads.filter((c) => Boolean(c.followUpAt) || dueContactIds.has(c.id)),
    [allLeads, dueContactIds],
  );
  const hotViewLeads = useMemo(
    () =>
      allLeads
        .filter((c) => Boolean(c.lastViewedContentAt))
        .sort((a, b) =>
          (b.lastViewedContentAt ?? "").localeCompare(a.lastViewedContentAt ?? ""),
        ),
    [allLeads],
  );

  const filteredLeads = useMemo(() => {
    if (tab === "uncontacted") return uncontactedLeads;
    if (tab === "follow_ups") return followUpLeads;
    if (tab === "hot_views") return hotViewLeads;
    return allLeads;
  }, [tab, allLeads, uncontactedLeads, followUpLeads, hotViewLeads]);

  const selectedLead = useMemo(() => {
    if (selectedLeadId) {
      const exact = allLeads.find((c) => c.id === selectedLeadId);
      return exact ?? selectedLeadQuery.data?.contact ?? null;
    }
    return filteredLeads[0] ?? null;
  }, [allLeads, filteredLeads, selectedLeadId, selectedLeadQuery.data]);

  const checkedSet = useMemo(() => new Set(checkedIds), [checkedIds]);
  const selectedDialerContacts = useMemo(
    () =>
      dialerAutoContacts ??
      allLeads.filter((c) => checkedSet.has(c.id)).slice(0, MAX_DIALER_SELECTION),
    [dialerAutoContacts, allLeads, checkedSet],
  );

  const openPowerDialer = (mode: DialerChannel, useAutoIfNoneChecked = false) => {
    setDialerInitialChannel(mode);
    if (checkedIds.length > 0) {
      setDialerAutoContacts(null);
      setDialerOpen(true);
      return;
    }
    if (useAutoIfNoneChecked) {
      const autoPool = (uncontactedLeads.length > 0 ? uncontactedLeads : filteredLeads).slice(
        0,
        MAX_DIALER_SELECTION,
      );
      if (autoPool.length === 0) {
        toast.info("Add at least one lead to launch Power Dialer.");
        return;
      }
      setDialerAutoContacts(autoPool);
      setDialerOpen(true);
    }
  };

  const toggleLeadCheckbox = (id: string) => {
    setCheckedIds((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id);
      if (prev.length >= MAX_DIALER_SELECTION) {
        toast.info(`Power Dialer supports up to ${MAX_DIALER_SELECTION} leads per session.`);
        return prev;
      }
      return [...prev, id];
    });
  };

  const toggleSelectAllVisible = () => {
    const visibleIds = filteredLeads.slice(0, MAX_DIALER_SELECTION).map((c) => c.id);
    const allSelected = visibleIds.length > 0 && visibleIds.every((id) => checkedSet.has(id));
    setCheckedIds(allSelected ? [] : visibleIds);
  };

  const normalizedPhonePreview = useMemo(
    () => normalizePhoneE164(newPhone, newCountryCode.replace(/\D/g, "") || "61"),
    [newPhone, newCountryCode],
  );

  const dedupeCount = dedupeQuery.data?.items?.length ?? 0;
  const canSubmitQuickAdd = Boolean(newPhone.trim() || newEmail.trim());
  const csvExportHref = `/api/crm/leads/export.csv?${filterQueryString}`;
  const bulkPresets = useMemo(() => followUpPresets(new Date(), 9), []);

  const clearFilters = () => {
    setFilterSource("");
    setFilterStage("");
    setFilterGroupId("");
    setFilterContacted("");
    setFilterDateFrom("");
    setFilterDateTo("");
    setFilterCustomFieldId("");
    setFilterCustomFieldValue("");
  };

  const persistPresets = (next: SavedLeadFilterPreset[]) => {
    setSavedPresets(next);
    try {
      window.localStorage.setItem(SAVED_FILTERS_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  };

  const saveCurrentFilterPreset = () => {
    const label = presetNameDraft.trim();
    if (!label) return;
    const preset: SavedLeadFilterPreset = {
      id: `flt_${Date.now()}`,
      name: label,
      source: filterSource,
      stage: filterStage,
      groupId: filterGroupId,
      contacted: filterContacted,
      customFieldId: filterCustomFieldId,
      customFieldValue: filterCustomFieldValue,
    };
    persistPresets([preset, ...savedPresets.filter((p) => p.name !== label)].slice(0, 8));
    setPresetNameDraft("");
    toast.success(`Saved filter "${label}".`);
  };

  const applyFilterPreset = (preset: SavedLeadFilterPreset) => {
    setFilterSource(preset.source);
    setFilterStage(preset.stage);
    setFilterGroupId(preset.groupId);
    setFilterContacted(preset.contacted);
    setFilterCustomFieldId(preset.customFieldId);
    setFilterCustomFieldValue(preset.customFieldValue);
  };

  const reportCard = statsBySourceQuery.data?.reportCard ?? null;
  const sourceStats = statsBySourceQuery.data?.sources ?? [];
  const customFields = customFieldsQuery.data ?? [];

  const handleSelectLead = (id: string) => {
    setSelectedLeadId(id);
    if (searchParams.get("contact") !== id) {
      const next = new URLSearchParams(searchParams);
      next.set("contact", id);
      setSearchParams(next, { replace: true });
    }
  };

  const bulkBusy =
    bulkStageMutation.isPending ||
    bulkFollowUpMutation.isPending ||
    bulkMarkContactedMutation.isPending ||
    bulkEnrollMutation.isPending ||
    bulkServerActionMutation.isPending;

  const hasCompleteClientSlice =
    Boolean(leadsQuery.data) && (leadsQuery.data?.total ?? 0) <= allLeads.length;
  const displayUncontacted =
    activeFilterCount > 0 || search.trim() || hasCompleteClientSlice
      ? uncontactedLeads.length
      : (reportCard?.uncontactedLeads ?? uncontactedLeads.length);
  const displayDueFollowUps =
    activeFilterCount > 0 || search.trim() || hasCompleteClientSlice
      ? followUpLeads.length
      : (reportCard?.dueFollowUps ?? followUpLeads.length);
  const displayHotViews =
    activeFilterCount > 0 || search.trim() || hasCompleteClientSlice
      ? hotViewLeads.length
      : (reportCard?.hotViews24h ?? hotViewLeads.length);
  const displayContactedPct =
    activeFilterCount > 0 || search.trim() || hasCompleteClientSlice
      ? allLeads.length > 0
        ? Math.round(((allLeads.length - uncontactedLeads.length) / allLeads.length) * 100)
        : 0
      : (reportCard?.contactedPct ?? 0);

  const metricStripNode =
    (reportCard || leadsQuery.data) && tab !== "dedupe" ? (
      <QuietMetricStrip
        testId="leads-daily-report-card"
        items={[
          {
            id: "uncontacted",
            label: "Uncontacted",
            value: displayUncontacted,
            tone: displayUncontacted > 0 ? "brand" : "default",
            active: tab === "uncontacted",
            onClick: () => setTab(tab === "uncontacted" ? "all" : "uncontacted"),
          },
          {
            id: "due-follow-ups",
            label: "Due Follow-Ups",
            value: displayDueFollowUps,
            tone: displayDueFollowUps > 0 ? "warn" : "default",
            active: tab === "follow_ups",
            onClick: () => setTab(tab === "follow_ups" ? "all" : "follow_ups"),
          },
          {
            id: "hot-views",
            label: "Hot Views",
            value: displayHotViews,
            tone: displayHotViews > 0 ? "brand" : "default",
            active: tab === "hot_views",
            onClick: () => setTab(tab === "hot_views" ? "all" : "hot_views"),
          },
          {
            id: "contacted-pct",
            label: "Contacted",
            value: `${displayContactedPct}%`,
            tone: "ok",
            active: filterContacted === "contacted",
            onClick: () => {
              setFilterContacted(filterContacted === "contacted" ? "" : "contacted");
              setTab("all");
            },
          },
        ]}
        trailing={
          filterSource ? (
            <button
              type="button"
              onClick={() => setFilterSource("")}
              className="text-xs font-medium text-brand-hover hover:underline"
            >
              Source: {humanLeadSource(filterSource)} · Clear
            </button>
          ) : undefined
        }
      />
    ) : undefined;

  const toolbarNode = (
    <div className="flex flex-wrap items-center justify-between gap-2.5">
      <ScrollRow
        role="tablist"
        aria-label="Lead Inbox views"
        activeKey={tab}
        outerClassName="w-full xl:w-auto"
        className="flex rounded-lg bg-fill p-0.5 [&>*]:shrink-0 [&>*]:whitespace-nowrap"
      >
        {(
          [
            { id: "all", label: "All", count: allLeads.length },
            { id: "uncontacted", label: "Uncontacted", count: uncontactedLeads.length },
            { id: "follow_ups", label: "Follow Ups", count: followUpLeads.length },
            { id: "hot_views", label: "Hot Views", count: hotViewLeads.length },
            { id: "dedupe", label: "Dedupe Review", count: dedupeCount },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] transition-colors max-sm:min-h-11",
              tab === item.id
                ? "bg-surface font-medium text-fg shadow-card"
                : "text-muted hover:text-fg",
            )}
            data-testid={`leads-tab-${item.id}`}
          >
            <span>{item.label}</span>
            <span className="text-[11.5px] tabular-nums text-subtle">{item.count}</span>
          </button>
        ))}
      </ScrollRow>

      {tab !== "dedupe" && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-52">
            <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-subtle" />
            <Input
              aria-label="Search leads"
              placeholder="Search leads..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-9 pl-8.5 text-xs"
            />
          </div>

          <Popover
            label="Filter leads"
            align="end"
            testId="leads-filter-btn"
            className="w-80"
            button={() => (
              <span
                className={cn(
                  "inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors",
                  activeFilterCount > 0
                    ? "border-brand bg-brand-soft text-brand-hover"
                    : "border-line-strong bg-surface text-fg hover:bg-hover",
                )}
              >
                <IconFilter className="h-3.5 w-3.5" />
                Filter{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
              </span>
            )}
          >
            <div className="space-y-2.5" data-testid="leads-filter-popover">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-fg">Filter leads</span>
                {activeFilterCount > 0 && (
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="text-xs font-medium text-brand-hover hover:underline"
                  >
                    Clear all
                  </button>
                )}
              </div>

              <Field label="Source">
                {(props) => (
                  <Select
                    {...props}
                    value={filterSource}
                    onChange={(e) => setFilterSource(e.target.value)}
                    className="h-8 text-xs"
                  >
                    <option value="">All sources</option>
                    {sourceStats.map((s) => (
                      <option key={`stat-${s.source}`} value={s.source}>
                        {humanLeadSource(s.source)} ({s.total})
                      </option>
                    ))}
                    {[
                      "website_form",
                      "multies_form",
                      "meta_lead_ads",
                      "linkedin_lead_gen",
                      "google_ads",
                      "tiktok_leads",
                      "whatsapp_inbound",
                      "manual",
                      "csv_import",
                      "smart_hook",
                      "email_forward",
                    ]
                      .filter((src) => !sourceStats.some((s) => s.source === src))
                      .map((src) => (
                        <option key={src} value={src}>
                          {humanLeadSource(src)}
                        </option>
                      ))}
                  </Select>
                )}
              </Field>

              <Field label="Stage">
                {(props) => (
                  <Select
                    {...props}
                    value={filterStage}
                    onChange={(e) => setFilterStage(e.target.value)}
                    className="h-8 text-xs"
                  >
                    <option value="">All stages</option>
                    {stages.map((s) => (
                      <option key={s.id} value={s.key}>
                        {s.label}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>

              <Field label="Group">
                {(props) => (
                  <Select
                    {...props}
                    value={filterGroupId}
                    onChange={(e) => setFilterGroupId(e.target.value)}
                    className="h-8 text-xs"
                  >
                    <option value="">All groups</option>
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>

              <Field label="Contacted status">
                {(props) => (
                  <Select
                    {...props}
                    value={filterContacted}
                    onChange={(e) => setFilterContacted(e.target.value)}
                    className="h-8 text-xs"
                  >
                    <option value="">Any status</option>
                    <option value="uncontacted">Uncontacted only</option>
                    <option value="contacted">Contacted only</option>
                  </Select>
                )}
              </Field>

              <div className="grid grid-cols-2 gap-2">
                <Field label="Added from">
                  {(props) => (
                    <Input
                      {...props}
                      type="date"
                      value={filterDateFrom}
                      onChange={(e) => setFilterDateFrom(e.target.value)}
                      className="h-8 text-xs"
                    />
                  )}
                </Field>
                <Field label="Added to">
                  {(props) => (
                    <Input
                      {...props}
                      type="date"
                      value={filterDateTo}
                      onChange={(e) => setFilterDateTo(e.target.value)}
                      className="h-8 text-xs"
                    />
                  )}
                </Field>
              </div>

              {customFields.length > 0 && (
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Custom field">
                    {(props) => (
                      <Select
                        {...props}
                        value={filterCustomFieldId}
                        onChange={(e) => setFilterCustomFieldId(e.target.value)}
                        className="h-8 text-xs"
                      >
                        <option value="">Any field</option>
                        {customFields.map((cf) => (
                          <option key={cf.id} value={cf.id}>
                            {cf.label}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                  <Field label="Value contains">
                    {(props) => (
                      <Input
                        {...props}
                        value={filterCustomFieldValue}
                        onChange={(e) => setFilterCustomFieldValue(e.target.value)}
                        placeholder="Match..."
                        disabled={!filterCustomFieldId}
                        className="h-8 text-xs"
                      />
                    )}
                  </Field>
                </div>
              )}

              <div className="space-y-1.5 border-t border-line pt-2.5">
                <span className="text-[11.5px] font-medium text-muted">Saved presets</span>
                {savedPresets.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {savedPresets.map((p) => (
                      <span
                        key={p.id}
                        className="inline-flex items-center gap-1 rounded-full bg-fill px-2 py-0.5 text-[11px]"
                      >
                        <button
                          type="button"
                          onClick={() => applyFilterPreset(p)}
                          className="font-medium text-fg hover:text-brand-hover"
                        >
                          {p.name}
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove preset ${p.name}`}
                          onClick={() =>
                            persistPresets(savedPresets.filter((item) => item.id !== p.id))
                          }
                          className="text-subtle hover:text-bad"
                        >
                          x
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-1.5">
                  <Input
                    value={presetNameDraft}
                    onChange={(e) => setPresetNameDraft(e.target.value)}
                    placeholder="Save filter as..."
                    className="h-7 text-xs"
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!presetNameDraft.trim()}
                    onClick={saveCurrentFilterPreset}
                    className="h-7 px-2.5 text-xs"
                  >
                    Save
                  </Button>
                </div>
              </div>
            </div>
          </Popover>

          <Select
            aria-label="Sort leads"
            value={sort}
            onChange={(e) => setSort(e.target.value as SortOption)}
            className="h-9 !w-auto min-w-[130px] text-xs"
            data-testid="leads-sort-select"
          >
            <option value="newest">Newest first</option>
            <option value="last_activity">Last activity</option>
            <option value="follow_up">Follow-up date</option>
            <option value="name">Name (A-Z)</option>
          </Select>

          <div className="inline-flex rounded-lg bg-fill p-0.5">
            <button
              type="button"
              onClick={() => setViewMode("split")}
              className={cn(
                "grid h-8 w-8 place-items-center rounded-md transition-colors",
                viewMode === "split" ? "bg-surface text-fg shadow-card" : "text-muted hover:text-fg",
              )}
              aria-label="Split-pane cockpit view"
              title="Cockpit view"
              data-testid="view-mode-split"
            >
              <IconColumns className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode("table")}
              className={cn(
                "grid h-8 w-8 place-items-center rounded-md transition-colors",
                viewMode === "table" ? "bg-surface text-fg shadow-card" : "text-muted hover:text-fg",
              )}
              aria-label="Full table view"
              title="Table view"
              data-testid="view-mode-table"
            >
              <IconTable className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <>
      <ListShell
        title="Leads"
        description="Respond to new leads quickly with saved templates, tracked brochures, and Power Dialer."
        testId="lead-inbox-page"
        statusControl={
          <div
            className="inline-flex items-center gap-2 rounded-full bg-fill px-3 py-1"
            data-testid="duty-switch-wrapper"
          >
            <span
              className={cn("h-2 w-2 rounded-full", onDuty ? "bg-ok" : "bg-subtle")}
              aria-hidden
            />
            <span className="text-xs font-medium text-fg">
              {onDuty ? "On Duty" : "Off Duty"}
            </span>
            <Switch
              checked={onDuty}
              disabled={dutyMutation.isPending}
              onChange={(next) => dutyMutation.mutate(next)}
              label="Toggle lead assignment duty status"
              testId="lead-duty-switch"
            />
          </div>
        }
        secondaryAction={
          <Button
            variant="secondary"
            onClick={() => openPowerDialer("call", true)}
            data-testid="header-power-dialer-btn"
          >
            <IconZap className="h-4 w-4 text-brand-hover" />
            Power Dialer
          </Button>
        }
        primaryAction={
          <Button
            onClick={() => setQuickAddOpen(true)}
            className="!bg-fg !text-bg shadow-xs hover:opacity-90"
            data-testid="quick-add-lead-btn"
          >
            <IconPlus className="h-4 w-4" />
            Add Lead
          </Button>
        }
        overflowMenu={
          <Menu
            label="More lead actions"
            align="end"
            trigger={
              <Button variant="secondary" size="icon" aria-label="More lead actions">
                <IconMore className="h-4 w-4" />
              </Button>
            }
          >
            <MenuItem
              icon={<IconPlugZap />}
              onSelect={() => setSourcesOpen(true)}
              data-testid="lead-sources-btn"
            >
              Connect Sources
            </MenuItem>
            <MenuItem
              icon={<IconDownload />}
              onSelect={() => {
                if (typeof window !== "undefined") window.location.href = csvExportHref;
              }}
              data-testid="leads-export-csv-link"
            >
              Export CSV
            </MenuItem>
          </Menu>
        }
        metricStrip={metricStripNode}
        toolbar={toolbarNode}
      >
        {/* Main Content */}
        {tab === "dedupe" ? (
          <DedupeReviewCard reviewContactId={searchParams.get("review")} />
        ) : leadsQuery.isError ? (
          <EmptyState
            icon={<IconInbox />}
            title="Could not load leads"
            body="Your contact directory is still available under Contacts."
            action={<Button size="sm" onClick={() => void leadsQuery.refetch()}>Try again</Button>}
          />
        ) : viewMode === "table" ? (
          /* Table View using Multies tableStyles */
          <div data-testid="lead-inbox-table">
            {leadsQuery.isPending ? (
              <div className="space-y-2 py-4">
                <Skeleton className="h-12" />
                <Skeleton className="h-12" />
                <Skeleton className="h-12" />
              </div>
            ) : filteredLeads.length === 0 ? (
              <div className="rounded-xl border border-line bg-surface">
                <EmptyState
                  icon={<IconInbox />}
                  title="No matching leads"
                  body="Try clearing filters or add a new lead to get started."
                  action={
                    <Button size="sm" onClick={() => setQuickAddOpen(true)}>
                      <IconPlus className="h-3.5 w-3.5" />
                      Add Lead
                    </Button>
                  }
                />
              </div>
            ) : (
              <div className={tableStyles.wrap}>
                <table className={tableStyles.table}>
                  <thead className={tableStyles.head}>
                    <tr>
                      <th className={cn(tableStyles.th, "w-10")}>
                        <input
                          type="checkbox"
                          checked={
                            filteredLeads.length > 0 &&
                            filteredLeads
                              .slice(0, MAX_DIALER_SELECTION)
                              .every((c) => checkedSet.has(c.id))
                          }
                          onChange={toggleSelectAllVisible}
                          className="h-4 w-4 rounded border-line-strong accent-brand"
                          aria-label="Select up to 50 visible leads"
                        />
                      </th>
                      <th className={tableStyles.th}>Name</th>
                      <th className={tableStyles.th}>Phone</th>
                      <th className={tableStyles.th}>Email</th>
                      <th className={tableStyles.th}>Stage</th>
                      <th className={tableStyles.th}>Source</th>
                      <th className={tableStyles.th}>Follow Up</th>
                      <th className={tableStyles.th}>Last Activity</th>
                    </tr>
                  </thead>
                  <tbody className={tableStyles.body}>
                    {filteredLeads.map((lead) => {
                      const checked = checkedSet.has(lead.id);
                      const state = humanLeadState(
                        lead.leadState,
                        lead.firstResponseAt,
                        lead.leadStatus,
                      );
                      const displayName =
                        lead.name?.trim() || formatLeadPhone(lead.phoneE164 || lead.phone) || lead.email || "Lead";
                      const fu = formatFollowUpLabel(lead.followUpAt);
                      return (
                        <tr
                          key={lead.id}
                          className={tableStyles.row}
                          data-testid={`lead-table-row-${lead.id}`}
                        >
                          <td className={tableStyles.td}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleLeadCheckbox(lead.id)}
                              aria-label={`Select ${displayName}`}
                              className="h-4 w-4 rounded border-line-strong accent-brand"
                            />
                          </td>
                          <td className={tableStyles.td}>
                            <button
                              type="button"
                              onClick={() => {
                                handleSelectLead(lead.id);
                                setViewMode("split");
                              }}
                              className="inline-flex items-center gap-2 text-left font-medium text-fg hover:underline"
                            >
                              {state.isUncontacted && (
                                <span
                                  className="h-2 w-2 shrink-0 rounded-full bg-brand"
                                  title="Uncontacted"
                                  aria-label="Uncontacted"
                                />
                              )}
                              <span>{displayName}</span>
                            </button>
                          </td>
                          <td className={cn(tableStyles.td, "text-xs tabular-nums text-muted")}>
                            {formatLeadPhone(lead.phoneE164 || lead.phone)}
                          </td>
                          <td className={cn(tableStyles.td, "text-xs text-muted")}>
                            {lead.email || ""}
                          </td>
                          <td className={cn(tableStyles.td, "text-xs text-fg")}>
                            {humanLeadStage(lead.leadStatus, stages)}
                          </td>
                          <td className={cn(tableStyles.td, "text-xs text-muted")}>
                            {humanLeadSource(lead.leadSource || lead.source)}
                          </td>
                          <td className={cn(tableStyles.td, "text-xs")}>
                            {fu ? (
                              <span className={cn(fu.overdue ? "font-medium text-bad" : "text-fg")}>
                                {fu.text}
                              </span>
                            ) : (
                              <span className="text-subtle">Not set</span>
                            )}
                          </td>
                          <td className={cn(tableStyles.td, "text-xs tabular-nums text-muted")}>
                            {lead.lastViewedContentAt ? (
                              <span className="font-medium text-brand-hover">
                                Viewed {timeAgo(lead.lastViewedContentAt)}
                              </span>
                            ) : lead.lastContactAt ? (
                              timeAgo(lead.lastContactAt)
                            ) : lead.createdAt ? (
                              timeAgo(lead.createdAt)
                            ) : (
                              ""
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : (
          /* Master-Detail Split Cockpit (360px rail + DetailShell) */
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[360px_1fr] lg:items-start">
            {/* Left Lead List Pane */}
            <div
              className="overflow-hidden rounded-[var(--ds-radius-card,14px)] bg-surface shadow-[var(--ds-shadow-card,0_0_0_1px_var(--color-line))]"
              data-testid="lead-inbox-list"
            >
              <div className="flex items-center justify-between gap-2 border-b border-line px-3.5 py-2.5 text-xs text-muted">
                <label className="inline-flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={
                      filteredLeads.length > 0 &&
                      filteredLeads
                        .slice(0, MAX_DIALER_SELECTION)
                        .every((c) => checkedSet.has(c.id))
                    }
                    onChange={toggleSelectAllVisible}
                    className="h-4 w-4 rounded border-line-strong accent-brand"
                    aria-label="Select up to 50 visible leads for Power Dialer"
                  />
                  <span className="tabular-nums">
                    {filteredLeads.length} {filteredLeads.length === 1 ? "lead" : "leads"}
                  </span>
                </label>
                {checkedIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => openPowerDialer("call", false)}
                    className="font-medium text-brand-hover hover:underline"
                  >
                    Dial {checkedIds.length}
                  </button>
                )}
              </div>

              {leadsQuery.isPending ? (
                <div className="space-y-2 p-3">
                  <Skeleton className="h-14" />
                  <Skeleton className="h-14" />
                  <Skeleton className="h-14" />
                </div>
              ) : filteredLeads.length === 0 ? (
                <EmptyState
                  icon={<IconInbox />}
                  title={
                    tab === "uncontacted"
                      ? "No uncontacted leads"
                      : tab === "follow_ups"
                        ? "No follow-ups due"
                        : tab === "hot_views"
                          ? "No recent tracked views"
                          : "No leads yet"
                  }
                  body="Capture a test lead from Sources or add a phone-only lead to start responding."
                  action={
                    <div className="flex flex-wrap justify-center gap-2">
                      <Button size="sm" variant="secondary" onClick={() => setSourcesOpen(true)}>
                        <IconPlugZap className="h-3.5 w-3.5" />
                        Connect Sources
                      </Button>
                      <Button size="sm" onClick={() => setQuickAddOpen(true)}>
                        <IconPlus className="h-3.5 w-3.5" />
                        Add Lead
                      </Button>
                    </div>
                  }
                  className="py-10"
                />
              ) : (
                <ul className="max-h-[75vh] divide-y divide-line overflow-y-auto">
                  {filteredLeads.map((lead) => {
                    const active = selectedLead?.id === lead.id;
                    const checked = checkedSet.has(lead.id);
                    const state = humanLeadState(
                      lead.leadState,
                      lead.firstResponseAt,
                      lead.leadStatus,
                    );
                    const displayName =
                      lead.name?.trim() || formatLeadPhone(lead.phoneE164 || lead.phone) || lead.email || "Lead";
                    const sourceLabel = humanLeadSource(lead.leadSource || lead.source);
                    const stageLabel = humanLeadStage(lead.leadStatus, stages);
                    const fu = formatFollowUpLabel(lead.followUpAt);
                    const relativeTimestamp = lead.lastViewedContentAt
                      ? timeAgo(lead.lastViewedContentAt)
                      : lead.lastContactAt
                        ? timeAgo(lead.lastContactAt)
                        : lead.createdAt
                          ? timeAgo(lead.createdAt)
                          : "";

                    const metaParts = [sourceLabel, stageLabel];
                    if (fu) metaParts.push(fu.text);
                    else if (lead.lastViewedContentAt) metaParts.push("Viewed content");

                    return (
                      <li
                        key={lead.id}
                        className={cn(
                          "flex items-center gap-2.5 px-3.5 py-3 transition-colors",
                          active ? "bg-brand-soft/40" : "hover:bg-hover/50",
                        )}
                        data-testid={`lead-row-${lead.id}`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleLeadCheckbox(lead.id)}
                          aria-label={`Select ${displayName}`}
                          className="h-4 w-4 shrink-0 rounded border-line-strong accent-brand"
                        />
                        <button
                          type="button"
                          onClick={() => handleSelectLead(lead.id)}
                          className="flex min-w-0 flex-1 items-center gap-3 text-left"
                        >
                          <div className="relative shrink-0">
                            <Avatar label={initials(displayName)} className="h-8 w-8" />
                            {state.isUncontacted ? (
                              <span
                                className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-brand ring-2 ring-surface"
                                title="Uncontacted"
                                aria-hidden
                              />
                            ) : lead.lastViewedContentAt ? (
                              <span
                                className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-ok ring-2 ring-surface"
                                title="Viewed shared content"
                                aria-hidden
                              />
                            ) : null}
                          </div>

                          <div className="min-w-0 flex-1">
                            {/* Line 1: Bold Name + relative time */}
                            <div className="flex items-baseline justify-between gap-2">
                              <span
                                className={cn(
                                  "truncate text-[13.5px] text-fg",
                                  state.isUncontacted ? "font-semibold" : "font-medium",
                                )}
                              >
                                {displayName}
                              </span>
                              {relativeTimestamp && (
                                <span className="shrink-0 text-[11.5px] tabular-nums text-subtle">
                                  {relativeTimestamp}
                                </span>
                              )}
                            </div>

                            {/* Line 2: Quiet single-line metadata (Source · Stage · Follow-up) */}
                            <p
                              className={cn(
                                "mt-0.5 truncate text-xs",
                                fu?.overdue
                                  ? "text-bad"
                                  : lead.lastViewedContentAt
                                    ? "text-brand-hover"
                                    : "text-muted",
                              )}
                            >
                              {metaParts.join(" · ")}
                            </p>
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Right Split-Pane Detail */}
            <div className="min-w-0">
              {selectedLead ? (
                <LeadDetailPanel
                  contact={selectedLead}
                  onRemoved={() => {
                    setSelectedLeadId(null);
                    setCheckedIds((ids) => ids.filter((id) => id !== selectedLead.id));
                    setSearchParams((current) => {
                      const next = new URLSearchParams(current);
                      next.delete("contact");
                      return next;
                    }, { replace: true });
                  }}
                  onUpdated={() => {
                    void qc.invalidateQueries({ queryKey: ["crm-leads"] });
                  }}
                />
              ) : (
                <div className="rounded-[var(--ds-radius-card,14px)] bg-surface shadow-[var(--ds-shadow-card,0_0_0_1px_var(--color-line))]">
                  <EmptyState
                    icon={<IconUser />}
                    title="Select a lead to view details"
                    body="Pick any lead from the list to send templates, schedule follow-ups, inspect brochure dwell, and manage stages."
                  />
                </div>
              )}
            </div>
          </div>
        )}
      </ListShell>

      {/* Bottom Floating Bulk Action Dock */}
      {tab !== "dedupe" && (
        <FloatingBulkDock
          count={checkedIds.length}
          maxCount={MAX_DIALER_SELECTION}
          label="selected"
          onClear={() => setCheckedIds([])}
          testId="power-dialer-selection-bar"
          actions={
            <>
              <Button
                size="sm"
                variant="primary"
                onClick={() => openPowerDialer("call", false)}
                data-testid="launch-power-dialer-btn"
              >
                <IconZap className="h-3.5 w-3.5" />
                Power Dialer
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => openPowerDialer("whatsapp", false)}
                data-testid="launch-bulk-campaign-btn"
              >
                <IconSend className="h-3.5 w-3.5" />
                Bulk Campaign
              </Button>
              <Button
                size="sm"
                variant="secondary"
                loading={bulkMarkContactedMutation.isPending}
                onClick={() => bulkMarkContactedMutation.mutate(checkedIds)}
              >
                <IconCheck className="h-3.5 w-3.5" />
                Mark Contacted
              </Button>
            </>
          }
          overflowMenu={
            <BulkOverflowMenu
              stages={stages}
              groups={groups}
              sequences={activeSequences}
              presets={bulkPresets}
              busy={bulkBusy}
              onSetStage={(leadStatus) =>
                bulkStageMutation.mutate({ ids: checkedIds, leadStatus })
              }
              onSetFollowUp={(followUpAt) =>
                bulkFollowUpMutation.mutate({ ids: checkedIds, followUpAt })
              }
              onAddGroup={(groupId) =>
                bulkServerActionMutation.mutate({
                  contactIds: checkedIds,
                  action: "add_group",
                  groupId,
                })
              }
              onEnrollSequence={(sequenceId) =>
                bulkEnrollMutation.mutate({ ids: checkedIds, sequenceId })
              }
              onRoundRobin={() =>
                bulkServerActionMutation.mutate({
                  contactIds: checkedIds,
                  action: "round_robin_reassign",
                })
              }
              onMarkUncontacted={() =>
                bulkServerActionMutation.mutate({
                  contactIds: checkedIds,
                  action: "mark_uncontacted",
                })
              }
              onArchive={() =>
                bulkServerActionMutation.mutate({
                  contactIds: checkedIds,
                  action: "archive",
                })
              }
            />
          }
        />
      )}

      {/* Quick Add Lead Modal */}
      <Dialog
        open={quickAddOpen}
        onClose={() => setQuickAddOpen(false)}
        size="lg"
        title="Add Lead"
        description="Phone-only leads work with no email required. Phone numbers normalize to E.164 automatically."
        footer={
          <>
            <Button variant="ghost" onClick={() => setQuickAddOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={!canSubmitQuickAdd}
              loading={quickAddMutation.isPending}
              onClick={() => quickAddMutation.mutate()}
              data-testid="quick-add-lead-submit"
            >
              {sendWhatsAppNow ? (
                <>
                  <IconWhatsapp className="h-4 w-4" />
                  Save and Send WhatsApp
                </>
              ) : (
                <>
                  <IconCheck className="h-4 w-4" />
                  Add Lead
                </>
              )}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Full name">
              {(props) => (
                <Input
                  {...props}
                  autoFocus
                  placeholder="e.g. Jordan Lee"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  data-testid="quick-add-name"
                />
              )}
            </Field>
            <Field label="Display name (for @clientName)">
              {(props) => (
                <Input
                  {...props}
                  placeholder="Optional nickname, e.g. Jordan"
                  value={newDisplayName}
                  onChange={(e) => setNewDisplayName(e.target.value)}
                />
              )}
            </Field>
          </div>

          <div className="grid grid-cols-[108px_1fr] gap-2.5">
            <Field label="Country">
              {(props) => (
                <Select
                  {...props}
                  value={newCountryCode}
                  onChange={(e) => setNewCountryCode(e.target.value)}
                >
                  <option value="61">+61 AU</option>
                  <option value="1">+1 US/CA</option>
                  <option value="44">+44 UK</option>
                  <option value="65">+65 SG</option>
                  <option value="64">+64 NZ</option>
                  <option value="91">+91 IN</option>
                </Select>
              )}
            </Field>
            <Field
              label="Phone or WhatsApp number"
              hint={
                normalizedPhonePreview ? (
                  <span className="inline-flex items-center gap-1 text-ok">
                    <IconPhone className="h-3 w-3" />
                    Normalized E.164: {normalizedPhonePreview}
                  </span>
                ) : (
                  "Optional if email is provided"
                )
              }
            >
              {(props) => (
                <Input
                  {...props}
                  type="tel"
                  placeholder="0412 345 678 or +61412345678"
                  value={newPhone}
                  onChange={(e) => setNewPhone(e.target.value)}
                  data-testid="quick-add-phone"
                />
              )}
            </Field>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Email (optional)">
              {(props) => (
                <Input
                  {...props}
                  type="email"
                  placeholder="Leave blank for phone-only lead"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  data-testid="quick-add-email"
                />
              )}
            </Field>
            <Field label="Lead source">
              {(props) => (
                <Select
                  {...props}
                  value={newSource}
                  onChange={(e) => setNewSource(e.target.value)}
                >
                  <option value="manual">Manual Entry</option>
                  <option value="whatsapp_inbound">WhatsApp Chat</option>
                  <option value="phone_call">Inbound Call</option>
                  <option value="referral">Referral</option>
                  <option value="walk_in">Walk-in / Event</option>
                  <option value="website_form">Website Form</option>
                </Select>
              )}
            </Field>
          </div>

          <Field label="Notes (optional)">
            {(props) => (
              <Textarea
                {...props}
                rows={2}
                placeholder="Context, inquiry details, or requested service..."
                value={newNotes}
                onChange={(e) => setNewNotes(e.target.value)}
              />
            )}
          </Field>

          <div className="space-y-3 border-t border-line pt-3.5">
            <Switch
              checked={sendWhatsAppNow}
              onChange={setSendWhatsAppNow}
              label="Save and send WhatsApp immediately"
              showLabel
            />
            {sendWhatsAppNow && (
              <Textarea
                aria-label="Initial WhatsApp message"
                rows={2}
                value={quickWhatsAppBody}
                onChange={(e) => setQuickWhatsAppBody(e.target.value)}
                placeholder="Hi @clientName, thanks for reaching out."
                className="text-xs"
              />
            )}

            <Switch
              checked={recordInitialConsent}
              onChange={setRecordInitialConsent}
              label="Record initial opt-in consent now"
              showLabel
            />
            {recordInitialConsent && (
              <div className="grid grid-cols-2 gap-3 pt-1">
                <Field label="Channel">
                  {(props) => (
                    <Select
                      {...props}
                      value={initialConsentChannel}
                      onChange={(e) =>
                        setInitialConsentChannel(e.target.value as ConsentChannel)
                      }
                    >
                      <option value="whatsapp">WhatsApp</option>
                      <option value="sms">SMS</option>
                      <option value="email">Email</option>
                      <option value="call">Call</option>
                      <option value="all">All</option>
                    </Select>
                  )}
                </Field>
                <Field label="Method">
                  {(props) => (
                    <Select
                      {...props}
                      value={initialConsentMethod}
                      onChange={(e) =>
                        setInitialConsentMethod(e.target.value as ConsentMethod)
                      }
                    >
                      <option value="in_person">In person</option>
                      <option value="web_form">Web form</option>
                      <option value="phone_ivr">Phone / verbal</option>
                      <option value="paper">Signed form</option>
                      <option value="other">Other</option>
                    </Select>
                  )}
                </Field>
              </div>
            )}
          </div>
        </div>
      </Dialog>

      {/* Lead Sources & Integrations Modal (size="4xl") */}
      <LeadSourcesModal
        open={sourcesOpen}
        onClose={() => setSourcesOpen(false)}
        onLeadCreated={(contactId) => {
          handleSelectLead(contactId);
          setTab("all");
        }}
      />

      {/* Power Dialer & Bulk Campaign Modal (size="4xl") */}
      <PowerDialerDrawer
        open={dialerOpen}
        onClose={() => {
          setDialerOpen(false);
          setDialerAutoContacts(null);
        }}
        selectedContacts={selectedDialerContacts}
        initialChannel={dialerInitialChannel}
        onSessionComplete={() => {
          setCheckedIds([]);
          setDialerAutoContacts(null);
          void qc.invalidateQueries({ queryKey: ["crm-leads"] });
        }}
      />
    </>
  );
}
