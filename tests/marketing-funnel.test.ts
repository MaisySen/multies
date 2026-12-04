import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  ACTIVATION_DEFINITION,
  ACTIVATION_WINDOW_DAYS,
  isMarketingFunnelEvent,
  MARKETING_FUNNEL_EVENTS,
  sanitizeFunnelProps,
  STACK_MATHS_ROWS,
} from "@/shared/marketing-funnel";
import { LAUNCH_CODE, LAUNCH_EXPIRES_LABEL, LAUNCH_MONTHS, LAUNCH_PERCENT_OFF, OFFER_COPY } from "@/shared/offers";

describe("marketing funnel", () => {
  it("allows only the fixed funnel event names and short props", () => {
    expect(MARKETING_FUNNEL_EVENTS).toContain("hero_signup_start");
    expect(isMarketingFunnelEvent("hero_signup_start")).toBe(true);
    expect(isMarketingFunnelEvent("mail_sent")).toBe(false);
    expect(sanitizeFunnelProps({ source: "homepage", cta: "start_free", email: "x@y.z" })).toEqual({
      source: "homepage",
      cta: "start_free",
    });
  });

  it("defines activation within seven days", () => {
    expect(ACTIVATION_WINDOW_DAYS).toBe(7);
    expect(ACTIVATION_DEFINITION).toMatch(/7 days/);
    expect(ACTIVATION_DEFINITION).toMatch(/mail_sent/);
  });

  it("keeps stack maths Multies Free first and dated evidence on the landing page", () => {
    expect(STACK_MATHS_ROWS[0]?.product).toBe("Multies Free");
    expect(STACK_MATHS_ROWS[0]?.perYear).toBe("A$0");
    const landing = readFileSync("src/web/pages/landing.tsx", "utf8");
    expect(landing).toContain("stack-maths");
    expect(landing).toContain("hero-email");
    expect(landing).toContain("LiveProduct");
    expect(landing).toContain("proof-strip");
    expect(landing).toContain("AreaGrid");
    expect(landing).toContain("GetTheApp");
    expect(landing).not.toContain("concierge");
    expect(readFileSync("src/web/components/live-product.tsx", "utf8")).toContain("hero-demo-explorer");
    expect(readFileSync("src/web/components/live-product.tsx", "utf8")).toContain("ProductShot");
    expect(landing).toContain("try_the_live_demo");
    expect(landing).not.toContain("hero-demo-iframe");
    expect(landing).not.toContain("HeroAssembleFilm");
    expect(landing).toContain(`the code ${LAUNCH_CODE} for ${LAUNCH_PERCENT_OFF} percent off your first ${LAUNCH_MONTHS} months`);
  });

  it("publishes LAUNCH30 eligibility and expiry, without em dashes", () => {
    expect(OFFER_COPY.launchEligibility).toContain(LAUNCH_EXPIRES_LABEL);
    for (const t of Object.values(OFFER_COPY)) expect(t).not.toMatch(/[\u2013\u2014]/);
  });

  it("shows AUD prices without excluding GST on plan cards", () => {
    const cards = readFileSync("src/web/components/plan-cards.tsx", "utf8");
    expect(cards).toContain("Prices in AUD");
    expect(cards).not.toMatch(/excluding GST/);
  });
});
