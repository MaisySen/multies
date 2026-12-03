import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../context";
import { MARKETING_FUNNEL_EVENTS, sanitizeFunnelProps } from "@/shared/marketing-funnel";
import { captureMarketingFunnel, requestOptedOut, runAfterResponse } from "../services/product-analytics";

/** Public, cookieless homepage funnel beacons. No auth. Honours DNT/GPC. No PII in the body schema. */
const FunnelName = z.enum(MARKETING_FUNNEL_EVENTS as unknown as [typeof MARKETING_FUNNEL_EVENTS[number], ...typeof MARKETING_FUNNEL_EVENTS[number][]]);
const Body = z.object({
  events: z.array(z.object({
    name: FunnelName,
    props: z.record(z.string(), z.string()).optional(),
  })).max(20),
});

export function marketingFunnelRoutes() {
  return new Hono<AppEnv>()
    .post("/funnel", async (c) => {
      const deps = c.var.deps;
      if (!deps.config.productAnalytics || requestOptedOut((n) => c.req.header(n))) {
        return c.json({ accepted: 0 });
      }
      const parsed = Body.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ accepted: 0 }, 400);
      const events = parsed.data.events.map((e) => ({ name: e.name, props: sanitizeFunnelProps(e.props) }));
      await runAfterResponse(c, captureMarketingFunnel(deps, events).then(() => undefined));
      return c.json({ accepted: events.length });
    });
}
