/**
 * Offline deterministic unit tests for 1-Click Live Form URL Importer.
 * Covers Tally (__NEXT_DATA__), Typeform (window.rendererData), Google Forms (FB_PUBLIC_LOAD_DATA_),
 * general HTML <form> fallback, SSRF host/redirect blocking, and anti-bot challenge degradation.
 */
import { describe, expect, it } from "vitest";
import { importFormFromUrl } from "@/server/services/forms/url-importer";

function htmlResponse(body: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", ...headers },
  });
}

describe("Forms v2 Live URL Importer", () => {
  it("clones a public Tally URL from __NEXT_DATA__ JSON", async () => {
    const tallyNextData = {
      props: {
        pageProps: {
          form: {
            id: "KYZGdg",
            name: "Agency Onboarding Intake",
            blocks: [
              {
                uuid: "blk_title",
                type: "FORM_TITLE",
                groupUuid: "grp_title",
                payload: { title: "Agency Onboarding Intake" },
              },
              {
                uuid: "blk_q1_lbl",
                type: "TITLE",
                groupUuid: "grp_1",
                payload: { safeHTMLSchema: [["What is your company name?"]] },
              },
              {
                uuid: "blk_q1_in",
                type: "INPUT_TEXT",
                groupUuid: "grp_1",
                payload: { isRequired: true, placeholder: "Acme Pty Ltd" },
              },
              {
                uuid: "blk_q2_lbl",
                type: "TITLE",
                groupUuid: "grp_2",
                payload: { safeHTMLSchema: [["Work email"]] },
              },
              {
                uuid: "blk_q2_in",
                type: "INPUT_EMAIL",
                groupUuid: "grp_2",
                payload: { isRequired: true },
              },
              {
                uuid: "blk_q3_lbl",
                type: "TITLE",
                groupUuid: "grp_3",
                payload: { safeHTMLSchema: [["Monthly budget"]] },
              },
              {
                uuid: "blk_q3_opt1",
                type: "MULTIPLE_CHOICE_OPTION",
                groupUuid: "grp_3",
                payload: { text: "Under $5k", isRequired: true },
              },
              {
                uuid: "blk_q3_opt2",
                type: "MULTIPLE_CHOICE_OPTION",
                groupUuid: "grp_3",
                payload: { text: "$5k to $20k" },
              },
            ],
          },
        },
      },
    };
    const html = `<!doctype html><html><head><title>Tally</title></head><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(tallyNextData)}</script></body></html>`;

    const res = await importFormFromUrl({
      url: "https://tally.so/r/KYZGdg",
      fetcher: async () => htmlResponse(html),
    });

    expect(res.sourceFormat).toBe("tally_url");
    expect(res.definition.title).toBe("Agency Onboarding Intake");
    expect(res.definition.blocks.length).toBeGreaterThanOrEqual(3);
    expect(res.definition.blocks.some((b) => b.type === "email" && b.required)).toBe(true);
    const selectBlock = res.definition.blocks.find((b) => b.type === "select" || b.type === "multiselect");
    expect(selectBlock?.options?.map((o) => o.label)).toEqual(["Under $5k", "$5k to $20k"]);
  });

  it("clones a public Typeform URL from window.rendererData", async () => {
    const rendererData = {
      form: {
        id: "tf_abc123",
        title: "Product Feedback Survey",
        fields: [
          {
            id: "f_name",
            ref: "full_name",
            type: "short_text",
            title: "What is your name?",
            validations: { required: true },
          },
          {
            id: "f_plan",
            ref: "plan_tier",
            type: "multiple_choice",
            title: "Which plan do you use?",
            properties: {
              choices: [
                { id: "c1", label: "Starter" },
                { id: "c2", label: "Scale" },
              ],
            },
          },
        ],
        logic: [
          {
            type: "field",
            ref: "plan_tier",
            actions: [
              {
                action: "jump",
                details: { to: { type: "field", value: "f_name" } },
                condition: {
                  op: "is",
                  vars: [
                    { type: "field", value: "plan_tier" },
                    { type: "choice", value: "c2" },
                  ],
                },
              },
            ],
          },
        ],
      },
    };
    const html = `<!doctype html><html><body><script>window.rendererData = ${JSON.stringify(rendererData)};</script></body></html>`;

    const res = await importFormFromUrl({
      url: "https://demo.typeform.com/to/abc123",
      fetcher: async () => htmlResponse(html),
    });

    expect(res.sourceFormat).toBe("typeform_url");
    expect(res.definition.title).toBe("Product Feedback Survey");
    expect(res.definition.blocks).toHaveLength(2);
    expect(res.definition.blocks[0]).toMatchObject({ type: "text", required: true });
    expect(res.definition.blocks[1]?.options?.map((o) => o.label)).toEqual(["Starter", "Scale"]);
    expect(res.definition.logic.length).toBeGreaterThanOrEqual(1);
  });

  it("clones a public Google Forms URL from FB_PUBLIC_LOAD_DATA_", async () => {
    const fbPayload = [
      null,
      [
        "Tell us about your team.",
        [
          [101, "Your work email", "We reply within 1 day", 0, [[201, null, 1]]],
          [102, "Preferred package", "", 2, [[202, [["Starter"], ["Growth"]], 1]]],
          [103, "Topics of interest", "", 4, [[203, [["Forms"], ["Lead CRM"], ["WhatsApp"]], 0]]],
          [104, "Launch date", "", 9, [[204, null, 0]]],
        ],
        null,
        null,
        null,
        null,
        null,
        null,
        "Team Discovery Form",
      ],
      null,
      "Team Discovery Form",
    ];
    const html = `<!doctype html><html><body><script>var FB_PUBLIC_LOAD_DATA_ = ${JSON.stringify(fbPayload)};</script></body></html>`;

    const res = await importFormFromUrl({
      url: "https://docs.google.com/forms/d/e/1FAIpQLTest/viewform",
      fetcher: async () => htmlResponse(html),
    });

    expect(res.sourceFormat).toBe("google_forms_url");
    expect(res.definition.title).toBe("Team Discovery Form");
    expect(res.definition.description).toBe("Tell us about your team.");
    expect(res.definition.blocks).toHaveLength(4);
    expect(res.definition.blocks[0]).toMatchObject({ type: "email", required: true });
    expect(res.definition.blocks[1]).toMatchObject({ type: "select", required: true });
    expect(res.definition.blocks[1]?.options?.map((o) => o.label)).toEqual(["Starter", "Growth"]);
    expect(res.definition.blocks[2]).toMatchObject({ type: "multiselect" });
    expect(res.definition.blocks[3]).toMatchObject({ type: "date" });
  });

  it("blocks SSRF private/loopback hosts and redirects to private IPs", async () => {
    let fetchCount = 0;
    const countingFetch = async () => {
      fetchCount++;
      return htmlResponse("ok");
    };

    for (const badUrl of [
      "http://127.0.0.1/form",
      "http://localhost:8788/f/demo",
      "http://169.254.169.254/latest/meta-data",
    ]) {
      await expect(importFormFromUrl({ url: badUrl, fetcher: countingFetch })).rejects.toThrow(
        /not allowed/i,
      );
    }
    expect(fetchCount).toBe(0);

    // Redirect to private IP must also be blocked on hop 2
    await expect(
      importFormFromUrl({
        url: "https://tally.so/r/redirect-test",
        fetcher: async () => htmlResponse("", 302, { location: "http://127.0.0.1/internal" }),
      }),
    ).rejects.toThrow(/not allowed/i);
  });

  it("returns an actionable error when a form is private or gated by anti-bot verification", async () => {
    await expect(
      importFormFromUrl({
        url: "https://tally.so/r/private123",
        fetcher: async () => htmlResponse("Forbidden", 403),
      }),
    ).rejects.toThrow(/JSON/i);

    await expect(
      importFormFromUrl({
        url: "https://tally.so/r/botcheck",
        fetcher: async () => htmlResponse("<html><title>Just a moment...</title><div>Verify you are human</div></html>", 200),
      }),
    ).rejects.toThrow(/anti-bot/i);
  });

  it("falls back cleanly to visible HTML <form> fields on a general webpage", async () => {
    const html = `<!doctype html><html><head><title>Book a Demo</title><meta name="description" content="Schedule a walkthrough"></head><body><form><label for="n">Full Name</label><input id="n" name="name" type="text" required><label for="e">Work Email</label><input id="e" name="email" type="email" required><label for="s">Team Size</label><select id="s" name="size"><option>1 to 10</option><option>11 to 50</option></select></form></body></html>`;

    const res = await importFormFromUrl({
      url: "https://example.com/demo",
      fetcher: async () => htmlResponse(html),
    });

    expect(res.sourceFormat).toBe("web_url");
    expect(res.definition.title).toBe("Book a Demo");
    expect(res.definition.blocks).toHaveLength(3);
    expect(res.definition.blocks[1]).toMatchObject({ type: "email", required: true });
    expect(res.definition.blocks[2]?.options?.map((o) => o.label)).toEqual(["1 to 10", "11 to 50"]);
    expect(res.reviewNotice).toBe("Imported draft, review before publishing");
  });

  it("extracts real Tally safeHTMLSchema arrays, logo/cover, options, and nested CONDITIONAL_LOGIC rules", async () => {
    const nextData = {
      props: {
        pageProps: {
          name: "Australian Migration & Education Assessment",
          blocks: [
            {
              uuid: "ft1",
              type: "FORM_TITLE",
              groupUuid: "ft1",
              groupType: "FORM_TITLE",
              payload: {
                safeHTMLSchema: [["Australian Migration &amp; Education Assessment"]],
                logo: "https://storage.tally.so/logo.jpg",
                cover: "https://storage.tally.so/cover.jpg",
              },
            },
            { uuid: "sp1", type: "TEXT", groupUuid: "sp1", groupType: "TEXT", payload: { safeHTMLSchema: [] } },
            {
              uuid: "intro1",
              type: "TEXT",
              groupUuid: "intro1",
              groupType: "TEXT",
              payload: { safeHTMLSchema: [["Welcome! ", [["b"]]], ["Let&#39;s get started."]] },
            },
            {
              uuid: "pb1",
              type: "PAGE_BREAK",
              groupUuid: "pb_grp_1",
              groupType: "PAGE_BREAK",
              payload: { index: 0, isQualifiedForThankYouPage: false },
            },
            {
              uuid: "t1",
              type: "TITLE",
              groupUuid: "q_fname",
              groupType: "QUESTION",
              payload: { safeHTMLSchema: [["First Name"]] },
            },
            {
              uuid: "i1",
              type: "INPUT_TEXT",
              groupUuid: "q_fname_in",
              groupType: "INPUT_TEXT",
              payload: { isRequired: true },
            },
            {
              uuid: "t2",
              type: "TITLE",
              groupUuid: "q_visa",
              groupType: "QUESTION",
              payload: { safeHTMLSchema: [["Current visa held"]] },
            },
            {
              uuid: "opt1",
              type: "MULTIPLE_CHOICE_OPTION",
              groupUuid: "grp_visa",
              groupType: "MULTIPLE_CHOICE",
              payload: { isRequired: true, hasOtherOption: true, randomize: true, text: "Student Visa" },
            },
            {
              uuid: "opt2",
              type: "MULTIPLE_CHOICE_OPTION",
              groupUuid: "grp_visa",
              groupType: "MULTIPLE_CHOICE",
              payload: { isRequired: true, isOtherOption: true, text: "Other" },
            },
            {
              uuid: "pb2",
              type: "PAGE_BREAK",
              groupUuid: "pb_grp_2",
              groupType: "PAGE_BREAK",
              payload: { index: 1, isQualifiedForThankYouPage: true },
            },
            {
              uuid: "cl1",
              type: "CONDITIONAL_LOGIC",
              groupUuid: "cl1",
              groupType: "CONDITIONAL_LOGIC",
              payload: {
                logicalOperator: "OR",
                conditionals: [
                  {
                    uuid: "c1",
                    type: "SINGLE",
                    payload: {
                      field: { uuid: "grp_visa", blockGroupUuid: "grp_visa", title: "Current visa held" },
                      comparison: "IS",
                      value: "opt1",
                    },
                  },
                ],
                actions: [
                  {
                    uuid: "a1",
                    type: "JUMP_TO_PAGE",
                    payload: { jumpToPage: "pb_grp_2" },
                  },
                ],
              },
            },
          ],
        },
      },
    };
    const html = `<!doctype html><html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextData)}</script></body></html>`;

    const res = await importFormFromUrl({
      url: "https://tally.so/r/KYZGdg",
      fetcher: async () => htmlResponse(html),
    });

    expect(res.sourceFormat).toBe("tally_url");
    expect(res.definition.title).toBe("Australian Migration & Education Assessment");
    expect(res.definition.theme.logoUrl).toBe("https://storage.tally.so/logo.jpg");
    expect(res.definition.theme.coverImageUrl).toBe("https://storage.tally.so/cover.jpg");
    // Empty spacer TEXT block skipped; intro paragraph decoded
    const para = res.definition.blocks.find((b) => b.type === "paragraph");
    expect(para?.label).toBe("Welcome! Let's get started.");
    // Real question labels preserved
    const fname = res.definition.blocks.find((b) => b.type === "text");
    expect(fname?.label).toBe("First Name");
    const visa = res.definition.blocks.find((b) => b.type === "select");
    expect(visa?.label).toBe("Current visa held");
    expect(visa?.allowOther).toBe(true);
    expect(visa?.randomizeOptions).toBe(true);
    expect(visa?.options?.map((o) => o.label)).toEqual(["Student Visa"]);
    // Thank-you page break mapped to end_screen
    expect(res.definition.blocks.some((b) => b.type === "end_screen")).toBe(true);
    // Nested Tally conditional logic resolved cleanly
    expect(res.definition.logic).toHaveLength(1);
    expect(res.definition.logic[0]).toMatchObject({
      match: "any",
      conditions: [{ op: "equals", value: "Student Visa" }],
      actions: [{ type: "jump_to" }],
    });
  });
});
