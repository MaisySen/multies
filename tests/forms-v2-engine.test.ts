import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS_V2,
  DEFAULT_THEME_V2,
  FORM_V2_BLOCK_TYPES,
  NON_INPUT_BLOCK_TYPES,
  buildEmailEmbedQuestion1Html,
  checkThemeContrast,
  contrastRatio,
  definitionV2ToLegacyFields,
  estimateCompletionSeconds,
  evaluateFormGraph,
  fillRecall,
  isFormBlockType,
  isInputBlock,
  legacyFieldsToDefinitionV2,
  suggestAccessibleTextColor,
  validateDefinitionV2,
  type FormDefinitionV2,
} from "../src/shared/form-engine-v2";

function makeDef(partial: Partial<FormDefinitionV2> = {}): FormDefinitionV2 {
  return {
    schemaVersion: 2,
    title: "Test Form",
    blocks: [],
    logic: [],
    outcomes: [],
    variables: {},
    theme: { ...DEFAULT_THEME_V2 },
    settings: { ...DEFAULT_SETTINGS_V2 },
    actions: [],
    ...partial,
  };
}

describe("Conditional submission", () => {
  const def = makeDef({
    blocks: [{ id: "plan", type: "text", label: "Plan" }, { id: "code", type: "text", label: "Code" }],
    logic: [
      { id: "branch", match: "all", conditions: [{ source: "plan", op: "equals", value: "group" }],
        actions: [{ type: "show_block", blockId: "code" }] },
      { id: "check", match: "any", conditions: [
        { source: "code", op: "is_empty" }, { source: "code", op: "equals", value: "expired" }],
        actions: [{ type: "hide_submit", message: " Enter a current code. " }] },
    ],
  });
  it("restores Submit on correction or skipping a question, even with its previous answer", () => {
    for (const code of ["", "expired"]) {
      expect(evaluateFormGraph(def, { plan: "group", code }).submissionBlock)
        .toEqual({ sourceId: "code", message: "Enter a current code." });
      expect(evaluateFormGraph(def, { plan: "solo", code }).submissionBlock).toBeNull();
    }
    expect(evaluateFormGraph(def, { plan: "group", code: "valid" }).submissionBlock).toBeNull();
  });
  it("honors all conditions and does not offer to edit a hidden parameter", () => {
    const rule = makeDef({ ...def, logic: [{
      id: "check", match: "all", actions: [{ type: "hide_submit" }],
      conditions: [{ source: "hidden:seat", op: "equals", value: "full" }, { source: "var:score", op: "gte", value: 0 }],
    }] });
    expect(evaluateFormGraph(rule, {}).submissionBlock).toBeNull();
    const block = evaluateFormGraph(rule, {}, { seat: "full" }).submissionBlock;
    expect(block?.message).toBeTruthy();
    expect(block?.sourceId).toBeUndefined();
  });
  it("rejects publishing an unconditional block or a rule for a removed source", () => {
    for (const conditions of [[], [{ source: "gone", op: "is_empty" as const }]]) {
      const rule = makeDef({ ...def, logic: [{ ...def.logic[1], conditions }] });
      expect(validateDefinitionV2(rule, { forPublish: true })).toMatchObject([{ code: "invalid_submit_condition" }]);
    }
  });
});

describe("Forms Engine v2: block catalog & helpers", () => {
  it("recognizes all 36+ canonical block types and rejects unknown types", () => {
    expect(FORM_V2_BLOCK_TYPES.length).toBeGreaterThanOrEqual(36);
    for (const t of FORM_V2_BLOCK_TYPES) {
      expect(isFormBlockType(t)).toBe(true);
    }
    expect(isFormBlockType("nonexistent_block")).toBe(false);
    expect(isFormBlockType("")).toBe(false);
  });

  it("distinguishes input blocks from non-input blocks", () => {
    for (const nonInput of NON_INPUT_BLOCK_TYPES) {
      expect(isInputBlock(nonInput)).toBe(false);
    }
    expect(isInputBlock("text")).toBe(true);
    expect(isInputBlock("email")).toBe(true);
    expect(isInputBlock("payment")).toBe(true);
    expect(isInputBlock("ai_clarify")).toBe(true);
    expect(isInputBlock("ai_faq")).toBe(false);
  });

  it("estimates completion time with a 15-second minimum", () => {
    expect(estimateCompletionSeconds(makeDef({ blocks: [] }))).toBe(15);
    const def = makeDef({
      blocks: [
        { id: "h1", type: "heading", label: "Intro" },
        { id: "hid", type: "hidden", label: "utm", hiddenKey: "utm" },
        { id: "q1", type: "text", label: "Name" },
        { id: "q2", type: "email", label: "Email" },
        { id: "q3", type: "textarea", label: "Notes" },
      ],
    });
    expect(estimateCompletionSeconds(def)).toBe(36);
  });
});

describe("Forms Engine v2: validateDefinitionV2", () => {
  it("rejects empty forms on publish (only non-input blocks)", () => {
    const def = makeDef({
      blocks: [
        { id: "w1", type: "welcome_screen", label: "Welcome" },
        { id: "h1", type: "heading", label: "Info" },
      ],
    });
    expect(validateDefinitionV2(def, { forPublish: false })).toEqual([]);
    const issues = validateDefinitionV2(def, { forPublish: true });
    expect(issues.some((i) => i.code === "empty_publish")).toBe(true);
  });

  it("rejects duplicate block IDs and duplicate option IDs", () => {
    const def = makeDef({
      blocks: [
        {
          id: "q1",
          type: "select",
          label: "First",
          options: [
            { id: "opt_a", label: "A" },
            { id: "opt_a", label: "B" },
          ],
        },
        { id: "q1", type: "text", label: "Duplicate" },
      ],
    });
    const issues = validateDefinitionV2(def, { forPublish: true });
    expect(issues.some((i) => i.code === "duplicate_block_id")).toBe(true);
    expect(issues.some((i) => i.code === "duplicate_option_id")).toBe(true);
  });

  it("detects backward jumps, broken jumps, and circular logic cycles", () => {
    const def = makeDef({
      blocks: [
        { id: "q1", type: "text", label: "Q1" },
        { id: "q2", type: "text", label: "Q2" },
        { id: "q3", type: "text", label: "Q3" },
      ],
      logic: [
        {
          id: "r1",
          match: "all",
          conditions: [{ source: "q1", op: "equals", value: "go" }],
          actions: [{ type: "jump_to", targetBlockId: "q3" }],
        },
        {
          id: "r2",
          match: "all",
          conditions: [{ source: "q3", op: "equals", value: "back" }],
          actions: [{ type: "jump_to", targetBlockId: "q1" }],
        },
        {
          id: "r3",
          match: "all",
          conditions: [{ source: "q2", op: "equals", value: "ghost" }],
          actions: [{ type: "jump_to", targetBlockId: "missing_block" }],
        },
      ],
    });
    const issues = validateDefinitionV2(def, { forPublish: true });
    expect(issues.some((i) => i.code === "jump_cycle_or_backward")).toBe(true);
    expect(issues.some((i) => i.code === "logic_cycle")).toBe(true);
    expect(issues.some((i) => i.code === "broken_jump")).toBe(true);
  });
});

describe("Forms Engine v2: evaluateFormGraph", () => {
  it("handles show_block, hide_block, require_block, hide_choices, and jump_to", () => {
    const def = makeDef({
      blocks: [
        { id: "role", type: "select", label: "Role", required: true, options: [{ id: "dev", label: "Dev" }, { id: "sales", label: "Sales" }] },
        { id: "lang", type: "select", label: "Language", options: [{ id: "ts", label: "TypeScript" }, { id: "py", label: "Python" }, { id: "cobol", label: "COBOL" }] },
        { id: "quota", type: "number", label: "Quota" },
        { id: "extra", type: "text", label: "Extra details" },
        { id: "finish", type: "end_screen", label: "Done" },
      ],
      logic: [
        {
          id: "show_lang",
          match: "all",
          conditions: [{ source: "role", op: "equals", value: "dev" }],
          actions: [
            { type: "show_block", blockId: "lang" },
            { type: "require_block", blockId: "lang" },
            { type: "hide_block", blockId: "quota" },
            { type: "hide_choices", blockId: "lang", optionIds: ["cobol"] },
          ],
        },
        {
          id: "jump_sales",
          match: "all",
          conditions: [{ source: "role", op: "equals", value: "sales" }],
          actions: [{ type: "jump_to", targetBlockId: "finish" }],
        },
      ],
    });

    // When role is dev: lang is shown & required, quota is hidden, cobol choice hidden
    const devRes = evaluateFormGraph(def, { role: "dev" }, {}, { validateRequired: true });
    expect(devRes.visibleBlockIds).toContain("lang");
    expect(devRes.hiddenBlockIds).toContain("quota");
    expect(devRes.requiredBlockIds).toContain("lang");
    expect(devRes.hiddenChoices.lang).toEqual(["cobol"]);
    expect(devRes.errors.lang).toContain("required");

    // When role is sales: jump_to finish skips lang, quota, extra
    const salesRes = evaluateFormGraph(def, { role: "sales" }, {}, { validateRequired: true });
    expect(salesRes.jumpTargetByBlock.role).toBe("finish");
    expect(salesRes.visibleBlockIds).toEqual(["role", "finish"]);
    expect(salesRes.hiddenBlockIds).toEqual(["lang", "quota", "extra"]);
    expect(salesRes.errors).toEqual({});
  });

  it("evaluates calculate actions (set, add, subtract, multiply, divide), outcomes, and redirect", () => {
    const def = makeDef({
      variables: { base: 10 },
      blocks: [
        {
          id: "plan",
          type: "select",
          label: "Plan",
          options: [
            { id: "starter", label: "Starter", score: 5, priceCents: 1000 },
            { id: "pro", label: "Pro", score: 20, priceCents: 5000 },
          ],
        },
        { id: "seats", type: "number", label: "Seats" },
      ],
      logic: [
        {
          id: "calc_total",
          match: "all",
          conditions: [{ source: "seats", op: "gt", value: 0 }],
          actions: [
            { type: "calculate", variable: "total", op: "set", value: 100 },
            { type: "calculate", variable: "total", op: "add", value: 50 },
            { type: "calculate", variable: "total", op: "subtract", value: 30 },
            { type: "calculate", variable: "total", op: "multiply", value: 1, fromSource: "seats" },
            { type: "calculate", variable: "total", op: "divide", value: 2 },
            { type: "calculate", variable: "total", op: "divide", value: 0 }, // divide-by-zero no-op
          ],
        },
        {
          id: "high_outcome",
          match: "all",
          conditions: [{ source: "var:score", op: "gte", value: 20 }],
          actions: [{ type: "set_outcome", outcomeId: "vip" }],
        },
      ],
      outcomes: [
        { id: "std", title: "Standard", minScore: 0, maxScore: 19 },
        { id: "vip", title: "VIP", redirectUrl: "https://example.com/vip" },
      ],
    });

    const res = evaluateFormGraph(def, { plan: "pro", seats: 4 });
    // ((100 + 50 - 30) * 4) / 2 = 240
    expect(res.variables.total).toBe(240);
    expect(res.score).toBe(20);
    expect(res.priceCents).toBe(5000);
    expect(res.outcome?.id).toBe("vip");
    expect(res.redirectUrl).toBe("https://example.com/vip");

    // Score band fallback when explicit outcome rule does not fire
    const starterRes = evaluateFormGraph(def, { plan: "starter", seats: 1 });
    expect(starterRes.outcome?.id).toBe("std");
    expect(starterRes.redirectUrl).toBeNull();
  });

  it("computes server-authoritative priceCents from payment block variable or fixed cents", () => {
    const defVar = makeDef({
      blocks: [
        { id: "qty", type: "number", label: "Quantity" },
        { id: "pay", type: "payment", label: "Checkout", paymentCurrency: "AUD", paymentAmountVariable: "order_cents" },
      ],
      logic: [
        {
          id: "calc_price",
          match: "all",
          conditions: [{ source: "qty", op: "gt", value: 0 }],
          actions: [
            { type: "calculate", variable: "order_cents", op: "set", value: 2500 },
            { type: "calculate", variable: "order_cents", op: "multiply", value: 1, fromSource: "qty" },
          ],
        },
      ],
    });
    expect(evaluateFormGraph(defVar, { qty: 3 }).priceCents).toBe(7500);

    const defFixed = makeDef({
      blocks: [{ id: "pay", type: "payment", label: "Deposit", paymentAmountCents: 9900 }],
    });
    expect(evaluateFormGraph(defFixed, {}).priceCents).toBe(9900);
  });

  it("supports time gt/gte/lt/lte comparisons and email/url/number bounds validation", () => {
    const def = makeDef({
      blocks: [
        { id: "slot", type: "time", label: "Time" },
        { id: "after_hours", type: "text", label: "After hours note" },
        { id: "email", type: "email", label: "Email" },
        { id: "site", type: "url", label: "Website" },
        { id: "age", type: "number", label: "Age", min: 18, max: 99 },
      ],
      logic: [
        {
          id: "after_five",
          match: "all",
          conditions: [
            { source: "slot", op: "gt", value: "17:00" },
            { source: "slot", op: "lt", value: "23:30:00" },
          ],
          actions: [{ type: "show_block", blockId: "after_hours" }],
        },
      ],
    });

    const evening = evaluateFormGraph(
      def,
      { slot: "18:15", email: "bad-email", site: "ftp://nope", age: 12 },
      {},
      { validateRequired: true },
    );
    expect(evening.visibleBlockIds).toContain("after_hours");
    expect(evening.errors.email).toBeDefined();
    expect(evening.errors.site).toBeDefined();
    expect(evening.errors.age).toContain("18");

    const morning = evaluateFormGraph(def, { slot: "09:30", email: "a@b.co", site: "https://ok.co", age: 30 }, {}, { validateRequired: true });
    expect(morning.hiddenBlockIds).toContain("after_hours");
    expect(morning.errors).toEqual({});
  });

  it("enforces minLength, maxLength, minSelections, maxSelections, minDate, maxDate, and maxFiles", () => {
    const def = makeDef({
      blocks: [
        { id: "bio", type: "textarea", label: "Bio", minLength: 5, maxLength: 12 },
        {
          id: "tags",
          type: "multiselect",
          label: "Tags",
          minSelections: 2,
          maxSelections: 3,
          options: [
            { id: "a", label: "A" },
            { id: "b", label: "B" },
            { id: "c", label: "C" },
            { id: "d", label: "D" },
          ],
        },
        { id: "start_date", type: "date", label: "Start", minDate: "2026-01-10", maxDate: "2026-12-20" },
        { id: "files", type: "file", label: "Files", maxFiles: 2 },
      ],
    });

    const badLow = evaluateFormGraph(
      def,
      { bio: "hi", tags: ["a"], start_date: "2025-12-31", files: ["f1", "f2", "f3"] },
      {},
      { validateRequired: true },
    );
    expect(badLow.errors.bio).toContain("at least 5");
    expect(badLow.errors.tags).toContain("at least 2");
    expect(badLow.errors.start_date).toContain("2026-01-10");
    expect(badLow.errors.files).toContain("at most 2");

    const badHigh = evaluateFormGraph(
      def,
      { bio: "way too long answer", tags: ["a", "b", "c", "d"], start_date: "2027-01-01", files: ["f1"] },
      {},
      { validateRequired: true },
    );
    expect(badHigh.errors.bio).toContain("under 12");
    expect(badHigh.errors.tags).toContain("at most 3");
    expect(badHigh.errors.start_date).toContain("2026-12-20");
    expect(badHigh.errors.files).toBeUndefined();

    const valid = evaluateFormGraph(
      def,
      { bio: "hello world", tags: ["a", "b"], start_date: "2026-06-15", files: ["f1", "f2"] },
      {},
      { validateRequired: true },
    );
    expect(valid.errors).toEqual({});
  });
});

describe("Forms Engine v2: WCAG 2.2 AA contrast", () => {
  it("computes accurate contrast ratios and flags failing themes", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBe(21);
    expect(contrastRatio("#ffffff", "#ffffff")).toBe(1);
    expect(checkThemeContrast(DEFAULT_THEME_V2).ok).toBe(true);

    const lowContrast = checkThemeContrast({
      ...DEFAULT_THEME_V2,
      textColor: "#cccccc",
      cardColor: "#ffffff",
      accentColor: "#facc15",
      accentTextColor: "#ffffff",
    });
    expect(lowContrast.ok).toBe(false);
    expect(lowContrast.warnings.length).toBe(2);

    expect(suggestAccessibleTextColor("#111827")).toBe("#ffffff");
    expect(suggestAccessibleTextColor("#facc15")).toBe("#111827");
  });
});

describe("Forms Engine v2: fillRecall & email embed", () => {
  it("resolves answers, refs, hidden fields, variables, fallbacks, and escapes HTML without leaking tokens", () => {
    const blocks = [{ id: "b_1", ref: "first_name", type: "text" as const, label: "First Name" }];
    const rendered = fillRecall(
      "Hi {{first_name|there}} from {{hidden.source|direct}} (score {{var.score|0}}, missing {{unknown_key}})",
      {
        answers: { b_1: "<script>alert(1)</script>" },
        hidden: { source: "newsletter" },
        variables: { score: 42 },
        blocks,
      },
      { htmlSafe: true },
    );
    expect(rendered).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(rendered).toContain("from newsletter");
    expect(rendered).toContain("score 42");
    expect(rendered).not.toContain("{{");
    expect(rendered).not.toContain("}}");

    const fallbackRendered = fillRecall("Hello {{first_name|friend}}!", { answers: {}, blocks });
    expect(fallbackRendered).toBe("Hello friend!");
  });

  it("builds email-safe Question 1 HTML with escaped labels and prefill URLs", () => {
    const def = makeDef({
      blocks: [
        { id: "h1", type: "heading", label: "Welcome" },
        {
          id: "q1",
          type: "select",
          label: "Pick a <tier>?",
          options: [
            { id: "o1", label: "Basic", value: "basic" },
            { id: "o2", label: "Pro", value: "pro" },
          ],
        },
      ],
    });
    const html = buildEmailEmbedQuestion1Html(def, "https://app.multies.si/f/demo");
    expect(html).toContain("<table");
    expect(html).toContain("Pick a &lt;tier&gt;?");
    expect(html).toContain("https://app.multies.si/f/demo?prefill_q1=basic");
    expect(html).toContain("https://app.multies.si/f/demo?prefill_q1=pro");
  });
});

describe("Forms Engine v2: legacy FormField[] round-trip", () => {
  it("converts legacy FormField[] with showWhen logic to FormDefinitionV2 and back", () => {
    const legacy = [
      { id: "name", label: "Full Name", type: "text" as const, required: true },
      { id: "email", label: "Email", type: "email" as const, required: true },
      { id: "plan", label: "Plan", type: "select" as const, required: false, options: ["Free", "Pro"] },
      {
        id: "company",
        label: "Company",
        type: "text" as const,
        required: false,
        showWhen: { field: "plan", op: "eq" as const, value: "Pro" },
      },
    ];

    const v2 = legacyFieldsToDefinitionV2("Signup", "Join us", legacy, { layout: "one_at_a_time" });
    expect(v2.schemaVersion).toBe(2);
    expect(v2.settings.layout).toBe("one_at_a_time");
    expect(v2.blocks).toHaveLength(4);
    expect(v2.logic).toHaveLength(1);
    expect(v2.logic[0].actions[0]).toEqual({ type: "show_block", blockId: "company" });

    // Confirm logic works in evaluator
    expect(evaluateFormGraph(v2, { plan: "Free" }).hiddenBlockIds).toContain("company");
    expect(evaluateFormGraph(v2, { plan: "Pro" }).visibleBlockIds).toContain("company");

    // Round-trip back to FormField[]
    const roundTripped = definitionV2ToLegacyFields(v2);
    expect(roundTripped).toHaveLength(4);
    expect(roundTripped[0]).toMatchObject({ id: "name", label: "Full Name", type: "text", required: true });
    expect(roundTripped[2]).toMatchObject({ id: "plan", type: "select", options: ["Free", "Pro"] });
  });
});
