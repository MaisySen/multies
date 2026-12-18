/**
 * Forms Engine v2/v3 Spatial Form Studio (/app/forms/:id/edit).
 * - Calm 52px single-row header: Back + Title + Draft/Published status | Build / Logic / Connect / Results | AI Copilot, Preview, Share, Publish, Overflow Menu
 * - Spatial 3-pane Build workspace: collapsible Left Outline Rail (240px), Center Hero Canvas (Document vs Slide), collapsible Right Inspector (300px)
 * - DeleteImpactDialog wired to GET /api/forms/:id/v2/blocks/:blockId/impact before removing referenced blocks
 * - Conversational AI Copilot SlideOverDrawer (/v2/ai-chat + Website URL + Undo)
 * - Logic DAG Simulator, Connect (1-click Integrations, Actions, Webhooks, Tracking/SEO/Reminders), Results (QuietMetricStrip, Favorites, 30-day Chart, 6 Dimensions, Smart Insights)
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditorExit } from "../../editor-exit";
import { useDialogs } from "@/web/components/ui/confirm";
import { handleTabKeys } from "@/web/lib/tab-keys";
import { useMediaQuery } from "@/web/lib/use-compact";
import { useMe } from "@/web/lib/queries";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  DEFAULT_SETTINGS_V2,
  DEFAULT_THEME_V2,
  validateDefinitionV2,
  type FormBlockV2,
  type FormDefinitionV2,
  type ValidationIssue,
} from "@/shared/form-engine-v2";
import { ApiError, api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { timeAgo } from "@/web/lib/format";
import { cn } from "@/web/lib/cn";
import { Button } from "@/web/components/ui/button";
import { Badge, Skeleton } from "@/web/components/ui/misc";
import { Menu, MenuItem, MenuLabel } from "@/web/components/ui/menu";
import {
  DeleteImpactDialog,
  SlideOverDrawer,
  type DeleteImpactSummary,
} from "@/web/components/ui/studio-primitives";
import { LoadError } from "@/web/components/load-error-t1g";
import {
  IconBack,
  IconCheck,
  IconDownload,
  IconEye,
  IconHistory,
  IconMonitor,
  IconMore,
  IconRefresh,
  IconShare,
  IconSidebar,
  IconSliders,
  IconSmartphone,
  IconSparkle,
  IconTrash,
  IconUndo,
  IconUpload,
  IconWarning,
} from "@/web/components/ui/icon";
import { ShareFormV2Modal } from "../share-v2-modal";
import { UnifiedFormRenderer, type FormTranslationsMap } from "../unified-renderer";
import { AiCopilotDrawer } from "./ai-copilot-drawer";
import { BlockInspector, type InspectorTab } from "./block-inspector";
import { useFormCollab } from "./collab-yjs";
import { ConnectPanel, type FormV2ServerSettings } from "./connect-panel";
import { DocModeEditor } from "./doc-mode";
import { ImportFormV2Modal } from "./import-modal";
import { LogicDagSimulator } from "./logic-dag";
import { OutlineRail } from "./outline-rail";
import { FormResultsV2Panel } from "./results-v2";
import { ResponseLimits } from "./response-limits";

type StudioTab = "build" | "logic" | "connect" | "results";
type CanvasMode = "document" | "slide";

interface FormV2Payload {
  formId: string;
  enabled: boolean;
  slug: string;
  name: string;
  definition: FormDefinitionV2;
  draftVersion: number;
  publishedVersion: number;
  estimatedSeconds: number;
  settings: FormV2ServerSettings;
}

interface VersionSnapshot {
  id: string;
  version: number;
  status: string;
  createdById: string | null;
  createdAt: string;
}

interface BlockImpactApiResponse {
  logicCount: number;
  recallCount: number;
  actionCount: number;
  integrationCount: number;
  webhookCount: number;
  totalImpacts: number;
  safeToDelete: boolean;
  details: string[];
}

const EMPTY_DEF: FormDefinitionV2 = {
  schemaVersion: 2,
  title: "Untitled form",
  description: "",
  blocks: [],
  logic: [],
  outcomes: [],
  variables: {},
  theme: { ...DEFAULT_THEME_V2 },
  settings: { ...DEFAULT_SETTINGS_V2 },
  actions: [],
};

const MAX_UNDO_HISTORY = 30;
const AUTOSAVE_DELAY_MS = 1500;

function parseTranslationsMapSafe(raw: string | null | undefined): FormTranslationsMap | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as FormTranslationsMap;
    }
  } catch {
    // Ignore malformed JSON.
  }
  return null;
}

function initialStudioTab(param: string | null): StudioTab {
  if (param === "logic") return "logic";
  if (param === "connect" || param === "actions") return "connect";
  if (param === "results") return "results";
  return "build";
}

function cleanBlockReferences(def: FormDefinitionV2, blockId: string): FormDefinitionV2 {
  const nextBlocks = def.blocks.filter((b) => b.id !== blockId);
  const nextLogic = (def.logic ?? [])
    .map((rule) => ({
      ...rule,
      conditions: rule.conditions.filter((c) => c.source !== blockId),
      actions: rule.actions.filter((a) => {
        if ("blockId" in a && a.blockId === blockId) return false;
        if ("targetBlockId" in a && a.targetBlockId === blockId) return false;
        return true;
      }),
    }))
    .filter((rule) => rule.actions.length > 0);
  return {
    ...def,
    blocks: nextBlocks,
    logic: nextLogic,
  };
}

export function FormStudioV2Page() {
  const { id: formId = "" } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const qc = useQueryClient();
  const role = useMe().data?.organization?.role;
  const canToggle = role === "owner" || role === "admin";
  const [changingLink, setChangingLink] = useState(false);

  const formQuery = useQuery({
    queryKey: ["form-v2", formId],
    enabled: Boolean(formId),
    queryFn: () => api.get<FormV2Payload>(`/forms/${encodeURIComponent(formId)}/v2`),
  });

  const [definition, setDefinition] = useState<FormDefinitionV2>(EMPTY_DEF);
  const [hydratedId, setHydratedId] = useState<string | null>(null);
  const [draftVersion, setDraftVersion] = useState(1);
  const [publishedVersion, setPublishedVersion] = useState(0);
  const [dirty, setDirty] = useState(false);

  const initialTabParam = searchParams.get("tab");
  const tab = initialStudioTab(initialTabParam);
  const setTab = (id: StudioTab) => {
    const next = new URLSearchParams(searchParams);
    next.set("tab", id);
    if (id !== "results") next.delete("response");
    setSearchParams(next, { replace: true, preventScrollReset: true });
  };
  const [canvasMode, setCanvasMode] = useState<CanvasMode>("document");
  const compact = useMediaQuery("(max-width: 63.999rem)");
  const [outlinePinned, setOutlinePinned] = useState(true);
  const [inspectorPinned, setInspectorPinned] = useState(true);
  const [panel, setPanel] = useState<"outline" | "inspector" | null>(initialTabParam === "theme" ? "inspector" : null);
  const outlineOpen = compact ? panel === "outline" : outlinePinned;
  const inspectorOpen = compact ? panel === "inspector" : inspectorPinned;
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>(() =>
    initialTabParam === "theme" ? "design" : "question",
  );
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);

  // Overlays & modals
  const [aiOpen, setAiOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [limitsOpen, setLimitsOpen] = useState(false);
  const [fullPreviewOpen, setFullPreviewOpen] = useState(false);
  const [previewDevice, setPreviewDevice] = useState<"desktop" | "mobile">("desktop");
  const [previewResetKey, setPreviewResetKey] = useState(0);

  // Delete impact confirmation state
  const [pendingDelete, setPendingDelete] = useState<{
    block: FormBlockV2;
    impact: DeleteImpactSummary;
  } | null>(null);

  // Undo & status state
  const [undoStack, setUndoStack] = useState<FormDefinitionV2[]>([]);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [restoringVersion, setRestoringVersion] = useState<number | null>(null);
  const [publishIssues, setPublishIssues] = useState<ValidationIssue[]>([]);
  const [conflictMsg, setConflictMsg] = useState<string | null>(null);
  const [reviewBanner, setReviewBanner] = useState<string | null>(null);

  const { confirm, dialogs } = useDialogs();
  const [saveError, setSaveError] = useState<string | null>(null);
  const [trashed, setTrashed] = useState(false);
  const savingRef = useRef(false);
  const definitionRef = useRef(definition);
  const draftVersionRef = useRef(draftVersion);
  definitionRef.current = definition;
  draftVersionRef.current = draftVersion;

  useEffect(() => {
    const data = formQuery.data;
    if (!data || hydratedId === data.formId) return;
    setDefinition(data.definition);
    setDraftVersion(data.draftVersion);
    setPublishedVersion(data.publishedVersion);
    setSelectedBlockId(data.definition.blocks[0]?.id ?? null);
    setHydratedId(data.formId);
    setDirty(false);
    setUndoStack([]);
    setPublishIssues([]);
    setConflictMsg(null);
    setSaveError(null);
  }, [formQuery.data, hydratedId]);

  const handleRemoteChange = useCallback((remoteDef: FormDefinitionV2) => {
    setDefinition(remoteDef);
    setDirty(true);
  }, []);

  const collab = useFormCollab(hydratedId ? formId : "", definition, handleRemoteChange);

  const commitDefinition = useCallback(
    (next: FormDefinitionV2, opts: { recordUndo?: boolean } = { recordUndo: true }) => {
      if (opts.recordUndo !== false) {
        setUndoStack((prev) => [...prev.slice(-(MAX_UNDO_HISTORY - 1)), definitionRef.current]);
      }
      setDefinition(next);
      setDirty(true);
      setPublishIssues([]);
      collab.broadcastDefinition(next);
    },
    [collab],
  );

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const previous = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    setDefinition(previous);
    setDirty(true);
    collab.broadcastDefinition(previous);
    toast.success("Reverted last change");
  }, [undoStack, collab]);

  const versionsQuery = useQuery({
    queryKey: ["form-v2-versions", formId],
    enabled: Boolean(formId) && versionsOpen,
    queryFn: () => api.get<{ versions: VersionSnapshot[] }>(`/forms/${encodeURIComponent(formId)}/v2/versions`),
  });

  const saveDraft = useCallback(
    async (opts: { silent?: boolean } = {}): Promise<boolean> => {
      if (!formId || savingRef.current) return false;
      savingRef.current = true;
      setSaving(true);
      setSaveError(null);
      setConflictMsg(null);
      try {
        const snapshotToSave = definitionRef.current;
        const saved = await api.put<{ draftVersion: number; definition: FormDefinitionV2; issues: ValidationIssue[] }>(
          `/forms/${encodeURIComponent(formId)}/v2/draft`,
          {
            definition: snapshotToSave,
            expectedDraftVersion: draftVersionRef.current,
          },
        );
        setDraftVersion(saved.draftVersion);
        draftVersionRef.current = saved.draftVersion;
        if (definitionRef.current === snapshotToSave) {
          setDirty(false);
        }
        setPublishIssues(saved.issues ?? []);
        if (!opts.silent) {
          toast.success(`Draft v${saved.draftVersion} saved`);
        }
        void qc.invalidateQueries({ queryKey: ["form-v2-versions", formId] });
        return true;
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          setConflictMsg(
            err.message || "Another session saved a newer draft version. Reload to fetch the latest draft.",
          );
        } else {
          setSaveError("Couldn’t save the draft. Your edits are still here. Check your connection and retry.");
        }
        return false;
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    },
    [formId, qc],
  );

  // Debounced 1.5s autosave
  useEffect(() => {
    if (!dirty || !hydratedId || saving || publishing || conflictMsg || saveError || trashed) return;
    const timer = window.setTimeout(() => {
      void saveDraft({ silent: true });
    }, AUTOSAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [dirty, definition, hydratedId, saving, publishing, conflictMsg, saveDraft, saveError, trashed]);

  const exitGuard = <EditorExit pending={dirty && !trashed} error={conflictMsg || saveError}
    retry={conflictMsg ? undefined : () => void saveDraft({ silent: true })} />;

  const handlePublish = async () => {
    if (!formId || publishing || savingRef.current || conflictMsg) return;
    const localIssues = validateDefinitionV2(definition, { forPublish: true });
    if (localIssues.length > 0) {
      setPublishIssues(localIssues);
      toast.error("Fix validation errors before publishing.");
      return;
    }

    setPublishing(true);
    setPublishIssues([]);
    try {
      if (dirty) {
        const ok = await saveDraft({ silent: true });
        if (!ok) return;
        if (definition !== definitionRef.current) {
          toast.info("The draft changed while saving. Review the latest edits before publishing.");
          return;
        }
      }
      const res = await api.post<{ publishedVersion: number; versionId: string }>(
        `/forms/${encodeURIComponent(formId)}/v2/publish`,
      );
      setPublishedVersion(res.publishedVersion);
      setReviewBanner(null);
      toast.success(formQuery.data?.enabled === false ? "Published. The form link remains paused." : `Published version v${res.publishedVersion}`);
      void qc.invalidateQueries({ queryKey: ["forms"] });
      void qc.invalidateQueries({ queryKey: ["form-v2-versions", formId] });
    } catch (err) {
      if (err instanceof ApiError && err.details && typeof err.details === "object" && "issues" in err.details) {
        const serverIssues = (err.details as { issues?: ValidationIssue[] }).issues;
        if (Array.isArray(serverIssues)) setPublishIssues(serverIssues);
      }
      showError(err as Error);
    } finally {
      setPublishing(false);
    }
  };

  const handleRestoreVersion = async (ver: number) => {
    if (!formId) return;
    if (savingRef.current || publishing) return;
    if (!(await confirm({ title: `Restore version ${ver}?`, description: "This replaces the current draft. The published form stays live.", confirmLabel: "Restore draft" }))) return;
    setRestoringVersion(ver);
    try {
      const res = await api.post<{ draftVersion: number; restoredFrom: number }>(
        `/forms/${encodeURIComponent(formId)}/v2/versions/${ver}/restore`,
      );
      const fresh = await api.get<FormV2Payload>(`/forms/${encodeURIComponent(formId)}/v2`);
      setUndoStack((prev) => [...prev.slice(-(MAX_UNDO_HISTORY - 1)), definition]);
      setDefinition(fresh.definition);
      setDraftVersion(res.draftVersion);
      setPublishedVersion(fresh.publishedVersion);
      setDirty(false);
      setSaveError(null);
      setConflictMsg(null);
      collab.broadcastDefinition(fresh.definition);
      toast.success(`Restored v${ver} into draft v${res.draftVersion}`);
      void qc.invalidateQueries({ queryKey: ["form-v2-versions", formId] });
    } catch (err) {
      showError(err as Error);
    } finally {
      setRestoringVersion(null);
    }
  };

  const handleRequestDeleteBlock = useCallback(
    async (block: FormBlockV2) => {
      try {
        const impact = await api.get<BlockImpactApiResponse>(
          `/forms/${encodeURIComponent(formId)}/v2/blocks/${encodeURIComponent(block.id)}/impact`,
        );
        const actionAndIntegrationCount = impact.actionCount + impact.integrationCount;
        if (impact.logicCount + impact.recallCount + actionAndIntegrationCount > 0) {
          setPendingDelete({
            block,
            impact: {
              logicCount: impact.logicCount,
              recallCount: impact.recallCount,
              actionCount: actionAndIntegrationCount,
              details: impact.details,
            },
          });
          return;
        }
      } catch {
        // If impact inspection is unavailable (e.g. unsaved new block), fall back to direct delete with Undo.
      }

      const next = cleanBlockReferences(definitionRef.current, block.id);
      commitDefinition(next);
      if (selectedBlockId === block.id) {
        setSelectedBlockId(next.blocks[0]?.id ?? null);
      }
      toast.success(`Deleted "${block.label || block.id}"`);
    },
    [formId, commitDefinition, selectedBlockId],
  );

  const handleConfirmImpactDelete = () => {
    if (!pendingDelete) return;
    const next = cleanBlockReferences(definitionRef.current, pendingDelete.block.id);
    commitDefinition(next);
    if (selectedBlockId === pendingDelete.block.id) {
      setSelectedBlockId(next.blocks[0]?.id ?? null);
    }
    toast.success(`Deleted "${pendingDelete.block.label || pendingDelete.block.id}" and cleaned references`);
    setPendingDelete(null);
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(definition, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(definition.title || "form").toLowerCase().replace(/[^a-z0-9]+/g, "-")}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("Exported form definition JSON");
  };

  const toggleLink = async () => {
    const current = formQuery.data;
    if (!canToggle || !current || changingLink || publishing || savingRef.current) return;
    const enabled = current.enabled === false;
    if (!(await confirm({
      title: enabled ? "Resume this form?" : "Pause this form?",
      description: enabled
        ? "The same link will work again. Closing dates and submission limits still apply."
        : "People with the link won’t be able to submit. Existing responses and draft edits stay here.",
      confirmLabel: enabled ? "Resume form" : "Pause form",
    }))) return;
    setChangingLink(true);
    try {
      await api.patch(`/forms/${encodeURIComponent(current.formId)}`, { enabled });
      qc.setQueryData<FormV2Payload>(["form-v2", current.formId], prev => prev && { ...prev, enabled });
      void qc.invalidateQueries({ queryKey: ["forms"] });
      void qc.invalidateQueries({ queryKey: ["forms-v2-responses", current.formId] });
      toast.success(enabled ? "Form link resumed" : "Form paused");
    } catch (error) {
      showError(error as Error);
    } finally {
      setChangingLink(false);
    }
  };

  const handleTrashForm = async () => {
    if (!formId || savingRef.current || publishing) return;
    if (!(await confirm({ title: "Move this form to Trash?", description: "People will no longer be able to respond. Unsaved edits will be lost.", confirmLabel: "Move to Trash", tone: "danger" }))) return;
    try {
      await api.post(`/forms/${encodeURIComponent(formId)}/v2/trash`, {});
      setTrashed(true);
      toast.success("Form moved to Trash");
      void qc.invalidateQueries({ queryKey: ["forms"] });
      void navigate("/app/forms");
    } catch (err) {
      showError(err as Error);
    }
  };

  const reloadFromServer = async () => {
    if (!(await confirm({ title: "Reload the latest draft?", description: "This discards your unsaved changes on this device.", confirmLabel: "Discard and reload", tone: "danger" }))) return;
    const result = await formQuery.refetch();
    if (result.error) showError(result.error);
    else setHydratedId(null);
  };

  const studioTabs = useMemo<Array<{ id: StudioTab; label: string; srSuffix?: string }>>(
    () => [
      { id: "build", label: "Build" },
      { id: "logic", label: "Logic", srSuffix: " DAG" },
      { id: "connect", label: "Connect" },
      { id: "results", label: "Results" },
    ],
    [],
  );

  if (formQuery.isError) {
    return (
      <div className="p-6">
        <LoadError onRetry={() => void formQuery.refetch()} />
      </div>
    );
  }

  if (formQuery.isPending || !formQuery.data) {
    return (
      <div className="space-y-4 p-6">
        <Skeleton className="h-[52px]" />
        <Skeleton className="h-[520px]" />
      </div>
    );
  }

  const meta = formQuery.data;
  const translationsMap = parseTranslationsMapSafe(meta.settings.translationsJson);

  const editQuestion = (id: string) => {
    setFullPreviewOpen(false);
    setTab("build");
    setSelectedBlockId(id);
    setInspectorTab("question");
    setInspectorPinned(true);
    setPanel(compact ? "inspector" : null);
  };

  const paused = meta.enabled === false;
  const isPublishedLive = !paused && publishedVersion > 0 && !dirty && draftVersion <= publishedVersion;
  const statusLabel = paused ? "Paused" : saving
    ? "Saving..."
    : isPublishedLive
      ? "Published"
      : publishedVersion > 0
        ? "Draft changes"
        : "Draft";

  const saveWarning = saveError && (
    <div role="alert" className="flex shrink-0 items-center justify-between gap-3 bg-bad-soft px-3 py-2 text-sm text-bad">
      <span>{saveError}</span>
      <Button variant="secondary" onClick={() => void saveDraft()}>Retry</Button>
    </div>
  );

  // Full-Canvas Interactive Preview Mode
  if (fullPreviewOpen) {
    return (
      <div className="flex h-full min-h-0 flex-col overflow-y-auto bg-bg" data-testid="form-studio-full-preview">
        {exitGuard}{saveWarning}
        <header className="sticky top-0 z-20 flex min-h-[52px] shrink-0 flex-wrap items-center justify-between gap-x-3 border-b border-line bg-surface px-3 max-sm:[&_button]:min-h-11">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Button size="sm" variant="ghost" onClick={() => setFullPreviewOpen(false)}>
              <IconBack className="h-3.5 w-3.5" />
              Back to editor
            </Button>
            <span className="hidden text-line-strong sm:inline">/</span>
            <span className="hidden truncate text-xs font-medium text-fg sm:inline">{definition.title || meta.name}</span>
          </div>
          <div className="flex items-center gap-2">
            <div className="hidden rounded-lg bg-fill p-0.5 text-xs sm:inline-flex">
              <button
                type="button"
                onClick={() => setPreviewDevice("desktop")}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors",
                  previewDevice === "desktop" ? "bg-surface text-fg shadow-xs" : "text-muted hover:text-fg",
                )}
              >
                <IconMonitor className="h-3.5 w-3.5" /> Desktop
              </button>
              <button
                type="button"
                onClick={() => setPreviewDevice("mobile")}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors",
                  previewDevice === "mobile" ? "bg-surface text-fg shadow-xs" : "text-muted hover:text-fg",
                )}
              >
                <IconSmartphone className="h-3.5 w-3.5" /> Mobile
              </button>
            </div>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setPreviewResetKey((k) => k + 1)}
              title="Reset preview answers"
            >
              <IconRefresh className="h-3.5 w-3.5" />
              Reset
            </Button>
          </div>
        </header>

        <p className="bg-brand-soft px-3 py-2 text-center text-sm text-fg">Preview only. Answers won’t be submitted.</p>
        <div className="flex flex-1 justify-center p-2 sm:p-8">
          <div
            className={cn(
              "w-full overflow-hidden rounded-2xl border border-line bg-surface shadow-sm transition-all",
              previewDevice === "mobile" ? "max-w-[390px]" : "max-w-4xl",
            )}
          >
            <UnifiedFormRenderer
              key={`full-${previewResetKey}`}
              onEditQuestion={editQuestion}
              slug={meta.slug}
              definition={definition}
              translations={translationsMap}
              locale={meta.settings.locale ?? undefined}
              previewMode
              shieldEnabled={false}
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="studio-warm-shell flex h-full min-h-0 flex-col overflow-hidden" data-testid="form-studio-v2">
      {dialogs}{exitGuard}{saveWarning}
      <header className="z-20 flex shrink-0 flex-wrap items-center justify-between gap-x-2 border-b border-line/80 bg-[var(--studio-bg)] px-2 sm:px-3 xl:h-[52px] xl:flex-nowrap">
        {/* Left: Multies Logo + Back + Outline Toggle + Inline Title + Whisper Status */}
        <div className="flex min-h-11 min-w-0 flex-1 items-center gap-1 max-sm:basis-full">
          <img
            src="/brand/multies-logo-512.png"
            alt="Multies"
            className="mr-0.5 hidden h-6 w-6 shrink-0 rounded-md object-contain 2xl:block"
          />
          <Link
            to="/app/forms"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-fg max-xl:h-11 max-xl:w-11"
            aria-label="Back to forms"
            title="Back to forms"
          >
            <IconBack className="h-4 w-4" />
          </Link>

          {tab === "build" && (
            <button
              type="button"
              aria-pressed={outlineOpen}
              onClick={() => compact ? setPanel(outlineOpen ? null : "outline") : setOutlinePinned((v) => !v)}
              className={cn(
                "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors max-xl:h-11 max-xl:w-11",
                outlineOpen ? "bg-fill/80 text-fg" : "text-muted hover:bg-hover hover:text-fg",
              )}
              aria-label="Toggle outline rail"
              title={outlineOpen ? "Hide outline" : "Show outline"}
              data-testid="toggle-outline-rail"
            >
              <IconSidebar className="h-4 w-4" />
            </button>
          )}

          <span className="hidden h-4 w-px bg-line/80 sm:inline-block" aria-hidden />

          <input
            type="text"
            value={definition.title}
            onChange={(e) => commitDefinition({ ...definition, title: e.target.value }, { recordUndo: false })}
            aria-label="Studio form title"
            className="min-w-0 max-w-[260px] flex-1 truncate max-sm:h-11 max-sm:text-base rounded-md border border-transparent bg-transparent px-1.5 py-1 text-[14px] font-semibold tracking-tight text-fg transition-colors hover:border-line/80 focus:border-brand focus:bg-surface focus:outline-none"
          />

          <span
            role="status"
            className="inline-flex shrink-0 items-center gap-1.5 pl-1 text-[11.5px] font-medium text-subtle sm:max-lg:hidden"
            data-testid="version-pill"
          >
            <span
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                saving ? "animate-pulse bg-brand" : isPublishedLive ? "bg-ok" : "bg-subtle/70",
              )}
            />
            <span>{statusLabel}</span>
          </span>
        </div>

        {/* Center: Clean 4-Tab Underline Switcher */}
        <nav
          role="tablist"
          data-tab-style="underline"
          aria-label="Form studio sections"
          onKeyDown={handleTabKeys}
          className="order-last flex shrink-0 basis-full items-center justify-center xl:order-none xl:basis-auto"
        >
          {studioTabs.map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                onClick={() => { setTab(t.id); setPanel(null); }}
                className={cn(
                  "relative flex h-11 flex-1 items-center justify-center px-1 text-[13px] transition-colors sm:px-3.5 xl:h-[52px]",
                  active ? "font-semibold text-fg" : "font-medium text-muted hover:text-fg",
                )}
                data-testid={`studio-tab-${t.id}`}
              >
                <span>{t.label}</span>
                {t.srSuffix && <span className="sr-only">{t.srSuffix}</span>}
                {active && <span className="absolute inset-x-3 bottom-0 h-[2px] rounded-full bg-fg" />}
              </button>
            );
          })}
        </nav>

        {/* Right: Inspector Toggle, AI Copilot, Preview, Share, Publish, Overflow */}
        <div className="flex shrink-0 items-center justify-end gap-1.5 max-sm:w-full max-sm:justify-between max-sm:gap-0 max-xl:[&>button]:min-h-11 max-xl:[&>button]:min-w-11 max-xl:[&>button]:px-2">
          {tab === "build" && (
            <button
              type="button"
              aria-pressed={inspectorOpen}
              onClick={() => compact ? setPanel(inspectorOpen ? null : "inspector") : setInspectorPinned((v) => !v)}
              className={cn(
                "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors max-xl:h-11 max-xl:w-11",
                inspectorOpen ? "bg-fill/80 text-fg" : "text-muted hover:bg-hover hover:text-fg",
              )}
              aria-label="Toggle right inspector"
              title={inspectorOpen ? "Hide inspector" : "Show inspector"}
              data-testid="toggle-right-inspector"
            >
              <IconSliders className="h-4 w-4" />
            </button>
          )}

          <Button
            size="sm"
            variant={aiOpen ? "secondary" : "ghost"}
            onClick={() => setAiOpen((v) => !v)}
            className="text-xs"
            aria-label="AI Copilot"
            title="AI Copilot"
            data-testid="studio-ai-toggle"
          >
            <IconSparkle className="h-3.5 w-3.5 text-brand-hover" />
            <span className="hidden 2xl:inline">AI Copilot</span>
          </Button>

          <Button
            size="sm"
            variant="ghost"
            onClick={() => setFullPreviewOpen(true)}
            className="text-xs"
            aria-label="Preview"
            title="Preview"
            data-testid="studio-preview-btn"
          >
            <IconEye className="h-3.5 w-3.5" />
            <span className="hidden md:inline">Preview</span>
          </Button>

          <Button
            size="sm"
            variant="secondary"
            onClick={() => setShareOpen(true)}
            disabled={paused || changingLink}
            className="text-xs"
            aria-label="Share"
            title="Share"
            data-testid="studio-share-btn"
          >
            <IconShare className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Share</span>
          </Button>

          <Button
            size="sm"
            variant="primary"
            loading={publishing}
            disabled={saving || changingLink || !!conflictMsg || restoringVersion !== null}
            onClick={() => void handlePublish()}
            className="!bg-fg !text-bg shadow-xs hover:opacity-90"
            data-testid="studio-publish-btn"
          >
            <IconCheck className="h-3.5 w-3.5" />
            Publish
          </Button>

          <Menu
            align="end"
            label="More form actions"
            trigger={
              <Button size="icon" variant="ghost" aria-label="More form actions" data-testid="studio-overflow-menu">
                <IconMore className="h-4 w-4" />
              </Button>
            }
          >
            <MenuLabel>
              {collab.status === "connected"
                ? `Multiplayer live (${collab.peerCount} ${collab.peerCount === 1 ? "editor" : "editors"})`
                : `Draft v${draftVersion}${publishedVersion > 0 ? ` · Published v${publishedVersion}` : ""}`}
            </MenuLabel>
            <MenuItem icon={<IconSliders />} onSelect={() => setLimitsOpen(true)}>Response limits</MenuItem>
            {canToggle && (
              <MenuItem disabled={changingLink || saving || publishing} onSelect={() => void toggleLink()}>
                {paused ? "Resume form" : "Pause form"}
              </MenuItem>
            )}
            <MenuItem
              icon={<IconUndo />}
              disabled={undoStack.length === 0}
              onSelect={handleUndo}
              hint={undoStack.length > 0 ? `${undoStack.length}` : undefined}
            >
              Undo last change
            </MenuItem>
            <MenuItem icon={<IconCheck />} onSelect={() => void saveDraft()}>
              Save draft now
            </MenuItem>
            <MenuItem icon={<IconHistory />} onSelect={() => setVersionsOpen(true)}>
              Version history
            </MenuItem>
            <MenuItem icon={<IconUpload />} onSelect={() => setImportOpen(true)}>
              Import form
            </MenuItem>
            <MenuItem icon={<IconDownload />} onSelect={handleExportJson}>
              Export JSON
            </MenuItem>
            <MenuItem icon={<IconTrash />} danger onSelect={() => void handleTrashForm()}>
              Move to Trash
            </MenuItem>
          </Menu>
        </div>
      </header>

      {paused && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line bg-warn-soft px-4 py-2 text-sm text-warn" role="status">
          <span>Form paused. The link is off until you resume it.</span>
          {canToggle && <Button size="sm" variant="secondary" className="max-sm:min-h-11" loading={changingLink}
            disabled={saving || publishing} onClick={() => void toggleLink()}>Resume form</Button>}
        </div>
      )}

      {/* Quiet Alert Banners (Import Review, Draft Conflict, Publish Issues) */}
      {(reviewBanner || conflictMsg || publishIssues.length > 0) && (
        <div className="space-y-2 border-b border-line bg-surface px-4 py-2.5">
          {reviewBanner && (
            <div
              role="status"
              className="flex items-center justify-between gap-2 rounded-lg bg-warn-soft px-3 py-2 text-xs text-warn"
            >
              <span className="flex items-center gap-2">
                <IconWarning className="h-4 w-4 shrink-0" />
                {reviewBanner}
              </span>
              <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => setReviewBanner(null)}>
                Dismiss
              </Button>
            </div>
          )}

          {conflictMsg && (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 rounded-lg bg-bad-soft px-3 py-2 text-xs text-bad"
              data-testid="draft-conflict-banner"
            >
              <span>{conflictMsg}</span>
              <Button size="sm" variant="secondary" onClick={() => void reloadFromServer()}>
                <IconRefresh className="h-3.5 w-3.5" />
                Reload draft
              </Button>
            </div>
          )}

          {publishIssues.length > 0 && (
            <div
              role="alert"
              className="rounded-lg bg-bad-soft px-3 py-2.5 text-xs text-bad"
              data-testid="publish-validation-errors"
            >
              <div className="font-semibold">
                Resolve {publishIssues.length} {publishIssues.length === 1 ? "issue" : "issues"} before publishing:
              </div>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {publishIssues.map((iss, i) => (
                  <li key={`${iss.code}_${i}`}>
                    {iss.message}
                    {iss.blockId ? ` (${iss.blockId})` : ""}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* MAIN STUDIO WORKSPACE */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* TAB 1: SPATIAL 3-PANE BUILD WORKSPACE */}
        {tab === "build" && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
            {compact && panel && (
              <div className="flex shrink-0 items-center justify-between border-b border-line bg-surface px-3 text-sm">
                <strong>{outlineOpen ? "Questions" : "Question settings"}</strong>
                <Button variant="ghost" size="sm" className="min-h-11" onClick={() => setPanel(null)}>Back to canvas</Button>
              </div>
            )}
            {/* Left Outline Rail (240px, collapsible) */}
            {outlineOpen && (
              <OutlineRail
                blocks={definition.blocks}
                selectedBlockId={selectedBlockId}
                onSelectBlock={(id) => {
                  setSelectedBlockId(id);
                  setInspectorTab("question");
                  setPanel(null);
                }}
                onChangeBlocks={(blocks) => commitDefinition({ ...definition, blocks })}
                onRequestDeleteBlock={(block) => void handleRequestDeleteBlock(block)}
              />
            )}

            {/* Center Hero Canvas: Frameless Tally Paper (Document) or Floating Studio Stage (Slide) */}
            <section
              className={cn(
                "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden transition-colors",
                compact && panel && "hidden",
                canvasMode === "document" ? "bg-[var(--studio-paper)]" : "studio-dot-grid",
              )}
              aria-label="Form canvas"
            >
              {/* Scrollable Hero Canvas Viewport */}
              <div className="min-h-0 flex-1 overflow-y-auto">
                {canvasMode === "document" ? (
                  <DocModeEditor
                    definition={definition}
                    onChange={(next) => commitDefinition(next)}
                    selectedBlockId={selectedBlockId}
                    onSelectBlock={(id) => {
                      setSelectedBlockId(id);
                    }}
                    onRequestDeleteBlock={(block) => void handleRequestDeleteBlock(block)}
                  />
                ) : (
                  <div
                    className="flex min-h-full items-center justify-center px-4 py-10 pb-24 sm:px-8"
                    data-testid="studio-slide-canvas"
                  >
                    <div
                      className={cn(
                        "w-full overflow-hidden rounded-[20px] border border-line bg-surface shadow-card transition-all",
                        previewDevice === "mobile"
                          ? "max-w-[390px] rounded-[28px] ring-4 ring-fg/5"
                          : "max-w-[700px]",
                      )}
                    >
                      <UnifiedFormRenderer
                        key={`slide-${previewResetKey}`}
                        slug={meta.slug}
                        definition={definition}
                        translations={translationsMap}
                        locale={meta.settings.locale ?? undefined}
                        previewMode
                        shieldEnabled={false}
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Unified Bottom-Center Floating Canvas Dock (Document | Slide + Desktop | Mobile) */}
              <div className="pointer-events-none absolute inset-x-0 bottom-5 z-20 flex justify-center px-4">
                <div
                  className="pointer-events-auto inline-flex items-center gap-1 rounded-full border border-line/90 bg-surface/92 p-1 shadow-lg backdrop-blur-md"
                  role="group"
                  aria-label="Canvas mode"
                >
                  <button
                    type="button"
                    onClick={() => setCanvasMode("document")}
                    aria-pressed={canvasMode === "document"}
                    className={cn(
                      "rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors",
                      canvasMode === "document"
                        ? "bg-fg text-bg shadow-xs"
                        : "text-muted hover:bg-hover hover:text-fg",
                    )}
                    data-testid="canvas-mode-document"
                  >
                    Document
                  </button>
                  <button
                    type="button"
                    onClick={() => setCanvasMode("slide")}
                    aria-pressed={canvasMode === "slide"}
                    className={cn(
                      "rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors",
                      canvasMode === "slide"
                        ? "bg-fg text-bg shadow-xs"
                        : "text-muted hover:bg-hover hover:text-fg",
                    )}
                    data-testid="canvas-mode-slide"
                  >
                    Slide
                  </button>

                  <span className="mx-1 h-4 w-px bg-line-strong" aria-hidden />
                  <button
                    type="button"
                    onClick={() => {
                      setCanvasMode("slide");
                      setPreviewDevice("desktop");
                    }}
                    className={cn(
                      "inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors",
                      canvasMode === "slide" && previewDevice === "desktop"
                        ? "bg-fill text-fg"
                        : "text-muted hover:bg-hover hover:text-fg",
                    )}
                    aria-label="Desktop viewport"
                    title="Desktop slide view"
                  >
                    <IconMonitor className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCanvasMode("slide");
                      setPreviewDevice("mobile");
                    }}
                    className={cn(
                      "inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors",
                      canvasMode === "slide" && previewDevice === "mobile"
                        ? "bg-fill text-fg"
                        : "text-muted hover:bg-hover hover:text-fg",
                    )}
                    aria-label="Mobile viewport"
                    title="Mobile slide view"
                  >
                    <IconSmartphone className="h-3.5 w-3.5" />
                  </button>
                  {canvasMode === "slide" && (
                    <button
                      type="button"
                      onClick={() => setPreviewResetKey((k) => k + 1)}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-full text-muted transition-colors hover:bg-hover hover:text-fg"
                      title="Reset slide preview"
                      aria-label="Reset slide preview"
                    >
                      <IconRefresh className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </section>

            {/* Right Inspector (296px, collapsible) */}
            {inspectorOpen && (
              <BlockInspector
                formId={formId}
                definition={definition}
                selectedBlockId={selectedBlockId}
                activeTab={inspectorTab}
                onTabChange={setInspectorTab}
                onSelectBlock={(id) => setSelectedBlockId(id)}
                onDefinitionChange={(next) => commitDefinition(next)}
              />
            )}
          </div>
        )}

        {/* TAB 2: FULL-BLEED LOGIC DAG & DOCKED SIMULATOR */}
        {tab === "logic" && (
          <div className="flex min-h-0 flex-1 overflow-hidden bg-bg">
            <LogicDagSimulator definition={definition} onChange={(next) => commitDefinition(next)} />
          </div>
        )}

        {/* TAB 3: CONNECT (EXTERNAL INTEGRATIONS, POST-SUBMIT ACTIONS, WEBHOOKS, TRACKING/SEO) */}
        {tab === "connect" && (
          <div className="min-h-0 flex-1 overflow-y-auto bg-bg">
            <ConnectPanel
              formId={formId}
              definition={definition}
              initialSettings={meta.settings}
              onDefinitionChange={(next) => commitDefinition(next)}
            />
          </div>
        )}

        {/* TAB 4: RESULTS (METRICS, RESPONSES, 30-DAY ANALYTICS, 6 DIMENSIONS, SMART INSIGHTS) */}
        {tab === "results" && (
          <div className="min-h-0 flex-1 overflow-y-auto bg-bg">
            <FormResultsV2Panel
              onEditQuestion={editQuestion}
              formId={formId}
              definition={definition}
              onShare={paused || changingLink ? undefined : () => setShareOpen(true)}
              onPreview={() => setFullPreviewOpen(true)}
            />
          </div>
        )}
      </div>

      {/* CONVERSATIONAL AI COPILOT SLIDE-OVER */}
      <AiCopilotDrawer
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        formId={formId}
        canUndo={undoStack.length > 0}
        onUndo={handleUndo}
        onDefinitionUpdated={(next) => commitDefinition(next)}
      />

      <SlideOverDrawer open={limitsOpen} onClose={() => setLimitsOpen(false)} size="md"
        title="Response limits" description="The form closes when it reaches either limit. Clear both limits to remove them."
        testId="response-limits-drawer">
        <div className="grid min-w-0 gap-5">
          <ResponseLimits settings={definition.settings}
            onChange={settings => commitDefinition({ ...definition, settings })} />
          <p className="text-sm text-muted">Publish your changes to update the live form. Paused links stay paused.</p>
          <Button size="sm" className="min-h-11 justify-self-end" onClick={() => setLimitsOpen(false)}>Done</Button>
        </div>
      </SlideOverDrawer>

      {/* VERSION HISTORY SLIDE-OVER */}
      <SlideOverDrawer
        open={versionsOpen}
        onClose={() => setVersionsOpen(false)}
        size="md"
        title="Version history"
        description="Restore any saved draft or published snapshot."
        testId="versions-drawer"
      >
        {versionsQuery.isPending ? (
          <div className="space-y-2">
            <Skeleton className="h-12" />
            <Skeleton className="h-12" />
          </div>
        ) : (versionsQuery.data?.versions ?? []).length === 0 ? (
          <p className="text-xs text-muted">No saved version snapshots yet.</p>
        ) : (
          <ul className="divide-y divide-line border-y border-line">
            {(versionsQuery.data?.versions ?? []).map((v) => (
              <li key={v.id} className="flex items-center justify-between gap-2 py-3 text-xs">
                <div>
                  <div className="flex items-center gap-1.5">
                    <span className="font-semibold text-fg">v{v.version}</span>
                    <Badge tone={v.status === "published" ? "ok" : "neutral"}>{v.status}</Badge>
                  </div>
                  <div className="mt-0.5 text-[11px] text-subtle">{timeAgo(v.createdAt)}</div>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  loading={restoringVersion === v.version}
                  onClick={() => void handleRestoreVersion(v.version)}
                  data-testid={`restore-version-${v.version}`}
                >
                  Restore
                </Button>
              </li>
            ))}
          </ul>
        )}
      </SlideOverDrawer>

      {/* DELETE IMPACT DIALOG */}
      <DeleteImpactDialog
        open={pendingDelete !== null}
        targetLabel={pendingDelete?.block.label || pendingDelete?.block.id || "block"}
        impact={pendingDelete?.impact ?? null}
        onCancel={() => setPendingDelete(null)}
        onConfirm={handleConfirmImpactDelete}
      />

      {/* MULTI-FORMAT IMPORT MODAL */}
      <ImportFormV2Modal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={(importedDef, importMeta) => {
          commitDefinition(importedDef);
          if (importMeta.reviewNotice) setReviewBanner(importMeta.reviewNotice);
          if (importMeta.warnings.length > 0) {
            toast(`Imported with ${importMeta.warnings.length} warning(s). Review draft before publishing.`);
          } else {
            toast.success("Imported form loaded into studio draft");
          }
        }}
      />

      {/* SPACIOUS 4XL SHARE MODAL */}
      <ShareFormV2Modal
        formId={formId}
        slug={meta.slug}
        name={definition.title || meta.name}
        ogTitle={definition.settings.ogTitle}
        ogDescription={definition.settings.ogDescription || definition.description}
        ogImageUrl={definition.settings.ogImageUrl || definition.theme.coverImageUrl}
        open={shareOpen}
        onClose={() => setShareOpen(false)}
      />
    </div>
  );
}

export default FormStudioV2Page;
