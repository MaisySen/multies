import { useQuery } from "@tanstack/react-query";
import { api } from "@/web/lib/api";

export type Trigger = "email_received" | "status_changed" | "due_soon" | "task_created" | "assignee_changed" | "due_passed" | "meeting_ended" | "chat_message_posted";
export interface Rule { id: string; name: string; trigger: Trigger; conditions: Record<string, unknown>; action: string; actionConfig: Record<string, unknown>; enabled: boolean; runCount: number; lastRunAt: string | null; lastError: string | null }
interface Recipe extends Omit<Rule, "id" | "enabled" | "runCount" | "lastRunAt" | "lastError"> { key: string }

export function useAutomationRules() {
  return useQuery({
    queryKey: ["automations"],
    queryFn: () => api.get<{ automations: Rule[]; recipes: Recipe[]; usage: { used: number; limit: number } }>("/automations"),
    // Task, chat and mail activity can run rules without a mutation on this page.
    staleTime: 0,
  });
}
