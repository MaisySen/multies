/**
 * R104C (LANG_R104): the third wave of Nepali and Hindi (Invoices, Expenses, Billing, Reports, Forms, Automations,
 * Social inbox, Tools, Sites, Helpdesk, AI control, Team, Domains).
 */
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { describe, it, expect, afterEach } from "vitest";
import { placeholders } from "@/web/i18n/core";
import { en } from "@/web/i18n/en";
import { W2_EN } from "@/web/i18n/w2/all-en";
import { W3_EN } from "@/web/i18n/w3/all-en";
import { ne as ne3 } from "@/web/i18n/w3/ne";
import { hi as hi3 } from "@/web/i18n/w3/hi";
import { enableI18n, setLanguage, t } from "@/web/i18n";

const prior: Record<string, unknown> = { ...en, ...W2_EN };
const text = (v: unknown) => (typeof v === "string" ? v : Object.values(v as Record<string, string>).join(" "));

describe("third wave bundles", () => {
  it("has at least 300 keys with zero overlap against en and w2", () => {
    const keys = Object.keys(W3_EN);
    expect(keys.length).toBeGreaterThanOrEqual(300);
    expect(keys.filter((k) => k in prior)).toEqual([]);
  });

  for (const [name, b] of [["ne", ne3], ["hi", hi3]] as const) {
    it(`${name} covers 100% of W3_EN with zero extra keys, matching placeholders, brand and style rules`, () => {
      const missing = Object.keys(W3_EN).filter((k) => !(k in b));
      const extra = Object.keys(b).filter((k) => !(k in W3_EN));
      expect(missing).toEqual([]);
      expect(extra).toEqual([]);
      for (const [k, v] of Object.entries(b)) {
        const src = W3_EN[k as keyof typeof W3_EN];
        expect(placeholders(v), k).toEqual(placeholders(src));
        const s = text(v);
        expect(/[\u2013\u2014]| - /.test(s), `${k}: ${s}`).toBe(false);
        if (src.includes("Multies")) expect(s.includes("Multies"), k).toBe(true);
        if (name === "ne") expect(s.includes("\u0915\u093e\u0930\u094d\u092f\u0915\u094d\u0937\u0947\u0924\u094d\u0930"), k).toBe(false);
        expect(s.trim().length, k).toBeGreaterThan(0);
      }
    });
  }

  it("keeps third wave chunks small and lazy-loaded", () => {
    for (const f of ["src/web/i18n/w3/ne.ts", "src/web/i18n/w3/hi.ts"]) {
      expect(gzipSync(readFileSync(f)).length).toBeLessThan(60_000);
    }
    const index = readFileSync("src/web/i18n/index.ts", "utf8");
    expect(index).not.toMatch(/from "\.\/w3\/en-/);
    expect(index).toMatch(/import\("\.\/w3\/ne"\)/);
    expect(index).toMatch(/import\("\.\/w3\/hi"\)/);
    expect(readFileSync("src/web/main.tsx", "utf8")).not.toMatch(/i18n\/w3/);
  });
});

describe("third wave at run time", () => {
  afterEach(async () => { await setLanguage("en"); enableI18n(false); });

  it("serves exact English when off, and switches cleanly between Nepali and Hindi across Wave 3 namespaces", async () => {
    enableI18n(false);
    expect(await setLanguage("ne")).toBe("en");
    expect(t("invoices.title")).toBe("Invoices and quotes");
    expect(t("invoices.new_doc", { kind: "invoice" })).toBe("New invoice");
    expect(t("reports.kpi.new_in_days", { count: 3, days: 30 })).toBe("3 new in 30 days");

    enableI18n(true);
    expect(await setLanguage("ne")).toBe("ne");
    expect(t("invoices.title")).toBe(ne3["invoices.title"]);
    expect(t("expenses.add_receipt")).toBe(ne3["expenses.add_receipt"]);
    expect(t("billing3.compare_limits")).toBe(ne3["billing3.compare_limits"]);
    expect(t("forms.new_form")).toBe(ne3["forms.new_form"]);
    expect(t("automations.title")).toBe(ne3["automations.title"]);
    expect(t("social_inbox.saved_replies")).toBe(ne3["social_inbox.saved_replies"]);
    expect(t("tools3.title")).toBe(ne3["tools3.title"]);
    expect(t("sites3.title")).toBe(ne3["sites3.title"]);
    expect(t("helpdesk.settings_title")).toBe(ne3["helpdesk.settings_title"]);
    expect(t("aicontrol.title")).toBe(ne3["aicontrol.title"]);
    expect(t("team3.ai_agents")).toBe(ne3["team3.ai_agents"]);
    expect(t("domains3.add_domain")).toBe(ne3["domains3.add_domain"]);
    expect(t("invoices.new_doc", { kind: t("invoices.kind.invoice") })).toBe("नयाँ इनभ्वाइस");
    expect(t("reports.kpi.new_in_days", { count: 3, days: 30 })).toContain("दिनमा");

    expect(await setLanguage("hi")).toBe("hi");
    expect(t("invoices.title")).toBe(hi3["invoices.title"]);
    expect(t("expenses.add_receipt")).toBe(hi3["expenses.add_receipt"]);
    expect(t("billing3.compare_limits")).toBe(hi3["billing3.compare_limits"]);
    expect(t("forms.new_form")).toBe(hi3["forms.new_form"]);
    expect(t("automations.title")).toBe(hi3["automations.title"]);
    expect(t("social_inbox.saved_replies")).toBe(hi3["social_inbox.saved_replies"]);
    expect(t("tools3.title")).toBe(hi3["tools3.title"]);
    expect(t("sites3.title")).toBe(hi3["sites3.title"]);
    expect(t("helpdesk.settings_title")).toBe(hi3["helpdesk.settings_title"]);
    expect(t("aicontrol.title")).toBe(hi3["aicontrol.title"]);
    expect(t("team3.ai_agents")).toBe(hi3["team3.ai_agents"]);
    expect(t("domains3.add_domain")).toBe(hi3["domains3.add_domain"]);
    expect(t("invoices.new_doc", { kind: t("invoices.kind.invoice") })).toBe("नया इनवॉइस");
    expect(t("reports.kpi.new_in_days", { count: 3, days: 30 })).toContain("दिनों में");
  });
});
