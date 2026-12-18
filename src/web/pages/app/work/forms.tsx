import { useProgressiveList } from "@/web/components/ui/progressive-list";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { handleTabKeys } from "@/web/lib/tab-keys";
import { useConfig, useMe } from "@/web/lib/queries";
import { formElapsedMs, useShield } from "@/web/lib/use-shield";
import { FORM_TEMPLATES, pickHidden } from "@/shared/forms-plus";
import { BoardsTab } from "./forms-plus/boards-tab";
import { CallDialog, DEFAULT_CALL_FIELDS, ReviewQueueTab } from "./forms-plus/calls-tab";
import { FormPlusDialog } from "./forms-plus/settings-dialog";
import { ReportsTab, useReportAccess } from "./reports-r112/reports-tab"; // R112
import { ChatForm, RatingInput, type PublicFormData } from "./forms-plus/chat-form";
import { replaceEqualDeep, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { IconArrowDown, IconArrowUp, IconClipboardList, IconCopy, IconEdit, IconExternalLink, IconGrid, IconList, IconMore, IconPin, IconPinOff, IconPlus, IconRefresh, IconSearch, IconSettings, IconSliders, IconSparkle, IconTrash } from "@/web/components/ui/icon";
import { api } from "@/web/lib/api";
import { cn } from "@/web/lib/cn";
import { showError } from "@/web/lib/show-error";
import { Button } from "@/web/components/ui/button";
import { LoadError } from "@/web/components/load-error-t1g";
import { Dialog } from "@/web/components/ui/dialog";
import { useDialogs } from "@/web/components/ui/confirm";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { Menu, MenuItem } from "@/web/components/ui/menu";
import { Card, CopyButton, EmptyState, PageHeader, Skeleton, Switch } from "@/web/components/ui/misc";
import { ListShell, VisualFormThumbnail } from "@/web/components/ui/studio-primitives";
import { Logo } from "@/web/components/logo";
import { timeAgo } from "@/web/lib/format";
import { useAssignees, useProjects, isAgentLike } from "./data";
import { checkAnswers, checkLogic, cleanLogic, isLayout, MULTI_SEPARATOR, TD2_ANSWER_TYPES, visibleFieldIds, type FormFieldType, type FormRoute } from "@/shared/form-logic";
import { DEFAULT_TD2, type Td2Settings } from "@/shared/forms-td2";
import { BLOCKS, newBlock, TD2_TYPE_LABELS, Td2FieldSettings, Td2FormSettings } from "./forms-td2/builder-td2";
import { PublicFormTd2, type Td2PublicForm } from "./forms-td2/public-form-td2";
import { FormResults, LogicEditor, RoutingEditor, type BuilderField } from "./form-logic-ui";
import { ApiError } from "@/web/lib/api";
import { ScrollRow } from "@/web/components/ui/scroll-row"; // F13b
import { ReferencesPanel } from "@/web/components/mentions-td5"; // TD5
import { Td7Shell, Td7SaveResume, td7Access, td7Body } from "./forms-td7/public-td7"; // TD7
import { Td7FormDialog, Td7Starter } from "./forms-td7/owner-td7"; // TD7
import { UnifiedFormRenderer, type FormTranslationsMap } from "./forms/unified-renderer";
import { FormTemplateGalleryModal } from "./forms/template-gallery";
import type { FormDefinitionV2 } from "@/shared/form-engine-v2";
import { tr, useLang } from "@/web/i18n";
import "@/web/i18n/w3/en-work";

type FieldType = FormFieldType;
type FormField = BuilderField;
interface Form {
  id: string;
  name: string;
  description: string;
  slug: string;
  url: string;
  target: "task" | "contact" | "review";
  projectId: string | null;
  assigneeId: string | null;
  fields: FormField[];
  successMessage: string;
  enabled: boolean;
  triage?: boolean;
  routing?: FormRoute[];
  submitCount: number;
  lastSubmitAt: string | null;
  createdAt?: string;
  updatedAt?: string;
  createdById?: string | null;
  mode?: "classic" | "chat";
  /** TD2 */
  td2?: Td2Settings;
  /** Optional V2 theme preview metadata if returned by API */
  v2Theme?: {
    accentColor?: string;
    backgroundColor?: string;
    cardColor?: string;
    textColor?: string;
    coverImageUrl?: string | null;
  };
  v2Layout?: "page" | "one_at_a_time" | "chat";
  hasStudioDefinition?: boolean;
}

const BASE_TYPES = { text: "Short text", email: "Email", textarea: "Long text", phone: "Phone", select: "Choice", multiselect: "Several choices", number: "Number", date: "Date", rating: "Rating" } as const;
/** TD2: with FORMS_TD2 on the type list also offers the new answer types (layout blocks come from Add block). */
const fieldTypes = (): Record<string, string> => ({
  text: tr("forms.type.text"),
  email: tr("forms.type.email"),
  textarea: tr("forms.type.textarea"),
  phone: tr("forms.type.phone"),
  select: tr("forms.type.select"),
  multiselect: tr("forms.type.multiselect"),
  number: tr("forms.type.number"),
  date: tr("forms.type.date"),
  rating: tr("forms.type.rating"),
  ...(TD2_TYPE_LABELS as Record<string, string>),
});
const typeChoices = (td2: boolean, current: FieldType, plus: boolean): FieldType[] =>
  [...(Object.keys(BASE_TYPES) as FieldType[]), ...(td2 ? TD2_ANSWER_TYPES : [])].filter((t) => (t !== "rating" || plus || td2 || current === "rating")).concat(!td2 && !(current in BASE_TYPES) ? [current] : []);
const withOptions = (t: FieldType) => t === "select" || t === "multiselect";
/** R31: every builder field gets a stable id up front, so "show if" conditions can point at it. */
const idFor = (label: string, taken: Set<string>, i: number) => {
  let id = label.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || `field_${i + 1}`;
  while (taken.has(id)) id = `${id}_${i + 1}`;
  taken.add(id);
  return id;
};
const withIds = (fields: FormField[]) => { const taken = new Set(fields.map((x) => x.id).filter(Boolean) as string[]); return fields.map((x, i) => (x.id ? x : { ...x, id: idFor(x.label, taken, i) })); };

/* R93 Forms plus: with FORMS_PLUS_R93 on, this page gains tabs (kept in ?tab= so links and Back work). */
type FormsTab = "forms" | "boards" | "calls" | "review" | "reports";
function formsTabs(): { id: FormsTab; label: string; line: string }[] {
  return [
    { id: "forms", label: tr("forms.tab.forms"), line: tr("forms.tab.forms_line") },
    { id: "boards", label: tr("forms.tab.boards"), line: tr("forms.tab.boards_line") },
    { id: "calls", label: tr("forms.tab.calls"), line: tr("forms.tab.calls_line") },
    { id: "review", label: tr("forms.tab.review"), line: tr("forms.tab.review_line") },
    // R112: anonymous reports (REPORTING_R112), shown to owners, admins and the handler of a report.
    { id: "reports", label: tr("forms.tab.reports"), line: tr("forms.tab.reports_line") },
  ];
}

export function FormsPage() {
  useLang();
  const config = useConfig();
  const [params, setParams] = useSearchParams();
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const reportAccess = useReportAccess(!!config.data?.reporting); // R112
  const showReports = !!config.data?.reporting && !!reportAccess.data?.canSee;
  const tabs = formsTabs().filter((t) => (t.id === "reports" ? showReports : t.id === "forms" || !!config.data?.formsPlus));
  if (!config.data?.formsPlus && !showReports) return <FormsList />;
  const active: FormsTab = tabs.find((t) => t.id === params.get("tab"))?.id ?? "forms";
  const pick = (id: FormsTab) => setParams((p) => { const n = new URLSearchParams(p); if (id === "forms") n.delete("tab"); else n.set("tab", id); return n; }, { replace: true });
  const onKey = (e: React.KeyboardEvent) => {
    const i = tabs.findIndex((t) => t.id === active);
    const n = tabs.length;
    const next = e.key === "ArrowRight" ? tabs[(i + 1) % n] : e.key === "ArrowLeft" ? tabs[(i - 1 + n) % n] : e.key === "Home" ? tabs[0] : e.key === "End" ? tabs[n - 1] : null;
    if (!next) return;
    e.preventDefault(); pick(next.id); refs.current[next.id]?.focus();
  };
  return (
    <div className="space-y-5">
      <PageHeader title={tr("forms.title")} description={tabs.find((t) => t.id === active)!.line} />
      <ScrollRow role="tablist" aria-label={tr("forms.title")} onKeyDown={onKey} activeKey={active} className="flex gap-1 border-b border-line px-1" data-testid="forms-tabs">
        {tabs.map((t) => (
          <button key={t.id} ref={(el) => { refs.current[t.id] = el; }} type="button" role="tab" id={`forms-tab-${t.id}`} aria-selected={active === t.id} aria-controls={`forms-panel-${t.id}`} tabIndex={active === t.id ? 0 : -1}
            onClick={() => pick(t.id)}
            className={`-mb-px shrink-0 whitespace-nowrap border-b-2 px-3 py-2.5 text-[14px] font-medium outline-none transition-colors duration-150 focus-visible:rounded-md focus-visible:ring-2 focus-visible:ring-brand max-sm:min-h-11 ${active === t.id ? "border-brand text-fg" : "border-transparent text-muted hover:text-fg"}`}>{t.label}</button>
        ))}
      </ScrollRow>
      <div role="tabpanel" id={`forms-panel-${active}`} aria-labelledby={`forms-tab-${active}`}>
        {active === "reports" ? <ReportsTab /> : active === "boards" ? <BoardsTab /> : active === "review" ? <ReviewQueueTab /> : <FormsList plus kind={active === "calls" ? "calls" : "forms"} />}
      </div>
    </div>
  );
}

const PINNED_FORMS_KEY = "multies.forms.pinned.v1";

function loadPinnedFormIds(): string[] {
  try {
    const raw = window.localStorage.getItem(PINNED_FORMS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function FormsList({ plus = false, kind = "forms" }: { plus?: boolean; kind?: "forms" | "calls" }) {
  useLang();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const me = useMe();
  const role = me.data?.organization?.role;
  const isAdmin = role === "owner" || role === "admin";
  const canManagePlus = (f: Form) => isAdmin || (!!f.createdById && f.createdById === me.data?.user.id);
  const q = useQuery({ queryKey: ["forms"], queryFn: () => api.get<{ forms: Form[]; turnstile: boolean }>("/forms") });
  const [editing, setEditing] = useState<Partial<Form> | null>(null);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [viewMode, setViewMode] = useState<"active" | "trash">("active");
  const [displayOverride, setDisplayOverride] = useState<"grid" | "list" | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [pinnedIds, setPinnedIds] = useState<string[]>(loadPinnedFormIds);
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);
  const [trashingId, setTrashingId] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  // TD5: a mention links to /app/forms?form=<id>; open that form once the list is in.
  const [formParams] = useSearchParams();
  const linkedForm = formParams.get("form");
  useEffect(() => { if (linkedForm && q.data) { const f = q.data.forms.find((x) => x.id === linkedForm); if (f) setEditing(f); } }, [linkedForm, q.data]);
  const [viewing, setViewing] = useState<string | null>(null);
  const [plusFor, setPlusFor] = useState<Form | null>(null);
  const [proFor, setProFor] = useState<Form | null>(null); // TD7
  const cfg = useConfig().data;
  const td7 = !!cfg?.formsTd7; // TD7
  const v2On = !!cfg?.formsV2;
  const [entriesFor, setEntriesFor] = useState<Form | null>(null);
  const calls = kind === "calls";
  const displayMode: "grid" | "list" = calls ? "list" : (displayOverride ?? (v2On ? "grid" : "list"));
  const trashQ = useQuery({
    queryKey: ["forms-trash"],
    enabled: v2On && !calls && viewMode === "trash",
    queryFn: () => api.get<{ items: Array<{ id: string; name: string; deletedAt: string }> }>("/forms/trash"),
  });
  const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds]);
  const togglePin = (id: string) => {
    setPinnedIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [id, ...prev];
      try {
        window.localStorage.setItem(PINNED_FORMS_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage error
      }
      return next;
    });
  };
  const cleanSearch = searchTerm.trim().toLowerCase();
  const list = useMemo(() => (q.data?.forms ?? [])
    .filter((f) => (calls ? f.target === "review" : f.target !== "review")
      && (!cleanSearch || f.name.toLowerCase().includes(cleanSearch) || (f.description ?? "").toLowerCase().includes(cleanSearch)))
    .sort((a, b) => Number(pinnedSet.has(b.id)) - Number(pinnedSet.has(a.id))),
  [q.data, calls, cleanSearch, pinnedSet]);
  const results = useProgressiveList(`${viewMode}:${calls}:${cleanSearch}`, viewMode === "active" && !q.isError ? list.length : 0);
  const trashedItems = (trashQ.data?.items ?? []).filter((item) =>
    !cleanSearch || item.name.toLowerCase().includes(cleanSearch),
  );
  const newCall = () => setEditing({ name: "Call for submissions", target: "review", fields: DEFAULT_CALL_FIELDS as FormField[], successMessage: "Thanks, your entry is in. We'll be in touch." });
  const fromTemplate = (kindT: string) => {
    const t = FORM_TEMPLATES.find((x) => x.kind === kindT);
    setEditing(t ? { name: t.name, description: t.description, target: "task", fields: t.fields as FormField[], successMessage: t.successMessage } : { name: "", target: "task" });
  };
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["forms"] });
    void qc.invalidateQueries({ queryKey: ["forms-trash"] });
  };
  const toggle = async (f: Form) => { if (!isAdmin) return; try { await api.patch(`/forms/${f.id}`, { enabled: !f.enabled }); refresh(); } catch (e) { showError(e as Error); } };
  const duplicateForm = async (f: Form) => {
    setDuplicatingId(f.id);
    try {
      await api.post(`/forms/${encodeURIComponent(f.id)}/v2/duplicate`, {});
      toast.success(`Duplicated "${f.name}"`);
      refresh();
    } catch (e) {
      showError(e as Error);
    } finally {
      setDuplicatingId(null);
    }
  };
  const trashForm = async (f: Form) => {
    setTrashingId(f.id);
    try {
      await api.post(`/forms/${encodeURIComponent(f.id)}/v2/trash`, {});
      toast.success(`Moved "${f.name}" to Trash`);
      refresh();
    } catch (e) {
      showError(e as Error);
    } finally {
      setTrashingId(null);
    }
  };
  const restoreForm = async (id: string, name: string) => {
    setRestoringId(id);
    try {
      await api.post(`/forms/${encodeURIComponent(id)}/v2/restore`, {});
      toast.success(`Restored "${name}"`);
      refresh();
    } catch (e) {
      showError(e as Error);
    } finally {
      setRestoringId(null);
    }
  };
  const openNewForm = () => {
    if (v2On && !calls) setGalleryOpen(true);
    else setEditing({ name: "", target: "task" });
  };

  const formatTimestampMeta = (f: Form) => {
    if (f.lastSubmitAt) return `Last ${timeAgo(f.lastSubmitAt)}`;
    if (f.updatedAt) return `Updated ${timeAgo(f.updatedAt)}`;
    return `${f.fields.length} ${f.fields.length === 1 ? "field" : "fields"}`;
  };

  const formatCardMeta = (f: Form) => {
    const answers = `${f.submitCount} ${f.submitCount === 1 ? "answer" : "answers"}`;
    return `${answers} · ${formatTimestampMeta(f)}`;
  };

  const thumbnailProps = (f: Form) => ({
    title: f.name,
    accentColor: f.v2Theme?.accentColor ?? "var(--color-brand)",
    backgroundColor: f.v2Theme?.backgroundColor ?? "var(--color-bg)",
    cardColor: f.v2Theme?.cardColor ?? "var(--color-surface)",
    textColor: f.v2Theme?.textColor ?? "var(--color-fg)",
    coverImageUrl: f.v2Theme?.coverImageUrl ?? null,
    layout:
      f.v2Layout ??
      (f.mode === "chat"
        ? ("chat" as const)
        : f.td2?.oneAtATime
          ? ("one_at_a_time" as const)
          : ("page" as const)),
    ctaLabel: f.mode === "chat" ? "Start" : "Submit",
  });

  const renderFormMenu = (f: Form, isPinned: boolean) => (
    <Menu
      sheet
      align="end"
      label={`Actions for ${f.name}`}
      onOpenChange={(isOpen) => setOpenMenuId((prev) => (isOpen ? f.id : prev === f.id ? null : prev))}
      trigger={
        <button
          type="button"
          className="grid size-8 pointer-coarse:size-11 shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          aria-label={`Actions for ${f.name}`}
          data-testid={`form-menu-${f.id}`}
        >
          <IconMore className="h-4 w-4" />
        </button>
      }
    >
      {v2On && !calls && canManagePlus(f) && (
        <MenuItem icon={<IconSparkle />} onSelect={() => navigate(`/app/forms/${f.id}/edit`)}>
          Edit in Studio
        </MenuItem>
      )}
      <MenuItem
        icon={<IconExternalLink />}
        disabled={!f.enabled}
        onSelect={() => {
          window.open(f.url, "_blank", "noopener,noreferrer");
        }}
      >
        Open live form
      </MenuItem>
      {calls ? (
        canManagePlus(f) && (
          <MenuItem icon={<IconClipboardList />} onSelect={() => setEntriesFor(f)}>
            {tr("forms.entries")}
          </MenuItem>
        )
      ) : (
        <MenuItem icon={<IconClipboardList />} onSelect={() => setViewing(f.id)}>
          {tr("forms.responses")}
        </MenuItem>
      )}
      {v2On && !calls && canManagePlus(f) && (
        <>
          <MenuItem
            icon={<IconCopy />}
            disabled={duplicatingId === f.id}
            onSelect={() => void duplicateForm(f)}
            data-testid={`duplicate-form-${f.id}`}
          >
            {duplicatingId === f.id ? "Duplicating..." : "Duplicate"}
          </MenuItem>
          <MenuItem
            icon={isPinned ? <IconPinOff /> : <IconPin />}
            onSelect={() => togglePin(f.id)}
            data-testid={`pin-form-${f.id}`}
          >
            {isPinned ? "Unpin" : "Pin to top"}
          </MenuItem>
        </>
      )}
      {plus && !calls && canManagePlus(f) && (
        <MenuItem icon={<IconSliders />} onSelect={() => setPlusFor(f)}>
          Embed and score
        </MenuItem>
      )}
      {td7 && !calls && isAdmin && (
        <MenuItem icon={<IconSettings />} onSelect={() => setProFor(f)} data-testid="td7-more">
          {v2On && f.hasStudioDefinition ? tr("forms.access_and_tracking") : tr("forms.settings")}
        </MenuItem>
      )}
      {isAdmin && (
        <MenuItem icon={<IconEdit />} onSelect={() => setEditing(f)}>
          {v2On && !calls && f.hasStudioDefinition ? tr("forms.response_delivery") : tr("forms.edit_form")}
        </MenuItem>
      )}
      {v2On && !calls && canManagePlus(f) && (
        <>
          <div className="my-1 border-t border-line" role="separator" />
          <MenuItem
            danger
            icon={<IconTrash />}
            disabled={trashingId === f.id}
            onSelect={() => void trashForm(f)}
            data-testid={`trash-form-${f.id}`}
          >
            {trashingId === f.id ? "Moving..." : "Move to Trash"}
          </MenuItem>
        </>
      )}
    </Menu>
  );

  const toolbar = calls ? (
    plus && isAdmin ? (
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={newCall} data-testid="new-call">
          <IconPlus className="h-4 w-4" />
          {tr("forms.new_call")}
        </Button>
      </div>
    ) : null
  ) : (
    <div className="flex flex-wrap items-center justify-between gap-3 max-sm:gap-2">
      <div className="flex flex-wrap items-center gap-2.5 max-sm:contents">
        <div className="relative w-64 max-sm:w-full">
          <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-subtle" />
          <Input
            type="search"
            ref={searchInput}
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search forms..."
            aria-label="Search forms"
            className="h-9 pl-8 text-[13px]"
            data-testid="forms-search-input"
          />
        </div>
        {v2On && (
          <div className="inline-flex rounded-lg bg-fill/75 p-0.5 text-[12.5px]" role="tablist" onKeyDown={handleTabKeys} aria-label="Forms directory view">
            <button
              type="button"
              role="tab"
              tabIndex={viewMode === "active" ? 0 : -1}
              aria-selected={viewMode === "active"}
              onClick={() => setViewMode("active")}
              className={cn(
                "rounded-md px-3 py-1 font-medium pointer-coarse:min-h-11 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
                viewMode === "active" ? "bg-surface text-fg shadow-xs" : "text-muted hover:text-fg",
              )}
              data-testid="forms-view-active"
            >
              Active
            </button>
            <button
              type="button"
              role="tab"
              tabIndex={viewMode === "trash" ? 0 : -1}
              aria-selected={viewMode === "trash"}
              onClick={() => setViewMode("trash")}
              className={cn(
                "rounded-md px-3 py-1 font-medium pointer-coarse:min-h-11 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
                viewMode === "trash" ? "bg-surface text-fg shadow-xs" : "text-muted hover:text-fg",
              )}
              data-testid="forms-view-trash"
            >
              Trash
            </button>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 max-sm:contents">
        {viewMode === "active" && (
          <div className="inline-flex rounded-lg bg-fill/75 p-0.5" role="group" aria-label="Layout view">
            <button
              type="button"
              aria-pressed={displayMode === "grid"}
              aria-label="Grid view"
              onClick={() => setDisplayOverride("grid")}
              className={cn(
                "grid size-7 pointer-coarse:size-11 place-items-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
                displayMode === "grid" ? "bg-surface text-fg shadow-xs" : "text-muted hover:text-fg",
              )}
              data-testid="forms-layout-grid"
            >
              <IconGrid className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-pressed={displayMode === "list"}
              aria-label="List view"
              onClick={() => setDisplayOverride("list")}
              className={cn(
                "grid size-7 pointer-coarse:size-11 place-items-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
                displayMode === "list" ? "bg-surface text-fg shadow-xs" : "text-muted hover:text-fg",
              )}
              data-testid="forms-layout-list"
            >
              <IconList className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        {plus && isAdmin && (
          <>
            {!v2On && (
              <Select aria-label={tr("forms.template_placeholder")} value="" onChange={(e) => fromTemplate(e.target.value)} className="h-9 w-56 text-[13px]" data-testid="form-template">
                <option value="">{tr("forms.template_placeholder")}</option>
                {FORM_TEMPLATES.map((t) => <option key={t.kind} value={t.kind}>{t.name}</option>)}
              </Select>
            )}
            <Button onClick={openNewForm} data-testid="new-form-btn">
              <IconPlus className="h-4 w-4" />
              {tr("forms.new_form")}
            </Button>
          </>
        )}
      </div>
    </div>
  );

  const noMatches = (
    <Card><EmptyState icon={<IconSearch />} title="No matching forms"
      body={viewMode === "trash" ? "Try another name or clear the search to see all deleted forms." : "Try another name or description."}
      action={<Button variant="secondary" onClick={() => { setSearchTerm(""); searchInput.current?.focus(); }}>{tr("mail.clear_search")}</Button>} /></Card>
  );

  const body = (
    <>
      {v2On && !calls && viewMode === "trash" ? (
        trashQ.isPending ? <Skeleton className="h-32" /> : trashQ.isError ? (
          <Card><LoadError onRetry={() => trashQ.refetch()} compact /></Card>
        ) : !trashedItems.length && cleanSearch ? noMatches : !trashedItems.length ? (
          <Card><EmptyState icon={<IconTrash />} title="Trash is empty" body="Forms moved to Trash can be restored here for 90 days." /></Card>
        ) : (
          <Card className="divide-y divide-line overflow-hidden" data-testid="forms-trash-list">
            {trashedItems.map((item) => (
              <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div className="min-w-0">
                  <div className="truncate text-[14.5px] font-semibold text-fg">{item.name}</div>
                  <div className="mt-0.5 text-[12.5px] text-muted">Deleted {timeAgo(item.deletedAt)}</div>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  loading={restoringId === item.id}
                  onClick={() => void restoreForm(item.id, item.name)}
                  data-testid={`restore-form-${item.id}`}
                >
                  <IconRefresh className="h-3.5 w-3.5" />
                  Restore
                </Button>
              </div>
            ))}
          </Card>
        )
      ) : q.isPending ? <Skeleton className="h-40" /> : q.isError ? (
        <Card><LoadError onRetry={() => q.refetch()} compact /></Card>
      ) : !list.length ? (
        cleanSearch ? noMatches : calls
          ? <Card><EmptyState icon={<IconClipboardList />} title={tr("forms.empty_calls_title")} body={tr("forms.empty_calls_body")} action={isAdmin ? <Button onClick={newCall}>{tr("forms.start_call")}</Button> : undefined} /></Card>
          : <Card><EmptyState icon={<IconClipboardList />} title={tr("forms.empty_forms_title")} body={tr("forms.empty_forms_body")} action={isAdmin ? <Button onClick={openNewForm}>{tr("forms.make_enquiry")}</Button> : undefined} /></Card>
      ) : displayMode === "grid" ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))] gap-5" data-testid="forms-grid">
          {list.slice(0, results.limit).map((f) => {
            const isPinned = pinnedSet.has(f.id);
            const canOpenStudio = v2On && !calls && canManagePlus(f);
            const cardBody = (
              <>
                <div className="overflow-hidden rounded-t-[13px] border-b border-line/70">
                  <VisualFormThumbnail {...thumbnailProps(f)} />
                </div>
                <div className="p-4">
                  <div className="line-clamp-2 [overflow-wrap:anywhere] text-[15px] font-semibold tracking-tight text-fg transition-colors group-hover:text-brand-hover">
                    {f.name}
                  </div>
                  <div className="mt-1 truncate text-[12.5px] tabular-nums text-muted">
                    {formatCardMeta(f)}
                  </div>
                  <div className="mt-2.5 flex items-center gap-2 text-[12px]">
                    <span className={cn("inline-flex items-center gap-1.5 font-medium", f.enabled ? "text-fg/80" : "text-muted")}>
                      <span className={cn("h-1.5 w-1.5 rounded-full", f.enabled ? "bg-ok" : "bg-subtle")} aria-hidden />
                      {f.enabled ? "Live" : "Paused"}
                    </span>
                    {isPinned && (
                      <span className="inline-flex items-center gap-1 text-muted">
                        <span aria-hidden>·</span>
                        <IconPin className="h-3 w-3" />
                        Pinned
                      </span>
                    )}
                  </div>
                </div>
              </>
            );
            return (
              <article
                key={f.id}
                className={cn(
                  "flex flex-col rounded-[14px] border border-line bg-surface transition-colors hover:border-line-strong",
                  openMenuId === f.id && "relative z-30",
                )}
                data-testid="form-row"
              >
                {canOpenStudio ? (
                  <Link
                    to={`/app/forms/${f.id}/edit`}
                    className="group block flex-1 rounded-t-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
                    data-testid="open-studio"
                  >
                    {cardBody}
                  </Link>
                ) : isAdmin ? (
                  <button
                    type="button"
                    onClick={() => setEditing(f)}
                    className="group block w-full flex-1 rounded-t-[13px] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
                  >
                    {cardBody}
                  </button>
                ) : (
                  <div className="block flex-1">{cardBody}</div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2.5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Switch checked={f.enabled} disabled={!isAdmin} onChange={() => void toggle(f)} label={`Turn ${f.name} ${f.enabled ? "off" : "on"}`} />
                    {f.enabled && <CopyButton
                      value={f.url}
                      context={f.name}
                      label={tr("forms.copy_link")}
                      className="h-7 pointer-coarse:min-h-11 bg-transparent px-2 max-sm:px-1.5 text-[12px] text-muted hover:bg-hover hover:text-fg"
                    />}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {plus && !calls && canManagePlus(f) && (
                      <button
                        type="button"
                        onClick={() => setPlusFor(f)}
                        data-testid="form-more"
                        aria-label={`Embed and score: ${f.name}`}
                        title="Embed and score"
                        className="grid size-8 shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand pointer-coarse:size-11"
                      >
                        <IconSliders className="h-4 w-4" />
                      </button>
                    )}
                    {renderFormMenu(f, isPinned)}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <Card className="divide-y divide-line" data-testid="forms-list">
          {list.slice(0, results.limit).map((f) => {
            const isPinned = pinnedSet.has(f.id);
            const canOpenStudio = v2On && !calls && canManagePlus(f);
            const titleBlock = (
              <>
                <div className="flex items-center gap-2">
                  <span className="truncate text-[14.5px] font-semibold tracking-tight text-fg transition-colors group-hover:text-brand-hover">
                    {f.name}
                  </span>
                  {isPinned && (
                    <span className="inline-flex shrink-0 items-center gap-1 text-[12px] text-muted">
                      <IconPin className="h-3 w-3" />
                      Pinned
                    </span>
                  )}
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12.5px] text-muted">
                  <span className="inline-flex items-center gap-1.5">
                    <span className={cn("h-1.5 w-1.5 rounded-full", f.enabled ? "bg-ok" : "bg-subtle")} aria-hidden />
                    {f.enabled ? "Live" : "Paused"}
                  </span>
                  <span aria-hidden>·</span>
                  <span className="tabular-nums">
                    {v2On && !calls ? formatTimestampMeta(f) : formatCardMeta(f)}
                  </span>
                </div>
              </>
            );
            return (
              <div
                key={f.id}
                className={cn(
                  "flex flex-wrap items-center gap-3 px-4 py-3.5 transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-hover/35",
                  openMenuId === f.id && "relative z-30",
                )}
                data-testid="form-row"
              >
                <Switch checked={f.enabled} disabled={!isAdmin} onChange={() => void toggle(f)} label={`Turn ${f.name} ${f.enabled ? "off" : "on"}`} />
                {canOpenStudio ? (
                  <Link
                    to={`/app/forms/${f.id}/edit`}
                    className="group min-w-0 flex-1 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                    data-testid="open-studio"
                  >
                    {titleBlock}
                  </Link>
                ) : isAdmin ? (
                  <button
                    type="button"
                    className="group min-w-0 flex-1 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                    onClick={() => setEditing(f)}
                  >
                    {titleBlock}
                  </button>
                ) : (
                  <div className="min-w-0 flex-1">{titleBlock}</div>
                )}
                <div className="flex max-w-full shrink-0 flex-wrap items-center gap-1.5 max-sm:w-full max-sm:justify-between max-sm:gap-0.5">
                  {calls ? (
                    canManagePlus(f) && (
                      <Button size="sm" variant="ghost" onClick={() => setEntriesFor(f)} data-testid="entries">
                        {tr("forms.entries")}
                      </Button>
                    )
                  ) : v2On ? (
                    <button
                      type="button"
                      onClick={() => setViewing(f.id)}
                      aria-label={`${f.submitCount} ${f.submitCount === 1 ? "answer" : "answers"} for ${f.name}`}
                      className="rounded-lg px-2 py-1 pointer-coarse:min-h-11 max-sm:px-1 text-[12.5px] font-medium tabular-nums text-muted transition-colors hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                    >
                      {f.submitCount} {f.submitCount === 1 ? "answer" : "answers"}
                    </button>
                  ) : (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => setViewing(f.id)}>
                        {tr("forms.responses")}
                      </Button>
                      {td7 && isAdmin && (
                        <Button size="sm" variant="ghost" onClick={() => setProFor(f)} data-testid="td7-more">
                          {tr("forms.settings")}
                        </Button>
                      )}
                    </>
                  )}
                  {f.enabled && <CopyButton
                    value={f.url}
                    context={f.name}
                    label={tr("forms.copy_link")}
                    className="h-7 pointer-coarse:min-h-11 bg-transparent px-2 max-sm:px-1.5 text-[12px] text-muted hover:bg-hover hover:text-fg"
                  />}
                  {plus && !calls && canManagePlus(f) && (
                    <button
                      type="button"
                      onClick={() => setPlusFor(f)}
                      data-testid="form-more"
                      aria-label={`Embed and score: ${f.name}`}
                      title="Embed and score"
                      className="grid size-8 shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand pointer-coarse:size-11"
                    >
                      <IconSliders className="h-4 w-4" />
                    </button>
                  )}
                  {renderFormMenu(f, isPinned)}
                </div>
              </div>
            );
          })}
        </Card>
      )}
      {results.next}
      {q.data && <p className="mt-3 text-[12px] text-subtle">{q.data.turnstile ? tr("forms.spam_turnstile") : tr("forms.spam_default")}</p>}
      <FormTemplateGalleryModal
        open={galleryOpen}
        onClose={() => setGalleryOpen(false)}
        onOpenClassic={() => {
          setGalleryOpen(false);
          setEditing({ name: "", target: "task" });
        }}
      />
      {plusFor && <FormPlusDialog form={plusFor} onClose={() => setPlusFor(null)} />}
      {proFor && <Td7FormDialog form={proFor} studio={v2On && !!proFor.hasStudioDefinition} onClose={() => setProFor(null)} />}
      {entriesFor && <CallDialog form={entriesFor} onClose={() => setEntriesFor(null)} />}
      {editing && <FormEditor plus={plus} destinationOnly={v2On && !calls && !!editing.hasStudioDefinition} initial={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void refresh(); }} />}
      {viewing && <FormResults id={viewing} name={q.data?.forms.find((x) => x.id === viewing)?.name ?? "form"} onClose={() => setViewing(null)} />}
    </>
  );

  if (!plus) {
    return (
      <ListShell
        title={tr("forms.title")}
        description={tr("forms.description")}
        primaryAction={
          isAdmin ? (
            <Button onClick={openNewForm} data-testid="new-form-btn">
              <IconPlus className="h-4 w-4" />
              {tr("forms.new_form")}
            </Button>
          ) : undefined
        }
        toolbar={toolbar}
      >
        {body}
      </ListShell>
    );
  }

  return (
    <div>
      {toolbar && <div className="mb-4">{toolbar}</div>}
      {body}
    </div>
  );
}

function FormEditor({ initial, onClose, onSaved, plus = false, destinationOnly = false }: { initial: Partial<Form>; onClose: () => void; onSaved: () => void; plus?: boolean; destinationOnly?: boolean }) {
  useLang();
  const me = useMe();
  const role = me.data?.organization?.role;
  const isAdmin = role === "owner" || role === "admin";
  const { confirm, dialogs } = useDialogs();
  const types = fieldTypes();
  const cfg = useConfig().data;
  const td2 = !!cfg?.formsTd2; // TD2
  const v2On = !!cfg?.formsV2;
  const projects = useProjects();
  const people = useAssignees();
  const [f, setF] = useState<Partial<Form>>({ ...initial, fields: withIds(initial.fields ?? [{ label: "Your name", type: "text", required: true }, { label: "Email", type: "email", required: true }, { label: "What do you need?", type: "text", required: true }, { label: "Details", type: "textarea" }]) });
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const td7 = !!cfg?.formsTd7; // TD7: import and AI draft for new forms
  const fields = f.fields ?? [];
  const setField = (i: number, patch: Partial<FormField>) => setF({ ...f, fields: fields.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const move = (i: number, d: number) => { const next = [...fields]; const [x] = next.splice(i, 1); next.splice(i + d, 0, x); setF({ ...f, fields: next }); };
  // R31: conditions on a removed question go with it; the first logic problem shows above Save.
  const removeField = (i: number) => { if (td2) { setF({ ...f, fields: cleanLogic(fields.filter((_, j) => j !== i).map((x) => ({ ...x, id: x.id ?? "", required: !!x.required }))) }); return; } const gone = fields[i].id; setF({ ...f, fields: fields.filter((_, j) => j !== i).map((x) => (x.logic && gone ? { ...x, logic: x.logic.conditions.some((c) => c.field === gone) ? (x.logic.conditions.filter((c) => c.field !== gone).length ? { ...x.logic, conditions: x.logic.conditions.filter((c) => c.field !== gone) } : null) : x.logic } : x)) }); };
  const problem = checkLogic(fields.map((x) => ({ ...x, id: x.id ?? "", required: !!x.required })))[0];
  const save = async () => {
    if (!isAdmin) return;
    setBusy(true);
    const body = { name: f.name, description: f.description ?? "", target: f.target, projectId: f.projectId || null, assigneeId: f.assigneeId || null, successMessage: f.successMessage, fields: fields.map((x) => ({ ...x, options: withOptions(x.type) ? x.options : undefined, logic: x.logic ?? undefined, rules: x.rules ?? undefined, ...(td2 ? { requireWhen: x.requireWhen ?? undefined, disableWhen: x.disableWhen ?? undefined } : {}) })), ...(td2 ? { td2: f.td2 ?? DEFAULT_TD2 } : {}), ...(f.target !== "contact" ? { triage: f.triage ?? !f.id, routing: (f.routing ?? []).filter((r) => fields.some((x) => x.id === r.when.field)) } : {}) };
    try {
      if (f.id) {
        const { target, projectId, assigneeId, triage, routing } = body;
        await api.patch(`/forms/${f.id}`, destinationOnly ? { target, projectId, assigneeId, triage, routing } : body);
      } else await api.post("/forms", body);
      onSaved();
    } catch (e) { showError(e as Error); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!isAdmin || !f.id || deleting) return;
    const name = f.name?.trim() || "this form";
    if (!(await confirm({ title: `Delete ${name}?`, description: "This removes the form and all its saved responses.", confirmLabel: tr("forms.delete"), tone: "danger" }))) return;
    setDeleting(true);
    try { await api.del(`/forms/${f.id}`); onSaved(); } catch (e) { showError(e as Error); } finally { setDeleting(false); }
  };
  return (
    <Dialog open onClose={onClose} title={destinationOnly ? tr("forms.response_delivery") : f.id ? (isAdmin ? tr("forms.edit_form") : (f.name?.trim() || tr("forms.edit_form"))) : tr("forms.new_form")} description={destinationOnly ? tr("forms.response_delivery_hint") : undefined} className="max-w-2xl"
      footer={<>{isAdmin && f.id && !destinationOnly && <Button variant="ghost" className="mr-auto text-bad" loading={deleting} disabled={busy || deleting} onClick={() => void remove()}>{tr("forms.delete")}</Button>}<Button variant="ghost" onClick={onClose} disabled={busy || deleting}>{isAdmin ? tr("forms.cancel") : "Close"}</Button>{isAdmin && <Button onClick={() => void save()} loading={busy} disabled={(!destinationOnly && (!f.name?.trim() || !!problem)) || deleting}>{tr("forms.save")}</Button>}</>}>
      {dialogs}
      {v2On && isAdmin && f.id && !destinationOnly && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-bg px-3 py-2 text-[13px]">
          <span className="text-muted">Design blocks, logic flows, and themes in the visual editor.</span>
          <Link
            to={`/app/forms/${f.id}/edit`}
            onClick={onClose}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-brand px-3 text-[12.5px] font-medium text-brand-fg hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            data-testid="editor-open-studio"
          >
            <IconSparkle className="h-3.5 w-3.5" />
            Open Studio
          </Link>
        </div>
      )}
      <fieldset disabled={!isAdmin} className="m-0 min-w-0 space-y-3 border-0 p-0">
        {!destinationOnly && <><Field label={tr("forms.name_label")}>{(fp) => (<Input {...fp} value={f.name ?? ""} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder={tr("forms.name_placeholder")} />)}</Field>
        <Field label={tr("forms.intro_label")} hint={tr("forms.intro_hint")}>{(fp) => (<Textarea {...fp} value={f.description ?? ""} onChange={(e) => setF({ ...f, description: e.target.value })} className="min-h-16" />)}</Field></>}
        <div className="grid gap-3 sm:grid-cols-3">
          {f.target !== "review" && <Field label={tr("forms.each_answer_makes")}>{(fp) => (<Select {...fp} value={f.target} onChange={(e) => setF({ ...f, target: e.target.value as "task" | "contact" })}><option value="task">{tr("forms.target_task")}</option><option value="contact">{tr("forms.target_contact")}</option></Select>)}</Field>}
          {f.target === "task" && <Field label={tr("forms.in_project")}>{(fp) => (<Select {...fp} value={f.projectId ?? ""} onChange={(e) => setF({ ...f, projectId: e.target.value || null })}><option value="">{tr("forms.default_project")}</option>{projects.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>)}</Field>}
          {f.target === "task" && <Field label={tr("forms.assign_to")}>{(fp) => (<Select {...fp} value={f.assigneeId ?? ""} onChange={(e) => setF({ ...f, assigneeId: e.target.value || null })}><option value="">{tr("forms.nobody")}</option>{people.data?.map((p) => <option key={p.id} value={p.id}>{p.name}{isAgentLike(p) ? " (agent)" : ""}</option>)}</Select>)}</Field>}
        </div>
        {!destinationOnly && <>{isAdmin && td7 && !f.id && <Td7Starter onUse={(d) => setF({ ...f, name: f.name?.trim() ? f.name : d.name ?? f.name, description: f.description?.trim() ? f.description : d.description ?? f.description, fields: withIds(d.fields as FormField[]) })} />}
        <div>
          <div className="mb-1.5 text-[13px] font-medium">{tr("forms.fields")}</div>
          <ul className="space-y-2">
            {fields.map((x, i) => (
              <li key={i} className="rounded-lg border border-line p-2.5">
                <div className={td2 ? "grid grid-cols-[1fr_auto] items-center gap-2 sm:grid-cols-[1fr_150px_auto]" : "grid grid-cols-[1fr_130px_auto] items-center gap-2"} data-testid={td2 ? `builder-item-${x.type}` : undefined}>
                  <Input aria-label={`Field ${i + 1} label`} value={x.label} onChange={(e) => setField(i, { label: e.target.value })} className="h-8 text-[13px]" />
                  {td2 && isLayout(x.type) ? <span className="hidden h-8 items-center rounded-md bg-elevated px-2 text-[12.5px] text-muted sm:inline-flex">{types[x.type]}</span> : (
                  <Select aria-label={`Field ${i + 1} type`} value={x.type} onChange={(e) => setField(i, { type: e.target.value as FieldType, ...(e.target.value === "rating" ? { rules: { min: 0, max: 10 } } : {}) })} className={td2 ? "order-3 col-span-2 h-8 text-[13px] sm:order-none sm:col-span-1" : "h-8 text-[13px]"}>{(td2 ? typeChoices(true, x.type, plus) : (Object.keys(BASE_TYPES) as FieldType[]).filter((t) => t !== "rating" || plus || x.type === "rating")).map((t) => <option key={t} value={t}>{types[t]}</option>)}</Select>
                  )}
                  <div className="flex items-center gap-1">
                    {!(td2 && isLayout(x.type)) && <label className="flex items-center gap-1 text-[12px] text-muted"><input type="checkbox" checked={!!x.required} onChange={(e) => setField(i, { required: e.target.checked })} />{tr("forms.required")}</label>}
                    {isAdmin && (
                      <>
                        <button type="button" disabled={i === 0} onClick={() => move(i, -1)} className="inline-flex h-7 w-7 items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-fg disabled:opacity-30 max-sm:min-h-11 max-sm:min-w-11" aria-label={tr("forms.move_up")}><IconArrowUp className="h-3.5 w-3.5" /></button>
                        <button type="button" disabled={i === fields.length - 1} onClick={() => move(i, 1)} className="inline-flex h-7 w-7 items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-fg disabled:opacity-30 max-sm:min-h-11 max-sm:min-w-11" aria-label={tr("forms.move_down")}><IconArrowDown className="h-3.5 w-3.5" /></button>
                        <button type="button" onClick={() => removeField(i)} className="inline-flex h-7 w-7 items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-bad max-sm:min-h-11 max-sm:min-w-11" aria-label={tr("forms.remove_field")}><IconTrash className="h-3.5 w-3.5" /></button>
                      </>
                    )}
                  </div>
                </div>
                {withOptions(x.type) && <Input aria-label="Choices" placeholder={tr("forms.choices_placeholder")} value={(x.options ?? []).join(", ")} onChange={(e) => setField(i, { options: e.target.value.split(",").map((o) => o.trim()).filter(Boolean) })} className="mt-2 h-8 text-[13px]" />}
                {x.type === "rating" && (
                  <div className="mt-2 grid gap-2 sm:grid-cols-3">
                    <Select aria-label={tr("forms.scale_aria")} value={x.rules?.min === 1 ? "1-5" : "0-10"} onChange={(e) => setField(i, { rules: e.target.value === "1-5" ? { min: 1, max: 5 } : { min: 0, max: 10 } })} className="h-8 text-[13px]"><option value="0-10">{tr("forms.scale_0_10")}</option><option value="1-5">{tr("forms.scale_1_5")}</option></Select>
                    <Input aria-label="Label at the low end" placeholder={tr("forms.low_label")} value={x.lowLabel ?? ""} maxLength={40} onChange={(e) => setField(i, { lowLabel: e.target.value })} className="h-8 text-[13px]" />
                    <Input aria-label="Label at the high end" placeholder={tr("forms.high_label")} value={x.highLabel ?? ""} maxLength={40} onChange={(e) => setField(i, { highLabel: e.target.value })} className="h-8 text-[13px]" />
                  </div>
                )}
                {td2 && <Td2FieldSettings field={x} onChange={(patch) => setField(i, patch)} />}
                {f.target === "review" && !(td2 && isLayout(x.type)) && <label className="mt-2 flex items-center gap-1.5 text-[12px] text-muted"><input type="checkbox" checked={!!x.identity} onChange={(e) => setField(i, { identity: e.target.checked })} />Hide in blind review</label>}
                {!(td2 && (x.type === "divider" || x.type === "page")) && <LogicEditor field={x} index={i} earlier={fields.slice(0, i)} onChange={(patch) => setField(i, patch)} td2={td2} />}
              </li>
            ))}
          </ul>
          {isAdmin && (
            <>
              <Button size="sm" variant="ghost" className="mt-2" onClick={() => setF({ ...f, fields: [...fields, { id: idFor("question", new Set(fields.map((x) => x.id ?? "")), fields.length), label: "New question", type: "text" }] })}><IconPlus className="h-3.5 w-3.5" />Add field</Button>
              {td2 && (
                <Select aria-label="Add a block" value="" onChange={(e) => { const t = e.target.value as FieldType; if (t) setF({ ...f, fields: [...fields, newBlock(t, idFor(t, new Set(fields.map((x) => x.id ?? "")), fields.length))] }); }} className="ml-2 inline-flex h-8 w-auto text-[13px]" data-testid="add-block">
                  <option value="">Add block</option>
                  {BLOCKS.map((b) => <option key={b.type} value={b.type}>{b.label}</option>)}
                </Select>
              )}
            </>
          )}
          {problem && <p role="alert" className="mt-2 text-[12.5px] text-bad" data-testid="logic-problem">{problem.message}</p>}
        </div>
        </>}
        {f.target === "task" && <RoutingEditor fields={fields} routes={f.routing ?? []} onChange={(routing) => setF({ ...f, routing })} projects={projects.data ?? []} people={(people.data ?? []).map((p) => ({ id: p.id, name: isAgentLike(p) ? `${p.name} (agent)` : p.name }))} />}
        {f.target !== "contact" && (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2.5">
            <div><div className="text-[13px] font-medium">Send to triage</div><div className="text-[12px] text-muted">New answers wait in Triage until someone accepts them.</div></div>
            <Switch checked={f.triage ?? !f.id} disabled={!isAdmin} onChange={(v) => setF({ ...f, triage: v })} label="Send to triage" />
          </div>
        )}
        {!destinationOnly && <>{td2 && <Td2FormSettings value={f.td2 ?? DEFAULT_TD2} onChange={(v) => setF({ ...f, td2: v })} />}
        <Field label="Thank-you message">{(fp) => (<Input {...fp} value={f.successMessage ?? "Thanks, we got it. We'll be in touch."} onChange={(e) => setF({ ...f, successMessage: e.target.value })} />)}</Field></>}
      </fieldset>
      {initial.id && !destinationOnly && <ReferencesPanel type="form" id={initial.id} />}
    </Dialog>
  );
}

declare global { interface Window { turnstile?: { render: (el: HTMLElement, opts: { sitekey: string; callback: (t: string) => void; theme?: string }) => string; reset: (id?: string) => void } } }

/** The public form at /f/<slug>. No sign-in. */
type PublicFormRow = { name: string; description: string; workspace: string; fields: (FormField & { id: string })[]; turnstileSiteKey: string | null; plus?: PublicFormData["plus"]; /** TD2 */ td2?: Td2Settings };
// TD7: once a visitor has the form open, a refresh that says it closed (often their own answer took the last place,
// and TD2 refreshes after sending) keeps what they see, so the thank you stays; the server still refuses a late send with 410.
const td7ClosedOf = (d: unknown) => !!(d as { td7?: { closed?: boolean } } | undefined)?.td7?.closed;
const keepOpenForm = (prev: unknown, next: unknown) => (prev && !td7ClosedOf(prev) && td7ClosedOf(next) ? prev : replaceEqualDeep(prev, next));
const usePublicForm = (slug: string | undefined) => useQuery({ queryKey: ["public-form", slug], retry: false, structuralSharing: keepOpenForm, queryFn: async () => { const access = td7Access(slug); return (await api.get<{ form: PublicFormRow }>(`/public/forms/${slug}`, access ? { headers: { "x-form-access": access } } : undefined)).form; } }); // TD7: an opened password form stays open on refresh

interface PublicFormV2Payload {
  id: string;
  slug: string;
  name: string;
  locale?: string;
  submitCount?: number;
  hasPassword?: boolean;
  locked?: boolean;
  publishedVersion?: number;
  estimatedSeconds?: number;
  definition?: FormDefinitionV2;
  translations?: FormTranslationsMap;
}

/** The public form at /f/<slug> (and /f/<slug>/embed inside the website bubble). R93: chat style when the form asks for it. */
export function PublicFormPage() {
  const { slug } = useParams();
  const embed = useLocation().pathname.replace(/\/+$/, "").endsWith("/embed");
  const q = usePublicForm(slug);
  const config = useConfig();
  const cfg = config.data;
  const v2On = !!cfg?.formsV2;
  const v2Q = useQuery({
    queryKey: ["public-form-v2", slug],
    enabled: Boolean(slug && v2On),
    retry: false,
    queryFn: async () => {
      try {
        const res = await api.get<PublicFormV2Payload & { hasV2?: boolean }>(`/public/forms/${slug}/v2`, { background: true });
        return res?.hasV2 && res?.definition?.schemaVersion === 2 ? res : null;
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
  });
  const titleName = v2Q.data?.definition?.title || v2Q.data?.name || q.data?.name;
  useEffect(() => { if (titleName) document.title = `${titleName} | Multies`; }, [titleName]);

  // Resolve the renderer and its access shell before accepting input. Mounting the
  // classic form first, or inserting the shell later, loses fast edits and focus.
  if (config.isPending || q.isPending || (v2On && slug && v2Q.isPending)) {
    return <main aria-busy="true" className="mx-auto max-w-lg space-y-4 px-4 py-10"><Skeleton className="h-10" /><Skeleton className="h-32" /></main>;
  }
  const failure = !cfg && config.isError ? config : v2On && v2Q.isError && !v2Q.data ? v2Q : q.isError && !q.data && !(q.error instanceof ApiError && q.error.status === 404) ? q : null;
  if (failure) {
    return <main className="mx-auto max-w-lg px-4 py-10"><Card data-testid="form-load-error"><LoadError onRetry={() => void failure.refetch()} /></Card></main>;
  }
  if (v2On && v2Q.data?.definition && slug && q.data) {
    const v2Inner = (
      <UnifiedFormRenderer
        key={slug}
        slug={slug}
        definition={v2Q.data.definition}
        locale={v2Q.data.locale}
        translations={v2Q.data.translations}
        submitCount={v2Q.data.submitCount}
        hasPassword={v2Q.data.hasPassword}
        locked={v2Q.data.locked}
        embed={embed}
        shieldEnabled={!!q.data.plus}
        workspaceName={q.data?.workspace}
      />
    );
    // The v2 renderer already records view, start and reach in the same counters.
    return <Td7Shell slug={slug} form={q.data} trackEvents={false}>{v2Inner}</Td7Shell>;
  }

  // TD2: a form with the new pieces always uses the Forms pro page (chat style becomes one question at a time).
  const td2 = q.data?.td2;
  const pro = !!td2 && !!q.data?.fields.some((x) => TD2_ANSWER_TYPES.includes(x.type) || isLayout(x.type) || !!x.requireWhen || !!x.disableWhen || !!x.logic?.groups?.length || x.logic?.action === "hide" || x.display === "stars");
  const chat = !!q.data?.plus && (q.data.plus.mode === "chat" || embed);
  // TD7: brand, closed page, password gate and counts wrap whichever renderer the form uses.
  const inner = q.data && chat && !pro ? <main className="min-h-dvh bg-bg text-fg"><ChatForm slug={slug!} form={q.data as PublicFormData} embed={embed} /></main>
    : q.data && td2 ? <PublicFormTd2 slug={slug!} form={q.data as Td2PublicForm} oneAtATime={chat} embed={embed} />
    : <ClassicPublicForm form={q.data} />;
  return q.data && slug ? <Td7Shell slug={slug} form={q.data}>{inner}</Td7Shell> : inner;
}

// The outer page owns the fetch. Mounting another observer here on a 404
// retried the failed request and repeatedly switched the page to its skeleton.
function ClassicPublicForm({ form: f }: { form?: PublicFormRow }) {
  const { slug } = useParams();
  const shield = useShield("fplus", "/pub/forms/shield", !!f?.plus);
  const [answers, setAnswers] = useState<Record<string, string | string[]>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [trap, setTrap] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const opened = useRef(Date.now());
  // F13: no outside human check script runs on the form page (page policy is our own scripts only); the hidden trap
  // field, the timing check, the limits and the Forms plus shield stop spam.
  // R31: the same rules as the server (src/shared/form-logic.ts): hidden questions are skipped and never required.
  const logicFields = (f?.fields ?? []).map((x) => ({ ...x, required: !!x.required }));
  const shown = visibleFieldIds(logicFields, answers);
  const focusFirst = (errs: Record<string, string>) => { const first = logicFields.find((x) => errs[x.id]); if (first) document.querySelector<HTMLElement>(`[name="${first.id}"]`)?.focus(); };
  const submit = async () => {
    const checked = checkAnswers(logicFields, answers);
    setErrors(checked.errors);
    if (Object.keys(checked.errors).length) { focusFirst(checked.errors); return; }
    setBusy(true);
    try {
      const sendable = Object.fromEntries(Object.entries(answers).filter(([k]) => shown.has(k)));
      // R93: with Forms plus, hidden values from the link and the spam shield ride along.
      const hidden = f?.plus ? pickHidden(f.plus.hiddenFields, new URLSearchParams(window.location.search)) : undefined;
      const r = await shield.send(async (sh) => api.post<{ ok: boolean; message: string }>(`/public/forms/${slug}`, { ...td7Body(slug), answers: sendable, website: trap, elapsedMs: await formElapsedMs(opened.current), hidden, shield: sh ? { ...sh, hp: trap } : undefined }));
      setDone(r.message);
    } catch (e) {
      if (e instanceof ApiError && e.fields && Object.keys(e.fields).length) { setErrors(e.fields); focusFirst(e.fields); } else showError(e as Error);
    } finally { setBusy(false); }
  };
  const setAnswer = (id: string, v: string | string[]) => { setAnswers((a) => ({ ...a, [id]: v })); if (errors[id]) setErrors((er) => { const n = { ...er }; delete n[id]; return n; }); };
  return (
    <main className="min-h-dvh bg-bg px-4 py-10 text-fg">
      <div className="mx-auto max-w-lg">
        {!f ? (
          <Card className="p-8 text-center"><h1 className="text-lg font-semibold">This form isn't available</h1><p className="mt-1 text-[13px] text-muted">The link may be paused or no longer valid. Check with the person who shared it.</p></Card>
        ) : done ? (
          <Card className="p-8 text-center" data-testid="form-done"><h1 className="text-lg font-semibold">Sent</h1><p className="mt-2 text-[14px] text-muted">{done}</p></Card>
        ) : (
          <Card className="p-6 sm:p-8">
            <p className="text-[12.5px] text-muted">{f.workspace}</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight">{f.name}</h1>
            {f.description && <p className="mt-2 whitespace-pre-wrap text-[14px] text-muted">{f.description}</p>}
            <form className="mt-6 space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }} data-testid="public-form">
              {f.fields.filter((x) => shown.has(x.id)).map((x) => {
                const value = answers[x.id];
                const text = Array.isArray(value) ? value.join(MULTI_SEPARATOR) : (value ?? "");
                const common = { name: x.id, "aria-required": x.required || undefined, value: text, placeholder: x.placeholder, onChange: (e: { target: { value: string } }) => setAnswer(x.id, e.target.value) };
                const label = `${x.label}${x.required ? "" : " (optional)"}`;
                const animate = x.logic?.conditions.length ? "animate-pop-in motion-reduce:animate-none" : undefined;
                if (x.type === "rating") {
                  return (
                    <div key={x.id} className={animate}>
                      <div id={`${x.id}-label`} className="mb-1.5 text-[13px] font-medium">{label}</div>
                      <RatingInput field={x as PublicFormData["fields"][number]} value={text} labelledBy={`${x.id}-label`} onChange={(v) => setAnswer(x.id, v)} />
                      {errors[x.id] && <p id={`${x.id}-err`} role="alert" className="mt-1 text-[12.5px] text-bad">{errors[x.id]}</p>}
                    </div>
                  );
                }
                if (x.type === "multiselect") {
                  const picked = Array.isArray(value) ? value : [];
                  return (
                    <fieldset key={x.id} className={animate} aria-invalid={errors[x.id] ? true : undefined} aria-describedby={[`${x.id}-pick-several`, errors[x.id] && `${x.id}-err`].filter(Boolean).join(" ")}>
                      <legend className="mb-1.5 text-[13px] font-medium">{label}</legend>
                      <p id={`${x.id}-pick-several`} className="mb-1.5 text-[13px] text-muted">Select all that apply.</p>
                      <div className="space-y-1.5">
                        {x.options?.map((o, oi) => (
                          <label key={o} className="flex items-center gap-2 text-[14px]">
                            <input type="checkbox" name={oi === 0 ? x.id : undefined} className="h-4 w-4 rounded border-line accent-brand focus-visible:ring-2 focus-visible:ring-brand" checked={picked.includes(o)}
                              onChange={(e) => setAnswer(x.id, e.target.checked ? [...picked, o] : picked.filter((p) => p !== o))} />{o}
                          </label>
                        ))}
                      </div>
                      {errors[x.id] && <p id={`${x.id}-err`} role="alert" className="mt-1 text-xs text-bad">{errors[x.id]}</p>}
                    </fieldset>
                  );
                }
                return (
                  <div key={x.id} className={animate} data-testid={`q-${x.id}`}>
                    <Field label={label} error={errors[x.id]}>{(fp) => (x.type === "textarea" ? <Textarea {...fp} {...common} className="min-h-28" />
                      : x.type === "select" ? <Select {...fp} {...common}><option value="">Choose one</option>{x.options?.map((o) => <option key={o} value={o}>{o}</option>)}</Select>
                      : <Input {...fp} {...common} type={x.type === "phone" ? "tel" : x.type === "text" ? "text" : x.type} inputMode={x.type === "number" ? "decimal" : undefined} autoComplete={x.type === "email" ? "email" : /name/i.test(x.label) ? "name" : undefined} />)}</Field>
                  </div>
                );
              })}
              {/* A trap for bots: hidden from people and screen readers. */}
              <input hidden aria-hidden="true" style={{ display: "none" }} tabIndex={-1} autoComplete="off" value={trap} onChange={(e) => setTrap(e.target.value)} name="website" />
              <Button type="submit" className="w-full" loading={busy}>Send</Button>
              <p data-testid="form-privacy-notice" className="text-center text-[12px] text-subtle">
                Your submission is sent to {f.workspace} and processed through Multies.{" "}
                <a href="/privacy" target="_blank" rel="noopener noreferrer" className="underline hover:text-fg">Privacy policy</a>
              </p>
            </form>
            {slug && <Td7SaveResume slug={slug} form={f} answers={answers} onRestore={setAnswers} />}
          </Card>
        )}
        <div className="mt-6 flex items-center justify-center gap-2 text-[12px] text-subtle">Form by <Logo className="h-4" /></div>
      </div>
    </main>
  );
}
