import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { normalizePhoneE164, type ConsentChannel, type ConsentMethod } from "@/shared/lead-contracts";
import { randomUuid } from "@/shared/random";
import { api } from "@/web/lib/api";
import { useMe } from "@/web/lib/queries";
import { showError } from "@/web/lib/show-error";
import { initials, timeAgo } from "@/web/lib/format";
import { Button } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { Avatar, Badge, Card, EmptyState, PageHeader, Skeleton, Switch } from "@/web/components/ui/misc";
import { ScrollRow } from "@/web/components/ui/scroll-row";
import {
  IconCheck,
  IconEye,
  IconFolder,
  IconInbox,
  IconPhone,
  IconPlus,
  IconRepeat,
  IconSearch,
  IconUser,
  IconZap,
} from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";
import { DedupeReviewCard, type DedupeReviewItem } from "./dedupe-review";
import { LeadDetailPanel, type LeadRecord } from "./lead-detail-panel";
import { PowerDialerDrawer } from "./power-dialer";

type InboxTab = "all" | "uncontacted" | "follow_ups" | "hot_views" | "dedupe";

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

const MAX_DIALER_SELECTION = 50;

export function LeadInboxPage() {
  const qc = useQueryClient();
  const me = useMe();
  const myUserId = me.data?.user?.id ?? "";

  const [tab, setTab] = useState<InboxTab>("all");
  const [search, setSearch] = useState("");
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [dialerOpen, setDialerOpen] = useState(false);

  // Quick Add Lead modal state (supports phone-only without email!)
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newCountryCode, setNewCountryCode] = useState("61");
  const [newEmail, setNewEmail] = useState("");
  const [newSource, setNewSource] = useState("manual");
  const [newNotes, setNewNotes] = useState("");
  const [recordInitialConsent, setRecordInitialConsent] = useState(false);
  const [initialConsentChannel, setInitialConsentChannel] = useState<ConsentChannel>("whatsapp");
  const [initialConsentMethod, setInitialConsentMethod] = useState<ConsentMethod>("in_person");

  const leadsQuery = useQuery({
    queryKey: ["crm-leads", search],
    queryFn: async () => {
      const qs = search.trim() ? `?q=${encodeURIComponent(search.trim())}&limit=200` : "?limit=200";
      return api.get<{ contacts: LeadRecord[]; total: number }>(`/contacts${qs}`);
    },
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

  const myDutyRow = useMemo(
    () => (dutyQuery.data?.members ?? []).find((m) => m.userId === myUserId),
    [dutyQuery.data?.members, myUserId],
  );
  const onDuty = myDutyRow ? myDutyRow.onDuty : true;

  const dutyMutation = useMutation({
    mutationFn: (nextOnDuty: boolean) =>
      api.put<{ ok: true; onDuty: boolean }>("/crm/leads/duty", {
        onDuty: nextOnDuty,
        timezone:
          me.data?.user?.timezone ||
          me.data?.organization?.timezone ||
          "UTC",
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
      return api.post<{
        duplicate: boolean;
        contactId: string;
        canonicalContactId: string;
        dedupeOutcome?: string;
      }>("/crm/leads/intake", {
        source: newSource,
        externalEventId: `manual-${randomUuid()}`,
        name: newName.trim() || undefined,
        phone: phoneTrimmed || null,
        defaultCountryCode: newCountryCode.replace(/\D/g, "") || "61",
        email: emailTrimmed || null,
        notes: newNotes.trim() || undefined,
        consent: recordInitialConsent
          ? {
              channel: initialConsentChannel,
              method: initialConsentMethod,
              sourceRef: "Quick Add Lead",
            }
          : undefined,
      });
    },
    onSuccess: (res) => {
      if (res.dedupeOutcome === "MERGED") {
        toast.success("Phone matched an existing contact and merged cleanly.");
      } else if (res.dedupeOutcome === "REVIEW") {
        toast.info("Email matched an existing contact. Added to Dedupe Review queue.");
      } else {
        toast.success("Lead added to inbox.");
      }
      setNewName("");
      setNewPhone("");
      setNewEmail("");
      setNewNotes("");
      setRecordInitialConsent(false);
      setQuickAddOpen(false);
      setSelectedLeadId(res.canonicalContactId || res.contactId);
      void qc.invalidateQueries({ queryKey: ["crm-leads"] });
      void qc.invalidateQueries({ queryKey: ["contacts"] });
      void qc.invalidateQueries({ queryKey: ["crm-dedupe-review"] });
    },
    onError: (err) => showError(err as Error),
  });

  const allLeads = useMemo(() => leadsQuery.data?.contacts ?? [], [leadsQuery.data?.contacts]);

  const dueContactIds = useMemo(() => {
    const ids = new Set<string>();
    const data = actionsQuery.data;
    if (!data) return ids;
    for (const item of [...(data.overdue ?? []), ...(data.dueNow ?? []), ...(data.upcoming ?? [])]) {
      ids.add(item.contactId);
    }
    return ids;
  }, [actionsQuery.data]);

  const filteredLeads = useMemo(() => {
    if (tab === "uncontacted") {
      return allLeads.filter(
        (c) =>
          !c.firstResponseAt &&
          c.leadState !== "CONTACTED" &&
          c.leadState !== "ENGAGED" &&
          (c.messageCount ?? 0) === 0,
      );
    }
    if (tab === "follow_ups") {
      return allLeads.filter((c) => Boolean(c.followUpAt) || dueContactIds.has(c.id));
    }
    if (tab === "hot_views") {
      return allLeads
        .filter((c) => Boolean(c.lastViewedContentAt))
        .sort((a, b) =>
          (b.lastViewedContentAt ?? "").localeCompare(a.lastViewedContentAt ?? ""),
        );
    }
    return allLeads;
  }, [allLeads, tab, dueContactIds]);

  const selectedLead = useMemo(() => {
    if (selectedLeadId) {
      const exact = allLeads.find((c) => c.id === selectedLeadId);
      if (exact) return exact;
    }
    return filteredLeads[0] ?? null;
  }, [allLeads, filteredLeads, selectedLeadId]);

  const checkedSet = useMemo(() => new Set(checkedIds), [checkedIds]);
  const selectedDialerContacts = useMemo(
    () => allLeads.filter((c) => checkedSet.has(c.id)).slice(0, MAX_DIALER_SELECTION),
    [allLeads, checkedSet],
  );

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
    if (allSelected) {
      setCheckedIds([]);
    } else {
      setCheckedIds(visibleIds);
    }
  };

  const normalizedPhonePreview = useMemo(
    () => normalizePhoneE164(newPhone, newCountryCode.replace(/\D/g, "") || "61"),
    [newPhone, newCountryCode],
  );

  const dedupeCount = dedupeQuery.data?.items?.length ?? 0;
  const canSubmitQuickAdd = Boolean(newPhone.trim() || newEmail.trim());

  return (
    <div data-testid="lead-inbox-page">
      <PageHeader
        title="Lead Inbox"
        description="Phone-first lead queue with instant WhatsApp outreach, tracked PDF heatmaps, and 50-lead Power Dialer."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div
              className="inline-flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-1.5"
              data-testid="duty-switch-wrapper"
            >
              <Badge tone={onDuty ? "ok" : "neutral"} dot>
                {onDuty ? "On Duty" : "Off Duty"}
              </Badge>
              <Switch
                checked={onDuty}
                disabled={dutyMutation.isPending}
                onChange={(next) => dutyMutation.mutate(next)}
                label="Toggle lead assignment duty status"
                testId="lead-duty-switch"
              />
            </div>

            <Link
              to="/app/leads/sequences"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line px-3 text-sm text-fg hover:bg-elevated max-sm:h-11"
            >
              <IconRepeat className="h-4 w-4" />
              Actions
            </Link>

            <Link
              to="/app/contacts/content"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line px-3 text-sm text-fg hover:bg-elevated max-sm:h-11"
            >
              <IconFolder className="h-4 w-4" />
              Content
            </Link>

            <Button onClick={() => setQuickAddOpen(true)} data-testid="quick-add-lead-btn">
              <IconPlus className="h-4 w-4" />
              Quick Add Lead
            </Button>
          </div>
        }
      />

      {/* Tabs + Search + Power Dialer action bar */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <ScrollRow
          role="tablist"
          aria-label="Lead Inbox views"
          activeKey={tab}
          outerClassName="w-full sm:w-auto"
          className="flex rounded-lg bg-fill p-0.5 [&>*]:shrink-0 [&>*]:whitespace-nowrap"
        >
          {(
            [
              { id: "all", label: "All" },
              { id: "uncontacted", label: "Uncontacted" },
              { id: "follow_ups", label: "Follow Ups" },
              { id: "hot_views", label: "Hot Views" },
              { id: "dedupe", label: "Dedupe Review" },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => setTab(item.id)}
              className={cn(
                "rounded-md px-3 py-1.5 text-[13px] max-sm:min-h-11",
                tab === item.id
                  ? "bg-surface font-medium text-fg shadow-card"
                  : "text-muted hover:text-fg",
              )}
              data-testid={`leads-tab-${item.id}`}
            >
              {item.label}
              {item.id === "dedupe" && dedupeCount > 0 && (
                <span className="ml-1.5 rounded-full bg-warn-soft px-1.5 text-[11px] font-semibold text-warn">
                  {dedupeCount}
                </span>
              )}
            </button>
          ))}
        </ScrollRow>

        {tab !== "dedupe" && (
          <div className="relative w-full sm:w-64">
            <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
            <Input
              aria-label="Search leads"
              placeholder="Search name, phone, or email..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-9 pl-9"
            />
          </div>
        )}
      </div>

      {/* Multi-select Power Dialer Bar */}
      {tab !== "dedupe" && checkedIds.length > 0 && (
        <div
          className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-brand/30 bg-brand-soft/30 px-4 py-2.5"
          data-testid="power-dialer-selection-bar"
        >
          <span className="text-sm font-medium text-fg">
            {checkedIds.length} of {MAX_DIALER_SELECTION} max leads selected
          </span>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" onClick={() => setCheckedIds([])}>
              Clear selection
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={() => setDialerOpen(true)}
              data-testid="launch-power-dialer-btn"
            >
              <IconZap className="h-3.5 w-3.5" />
              Launch Power Dialer
            </Button>
          </div>
        </div>
      )}

      {/* Main content */}
      {tab === "dedupe" ? (
        <DedupeReviewCard />
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[360px_1fr] lg:items-start">
          {/* Left Lead List Pane */}
          <Card className="overflow-hidden" data-testid="lead-inbox-list">
            <div className="flex items-center justify-between gap-2 border-b border-line bg-fill/40 px-3.5 py-2.5 text-xs text-muted">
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
                <span>
                  {filteredLeads.length} {filteredLeads.length === 1 ? "lead" : "leads"}
                </span>
              </label>
              {checkedIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setDialerOpen(true)}
                  className="font-semibold text-brand-hover hover:underline"
                >
                  Dial {checkedIds.length}
                </button>
              )}
            </div>

            {leadsQuery.isPending ? (
              <div className="space-y-2 p-3">
                <Skeleton className="h-16" />
                <Skeleton className="h-16" />
                <Skeleton className="h-16" />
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
                body="Add a phone-only or email lead with Quick Add Lead to start your outreach workflow."
                action={
                  <Button size="sm" onClick={() => setQuickAddOpen(true)}>
                    <IconPlus className="h-3.5 w-3.5" />
                    Quick Add Lead
                  </Button>
                }
                className="py-10"
              />
            ) : (
              <ul className="max-h-[75vh] divide-y divide-line overflow-y-auto">
                {filteredLeads.map((lead) => {
                  const active = selectedLead?.id === lead.id;
                  const checked = checkedSet.has(lead.id);
                  const displayName =
                    lead.name?.trim() || lead.phoneE164 || lead.phone || lead.email || "Lead";
                  const subline = lead.phoneE164 || lead.phone || lead.email || "No contact info";

                  return (
                    <li
                      key={lead.id}
                      className={cn(
                        "flex items-start gap-2.5 px-3.5 py-3 transition-colors",
                        active ? "bg-brand-soft/35" : "hover:bg-hover/50",
                      )}
                      data-testid={`lead-row-${lead.id}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleLeadCheckbox(lead.id)}
                        aria-label={`Select ${displayName}`}
                        className="mt-1 h-4 w-4 shrink-0 rounded border-line-strong accent-brand"
                      />
                      <button
                        type="button"
                        onClick={() => setSelectedLeadId(lead.id)}
                        className="flex min-w-0 flex-1 items-start gap-2.5 text-left"
                      >
                        <Avatar label={initials(displayName)} className="mt-0.5 h-8 w-8" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-[13.5px] font-semibold text-fg">
                              {displayName}
                            </span>
                            {lead.leadStatus && (
                              <Badge tone="neutral" className="shrink-0 text-[10.5px]">
                                {lead.leadStatus}
                              </Badge>
                            )}
                          </div>
                          <p className="mt-0.5 truncate text-xs text-muted">{subline}</p>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-subtle">
                            {lead.lastViewedContentAt && (
                              <span className="inline-flex items-center gap-1 font-medium text-warn">
                                <IconEye className="h-3 w-3" />
                                Viewed {timeAgo(lead.lastViewedContentAt)}
                              </span>
                            )}
                            {lead.followUpAt && (
                              <span>Follow-up {timeAgo(lead.followUpAt)}</span>
                            )}
                            {!lead.lastViewedContentAt && lead.lastContactAt && (
                              <span>Last touch {timeAgo(lead.lastContactAt)}</span>
                            )}
                          </div>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          {/* Right Split-Pane Detail */}
          <div className="min-w-0">
            {selectedLead ? (
              <LeadDetailPanel
                contact={selectedLead}
                onUpdated={() => {
                  void qc.invalidateQueries({ queryKey: ["crm-leads"] });
                }}
              />
            ) : (
              <Card>
                <EmptyState
                  icon={<IconUser />}
                  title="Select a lead to view details"
                  body="Pick any lead from the inbox to update stages, review AI drafts, inspect PDF dwell heatmaps, and send outreach."
                />
              </Card>
            )}
          </div>
        </div>
      )}

      {/* Quick Add Lead Modal (Phone-only supported without email!) */}
      <Dialog
        open={quickAddOpen}
        onClose={() => setQuickAddOpen(false)}
        title="Quick Add Lead"
        description="Phone-only leads work with no email required. Phone numbers normalize to E.164 automatically."
        footer={
          <>
            <Button variant="secondary" onClick={() => setQuickAddOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={!canSubmitQuickAdd}
              loading={quickAddMutation.isPending}
              onClick={() => quickAddMutation.mutate()}
              data-testid="quick-add-lead-submit"
            >
              <IconCheck className="h-4 w-4" />
              Add lead
            </Button>
          </>
        }
      >
        <div className="space-y-3">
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

          <div className="grid grid-cols-[100px_1fr] gap-2">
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
                  <option value="manual">Manual entry</option>
                  <option value="whatsapp">WhatsApp inquiry</option>
                  <option value="phone_call">Inbound call</option>
                  <option value="referral">Referral</option>
                  <option value="walk_in">Walk-in / Event</option>
                  <option value="web_form">Web form</option>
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

          <div className="rounded-lg border border-line bg-fill/35 p-3">
            <Switch
              checked={recordInitialConsent}
              onChange={setRecordInitialConsent}
              label="Record initial opt-in consent now"
              showLabel
            />
            {recordInitialConsent && (
              <div className="mt-3 grid grid-cols-2 gap-2">
                <Field label="Channel">
                  {(props) => (
                    <Select
                      {...props}
                      value={initialConsentChannel}
                      onChange={(e) => setInitialConsentChannel(e.target.value as ConsentChannel)}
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
                      onChange={(e) => setInitialConsentMethod(e.target.value as ConsentMethod)}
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

      {/* Power Dialer Drawer */}
      <PowerDialerDrawer
        open={dialerOpen}
        onClose={() => setDialerOpen(false)}
        selectedContacts={selectedDialerContacts}
        onSessionComplete={() => {
          setCheckedIds([]);
          void qc.invalidateQueries({ queryKey: ["crm-leads"] });
        }}
      />
    </div>
  );
}
