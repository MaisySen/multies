import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { useConfig } from "@/web/lib/queries";
import { Badge, Card } from "@/web/components/ui/misc";
import { Button } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Textarea } from "@/web/components/ui/input";
import { IconCalendarDays, IconCheck, IconClose, IconReceipt } from "@/web/components/ui/icon";
import { AWAY_KIND_LABEL, type AwayEntry, type AwayKind } from "@/shared/people-r126";

interface PendingExpense {
  id: string;
  supplier: string | null;
  spentOn: string | null;
  totalCents: number | null;
  currency: string;
  category: string | null;
  note: string | null;
  userName?: string | null;
  userEmail?: string | null;
}

function money(cents: number | null, currency: string) {
  if (cents == null) return "Amount unset";
  const val = (cents / 100).toFixed(2);
  return `${currency} ${val}`;
}

export function LeaveApprovalsSection() {
  const cfg = useConfig().data;
  const qc = useQueryClient();
  const [rejecting, setRejecting] = useState<AwayEntry | null>(null);
  const [reason, setReason] = useState("");

  const q = useQuery({
    queryKey: ["people", "away", "pending"],
    enabled: !!cfg?.peopleR126,
    queryFn: async () => (await api.get<{ away: AwayEntry[] }>("/people/away?status=pending")).away,
  });

  const decide = useMutation({
    mutationFn: ({ id, decision, note }: { id: string; decision: "approve" | "reject"; note?: string }) =>
      api.post(`/people/away/${id}/${decision}`, decision === "reject" && note ? { reason: note } : {}),
    onSuccess: (_data, vars) => {
      toast.success(vars.decision === "approve" ? "Leave request approved" : "Leave request rejected");
      setRejecting(null);
      setReason("");
      void qc.invalidateQueries({ queryKey: ["people"] });
      void qc.invalidateQueries({ queryKey: ["space-calendar"] });
    },
    onError: (e) => showError(e),
  });

  const closeReject = () => { setRejecting(null); setReason(""); };

  if (!cfg?.peopleR126) return null;
  const rows = (q.data ?? []).filter((r) => r.canDecide);
  if (!rows.length) return null;

  return (
    <section className="mb-6" data-testid="leave-approvals-section">
      <div className="mb-2 flex items-center gap-2 text-sm font-semibold">
        <IconCalendarDays className="h-4 w-4 text-brand" />
        <span>Leave requests waiting ({rows.length})</span>
      </div>
      <div className="space-y-3">
        {rows.map((a) => (
          <Card key={a.id} className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{a.userName || "Teammate"}</span>
                  <Badge tone="brand">{AWAY_KIND_LABEL[(a.kind ?? "annual") as AwayKind] ?? "Leave"}</Badge>
                </div>
                <div className="mt-1 text-[13px] text-muted">
                  {a.startDate} to {a.endDate}{a.note ? ` · ${a.note}` : ""}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" loading={decide.isPending} onClick={() => decide.mutate({ id: a.id, decision: "approve" })}>
                  <IconCheck className="h-4 w-4" />Approve
                </Button>
                <Button size="sm" variant="ghost" disabled={decide.isPending} onClick={() => { setReason(""); setRejecting(a); }}>
                  <IconClose className="h-4 w-4" />Reject
                </Button>
              </div>
            </div>
          </Card>
        ))}
      </div>

      <Dialog
        open={!!rejecting}
        onClose={closeReject}
        title="Reject leave request?"
        footer={
          <>
            <Button variant="secondary" onClick={closeReject}>Cancel</Button>
            <Button
              variant="danger"
              loading={decide.isPending}
              onClick={() => rejecting && decide.mutate({ id: rejecting.id, decision: "reject", note: reason.trim() })}
            >
              Reject
            </Button>
          </>
        }
      >
        <Field label="Reason (optional)">
          {(p) => <Textarea {...p} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Coverage conflict this week." />}
        </Field>
      </Dialog>
    </section>
  );
}

export function ExpenseApprovalsSection() {
  const cfg = useConfig().data;
  const qc = useQueryClient();
  const [rejecting, setRejecting] = useState<PendingExpense | null>(null);
  const [reason, setReason] = useState("");

  const q = useQuery({
    queryKey: ["expenses", "approve", "submitted"],
    enabled: !!cfg?.expenses,
    queryFn: async () =>
      (await api.get<{ expenses?: PendingExpense[] }>("/expenses?view=approve&status=submitted")).expenses ?? [],
  });

  const decide = useMutation({
    mutationFn: ({ id, decision, note }: { id: string; decision: "approve" | "reject"; note?: string }) =>
      api.post(`/expenses/${id}/${decision}`, decision === "reject" ? { reason: note || "Rejected" } : {}),
    onSuccess: (_data, vars) => {
      toast.success(vars.decision === "approve" ? "Expense approved" : "Expense rejected");
      setRejecting(null);
      setReason("");
      void qc.invalidateQueries({ queryKey: ["expenses"] });
    },
    onError: (e) => showError(e),
  });

  const closeReject = () => { setRejecting(null); setReason(""); };

  if (!cfg?.expenses) return null;
  const rows = q.data ?? [];
  if (!rows.length) return null;

  return (
    <section className="mb-6" data-testid="expense-approvals-section">
      <div className="mb-2 flex items-center gap-2 text-sm font-semibold">
        <IconReceipt className="h-4 w-4 text-brand" />
        <span>Expenses waiting ({rows.length})</span>
      </div>
      <div className="space-y-3">
        {rows.map((e) => (
          <Card key={e.id} className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{e.supplier || "Expense claim"}</span>
                  <Badge tone="brand">{money(e.totalCents, e.currency)}</Badge>
                </div>
                <div className="mt-1 text-[13px] text-muted">
                  {[e.userName || e.userEmail, e.spentOn, e.category, e.note].filter(Boolean).join(" · ")}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" loading={decide.isPending} onClick={() => decide.mutate({ id: e.id, decision: "approve" })}>
                  <IconCheck className="h-4 w-4" />Approve
                </Button>
                <Button size="sm" variant="ghost" disabled={decide.isPending} onClick={() => { setReason(""); setRejecting(e); }}>
                  <IconClose className="h-4 w-4" />Reject
                </Button>
              </div>
            </div>
          </Card>
        ))}
      </div>

      <Dialog
        open={!!rejecting}
        onClose={closeReject}
        title="Reject expense?"
        footer={
          <>
            <Button variant="secondary" onClick={closeReject}>Cancel</Button>
            <Button
              variant="danger"
              loading={decide.isPending}
              onClick={() => rejecting && decide.mutate({ id: rejecting.id, decision: "reject", note: reason.trim() })}
            >
              Reject
            </Button>
          </>
        }
      >
        <Field label="Reason">
          {(p) => <Textarea {...p} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Missing tax invoice receipt." />}
        </Field>
      </Dialog>
    </section>
  );
}
