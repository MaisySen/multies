/**
 * Unified Workspace AI Page (/app/ai):
 * Combines conversational multi-step Workspace Agent (Ask AI), versioned AI Skills,
 * Workspace/Personal Memory, and Scheduled Agents & Review Queue under one workspace surface.
 */
import type { KeyboardEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/web/lib/api";
import { useConfig } from "@/web/lib/queries";
import { cn } from "@/web/lib/cn";
import { Badge, Card, EmptyState, PageHeader, Skeleton } from "@/web/components/ui/misc";
import { IconSparkle, IconWarning } from "@/web/components/ui/icon";
import { LoadFailure } from "@/web/components/load-error-t1g";
import { AI_KEY_FIX_PATH } from "@/shared/ai-connect-ai2";
import { LibraryTab } from "./library-tab";
import { WorkspaceAiChatTab } from "./chat-tab";
import { WorkspaceAiSkillsTab } from "./skills-tab";
import { WorkspaceAiMemoryTab } from "./memory-tab";
import { WorkspaceAiSchedulesTab } from "./schedules-tab";
import type { TeamAiState, WorkspaceAiTab, WorkspaceAskState } from "./types";

const TABS: [WorkspaceAiTab, string][] = [
  ["chat", "Chat"],
  ["library", "Library"],
  ["skills", "Skills"],
  ["memory", "Memory"],
  ["schedules", "Schedules & Review"],
];

export function WorkspaceAiPage() {
  const config = useConfig();
  const [params, setParams] = useSearchParams();
  const askOn = !!config.data?.askR110;
  const teamAiOn = !!config.data?.teamaiTd8;
  const visibleTabs = TABS.filter(([id]) => (id === "chat" || id === "library" ? askOn : teamAiOn));
  const requestedTab = params.get("tab");
  const activeTab: WorkspaceAiTab = visibleTabs.find(([id]) => id === requestedTab)?.[0] ?? visibleTabs[0]?.[0] ?? "chat";

  const askState = useQuery({
    queryKey: ["ask-state"],
    enabled: askOn,
    queryFn: () => api.get<WorkspaceAskState>("/ask/workspace-state"),
  });

  const teamState = useQuery({
    queryKey: ["team-ai", "state"],
    enabled: teamAiOn,
    queryFn: () => api.get<TeamAiState>("/team-ai/state"),
  });

  if (config.isError) {
    return (
      <div className="mx-auto w-full max-w-5xl">
        <PageHeader title="Workspace AI" description="AI assistant, skills, and scheduled agents." />
        <LoadFailure error={config.error} onRetry={() => void config.refetch()} />
      </div>
    );
  }
  if (config.data && !askOn && !teamAiOn) {
    return (
      <div className="mx-auto w-full max-w-5xl">
        <PageHeader title="Workspace AI" description="AI assistant, skills, and scheduled agents." />
        <EmptyState
          icon={<IconSparkle />}
          title="Workspace AI is not enabled yet"
          body="Ask an administrator to turn on Workspace AI for this workspace."
        />
      </div>
    );
  }
  if (!config.data) {
    return (
      <div className="mx-auto w-full max-w-6xl space-y-4">
        <PageHeader title="Workspace AI" description="Ask Maisy about your work, find records and review proposed changes." />
        <Skeleton className="h-24 rounded-xl" />
      </div>
    );
  }

  const selectTab = (tab: WorkspaceAiTab) => {
    const next = new URLSearchParams(params);
    if (tab === "chat") next.delete("tab");
    else next.set("tab", tab);
    setParams(next, { replace: true });
  };

  const onTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    if (!visibleTabs.length) return;
    const nextTab = visibleTabs[(idx + (e.key === "ArrowRight" ? 1 : visibleTabs.length - 1)) % visibleTabs.length][0];
    selectTab(nextTab);
    document.getElementById(`workspace-ai-tab-${nextTab}`)?.focus();
  };

  const routing = askState.data?.routing;
  const aiOff = askState.data?.aiOff || (teamState.data ? !teamState.data.ai.on : false);
  const keyProblem = routing?.key?.problem || teamState.data?.ai.keyProblem;
  const isAdmin = askState.data?.canEnable || teamState.data?.isAdmin;

  const providerBadge = () => {
    if (aiOff) return <Badge tone="warn">AI paused</Badge>;
    if (askState.data?.lookupOnly) return <Badge tone="neutral">Local lookup only</Badge>;
    if (routing?.source === "own_key") {
      return <Badge tone="brand">{routing.providerName || routing.provider} ({routing.model || "default"})</Badge>;
    }
    if (routing?.source === "built_in") {
      return <Badge tone="neutral">Built-in AI ({routing.meter?.percent ?? 0}% daily meter)</Badge>;
    }
    if (teamState.data?.ai.source === "own_key") {
      return <Badge tone="brand">{teamState.data.ai.provider || "BYOK key"}</Badge>;
    }
    return null;
  };

  return (
    <div className="mx-auto w-full max-w-6xl space-y-4" data-testid="workspace-ai-page">
      <PageHeader
        title="Workspace AI"
        description="Ask Maisy about your work, find records and review proposed changes."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {providerBadge()}
            <Link to={AI_KEY_FIX_PATH} className="text-[12.5px] font-medium text-brand-hover hover:underline">
              AI settings
            </Link>
          </div>
        }
      />

      {keyProblem && (
        <Card className="border-warn/40 bg-warn-soft/30 p-3.5" role="status" data-testid="workspace-ai-key-banner">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[13px] text-fg">
              <IconWarning className="h-4 w-4 shrink-0 text-warn" aria-hidden />
              <span>
                Your workspace AI key reported an error ({keyProblem}).
                {routing?.fallbackAvailable ? " Falling back to Built-in AI inside the daily meter." : ""}
              </span>
            </div>
            {isAdmin && (
              <Link to={AI_KEY_FIX_PATH} className="text-[12.5px] font-semibold text-brand-hover hover:underline">
                Update key in Settings
              </Link>
            )}
          </div>
        </Card>
      )}

      {aiOff && (
        <Card className="border-warn/40 p-4" role="status" data-testid="ask-ai-off">
          <p className="text-[14px] font-semibold text-fg">Workspace AI is turned off</p>
          <p className="mt-1 text-[13px] text-muted">
            {askState.data?.reason || (isAdmin
              ? "No workspace data is sent to any AI provider while AI is paused."
              : "Ask an admin to turn on AI in Workspace settings.")}
          </p>
          {isAdmin && (
            <Link
              to={AI_KEY_FIX_PATH}
              className="mt-2 inline-flex text-[12.5px] font-semibold text-brand-hover hover:underline"
              data-testid="ask-ai-off-settings"
            >
              Open AI settings
            </Link>
          )}
        </Card>
      )}

      {visibleTabs.length > 0 && (
        <div role="tablist" aria-label="Workspace AI sections" className="flex max-w-full flex-wrap rounded-lg bg-fill p-0.5 sm:inline-flex">
          {visibleTabs.map(([id, label], idx) => (
            <button
              key={id}
              id={`workspace-ai-tab-${id}`}
              role="tab"
              type="button"
              aria-selected={activeTab === id}
              aria-controls={`workspace-ai-panel-${id}`}
              tabIndex={activeTab === id ? 0 : -1}
              onClick={() => selectTab(id)}
              onKeyDown={(e) => onTabKeyDown(e, idx)}
              data-testid={`workspace-ai-tab-${id}`}
              className={cn(
                "min-h-11 grow whitespace-nowrap rounded-md px-3 py-1.5 text-[13px] font-medium transition-colors sm:min-h-9 sm:px-3.5",
                activeTab === id ? "bg-surface text-fg shadow-card" : "text-muted hover:text-fg",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      <div role="tabpanel" id={`workspace-ai-panel-${activeTab}`} aria-labelledby={`workspace-ai-tab-${activeTab}`}>
        {activeTab === "chat" && (
          askState.isError && !askState.data ? (
            <LoadFailure error={askState.error} onRetry={() => void askState.refetch()} />
          ) : (
            <WorkspaceAiChatTab state={askState.data} teamAiOn={teamAiOn} />
          )
        )}

        {activeTab === "library" && <LibraryTab />}
        {activeTab !== "chat" && activeTab !== "library" && (
          teamState.isError && !teamState.data ? (
            <LoadFailure error={teamState.error} onRetry={() => void teamState.refetch()} />
          ) : !teamState.data ? (
            <div className="space-y-2"><Skeleton className="h-16 rounded-xl" /><Skeleton className="h-16 rounded-xl" /></div>
          ) : activeTab === "skills" ? (
            <WorkspaceAiSkillsTab s={teamState.data} />
          ) : activeTab === "memory" ? (
            <WorkspaceAiMemoryTab s={teamState.data} />
          ) : (
            <WorkspaceAiSchedulesTab s={teamState.data} />
          )
        )}
      </div>
    </div>
  );
}
