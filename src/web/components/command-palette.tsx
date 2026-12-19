/**
 * Cmd+K / Ctrl+K: jump anywhere, run common actions. R31: everything comes from the one command
 * registry (lib/commands); with a task focused its actions lead, and its pickers open as nested pages
 * (Backspace on an empty search goes back). Loaded on demand by PaletteHost (palette-host.tsx).
 * R54: typed words act ("assign MB-12 to Asha due Fri"): one preview row leads, Enter applies, Undo in the toast.
 * R55: more verbs ("MB-12 done", "MB-12 +urgent -later", "move MB-12 to Website"); the labels in use come from the loaded lists.
 */
import { appHref } from "@/web/layouts/shell-nav"; // R121
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { Command } from "cmdk";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { IconArrowDown, IconArrowUp, IconBack, IconCheck, IconClock, IconCommand, IconGlobe, IconHistory, IconInbox, IconLink, IconLogOut, IconSearch, IconSparkle, IconToday, IconUser, IconArrowRight, IconTag, IconCheckCircle } from "@/web/components/ui/icon";
import { displayKeys } from "@/web/lib/commands/registry";
import { hintForUrl, readRecents, recordRecent } from "@/web/lib/palette-recents"; // R36
import { paletteScore } from "@/web/lib/palette-registry";
import { openShortcutsSheet } from "@/web/lib/shortcuts";
import { COMMANDS, TASK_PICKERS, flagOn, inPalette, runCommand, useFocus, type Command as Cmd, type CommandContext, type TaskPickerPage } from "@/web/lib/commands";
import { taskPickerItems, type PickerItem } from "@/web/lib/commands/task-pickers";
import { typedActionChange, useTypedAction } from "@/web/lib/commands/typed-action"; // R54
import { useAppearance } from "@/web/components/theme";
import { ContentGroups, useContentSearch } from "@/web/components/search-results";
import { Corrected, FilterBar, NoResults, SearchError, TopHits, filterMenuState } from "@/web/components/search-r98"; // R98
import { NO_FILTERS, TYPE_CHOICES, dropIndex, hasFilters, instantHits, parseFilterWords, useInstantIndex, useSearchR98, type Filters } from "@/web/lib/search-r98"; // R98
import { useGoLinks } from "@/web/pages/app/tools-links/data"; // R87
import { useConfig, useDomains, useMailboxes, useMe } from "@/web/lib/queries";
import { openableOnly } from "@/web/lib/mail-level-priv1b"; // PRIV1b (P66): no Open for a mailbox the person can't open
import { useAssignees, useProjects, useTaskDetail, useTaskMutations, type Task } from "@/web/pages/app/work/data";
import { Kbd } from "@/web/components/ui/misc";
import { cn } from "@/web/lib/cn";
import { SmallNoResultsArt } from "@/web/components/illustrations";
import { MeaningGroup } from "@/web/components/palette-meaning-td1"; // TD1

type Item = { id: string; label: string; hint?: string; icon: React.ComponentType<{ className?: string }>; run: () => void; keywords?: string[]; current?: boolean; keys?: string[]; sequence?: boolean };

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** R36: a section heading with its glyph, the way the leading apps label groups (rea: files/teardowns/rea/linear/command-menu-r36.md). */
function Heading({ icon: Icon, children }: { icon: React.ComponentType<{ className?: string }>; children: React.ReactNode }) {
  return <span className="flex items-center gap-1.5"><Icon className="h-3 w-3" />{children}</span>;
}

const groupClass = "px-1.5 pb-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-subtle";

/** The focused task, from any task list already loaded, else its detail. */
function useFocusedTask(id: string | null): Task | null {
  const qc = useQueryClient();
  const detail = useTaskDetail(id);
  return useMemo(() => {
    if (!id) return null;
    for (const [, list] of qc.getQueriesData<Task[]>({ queryKey: ["tasks"] })) {
      const t = Array.isArray(list) ? list.find((x) => x.id === id) : undefined;
      if (t) return t;
    }
    return detail.data?.task ?? null;
  }, [id, qc, detail.data]);
}

export default function CommandPalette({ open, onOpenChange, onSignOut, page, onPage }: {
  open: boolean; onOpenChange: (v: boolean) => void; onSignOut: () => void; page: string | null; onPage: (p: string | null) => void;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const domains = useDomains();
  const mailboxes = useMailboxes();
  const config = useConfig();
  const focus = useFocus();
  const [search, setSearch] = useState("");
  const appearance = useAppearance();
  // R98: filters chosen with the chips (typed filter words are read from the box on top of these).
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [strict, setStrict] = useState(false);
  const close = () => { onOpenChange(false); setSearch(""); setFilters(NO_FILTERS); setStrict(false); };
  const ctx: CommandContext = {
    navigate: (to) => { close(); navigate(appHref(to)); }, // R121: moved pages open at their new home
    openSheet: () => { close(); openShortcutsSheet(); },
    openPalette: (p) => { setSearch(""); onPage(p ?? null); },
    toggleTheme: () => { close(); appearance.set(appearance.resolved === "dark" ? "light" : "dark"); },
  };

  // Round 20: content from mail, tasks, docs, chat, contacts and deals, searched on the server.
  const r98 = !!config.data?.searchR98; // R98 (SEARCH_R98)
  const legacy = useContentSearch(search, open && !page && !r98);
  const taskId = focus.kind === "task" ? focus.id : null;
  const task = useFocusedTask(open ? taskId : null);
  const projects = useProjects();
  const people = useAssignees();
  const { update } = useTaskMutations();
  // R98: typed filter words, the server search with filters, and instant hits from the index in this tab.
  const me = useMe();
  const members = useMemo(() => (people.data ?? []).filter((p) => p.type === "member" && !p.isAgent).map((p) => ({ id: p.id.replace(/^member:/, ""), name: p.name, email: p.email })) /* assignee ids read "member:<user id>" */, [people.data]);
  const liveProjects = useMemo(() => (projects.data ?? []).filter((p) => !p.archived).map((p) => ({ id: p.id, name: p.name, key: p.key })), [projects.data]);
  const parsed = useMemo(() => (r98 ? parseFilterWords(search, members, liveProjects) : { text: search, filters: {}, problems: [] as string[], excludeTerms: [] as string[], rawPassThrough: undefined }), [r98, search, members, liveProjects]);
  const effective: Filters = useMemo(() => ({ ...filters, ...parsed.filters }), [filters, parsed.filters]);
  const r98s = useSearchR98(parsed.rawPassThrough ?? parsed.text, effective, open && !page && r98, strict);
  useEffect(() => { setStrict(false); }, [parsed.text]);
  const owner = me.data?.organization ? `${me.data.user.id}:${me.data.organization.id}` : null;
  useInstantIndex(open && r98, owner);
  // Instant hits fill the wait; once the server answers for this query its grouped results take over.
  const hits = r98 && open && !page && !(r98s.data && !r98s.loading) ? instantHits(parsed.text, effective, 5, new Date(), parsed.excludeTerms ?? []) : [];
  const hitKeys = new Set(hits.map((h) => `${h.type}:${h.id}`));
  const content = r98 ? r98s : legacy;
  const shown = r98 && r98s.data
    ? { ...r98s, data: { ...r98s.data, groups: r98s.data.groups.map((g) => ({ ...g, items: g.items.filter((it) => !hitKeys.has(`${it.type}:${it.id}`)) })).filter((g) => g.items.length > 0) } }
    : content;
  const typeChoices = TYPE_CHOICES.filter((t) => t.id !== "notes" || !!config.data?.crmTimeline);
  const openResult = (url: string, title?: string) => { if (title) recordRecent({ kind: "item", id: url, label: title, url, hint: hintForUrl(url) }); close(); navigate(appHref(url)); };

  const toItem = (c: Cmd): Item => ({
    id: c.id, label: c.title, icon: c.id === "action-theme" && appearance.resolved === "dark" ? IconToday : c.icon ?? IconSearch, keywords: c.keywords,
    // R36: every command with keys shows them on the right, as this computer types them (Cmd on a Mac, Ctrl elsewhere).
    keys: c.keys?.length ? displayKeys(c, isMac) : undefined, sequence: c.sequence,
    run: () => {
      recordRecent({ kind: "command", id: c.id, label: c.title });
      // Page commands (mail keys) run after the menu closes, so they act on the page, not the menu.
      if (c.handler === "page") { close(); setTimeout(() => { if (!runCommand(c, ctx)) toast.info("Open a message first"); }, 0); return; }
      runCommand(c, ctx);
    },
  });
  const palette = COMMANDS.filter((c) => inPalette(c) && flagOn(c, config.data)); // R59: switch-gated pages (chat channels)
  const contextual = palette.filter((c) => c.when && c.when({ focus }) && (c.scope !== "task" || !!task));
  const actions = palette.filter((c) => !c.when && c.group !== "Go to").map(toItem);
  const pageCommands = palette.filter((c) => !c.when && c.group === "Go to");
  const pages = pageCommands.map(toItem);
  const pageSections = new Map<string, Item[]>();
  const pageGroupNames: Record<string, string> = {
    mail: "Mail", inbox: "Mail", docs: "Docs and sites", files: "Docs and sites", forms: "Docs and sites",
    settings: "Settings and admin", contacts: "Contacts and sales", leads: "Contacts and sales",
    tasks: "Tasks and projects", portfolio: "Tasks and projects", goals: "Tasks and projects", time: "Tasks and projects",
    chat: "Chat and meetings", meetings: "Chat and meetings", scheduling: "Chat and meetings",
    ai: "AI and automation", agents: "AI and automation", automations: "AI and automation", "ai-control": "AI and automation",
    social: "Social", tools: "Tools",
  };
  for (const [i, command] of pageCommands.entries()) {
    const key = (command.to ?? "").split(/[/?]/)[2] ?? "";
    const title = pageGroupNames[key] ?? "Workspace";
    const list = pageSections.get(title) ?? [];
    list.push(pages[i]!);
    pageSections.set(title, list);
  }
  // R87: team go links (go/name), when Tools > Links is on.
  const goLinks = useGoLinks(open && !!config.data?.tools && !!config.data?.toolFeatures?.includes("links"));
  const askOn = !!config.data?.askR110; // R110
  // TD1: leave out of "Matches by meaning" whatever the other groups already list.
  const meaningExclude = new Set<string>(hitKeys);
  for (const g of ((shown as { data?: { groups?: { items?: { type: string; id: string }[] }[] } } | undefined)?.data?.groups ?? [])) for (const i of g.items ?? []) meaningExclude.add(`${i.type}:${i.id}`);
  const go = (to: string, label?: string, hint?: string) => () => { if (label) recordRecent({ kind: "item", id: to, label, url: to, hint }); ctx.navigate(to); };
  const goItems: Item[] = (goLinks.data?.links ?? []).map((g) => ({ id: `go-${g.id}`, label: `go/${g.name}`, hint: g.description || g.label || "Go link", icon: IconLink, keywords: [g.name, `go ${g.name}`, g.label ?? "", "go link"], run: g.targetKind === "url" ? () => { close(); window.open(g.href, "_blank", "noopener"); } : go(`/app/go/${g.name}`, `go/${g.name}`, "Go link") }));
  const records: Item[] = [
    ...(domains.data ?? []).map((d) => ({ id: `d-${d.id}`, label: d.name, hint: "Domain", icon: IconGlobe, run: go(`/app/domains/${d.id}`, d.name, "Domain") })),
    ...openableOnly(mailboxes.data).map((m) => ({ id: `m-${m.id}`, label: m.address, hint: "Mailbox", icon: IconInbox, run: go(`/app/mail?mailbox=${m.id}`, m.address, "Mailbox") })),
  ];
  // R36: on an empty query the menu opens on what you used last (read when it opens; device only).
  const empty = !search.trim() && !page;
  const recentItems: Item[] = useMemo(() => (open && empty ? readRecents("item") : []).map((r) => ({
    id: `recent-${r.id}`, label: r.label, hint: r.hint ?? hintForUrl(r.url ?? ""), icon: IconClock, keywords: ["recent"], run: go(r.url ?? r.id, r.label, r.hint),
  })), [open, empty]); // eslint-disable-line react-hooks/exhaustive-deps
  const recentCommands: Item[] = useMemo(() => {
    if (!open || !empty) return [];
    return readRecents("command").map((r) => palette.find((c) => c.id === r.id)).filter((c): c is Cmd => !!c && !c.when).map((c) => ({ ...toItem(c), id: `recent-cmd-${c.id}` }));
  }, [open, empty]); // eslint-disable-line react-hooks/exhaustive-deps

  // Nested picker pages for the focused task.
  const pickerPage = page?.startsWith("task:") ? (page.slice(5) as TaskPickerPage) : null;
  const picker = pickerPage ? TASK_PICKERS.find((p) => p.page === pickerPage) : undefined;
  const labels = useMemo(() => {
    const all = new Set<string>();
    for (const [, list] of qc.getQueriesData<Task[]>({ queryKey: ["tasks"] })) if (Array.isArray(list)) for (const t of list) for (const l of t.labels) all.add(l);
    return [...all];
  }, [qc, pickerPage]); // eslint-disable-line react-hooks/exhaustive-deps
  /** One PATCH with the lists changed at once; a refusal puts the lists back. Pickers and typed words both use it. */
  const applyChange = (target: Task, patch: Record<string, unknown>, view: Partial<Task>, onSaved: () => void) => {
    const before = qc.getQueriesData<Task[]>({ queryKey: ["tasks"] });
    for (const [key, list] of before) if (Array.isArray(list)) qc.setQueryData<Task[]>(key, list.map((t) => (t.id === target.id ? { ...t, ...view } : t)));
    update.mutate({ id: target.id, patch }, {
      onSuccess: onSaved,
      onError: () => { for (const [key, list] of before) qc.setQueryData(key, list); },
    });
  };
  const pick = (it: PickerItem) => {
    if (!task) return;
    close();
    applyChange(task, it.patch, it.view, () => toast.success(it.done));
  };

  // R54: typed words that act on a task. Nothing changes until Enter.
  const knownLabels = useMemo(() => {
    if (!open || page) return undefined;
    const all = new Set<string>();
    for (const [, list] of qc.getQueriesData<Task[]>({ queryKey: ["tasks"] })) if (Array.isArray(list)) for (const t of list) for (const l of t.labels) all.add(l);
    return [...all];
  }, [qc, open, page]);
  const typed = useTypedAction(search, { enabled: open && !page, focusedTask: task, people: people.data, projects: projects.data, labels: knownLabels });
  const typedProblem = typed?.state === "ready" ? typed.resolved.problems.join(" ") : typed?.state === "missing" ? "Nothing will change." : "";
  // R55: the row's glyph says what kind of change it is: a move, labels, a status, or several.
  const tr = typed?.state === "ready" ? typed.resolved : null;
  const only = (k: "labels" | "status") => !!tr?.[k] && !tr[k === "labels" ? "status" : "labels"] && tr.assignee === undefined && tr.due === undefined && !tr.priority;
  const TypedIcon = !tr ? IconSparkle : tr.project ? IconArrowRight : only("labels") ? IconTag : only("status") ? IconCheckCircle : IconSparkle;
  // R58 (MB-246): a label no task has yet is made only after a second Enter, so a typo never becomes a label quietly.
  const [labelsOkFor, setLabelsOkFor] = useState<string | null>(null);
  const newLabels = tr?.newLabels ?? [];
  const askLabels = newLabels.length > 0 && labelsOkFor !== search;
  const newLabelWords = newLabels.join(", ");
  const runTyped = () => {
    if (typed?.state !== "ready" || typed.resolved.problems.length) return;
    if (askLabels) { setLabelsOkFor(search); return; }
    const t = typed.task;
    const project = projects.data?.find((p) => p.id === t.projectId);
    const c = typedActionChange(t, typed.resolved, project, projects.data ?? []);
    const saved = typed.resolved.preview.replace(": ", " updated: ");
    close();
    qc.removeQueries({ queryKey: ["task-ref"] });
    // R70 (MB-251): one Undo toast at a time; the newest command replaces the one before it.
    applyChange(t, c.patch, c.view, () => toast.success(saved, {
      id: "typed-undo",
      action: { label: "Undo", onClick: () => applyChange(t, c.undoPatch, c.undoView, () => toast.success(`${t.ref} put back`, { id: "typed-undo" })) },
    }));
  };
  const pickerItems: Item[] = picker && task
    ? taskPickerItems(picker.page, task, { projects: projects.data ?? [], people: people.data ?? [], labels, search }).map((it) => ({
      id: it.id, label: it.label, hint: it.hint, icon: picker.icon ?? IconCheck, current: it.current, run: () => pick(it), keywords: [it.label],
    }))
    : [];

  const group = (heading: React.ReactNode, items: Item[], testId?: string) => items.length > 0 && (
    <Command.Group heading={heading} className={groupClass} data-testid={testId}>
      {items.map(({ id, label, hint, icon: Icon, run, keywords, current, keys, sequence }) => (
        <Command.Item key={id} value={`${label}|${id}`} keywords={keywords} onSelect={run}
          className="flex cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-[13.5px] text-muted transition-colors duration-150 data-[selected=true]:bg-hover data-[selected=true]:text-fg motion-reduce:transition-none">
          <Icon className="h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {hint && <span className="text-xs text-subtle">{hint}</span>}
          {current && <IconCheck className="h-4 w-4 shrink-0 text-brand" aria-label="Current" />}
          {keys && <span className="flex items-center gap-1" aria-label={`Keys: ${keys.join(sequence ? " then " : " ")}`}>{keys.map((k, i) => <span key={`${k}${i}`} className="contents">{sequence && i > 0 && <span className="text-[10px] text-subtle">then</span>}<Kbd>{k}</Kbd></span>)}</span>}
        </Command.Item>
      ))}
    </Command.Group>
  );

  const hasLocalMatches = [...pages, ...actions, ...contextual.map(toItem), ...goItems, ...records]
    .some(({ id, label, keywords }) => paletteScore(`${label}|${id}`, search, keywords) > 0);
  const taskTitle = task ? `${task.ref} ${task.title}` : "";
  // R67 (MB-254): Enter pressed while the results for the words just typed are still on their way waits for them, then
  // opens the top result, so it never opens a row left over from the previous words.
  const heldEnter = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  // The highlighted row, held here so it can move when results arrive: cmdk highlights the first row when the words
  // change, which is Ask AI while the search is still on its way, and kept it there after the results came, so Enter
  // asked the AI and the arrows (Ask AI being last) could not go down to the results.
  const [selected, setSelected] = useState("");
  const topRow = () => listRef.current?.querySelector<HTMLElement>("[cmdk-item]:not([aria-disabled=true])") ?? null;
  useEffect(() => {
    if (content.loading) return;
    requestAnimationFrame(() => {
      const top = topRow();
      const v = top?.getAttribute("data-value");
      if (v && !v.endsWith("|ask-ai")) setSelected((cur) => (!cur || cur.endsWith("|ask-ai") ? v : cur));
      if (heldEnter.current) { heldEnter.current = false; top?.click(); }
    });
  }, [content.loading, content.data]);
  useEffect(() => { heldEnter.current = false; }, [open]);
  useEffect(() => {
    if (!open) return;
    const mark = () => document.querySelector("[cmdk-dialog]")?.setAttribute("aria-modal", "true");
    mark();
    const id = requestAnimationFrame(mark);
    return () => cancelAnimationFrame(id);
  }, [open]);
  return (
    <Command.Dialog loop open={open} onOpenChange={(v) => { if (!v && filterMenuState.open) return; /* R98: Esc closes the filter list first */ if (!v) close(); else onOpenChange(v); }} label="Command menu" filter={paletteScore} value={selected} onValueChange={setSelected}
      onKeyDown={(e) => {
        if (e.key === "Backspace" && !search && page) { e.preventDefault(); onPage(null); }
        // R98: Alt and a number picks a type; Backspace in an empty box takes off the last filter.
        if (r98 && !page && e.altKey && /^Digit[1-8]$/.test(e.code)) {
          const t = typeChoices[Number(e.code.slice(5)) - 1];
          if (t) { e.preventDefault(); setFilters((f) => ({ ...f, type: t.id })); }
        }
        if (r98 && !page && e.key === "Backspace" && !search && hasFilters(filters)) {
          e.preventDefault();
          setFilters((f) => (f.date !== "any" ? { ...f, date: "any", from: null, to: null } : f.project ? { ...f, project: null } : f.person ? { ...f, person: null } : { ...f, type: "all" }));
        }
        if (e.key === "Enter" && holdEnter({ search, loading: content.loading, typed: !!typed, page })) { e.preventDefault(); e.stopPropagation(); heldEnter.current = true; }
      }}
      overlayClassName="fixed inset-0 z-[90] bg-black/40 backdrop-blur-[2px] animate-fade-in motion-reduce:animate-none"
      contentClassName="fixed left-1/2 top-[12vh] z-[100] flex w-[min(640px,calc(100vw-24px))] -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-line-strong bg-surface/95 shadow-pop backdrop-blur-xl backdrop-saturate-150 animate-pop-in motion-reduce:animate-none max-sm:inset-0 max-sm:top-0 max-sm:h-dvh max-sm:w-full max-sm:translate-x-0 max-sm:left-0 max-sm:rounded-none max-sm:border-0 max-sm:pt-[env(safe-area-inset-top)] max-sm:animate-sheet-up">
      {picker && (
        <div className="flex items-center gap-1.5 border-b border-line px-3.5 pt-2.5 pb-2 text-[12px] text-subtle">
          <button type="button" onClick={() => onPage(null)} aria-label="Back" className="grid h-6 w-6 place-items-center rounded hover:bg-hover max-sm:h-9 max-sm:w-9 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"><IconBack className="h-3.5 w-3.5" /></button>
          <span className="min-w-0 truncate" data-testid="palette-crumb">{taskTitle}</span>
        </div>
      )}
      <div className="flex items-center gap-2.5 border-b border-line px-3.5">
        <IconSearch className="h-4 w-4 shrink-0 text-subtle" aria-hidden />
        <Command.Input value={search} onValueChange={setSearch}
          placeholder={picker ? picker.title.replace("...", "") : r98 ? "Search everything, or jump to a page" : "Search mail, tasks, docs and chat, or jump to a page"}
          className="h-12 w-full bg-transparent text-[14px] text-fg outline-none placeholder:text-subtle" />
        <span className="max-sm:hidden"><Kbd>Esc</Kbd></span>
        <button type="button" onClick={close} className="hidden h-9 shrink-0 rounded-lg px-2 text-[15px] text-brand-hover max-sm:block">Cancel</button>
      </div>
      {r98 && !picker && (search.trim() || hasFilters(filters)) && (
        <FilterBar filters={effective} onChange={setFilters} people={members} projects={liveProjects} notes={!!config.data?.crmTimeline} problems={parsed.problems} />
      )}
      {/* R98: notices with buttons sit outside the list (a listbox may only hold options). */}
      {r98 && !picker && (
        <>
          {r98 && content.active && r98s.error && <SearchError onRetry={r98s.retry} error={r98s.error} />}
          {r98 && content.active && !r98s.error && r98s.data?.corrected && !strict && <Corrected corrected={r98s.data.corrected} typed={parsed.text} onStrict={() => setStrict(true)} />}
          {r98 && !typed && content.active && !content.loading && !r98s.error && !hasLocalMatches && !hits.length && !r98s.data?.groups.length && (
            <NoResults search={parsed.text} filtered={hasFilters(effective)} onClear={() => { setFilters(NO_FILTERS); setSearch(parsed.text); }} />
          )}
        </>
      )}
      <Command.List ref={listRef} aria-busy={content.loading ? true : undefined} className={cn("max-h-[min(440px,62vh)] overflow-y-auto overscroll-contain py-1 max-sm:max-h-none max-sm:flex-1")}>
        {picker ? (
          <>
            {!task && <div className="px-4 py-8 text-center text-sm text-muted">Loading the task</div>}
            <Command.Empty className="px-4 py-8 text-center text-sm text-muted">Nothing matches “{search}”.</Command.Empty>
            {group(picker.title.replace("...", ""), pickerItems, "palette-picker")}
          </>
        ) : (
          <>
            {typed && (
              <Command.Group forceMount heading={<Heading icon={IconSparkle}>Do this</Heading>} className={groupClass} data-testid="palette-action-preview">
                <Command.Item forceMount value={`${search}|typed-action`} onSelect={runTyped}
                  aria-label={[typed.label, typedProblem].filter(Boolean).join(". ")} data-state={typed.state} data-blocked={typedProblem ? "" : undefined}
                  className="flex cursor-pointer items-start gap-2.5 rounded-md px-2 py-2.5 text-[13.5px] text-fg transition-colors duration-150 data-[selected=true]:bg-hover motion-reduce:transition-none max-sm:min-h-[44px]">
                  <TypedIcon className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block break-words font-medium">{typed.label}</span>
                    {typedProblem && <span className="mt-0.5 block text-xs text-subtle">{typedProblem}</span>}
                    {!typedProblem && newLabels.length > 0 && (
                      <span className="mt-0.5 block text-xs text-subtle" data-testid="palette-new-label" data-asked={askLabels ? undefined : ""}>
                        {askLabels ? `No task has the label ${newLabelWords} yet. Press Enter to check.` : `Make the new label ${newLabelWords}? Press Enter again to apply.`}
                      </span>
                    )}
                  </span>
                  {typed.state === "ready" && !typedProblem && <span className="flex shrink-0 items-center gap-1 text-xs text-subtle"><Kbd>↵</Kbd><span className="max-sm:hidden">{askLabels ? "to check" : "to apply"}</span></span>}
                </Command.Item>
              </Command.Group>
            )}
            {!r98 && !typed && !content.loading && !content.data?.groups.length && <Command.Empty className="px-4 py-8 text-center text-sm text-muted"><SmallNoResultsArt /><p className="mt-2 font-medium text-fg">No results for “{search}”</p><p className="mt-0.5 text-xs text-subtle">Try another word, or press ? to see every shortcut.</p></Command.Empty>}
            {/* F13 (MB-300, MB-301): with words typed, pages lead, so a page that matches as well as a record wins the tie. */}
            {!!search.trim() && group(<Heading icon={IconArrowRight}>Go to</Heading>, pages)}
            {group(<Heading icon={IconSparkle}>{task && focus.kind === "task" ? `Task ${task.ref}` : "This message"}</Heading>, contextual.map(toItem), "palette-context")}
            {group(<Heading icon={IconHistory}>Recently opened</Heading>, recentItems, "palette-recent-items")}
            {group(<Heading icon={IconClock}>Recent commands</Heading>, recentCommands, "palette-recent-commands")}
            {r98 && <TopHits hits={hits} search={search} onOpen={openResult} />}
            <ContentGroups state={shown as typeof legacy} search={search} onOpen={openResult} />
            {group(<Heading icon={IconCommand}>Actions</Heading>, actions)}
            {!search.trim() && [...pageSections].map(([title, items]) => (
              <div key={title} className="contents">{group(<Heading icon={IconArrowRight}>{title}</Heading>, items)}</div>
            ))}
            {group(<Heading icon={IconLink}>Go links</Heading>, goItems, "palette-go-links")}
            {group(<Heading icon={IconGlobe}>Domains and mailboxes</Heading>, records)}
            {/* TD1: items that match by meaning or close words, not listed above (ASK_TD1). */}
            {askOn && !!config.data?.askTd1 && !page && <MeaningGroup q={parsed.text} enabled={open && parsed.text.trim().length >= 3} exclude={meaningExclude} heading={<Heading icon={IconSparkle}>Matches by meaning</Heading>} className={groupClass} onOpen={openResult} />}
            {/* R110: ask the typed words as a question; F13: always the last option (Tools feature ask_r110). */}
            {askOn && search.trim().length >= 3 && (
              <Command.Group forceMount heading={<Heading icon={IconSparkle}>Ask AI</Heading>} className={groupClass} data-testid="palette-ask">
                <Command.Item forceMount value={`${search}|ask-ai`} onSelect={() => ctx.navigate(`/app/ai?q=${encodeURIComponent(search.trim())}`)}
                  className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-2.5 text-[13.5px] text-fg transition-colors duration-150 data-[selected=true]:bg-hover motion-reduce:transition-none max-sm:min-h-[44px]">
                  <IconSparkle className="h-4 w-4 shrink-0 text-brand" aria-hidden />
                  <span className="min-w-0 flex-1 truncate">Ask AI: {search.trim()}</span>
                </Command.Item>
              </Command.Group>
            )}
            {group(<Heading icon={IconUser}>Account</Heading>, [{ id: "signout", label: "Sign out", icon: IconLogOut, run: () => { close(); dropIndex(); onSignOut(); } }])}
          </>
        )}
      </Command.List>
      {/* R36: the footer every leading menu has: how to move, open and leave, without opening the help. */}
      <div className="flex items-center gap-3 border-t border-line px-3.5 py-2 text-[11.5px] text-subtle max-sm:hidden" data-testid="palette-footer">
        <span className="flex items-center gap-1"><Kbd><IconArrowUp className="h-3 w-3" /></Kbd><Kbd><IconArrowDown className="h-3 w-3" /></Kbd> to move</span>
        <span className="flex items-center gap-1"><Kbd>↵</Kbd> to open</span>
        {page && <span className="flex items-center gap-1"><Kbd>⌫</Kbd> to go back</span>}
        <span className="ml-auto flex items-center gap-1"><Kbd>?</Kbd> all shortcuts</span>
      </div>
    </Command.Dialog>
  );
}

/** R67 (MB-254): whether Enter waits for the search results of the words in the box (not for typed actions or pickers). */
export function holdEnter(x: { search: string; loading: boolean; typed: boolean; page: string | null }): boolean {
  return !x.page && !x.typed && x.loading && x.search.trim().length > 0;
}
