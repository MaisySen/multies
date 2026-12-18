/**
 * M3 (1.10.11): React Query hooks for Goals, Forms, Time and Automations. Answers come from the server each time.
 */
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "./session";
import { usePollWhileVisible } from "./visible";
import { noAccess, notFoundErr } from "./contacts-queries";
import type { TimeEntry } from "@/api/types";
import { weekStart, type AutomationsResponse, type FormResponses, type FormsResponse, type GoalsResponse } from "./m3";

const retry = (k: number, e: unknown) => !noAccess(e) && !notFoundErr(e) && k < 2;
export const m3Keys = { goals: ["goals"] as const, forms: ["forms"] as const, time: ["time", "week"] as const, automations: ["automations"] as const };

export function useGoals() {
  const { transport, mode } = useSession();
  return useQuery({ queryKey: [...m3Keys.goals, mode], retry, networkMode: "always", queryFn: () => transport.request<GoalsResponse>("GET", "/goals") });
}
export function useForms() {
  const { transport, mode } = useSession();
  return useQuery({ queryKey: [...m3Keys.forms, mode], retry, networkMode: "always", queryFn: () => transport.request<FormsResponse>("GET", "/forms") });
}
export function useToggleForm() {
  const { transport, mode } = useSession();
  const client = useQueryClient();
  return useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      transport.request("PATCH", `/forms/${encodeURIComponent(id)}`, { enabled }),
    onSuccess: () => client.invalidateQueries({ queryKey: [...m3Keys.forms, mode] }),
  });
}
export function useFormResponses(id: string | undefined) {
  const { transport, mode } = useSession();
  const interval = usePollWhileVisible(15_000);
  const client = useQueryClient();
  const list = useInfiniteQuery({
    queryKey: [...m3Keys.forms, mode, "response-pages", id ?? ""], enabled: !!id, retry, networkMode: "always",
    initialPageParam: 0,
    queryFn: ({ pageParam }) => transport.request<FormResponses>("GET", `/forms/${encodeURIComponent(id!)}/responses?limit=50&offset=${pageParam}`),
    getNextPageParam: (last, _pages, start) => {
      const offset = start + last.responses.length;
      return last.responses.length && offset < last.total ? offset : undefined;
    },
  });
  const latestId = list.data?.pages[0]?.responses[0]?.id ?? null;
  const enabled = list.data?.pages[0]?.enabled;
  useQuery({
    queryKey: ["form-response-head", mode, id, latestId, enabled],
    enabled: !!id && !!interval && list.isSuccess && list.data.pages.length === 1,
    retry: false, refetchInterval: interval,
    queryFn: async ({ signal }) => {
      const head = await transport.request<{ id: string | null; enabled?: boolean }>("GET", `/forms/${encodeURIComponent(id!)}/response-head`);
      if (!signal.aborted && (head.id !== latestId || (head.enabled !== undefined && head.enabled !== enabled))) {
        await client.invalidateQueries({ queryKey: [...m3Keys.forms, mode] });
      }
      return head;
    },
  });
  return list;
}
export function useWeekTime() {
  const { transport, mode } = useSession();
  return useQuery({ queryKey: [...m3Keys.time, mode], retry, networkMode: "always",
    queryFn: () => transport.request<{ entries: TimeEntry[] }>("GET", `/time?from=${encodeURIComponent(weekStart(Date.now()))}`) });
}
export function useAutomations() {
  const { transport, mode } = useSession();
  return useQuery({ queryKey: [...m3Keys.automations, mode], retry, networkMode: "always", queryFn: () => transport.request<AutomationsResponse>("GET", "/automations") });
}
/** Turns an automation on or off (admins). The switch moves at once and moves back if the server says no. */
export function useToggleAutomation() {
  const { transport, mode } = useSession();
  const qc = useQueryClient();
  const key = [...m3Keys.automations, mode];
  return useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => transport.request("PATCH", `/automations/${encodeURIComponent(id)}`, { enabled }),
    onMutate: async ({ id, enabled }) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<AutomationsResponse>(key);
      qc.setQueryData<AutomationsResponse>(key, (o) => (o ? { ...o, automations: o.automations.map((a) => (a.id === id ? { ...a, enabled } : a)) } : o));
      return { prev };
    },
    onError: (_e, _v, ctx) => { if (ctx?.prev) qc.setQueryData(key, ctx.prev); },
    onSettled: () => { void qc.invalidateQueries({ queryKey: m3Keys.automations }); },
  });
}
