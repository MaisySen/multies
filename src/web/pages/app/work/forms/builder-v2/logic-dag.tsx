/**
 * Logic DAG & Step-Through Simulator for Forms Engine v2.
 * Renders every block as an @xyflow/react node and every logic/jump rule as an animated edge,
 * provides a full rule editor (all/any conditions and actions), and runs
 * evaluateFormGraph live with zero submission quota burn.
 */
import { useMemo, useState, type CSSProperties } from "react";
import {
  Background,
  Controls,
  MarkerType,
  ReactFlow,
  type Edge,
  type Node,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  evaluateFormGraph,
  isInputBlock,
  validateDefinitionV2,
  type FormBlockV2,
  type FormDefinitionV2,
  type LogicAction,
  type LogicCondition,
  type LogicOp,
  type LogicRuleV2,
  type OutcomeRuleV2,
} from "@/shared/form-engine-v2";
import { Button } from "@/web/components/ui/button";
import { Input, Select } from "@/web/components/ui/input";
import { Badge, Card } from "@/web/components/ui/misc";
import {
  IconBranch,
  IconPlay,
  IconPlus,
  IconRefresh,
  IconTrash,
  IconWarning,
} from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";

const LOGIC_OPS: Array<{ value: LogicOp; label: string }> = [
  { value: "equals", label: "equals" },
  { value: "not_equals", label: "does not equal" },
  { value: "contains", label: "contains" },
  { value: "not_contains", label: "does not contain" },
  { value: "gt", label: "greater than" },
  { value: "gte", label: "at least" },
  { value: "lt", label: "less than" },
  { value: "lte", label: "at most" },
  { value: "is_empty", label: "is empty" },
  { value: "is_not_empty", label: "is answered" },
  { value: "in", label: "is one of (comma list)" },
];

const ACTION_TYPES: Array<{ value: LogicAction["type"]; label: string }> = [
  { value: "show_block", label: "Show block" },
  { value: "hide_block", label: "Hide block" },
  { value: "hide_submit", label: "Hide Submit" },
  { value: "require_block", label: "Require block" },
  { value: "hide_choices", label: "Hide choices" },
  { value: "jump_to", label: "Jump to block" },
  { value: "calculate", label: "Calculate variable" },
  { value: "set_outcome", label: "Set outcome" },
  { value: "redirect", label: "Redirect URL" },
];

const CALC_OPS: Array<{ value: "set" | "add" | "subtract" | "multiply" | "divide"; label: string }> = [
  { value: "add", label: "Add" },
  { value: "subtract", label: "Subtract" },
  { value: "set", label: "Set to" },
  { value: "multiply", label: "Multiply by" },
  { value: "divide", label: "Divide by" },
];

function defaultAction(type: LogicAction["type"], blocks: FormBlockV2[], outcomes: OutcomeRuleV2[]): LogicAction {
  const firstId = blocks[0]?.id ?? "";
  const lastId = blocks[blocks.length - 1]?.id ?? firstId;
  switch (type) {
    case "hide_submit":
      return { type };
    case "show_block":
      return { type: "show_block", blockId: lastId };
    case "hide_block":
      return { type: "hide_block", blockId: lastId };
    case "require_block":
      return { type: "require_block", blockId: lastId };
    case "hide_choices": {
      const choiceBlock = blocks.find((b) => (b.options?.length ?? 0) > 0);
      return { type: "hide_choices", blockId: choiceBlock?.id ?? lastId, optionIds: [] };
    }
    case "jump_to":
      return { type: "jump_to", targetBlockId: lastId };
    case "calculate":
      return { type: "calculate", variable: "score", op: "add", value: 10 };
    case "set_outcome":
      return { type: "set_outcome", outcomeId: outcomes[0]?.id ?? "" };
    case "redirect":
      return { type: "redirect", url: "https://example.com/thank-you" };
  }
}

function actionLabel(act: LogicAction): string {
  switch (act.type) {
    case "hide_submit":
      return "hide Submit";
    case "show_block":
      return "show";
    case "hide_block":
      return "hide";
    case "require_block":
      return "require";
    case "hide_choices":
      return "hide choices";
    case "jump_to":
      return "jump";
    case "calculate":
      return `${act.variable} ${act.op} ${act.value}`;
    case "set_outcome":
      return `outcome: ${act.outcomeId}`;
    case "redirect":
      return "redirect";
  }
}

export function LogicDagSimulator({
  definition,
  onChange,
}: {
  definition: FormDefinitionV2;
  onChange: (next: FormDefinitionV2) => void;
}) {
  const [draftRule, setDraftRule] = useState<LogicRuleV2 | null>(null);
  const [simAnswers, setSimAnswers] = useState<Record<string, unknown>>({});
  const [simHiddenRows, setSimHiddenRows] = useState<Array<{ key: string; value: string }>>(() => {
    const hiddenBlocks = definition.blocks.filter((b) => b.type === "hidden" && b.hiddenKey);
    return hiddenBlocks.length
      ? hiddenBlocks.map((b) => ({ key: b.hiddenKey!, value: "" }))
      : [{ key: "utm_source", value: "" }];
  });

  const simHidden = useMemo(() => {
    const out: Record<string, string> = {};
    for (const row of simHiddenRows) {
      const k = row.key.trim();
      if (k && row.value !== "") out[k] = row.value;
    }
    return out;
  }, [simHiddenRows]);

  const evalResult = useMemo(
    () => evaluateFormGraph(definition, simAnswers, simHidden, { validateRequired: false }),
    [definition, simAnswers, simHidden],
  );

  const issues = useMemo(() => validateDefinitionV2(definition, { forPublish: false }), [definition]);

  const visibleSet = useMemo(() => new Set(evalResult.visibleBlockIds), [evalResult.visibleBlockIds]);
  const requiredSet = useMemo(() => new Set(evalResult.requiredBlockIds), [evalResult.requiredBlockIds]);

  const { nodes, edges } = useMemo(() => {
    const nextNodes: Node[] = [];
    const nextEdges: Edge[] = [];
    const blockIds = new Set(definition.blocks.map((b) => b.id));

    definition.blocks.forEach((b, idx) => {
      const col = idx % 3;
      const row = Math.floor(idx / 3);
      const isVisible = visibleSet.has(b.id);
      const isReq = requiredSet.has(b.id);
      const ans = simAnswers[b.id];
      const hasAns = ans !== undefined && ans !== null && ans !== "" && !(Array.isArray(ans) && ans.length === 0);

      nextNodes.push({
        id: b.id,
        position: { x: col * 280 + 32, y: row * 140 + 32 },
        data: {
          label: (
            <div className="text-left">
              <div className="flex items-center justify-between gap-2 text-[10px] uppercase tracking-wide opacity-75">
                <span>
                  #{idx + 1} · {b.type}
                </span>
                <span>{isVisible ? (isReq ? "Required" : "Visible") : "Skipped"}</span>
              </div>
              <div className="mt-0.5 truncate text-xs font-semibold">{b.label || b.id}</div>
              {hasAns && (
                <div className="mt-1 truncate rounded bg-black/10 px-1.5 py-0.5 text-[10px]">
                  {Array.isArray(ans) ? ans.join(", ") : String(ans)}
                </div>
              )}
            </div>
          ),
        },
        style: {
          width: 230,
          borderRadius: 16,
          padding: 12,
          borderWidth: isVisible ? 1.5 : 1,
          borderStyle: isVisible ? "solid" : "dashed",
          borderColor: isVisible ? (hasAns ? "#17692C" : "#2563EB") : "rgba(20,21,24,0.16)",
          background: isVisible ? "#ffffff" : "#f3f1ec",
          color: isVisible ? "#141518" : "#767880",
          boxShadow: isVisible ? "0 1px 2px rgba(20,21,24,0.04), 0 8px 24px -8px rgba(20,21,24,0.08)" : "none",
          opacity: isVisible ? 1 : 0.7,
        },
      });

      if (idx > 0) {
        const prev = definition.blocks[idx - 1];
        nextEdges.push({
          id: `seq_${prev.id}_${b.id}`,
          source: prev.id,
          target: b.id,
          type: "smoothstep",
          style: { stroke: "#cbd5e1", strokeWidth: 1.5 },
          markerEnd: { type: MarkerType.ArrowClosed, color: "#cbd5e1" },
        });
      }
    });

    // Outcome nodes
    const outcomeBaseY = Math.ceil(definition.blocks.length / 3) * 140 + 56;
    (definition.outcomes ?? []).forEach((o, idx) => {
      const active = evalResult.outcome?.id === o.id;
      nextNodes.push({
        id: `outcome_${o.id}`,
        position: { x: idx * 280 + 32, y: outcomeBaseY },
        data: {
          label: (
            <div className="text-left">
              <div className="text-[10px] font-semibold uppercase tracking-wide opacity-75">
                Outcome {active ? "(Active)" : ""}
              </div>
              <div className="mt-0.5 truncate text-xs font-semibold">{o.title || o.id}</div>
            </div>
          ),
        },
        style: {
          width: 220,
          borderRadius: 10,
          padding: 10,
          borderWidth: 2,
          borderColor: active ? "#7c3aed" : "#c4b5fd",
          background: active ? "#f5f3ff" : "#ffffff",
          color: "#1e1b4b",
        },
      });
    });

    // Logic & jump animated edges
    (definition.logic ?? []).forEach((rule, rIdx) => {
      const sourceBlockId =
        rule.conditions.find((c) => blockIds.has(c.source))?.source ?? definition.blocks[0]?.id;
      if (!sourceBlockId) return;

      rule.actions.forEach((act, aIdx) => {
        let targetId: string | null = null;
        let color = "#2563eb";
        if (act.type === "jump_to" && blockIds.has(act.targetBlockId)) {
          targetId = act.targetBlockId;
          color = "#ea580c";
        } else if (
          (act.type === "show_block" || act.type === "hide_block" || act.type === "require_block" || act.type === "hide_choices") &&
          blockIds.has(act.blockId)
        ) {
          targetId = act.blockId;
          color = act.type === "hide_block" ? "#dc2626" : act.type === "show_block" ? "#16a34a" : "#2563eb";
        } else if (act.type === "set_outcome" && (definition.outcomes ?? []).some((o) => o.id === act.outcomeId)) {
          targetId = `outcome_${act.outcomeId}`;
          color = "#7c3aed";
        }

        if (targetId && targetId !== sourceBlockId) {
          nextEdges.push({
            id: `logic_${rule.id}_${rIdx}_${aIdx}`,
            source: sourceBlockId,
            target: targetId,
            animated: true,
            label: actionLabel(act),
            style: { stroke: color, strokeWidth: 2 },
            labelStyle: { fontSize: 10, fontWeight: 600, fill: color },
            markerEnd: { type: MarkerType.ArrowClosed, color },
          });
        }
      });
    });

    return { nodes: nextNodes, edges: nextEdges };
  }, [definition, evalResult.outcome?.id, requiredSet, simAnswers, visibleSet]);

  const sourceOptions = useMemo(() => {
    const list: Array<{ value: string; label: string }> = [];
    for (const b of definition.blocks) {
      if (b.type === "hidden" && b.hiddenKey) {
        list.push({ value: `hidden:${b.hiddenKey}`, label: `Hidden: ${b.hiddenKey}` });
      } else if (isInputBlock(b.type)) {
        list.push({ value: b.id, label: `Block: ${b.label || b.id}` });
      }
    }
    const varNames = new Set<string>(["score", "price_cents", ...Object.keys(definition.variables ?? {})]);
    for (const v of varNames) {
      list.push({ value: `var:${v}`, label: `Variable: ${v}` });
    }
    return list;
  }, [definition.blocks, definition.variables]);

  const addRule = () => {
    const firstSource = sourceOptions[0]?.value ?? definition.blocks[0]?.id ?? "var:score";
    const rule: LogicRuleV2 = {
      id: `rule_${Date.now().toString(36)}`,
      match: "all",
      conditions: [{ source: firstSource, op: "equals", value: "" }],
      actions: [{ type: "show_block", blockId: "" }],
    };
    setDraftRule(rule);
  };

  const savedRules = definition.logic ?? [];
  const rules = draftRule ? [...savedRules, draftRule] : savedRules;
  const draftReady = draftRule && draftRule.conditions.length > 0 && draftRule.actions.length > 0
    && draftRule.conditions.every((condition) => {
      if (!sourceOptions.some((option) => option.value === condition.source)) return false;
      if (condition.op === "is_empty" || condition.op === "is_not_empty") return true;
      if (Array.isArray(condition.value)) return condition.value.some((value) => String(value).trim() !== "");
      return condition.value !== undefined && condition.value !== null && String(condition.value).trim() !== "";
    })
    && draftRule.actions.every((action) => {
      if (action.type === "show_block" || action.type === "hide_block" || action.type === "require_block") return definition.blocks.some((block) => block.id === action.blockId);
      if (action.type === "hide_choices") return definition.blocks.some((block) => block.id === action.blockId && action.optionIds.length && action.optionIds.every((id) => block.options?.some((option) => option.id === id)));
      if (action.type === "jump_to") return definition.blocks.some((block) => block.id === action.targetBlockId);
      if (action.type === "set_outcome") return definition.outcomes.some((outcome) => outcome.id === action.outcomeId);
      if (action.type === "redirect") {
        try { return ["https:", "http:"].includes(new URL(action.url).protocol); } catch { return false; }
      }
      if (action.type === "calculate") return !!action.variable.trim() && Number.isFinite(action.value);
      return true;
    });
  const draftIssue = draftRule ? validateDefinitionV2({ ...definition, logic: rules }, { forPublish: false })
    .find((issue) => issue.ruleId === draftRule.id) : undefined;
  const saveNewRule = () => {
    if (!draftRule || !draftReady || draftIssue) return;
    onChange({ ...definition, logic: rules });
    setDraftRule(null);
  };

  const updateRule = (ruleId: string, patch: Partial<LogicRuleV2>) => {
    if (draftRule?.id === ruleId) { setDraftRule({ ...draftRule, ...patch }); return; }
    onChange({
      ...definition,
      logic: (definition.logic ?? []).map((r) => (r.id === ruleId ? { ...r, ...patch } : r)),
    });
  };

  const deleteRule = (ruleId: string) => {
    if (draftRule?.id === ruleId) { setDraftRule(null); return; }
    onChange({
      ...definition,
      logic: (definition.logic ?? []).filter((r) => r.id !== ruleId),
    });
  };

  const updateCondition = (rule: LogicRuleV2, cIdx: number, patch: Partial<LogicCondition>) => {
    updateRule(rule.id, {
      conditions: rule.conditions.map((c, i) => (i === cIdx ? { ...c, ...patch } : c)),
    });
  };

  const updateAction = (rule: LogicRuleV2, aIdx: number, nextAct: LogicAction) => {
    updateRule(rule.id, {
      actions: rule.actions.map((a, i) => (i === aIdx ? nextAct : a)),
    });
  };

  const addOutcome = () => {
    const id = `outcome_${(definition.outcomes?.length ?? 0) + 1}`;
    onChange({
      ...definition,
      outcomes: [
        ...(definition.outcomes ?? []),
        { id, title: `Outcome ${(definition.outcomes?.length ?? 0) + 1}`, minScore: 0 },
      ],
    });
  };

  const updateOutcome = (id: string, patch: Partial<OutcomeRuleV2>) => {
    onChange({
      ...definition,
      outcomes: (definition.outcomes ?? []).map((o) => (o.id === id ? { ...o, ...patch } : o)),
    });
  };

  const removeOutcome = (id: string) => {
    onChange({
      ...definition,
      outcomes: (definition.outcomes ?? []).filter((o) => o.id !== id),
    });
  };

  const resetSimulation = () => {
    setSimAnswers({});
    setSimHiddenRows((rows) => rows.map((r) => ({ ...r, value: "" })));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto bg-[var(--studio-bg)] p-5 sm:p-6" data-testid="logic-dag-simulator">
      {issues.length > 0 && (
        <div
          role="alert"
          className="rounded-xl border border-bad/30 bg-bad-soft px-4 py-3 text-xs text-bad"
          data-testid="dag-validation-issues"
        >
          <div className="flex items-center gap-1.5 font-semibold">
            <IconWarning className="h-4 w-4" />
            <span>Graph validation warnings ({issues.length})</span>
          </div>
          <ul className="mt-1 list-disc pl-5">
            {issues.map((iss, idx) => (
              <li key={`${iss.code}_${idx}`}>{iss.message}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Top Row: Visual DAG (Dot-Grid, No MiniMap, No Attribution Watermark) + Step-Through Simulator */}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_372px]">
        <Card className="overflow-hidden rounded-2xl border-line shadow-card">
          <div className="flex items-center justify-between border-b border-line bg-surface px-4 py-3 text-xs">
            <div className="flex items-center gap-2 font-semibold text-fg">
              <IconBranch className="h-4 w-4 text-brand-hover" />
              <span>Logic &amp; Jump Graph</span>
              <span className="rounded-full bg-ok-soft px-2 py-0.5 text-[10.5px] font-medium text-ok">
                {issues.length === 0 ? "0 cycles" : `${issues.length} warnings`} · {definition.logic.length} rules
              </span>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-muted">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-brand" /> Visible
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-subtle" /> Skipped
              </span>
            </div>
          </div>
          <div
            className="studio-dot-grid h-[460px] w-full"
            style={
              {
                "--xy-controls-button-background-color": "var(--color-surface)",
                "--xy-controls-button-background-color-hover": "var(--color-hover)",
                "--xy-controls-button-color": "var(--color-fg)",
                "--xy-controls-button-color-hover": "var(--color-fg)",
                "--xy-controls-button-border-color": "var(--color-line-strong)",
              } as unknown as CSSProperties
            }
          >
            <ReactFlow
              nodes={nodes}
              edges={edges}
              fitView
              fitViewOptions={{ padding: 0.2 }}
              proOptions={{ hideAttribution: true }}
              nodesDraggable={false}
              nodesConnectable={false}
              className="[&_.react-flow__controls]:!overflow-hidden [&_.react-flow__controls]:!rounded-xl [&_.react-flow__controls]:!border [&_.react-flow__controls]:!border-line [&_.react-flow__controls]:!bg-surface [&_.react-flow__controls]:!shadow-card [&_.react-flow__controls-button]:!border-line [&_.react-flow__controls-button]:!bg-surface [&_.react-flow__controls-button]:!text-fg [&_.react-flow__controls-button_svg]:!fill-current [&_.react-flow__controls-button:hover]:!bg-hover"
            >
              <Background gap={24} size={1} color="transparent" />
              <Controls showInteractive={false} />
            </ReactFlow>
          </div>
        </Card>

        {/* Step-Through Simulator */}
        <Card className="flex flex-col rounded-2xl border-line bg-[var(--studio-rail)] p-4 shadow-card" data-testid="step-through-simulator">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <IconPlay className="h-4 w-4 text-brand-hover" />
              <h3 className="text-sm font-semibold text-fg">Step-through simulator</h3>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="rounded-full bg-ok-soft px-2 py-0.5 text-[10.5px] font-semibold text-ok">
                Zero quota burn
              </span>
              <Button size="sm" variant="ghost" onClick={resetSimulation} className="h-7 px-2 text-xs">
                <IconRefresh className="h-3.5 w-3.5" />
                Reset
              </Button>
            </div>
          </div>
          <p className="mt-1 text-[11.5px] text-muted">
            Try different answers here. No responses will be recorded.
          </p>

          {/* Computed Live Outputs */}
          <div className="mt-3 space-y-2 rounded-lg border border-line bg-elevated/60 p-3 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone="brand">Score: {evalResult.score}</Badge>
              <Badge tone="ok">Price: {(evalResult.priceCents / 100).toFixed(2)}</Badge>
              <Badge tone="neutral">
                Visible: {evalResult.visibleBlockIds.length}/{definition.blocks.length}
              </Badge>
            </div>
            {definition.logic.some(r => r.actions.some(a => a.type === "hide_submit")) && (
              <p role="status" className="break-words" data-testid="simulate-submit">
                {evalResult.submissionBlock ? <>Submit hidden · {evalResult.submissionBlock.message}</> : "Submit visible"}
              </p>
            )}
            {Object.entries(evalResult.variables).filter(([k]) => k !== "score" && k !== "price_cents").length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {Object.entries(evalResult.variables)
                  .filter(([k]) => k !== "score" && k !== "price_cents")
                  .map(([k, v]) => (
                    <code key={k} className="rounded bg-fill px-1.5 py-0.5 text-[11px]">
                      {k}={v}
                    </code>
                  ))}
              </div>
            )}
            <div className="border-t border-line pt-2">
              <div className="text-[11px] text-muted">
                Outcome:{" "}
                <span className="font-semibold text-fg">
                  {evalResult.outcome ? evalResult.outcome.title : "None matched"}
                </span>
              </div>
              {evalResult.redirectUrl && (
                <div className="mt-0.5 truncate text-[11px] text-brand-hover">
                  Redirect: {evalResult.redirectUrl}
                </div>
              )}
            </div>
          </div>

          {/* Sample Answers */}
          <div className="mt-3 max-h-[260px] flex-1 space-y-2.5 overflow-y-auto pr-1">
            {definition.blocks
              .filter((b) => isInputBlock(b.type) && b.type !== "hidden")
              .map((b) => {
                const isVis = visibleSet.has(b.id);
                const hiddenOpts = new Set(evalResult.hiddenChoices[b.id] ?? []);
                const currentVal = simAnswers[b.id];
                return (
                  <div
                    key={b.id}
                    className={cn(
                      "rounded-lg border p-2 text-xs transition-opacity",
                      isVis ? "border-line bg-surface" : "border-dashed border-line bg-elevated/40 opacity-55",
                    )}
                  >
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-fg">{b.label || b.id}</span>
                      <span className="shrink-0 text-[10px] text-subtle">{isVis ? "Visible" : "Skipped"}</span>
                    </div>
                    {b.options?.length ? (
                      <Select
                        aria-label={`Simulate ${b.label || b.id}`}
                        value={String(currentVal ?? "")}
                        onChange={(e) => setSimAnswers((prev) => ({ ...prev, [b.id]: e.target.value }))}
                        className="h-8 text-xs"
                      >
                        <option value="">No answer</option>
                        {b.options
                          .filter((o) => !hiddenOpts.has(o.id))
                          .map((o) => (
                            <option key={o.id} value={o.value ?? o.id}>
                              {o.label}
                              {typeof o.score === "number" ? ` (+${o.score} pts)` : ""}
                              {typeof o.priceCents === "number" ? ` ($${(o.priceCents / 100).toFixed(2)})` : ""}
                            </option>
                          ))}
                      </Select>
                    ) : b.type === "yes_no" || b.type === "checkbox" ? (
                      <Select
                        aria-label={`Simulate ${b.label || b.id}`}
                        value={String(currentVal ?? "")}
                        onChange={(e) =>
                          setSimAnswers((prev) => ({
                            ...prev,
                            [b.id]: e.target.value === "" ? undefined : e.target.value === "true",
                          }))
                        }
                        className="h-8 text-xs"
                      >
                        <option value="">Unset</option>
                        <option value="true">Yes / Checked</option>
                        <option value="false">No / Unchecked</option>
                      </Select>
                    ) : (
                      <Input
                        aria-label={`Simulate ${b.label || b.id}`}
                        type={
                          b.type === "number" || b.type === "currency" || b.type === "rating" || b.type === "nps" || b.type === "opinion_scale"
                            ? "number"
                            : "text"
                        }
                        value={String(currentVal ?? "")}
                        onChange={(e) => setSimAnswers((prev) => ({ ...prev, [b.id]: e.target.value }))}
                        placeholder="Type sample answer..."
                        className="h-8 text-xs"
                      />
                    )}
                  </div>
                );
              })}

            {/* Hidden Params */}
            <div className="border-t border-line pt-2.5">
              <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-muted">
                <span>Hidden URL params</span>
                <button
                  type="button"
                  onClick={() => setSimHiddenRows((r) => [...r, { key: "", value: "" }])}
                  className="text-brand-hover hover:underline"
                >
                  + Add param
                </button>
              </div>
              <div className="space-y-1.5">
                {simHiddenRows.map((row, idx) => (
                  <div key={idx} className="grid grid-cols-1 gap-1.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
                    <Input
                      value={row.key}
                      onChange={(e) =>
                        setSimHiddenRows((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, key: e.target.value } : x)),
                        )
                      }
                      placeholder="key"
                      className="h-7 font-mono text-xs"
                    />
                    <Input
                      value={row.value}
                      onChange={(e) =>
                        setSimHiddenRows((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, value: e.target.value } : x)),
                        )
                      }
                      placeholder="value"
                      className="h-7 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => setSimHiddenRows((prev) => prev.filter((_, i) => i !== idx))}
                      className="inline-flex h-7 w-7 items-center justify-center rounded text-subtle hover:text-bad"
                      aria-label="Remove hidden param"
                    >
                      <IconTrash className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </Card>
      </div>

      {/* Bottom Row: Logic Rule Editor & Outcomes */}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Card className="p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">Logic rules</h3>
              <p className="text-xs text-muted">
                Branch visibility, jump forward, hide choices, calculate variables, or pick outcomes.
              </p>
            </div>
            <Button size="sm" onClick={addRule} disabled={definition.blocks.length === 0 || !!draftRule} data-testid="add-logic-rule-btn">
              <IconPlus className="h-3.5 w-3.5" />
              Add rule
            </Button>
          </div>

          {rules.length === 0 ? (
            <p className="rounded-lg border border-dashed border-line py-6 text-center text-xs text-muted">
              No logic rules yet. Add a rule to conditionally show, hide, jump, or calculate scores.
            </p>
          ) : (
            <div className="space-y-3">
              {rules.map((rule, rIdx) => (
                <div
                  key={rule.id}
                  className="space-y-2.5 rounded-xl border border-line bg-elevated/40 p-3"
                  data-testid={`logic-rule-${rule.id}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-semibold text-fg">{draftRule?.id === rule.id ? "New rule · Unsaved" : `Rule ${rIdx + 1}`}</span>
                      <span className="text-muted">When</span>
                      <Select
                        aria-label="Rule match mode"
                        value={rule.match}
                        onChange={(e) => updateRule(rule.id, { match: e.target.value as "all" | "any" })}
                        className="h-7 w-auto text-xs"
                      >
                        <option value="all">ALL conditions match</option>
                        <option value="any">ANY condition matches</option>
                      </Select>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs text-bad"
                      onClick={() => deleteRule(rule.id)}
                    >
                      <IconTrash className="h-3.5 w-3.5" />
                      {draftRule?.id === rule.id ? "Discard" : "Delete"}
                    </Button>
                  </div>

                  {/* Conditions */}
                  <div className="space-y-1.5">
                    {rule.conditions.map((cond, cIdx) => {
                      const valueless = cond.op === "is_empty" || cond.op === "is_not_empty";
                      const sourceBlock = definition.blocks.find((b) => b.id === cond.source || b.ref === cond.source);
                      const choiceOptions = sourceBlock?.options ?? [];
                      const isYesNo = sourceBlock?.type === "yes_no";
                      const currentValStr = Array.isArray(cond.value) ? cond.value.join(", ") : String(cond.value ?? "");
                      const currentInList = Array.isArray(cond.value)
                        ? cond.value.map(String)
                        : currentValStr
                          ? currentValStr.split(",").map((s) => s.trim()).filter(Boolean)
                          : [];
                      return (
                        <div key={cIdx} className="grid grid-cols-1 items-center gap-1.5 sm:grid-cols-[minmax(0,1fr)_140px_minmax(0,1fr)_auto]">
                          <Select
                            aria-label="Condition source"
                            value={cond.source}
                            onChange={(e) => updateCondition(rule, cIdx, { source: e.target.value, value: "" })}
                            className="h-8 text-xs"
                          >
                            {sourceOptions.map((s) => (
                              <option key={s.value} value={s.value}>
                                {s.label}
                              </option>
                            ))}
                          </Select>
                          <Select
                            aria-label="Condition operator"
                            value={cond.op}
                            onChange={(e) => updateCondition(rule, cIdx, { op: e.target.value as LogicOp })}
                            className="h-8 text-xs"
                          >
                            {LOGIC_OPS.map((op) => (
                              <option key={op.value} value={op.value}>
                                {op.label}
                              </option>
                            ))}
                          </Select>
                          {valueless ? (
                            <span className="text-xs text-subtle">No value needed</span>
                          ) : isYesNo ? (
                            <Select
                              aria-label="Condition value"
                              value={currentValStr}
                              onChange={(e) => updateCondition(rule, cIdx, { value: e.target.value })}
                              className="h-8 text-xs"
                            >
                              <option value="">Choose...</option>
                              <option value="true">Yes</option>
                              <option value="false">No</option>
                            </Select>
                          ) : choiceOptions.length > 0 && cond.op === "in" ? (
                            <div className="flex flex-wrap gap-1.5 rounded-md border border-line bg-surface px-2 py-1">
                              {choiceOptions.map((opt) => {
                                const optVal = opt.value || opt.id;
                                const checked = currentInList.includes(optVal) || currentInList.includes(opt.label);
                                return (
                                  <label key={opt.id} className="inline-flex items-center gap-1 text-[11px] text-fg">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={(e) => {
                                        const next = e.target.checked
                                          ? [...new Set([...currentInList, optVal])]
                                          : currentInList.filter((v) => v !== optVal && v !== opt.label);
                                        updateCondition(rule, cIdx, { value: next });
                                      }}
                                    />
                                    <span>{opt.label}</span>
                                  </label>
                                );
                              })}
                            </div>
                          ) : choiceOptions.length > 0 ? (
                            <Select
                              aria-label="Condition value"
                              value={currentValStr}
                              onChange={(e) => updateCondition(rule, cIdx, { value: e.target.value })}
                              className="h-8 text-xs"
                            >
                              <option value="">Select option...</option>
                              {choiceOptions.map((opt) => {
                                const optVal = opt.value || opt.id;
                                return (
                                  <option key={opt.id} value={optVal}>
                                    {opt.label}
                                  </option>
                                );
                              })}
                            </Select>
                          ) : (
                            <Input
                              aria-label="Condition value"
                              value={currentValStr}
                              onChange={(e) =>
                                updateCondition(rule, cIdx, {
                                  value:
                                    cond.op === "in"
                                      ? e.target.value.split(",").map((s) => s.trim()).filter(Boolean)
                                      : e.target.value,
                                })
                              }
                              placeholder="Value..."
                              className="h-8 text-xs"
                            />
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              updateRule(rule.id, {
                                conditions: rule.conditions.filter((_, i) => i !== cIdx),
                              })
                            }
                            className="inline-flex h-7 w-7 items-center justify-center rounded text-subtle hover:text-bad"
                            disabled={rule.conditions.length <= 1}
                            aria-label="Remove condition"
                          >
                            <IconTrash className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      );
                    })}
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs"
                      onClick={() =>
                        updateRule(rule.id, {
                          conditions: [
                            ...rule.conditions,
                            { source: sourceOptions[0]?.value ?? "var:score", op: "equals", value: "" },
                          ],
                        })
                      }
                    >
                      <IconPlus className="h-3.5 w-3.5" />
                      Add condition
                    </Button>
                  </div>

                  {/* Actions */}
                  <div className="space-y-1.5 border-t border-line pt-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-subtle">Then do</div>
                    {rule.actions.map((act, aIdx) => (
                      <div key={aIdx} className="flex flex-wrap items-center gap-1.5">
                        <Select
                          aria-label="Action type"
                          value={act.type}
                          onChange={(e) =>
                            updateAction(
                              rule,
                              aIdx,
                              defaultAction(
                                e.target.value as LogicAction["type"],
                                definition.blocks,
                                definition.outcomes ?? [],
                              ),
                            )
                          }
                          className="h-8 w-40 text-xs"
                        >
                          {ACTION_TYPES.map((t) => (
                            <option key={t.value} value={t.value}>
                              {t.label}
                            </option>
                          ))}
                        </Select>

                        {act.type === "hide_submit" && (
                          <label className="min-w-0 basis-full space-y-1 text-xs">
                            <span>Explain how to continue</span>
                            <Input
                              value={act.message ?? ""}
                              placeholder="This form can’t be submitted with the current answers."
                              maxLength={240}
                              onChange={e => updateAction(rule, aIdx, { ...act, message: e.target.value })}
                            />
                            <span className="block text-muted">Replaces Submit while this rule matches. Changing the answer restores the button.</span>
                          </label>
                        )}
                        {(act.type === "show_block" || act.type === "hide_block" || act.type === "require_block") && (
                          <Select
                            aria-label="Target block"
                            value={act.blockId}
                            onChange={(e) => updateAction(rule, aIdx, { ...act, blockId: e.target.value })}
                            className="h-8 min-w-[160px] flex-1 text-xs"
                          >
                            <option value="">Choose a block</option>
                            {definition.blocks.map((b) => (
                              <option key={b.id} value={b.id}>
                                {b.label || b.id}
                              </option>
                            ))}
                          </Select>
                        )}

                        {act.type === "jump_to" && (
                          <Select
                            aria-label="Jump target block"
                            value={act.targetBlockId}
                            onChange={(e) => updateAction(rule, aIdx, { type: "jump_to", targetBlockId: e.target.value })}
                            className="h-8 min-w-[160px] flex-1 text-xs"
                          >
                            {definition.blocks.map((b) => (
                              <option key={b.id} value={b.id}>
                                {b.label || b.id}
                              </option>
                            ))}
                          </Select>
                        )}

                        {act.type === "hide_choices" && (() => {
                          const targetChoiceBlock = definition.blocks.find((b) => b.id === act.blockId);
                          const blockOpts = targetChoiceBlock?.options ?? [];
                          return (
                            <>
                              <Select
                                aria-label="Choice block"
                                value={act.blockId}
                                onChange={(e) =>
                                  updateAction(rule, aIdx, { type: "hide_choices", blockId: e.target.value, optionIds: [] })
                                }
                                className="h-8 w-44 text-xs"
                              >
                                {definition.blocks
                                  .filter((b) => (b.options?.length ?? 0) > 0)
                                  .map((b) => (
                                    <option key={b.id} value={b.id}>
                                      {b.label || b.id}
                                    </option>
                                  ))}
                              </Select>
                              {blockOpts.length > 0 ? (
                                <div className="flex min-w-[160px] flex-1 flex-wrap items-center gap-2 rounded-md border border-line bg-surface px-2.5 py-1.5">
                                  {blockOpts.map((opt) => {
                                    const checked = act.optionIds.includes(opt.id);
                                    return (
                                      <label
                                        key={opt.id}
                                        className="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] text-fg"
                                      >
                                        <input
                                          type="checkbox"
                                          checked={checked}
                                          onChange={(e) => {
                                            const nextIds = e.target.checked
                                              ? [...new Set([...act.optionIds, opt.id])]
                                              : act.optionIds.filter((id) => id !== opt.id);
                                            updateAction(rule, aIdx, { ...act, optionIds: nextIds });
                                          }}
                                        />
                                        <span>{opt.label || opt.id}</span>
                                      </label>
                                    );
                                  })}
                                </div>
                              ) : (
                                <span className="text-xs text-subtle">No options on selected block</span>
                              )}
                            </>
                          );
                        })()}

                        {act.type === "calculate" && (
                          <>
                            <Input
                              aria-label="Variable name"
                              value={act.variable}
                              onChange={(e) => updateAction(rule, aIdx, { ...act, variable: e.target.value.trim() || "score" })}
                              placeholder="score"
                              className="h-8 w-28 font-mono text-xs"
                            />
                            <Select
                              aria-label="Calculation operation"
                              value={act.op}
                              onChange={(e) =>
                                updateAction(rule, aIdx, {
                                  ...act,
                                  op: e.target.value as "set" | "add" | "subtract" | "multiply" | "divide",
                                })
                              }
                              className="h-8 w-28 text-xs"
                            >
                              {CALC_OPS.map((op) => (
                                <option key={op.value} value={op.value}>
                                  {op.label}
                                </option>
                              ))}
                            </Select>
                            <Input
                              aria-label="Calculation value"
                              type="number"
                              value={act.value}
                              onChange={(e) => updateAction(rule, aIdx, { ...act, value: Number(e.target.value) || 0 })}
                              className="h-8 w-24 text-xs tabular-nums"
                            />
                          </>
                        )}

                        {act.type === "set_outcome" && (
                          <Select
                            aria-label="Outcome"
                            value={act.outcomeId}
                            onChange={(e) => updateAction(rule, aIdx, { type: "set_outcome", outcomeId: e.target.value })}
                            className="h-8 min-w-[160px] flex-1 text-xs"
                          >
                            <option value="">Choose outcome</option>
                            {(definition.outcomes ?? []).map((o) => (
                              <option key={o.id} value={o.id}>
                                {o.title || o.id}
                              </option>
                            ))}
                          </Select>
                        )}

                        {act.type === "redirect" && (
                          <Input
                            aria-label="Redirect URL"
                            value={act.url}
                            onChange={(e) => updateAction(rule, aIdx, { type: "redirect", url: e.target.value })}
                            placeholder="https://..."
                            className="h-8 min-w-[180px] flex-1 text-xs"
                          />
                        )}

                        <button
                          type="button"
                          onClick={() =>
                            updateRule(rule.id, { actions: rule.actions.filter((_, i) => i !== aIdx) })
                          }
                          className="inline-flex h-7 w-7 items-center justify-center rounded text-subtle hover:text-bad"
                          disabled={rule.actions.length <= 1}
                          aria-label="Remove action"
                        >
                          <IconTrash className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs"
                      onClick={() =>
                        updateRule(rule.id, {
                          actions: [
                            ...rule.actions,
                            defaultAction("calculate", definition.blocks, definition.outcomes ?? []),
                          ],
                        })
                      }
                    >
                      <IconPlus className="h-3.5 w-3.5" />
                      Add action
                    </Button>
                  </div>
                  {draftRule?.id === rule.id && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2">
                    <p className="text-xs text-muted">{draftIssue?.message ?? (draftReady ? "Ready to add to the form draft." : "Complete a condition and choose what it should do.")}</p>
                    <Button size="sm" disabled={!draftReady || !!draftIssue} onClick={saveNewRule}>Save rule</Button>
                  </div>}
                </div>
              ))}
            </div>
          )}
        </Card>

        {/* Quiz / Routing Outcomes */}
        <Card className="p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">Outcomes</h3>
              <p className="text-xs text-muted">Matched by rule or score band.</p>
            </div>
            <Button size="sm" variant="secondary" onClick={addOutcome}>
              <IconPlus className="h-3.5 w-3.5" />
              Add
            </Button>
          </div>
          {(definition.outcomes ?? []).length === 0 ? (
            <p className="text-xs text-muted">No outcomes configured yet.</p>
          ) : (
            <div className="space-y-2.5">
              {definition.outcomes.map((o) => (
                <div key={o.id} className="space-y-1.5 rounded-lg border border-line p-2.5 text-xs">
                  <div className="flex items-center gap-1.5">
                    <Input
                      value={o.title}
                      onChange={(e) => updateOutcome(o.id, { title: e.target.value })}
                      placeholder="Outcome title"
                      className="h-8 flex-1 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => removeOutcome(o.id)}
                      className="inline-flex h-7 w-7 items-center justify-center rounded text-subtle hover:text-bad"
                      aria-label="Remove outcome"
                    >
                      <IconTrash className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <Input
                    aria-label="Outcome description"
                    value={o.description ?? ""}
                    onChange={(e) => updateOutcome(o.id, { description: e.target.value || undefined })}
                    placeholder="Outcome summary shown to respondent"
                    className="h-7 text-xs"
                  />
                  <div className="grid grid-cols-2 gap-1.5">
                    <Input
                      type="number"
                      value={o.minScore ?? ""}
                      onChange={(e) =>
                        updateOutcome(o.id, { minScore: e.target.value === "" ? undefined : Number(e.target.value) })
                      }
                      placeholder="Min score"
                      className="h-7 text-xs tabular-nums"
                    />
                    <Input
                      type="number"
                      value={o.maxScore ?? ""}
                      onChange={(e) =>
                        updateOutcome(o.id, { maxScore: e.target.value === "" ? undefined : Number(e.target.value) })
                      }
                      placeholder="Max score"
                      className="h-7 text-xs tabular-nums"
                    />
                  </div>
                  <Select
                    aria-label="Outcome end screen block"
                    value={o.endScreenBlockId ?? ""}
                    onChange={(e) => updateOutcome(o.id, { endScreenBlockId: e.target.value || undefined })}
                    className="h-7 text-xs"
                  >
                    <option value="">Default thank-you screen</option>
                    {definition.blocks
                      .filter((b) => b.type === "end_screen")
                      .map((b) => (
                        <option key={b.id} value={b.id}>
                          End screen: {b.label || b.id}
                        </option>
                      ))}
                  </Select>
                  <div className="grid grid-cols-2 gap-1.5">
                    <Input
                      aria-label="Outcome CTA label"
                      value={o.ctaLabel ?? ""}
                      onChange={(e) => updateOutcome(o.id, { ctaLabel: e.target.value || undefined })}
                      placeholder="CTA button label"
                      className="h-7 text-xs"
                    />
                    <Input
                      aria-label="Outcome CTA URL"
                      value={o.ctaUrl ?? ""}
                      onChange={(e) => updateOutcome(o.id, { ctaUrl: e.target.value || undefined })}
                      placeholder="https://... CTA URL"
                      className="h-7 text-xs"
                    />
                  </div>
                  <Input
                    value={o.redirectUrl ?? ""}
                    onChange={(e) => updateOutcome(o.id, { redirectUrl: e.target.value || undefined })}
                    placeholder="Optional redirect URL"
                    className="h-7 text-xs"
                  />
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
