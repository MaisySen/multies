import { describe, expect, it } from "vitest";
import { evaluateFormGraph, validateDefinitionV2 } from "../src/shared/form-engine-v2";
import {
  PDF_IMAGE_REVIEW_NOTICE,
  detectAndImportForm,
  importMarkdownOrCsv,
  importPdfOrImageDraft,
  importTallyJson,
  importTypeformJson,
} from "../src/server/services/forms/importer";

it("preserves an imported Tally hide-submit condition and restores Submit after input", () => {
  const { definition } = importTallyJson({ blocks: [
    { uuid: "work", type: "INPUT_EMAIL", payload: { label: "Email" } },
    { uuid: "rule", type: "CONDITIONAL_LOGIC", payload: {
      conditionals: [{ fieldUuid: "work", comparison: "IS_EMPTY" }],
      actions: [{ type: "HIDE_SUBMIT_BUTTON" }],
    } },
  ] });
  expect(validateDefinitionV2(definition, { forPublish: true })).toEqual([]);
  expect(evaluateFormGraph(definition, {}).submissionBlock).toBeTruthy();
  expect(evaluateFormGraph(definition, { [definition.blocks[0].id]: "test@example.org" }).submissionBlock).toBeNull();
});

describe("Forms v2 importer: Typeform JSON", () => {
  it("maps fields, choices, logic jumps, hidden fields, and theme colors cleanly", () => {
    const sample = {
      title: "Customer Onboarding",
      theme: {
        font: "Inter",
        colors: {
          background: "#f8fafc",
          question: "#0f172a",
          button: "#1d4ed8",
        },
      },
      hidden: ["utm_source", "campaign"],
      fields: [
        { id: "tf1", ref: "full_name", type: "short_text", title: "Full name", validations: { required: true } },
        { id: "tf2", ref: "work_email", type: "email", title: "Work email", validations: { required: true } },
        {
          id: "tf3",
          ref: "plan_tier",
          type: "multiple_choice",
          title: "Which plan?",
          properties: {
            choices: [
              { id: "c1", ref: "starter_ref", label: "Starter" },
              { id: "c2", ref: "enterprise_ref", label: "Enterprise" },
            ],
            allow_other_choice: true,
          },
        },
        {
          id: "tf4",
          ref: "company_size",
          type: "number",
          title: "Team size",
          validations: { min_value: 1, max_value: 10000 },
        },
        {
          id: "tf5",
          ref: "nps_q",
          type: "nps",
          title: "How likely are you to recommend us?",
        },
        {
          id: "tf6",
          ref: "deposit",
          type: "payment",
          title: "Onboarding fee",
          properties: { currency: "USD", price: { type: "fixed", value: "49.5" } },
        },
        {
          id: "tf7",
          ref: "legal_ok",
          type: "legal",
          title: "Accept terms",
          validations: { required: true },
        },
      ],
      thankyou_screens: [{ id: "ty1", ref: "done_screen", title: "All set!" }],
      logic: [
        {
          type: "field",
          ref: "plan_tier",
          actions: [
            {
              action: "jump",
              details: { to: { type: "thankyou", value: "done_screen" } },
              condition: {
                op: "equal",
                vars: [
                  { type: "field", value: "plan_tier" },
                  { type: "choice", value: "starter_ref" },
                ],
              },
            },
          ],
        },
      ],
    };

    const result = importTypeformJson(sample);
    expect(result.sourceFormat).toBe("typeform_json");
    expect(result.definition.schemaVersion).toBe(2);
    expect(result.definition.title).toBe("Customer Onboarding");
    expect(result.definition.theme.backgroundColor).toBe("#f8fafc");
    expect(result.definition.theme.textColor).toBe("#0f172a");
    expect(result.definition.theme.accentColor).toBe("#1d4ed8");
    expect(result.definition.theme.accentTextColor).toBe("#ffffff");

    const byRef = (ref: string) => result.definition.blocks.find((b) => b.ref === ref);
    expect(byRef("full_name")?.type).toBe("text");
    expect(byRef("full_name")?.required).toBe(true);
    expect(byRef("work_email")?.type).toBe("email");
    expect(byRef("plan_tier")?.type).toBe("select");
    expect(byRef("plan_tier")?.options).toHaveLength(2);
    expect(byRef("plan_tier")?.allowOther).toBe(true);
    expect(byRef("company_size")?.min).toBe(1);
    expect(byRef("nps_q")?.type).toBe("nps");
    expect(byRef("deposit")?.paymentAmountCents).toBe(4950);
    expect(byRef("legal_ok")?.type).toBe("checkbox");
    expect(byRef("utm_source")?.type).toBe("hidden");
    expect(byRef("utm_source")?.hiddenKey).toBe("utm_source");

    expect(result.definition.logic).toHaveLength(1);
    expect(result.definition.logic[0].actions[0]).toEqual({
      type: "jump_to",
      targetBlockId: byRef("done_screen")!.id,
    });
    expect(validateDefinitionV2(result.definition, { forPublish: true })).toEqual([]);
  });
});

describe("Forms v2 importer: Tally JSON", () => {
  it("maps grouped options, hidden, calculated, payment, signature, and conditional logic blocks", () => {
    const sample = {
      name: "Event Registration",
      blocks: [
        { uuid: "b_t1", type: "TITLE", groupUuid: "g_name", payload: { text: "Attendee Name" } },
        { uuid: "b_name", type: "INPUT_TEXT", groupUuid: "g_name", payload: { isRequired: true } },
        { uuid: "b_t2", type: "TITLE", groupUuid: "g_track", payload: { text: "Session Track" } },
        { uuid: "b_opt1", type: "MULTIPLE_CHOICE_OPTION", groupUuid: "g_track", groupType: "MULTIPLE_CHOICE", payload: { text: "Engineering" } },
        { uuid: "b_opt2", type: "MULTIPLE_CHOICE_OPTION", groupUuid: "g_track", groupType: "MULTIPLE_CHOICE", payload: { text: "Design" } },
        { uuid: "b_t3", type: "TITLE", groupUuid: "g_diet", payload: { text: "Dietary Notes" } },
        { uuid: "b_cb1", type: "CHECKBOX", groupUuid: "g_diet", groupType: "CHECKBOXES", payload: { text: "Vegan" } },
        { uuid: "b_cb2", type: "CHECKBOX", groupUuid: "g_diet", groupType: "CHECKBOXES", payload: { text: "Gluten-free" } },
        { uuid: "b_sig", type: "SIGNATURE", payload: { text: "Waiver Signature", isRequired: true } },
        { uuid: "b_pay", type: "PAYMENT", payload: { amount: 25, currency: "AUD", label: "Ticket Fee" } },
        { uuid: "b_hid", type: "HIDDEN_FIELDS", payload: { hiddenFields: [{ uuid: "h1", name: "ref_code" }] } },
        { uuid: "b_calc", type: "CALCULATED_FIELDS", payload: { calculatedFields: [{ uuid: "c1", name: "ticket_points", value: 10 }] } },
        {
          uuid: "b_logic",
          type: "CONDITIONAL_LOGIC",
          payload: {
            logicalOperator: "AND",
            conditionals: [{ fieldUuid: "g_track", comparison: "IS", value: "b_opt1" }],
            actions: [{ type: "SHOW_BLOCKS", blockUuids: ["b_sig"] }],
          },
        },
      ],
    };

    const result = importTallyJson(sample);
    expect(result.sourceFormat).toBe("tally_json");
    expect(result.definition.title).toBe("Event Registration");

    const nameBlock = result.definition.blocks.find((b) => b.label === "Attendee Name");
    expect(nameBlock?.type).toBe("text");
    expect(nameBlock?.required).toBe(true);

    const trackBlock = result.definition.blocks.find((b) => b.label === "Session Track");
    expect(trackBlock?.type).toBe("select");
    expect(trackBlock?.options?.map((o) => o.label)).toEqual(["Engineering", "Design"]);

    const dietBlock = result.definition.blocks.find((b) => b.label === "Dietary Notes");
    expect(dietBlock?.type).toBe("multiselect");
    expect(dietBlock?.options?.map((o) => o.label)).toEqual(["Vegan", "Gluten-free"]);

    expect(result.definition.blocks.some((b) => b.type === "signature")).toBe(true);
    const payBlock = result.definition.blocks.find((b) => b.type === "payment");
    expect(payBlock?.paymentAmountCents).toBe(2500);
    expect(payBlock?.paymentCurrency).toBe("AUD");

    expect(result.definition.blocks.some((b) => b.type === "hidden" && b.hiddenKey === "ref_code")).toBe(true);
    expect(result.definition.variables.ticket_points).toBe(10);
    expect(result.definition.logic).toHaveLength(1);
    expect(result.definition.logic[0].conditions[0].value).toBe("Engineering");
    expect(validateDefinitionV2(result.definition, { forPublish: true })).toEqual([]);
  });
});

describe("Forms v2 importer: Markdown & CSV", () => {
  it("parses Markdown with headings, required markers, types, and pipe-separated choices", () => {
    const md = [
      "# Project Intake",
      "1. Your Name*",
      "2. Email Address* [email]",
      "3. Plan*: Free | Pro | Enterprise",
      "4. Expected Launch Date (date)",
      "5. Notes [textarea]",
    ].join("\n");

    const res = importMarkdownOrCsv(md);
    expect(res.sourceFormat).toBe("markdown");
    expect(res.definition.title).toBe("Project Intake");
    expect(res.definition.blocks).toHaveLength(5);
    expect(res.definition.blocks[0]).toMatchObject({ label: "Your Name", type: "text", required: true });
    expect(res.definition.blocks[1]).toMatchObject({ label: "Email Address", type: "email", required: true });
    expect(res.definition.blocks[2]).toMatchObject({ label: "Plan", type: "select", required: true });
    expect(res.definition.blocks[2].options?.map((o) => o.label)).toEqual(["Free", "Pro", "Enterprise"]);
    expect(res.definition.blocks[3]).toMatchObject({ label: "Expected Launch Date", type: "date" });
    expect(res.definition.blocks[4]).toMatchObject({ label: "Notes", type: "textarea" });
    expect(validateDefinitionV2(res.definition, { forPublish: true })).toEqual([]);
  });

  it("auto-detects and parses CSV with quoted fields and pipe options", () => {
    const csv = [
      "question,type,required,options",
      "\"Full Name, Legal\",text,true,",
      "Work Email,email,yes,",
      "Department,select,true,Engineering | Sales | Support",
    ].join("\n");

    const res = importMarkdownOrCsv(csv);
    expect(res.sourceFormat).toBe("csv");
    expect(res.definition.blocks).toHaveLength(3);
    expect(res.definition.blocks[0]).toMatchObject({ label: "Full Name, Legal", type: "text", required: true });
    expect(res.definition.blocks[1]).toMatchObject({ label: "Work Email", type: "email", required: true });
    expect(res.definition.blocks[2].options?.map((o) => o.label)).toEqual(["Engineering", "Sales", "Support"]);
  });
});

describe("Forms v2 importer: PDF/image OCR draft & auto-detection", () => {
  it("always sets the review notice and verification warning on PDF/image drafts", () => {
    const res = importPdfOrImageDraft({
      title: "Patient Intake",
      extractedText: [
        "PATIENT DETAILS",
        "Full Name*: ______________",
        "Email Address*: ______________",
        "Date of Birth: ______________",
        "Allergies: [ ] Peanuts  [ ] Latex  [ ] Penicillin",
        "Patient Signature: ______________",
        "Page 1 of 1",
      ].join("\n"),
    });

    expect(res.sourceFormat).toBe("pdf_image_draft");
    expect(res.reviewNotice).toBe(PDF_IMAGE_REVIEW_NOTICE);
    expect(res.reviewNotice).toBe("Imported draft, review before publishing");
    expect(res.warnings.length).toBeGreaterThan(0);
    expect(res.warnings[0].toLowerCase()).toContain("before publishing");

    const types = res.definition.blocks.map((b) => b.type);
    expect(types).toContain("heading");
    expect(types).toContain("email");
    expect(types).toContain("date");
    expect(types).toContain("multiselect");
    expect(types).toContain("signature");
    expect(validateDefinitionV2(res.definition, { forPublish: true })).toEqual([]);
  });

  it("auto-detects format in detectAndImportForm", () => {
    const tf = detectAndImportForm({
      payload: { title: "Auto TF", fields: [{ id: "a", type: "email", title: "Email" }] },
    });
    expect(tf.sourceFormat).toBe("typeform_json");

    const tally = detectAndImportForm({
      payload: { name: "Auto Tally", blocks: [{ uuid: "1", type: "INPUT_EMAIL", payload: { text: "Email" } }] },
    });
    expect(tally.sourceFormat).toBe("tally_json");

    const pdf = detectAndImportForm({
      format: "pdf_image_draft",
      payload: "Full Name: _____\nEmail: _____",
      title: "Scanned Form",
    });
    expect(pdf.sourceFormat).toBe("pdf_image_draft");
    expect(pdf.reviewNotice).toBe("Imported draft, review before publishing");
    expect(pdf.definition.title).toBe("Scanned Form");
  });
});
