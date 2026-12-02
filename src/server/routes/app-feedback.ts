import { Hono } from "hono";
import type { AppEnv } from "../context";
import { parseBody, requireAuth } from "../middleware";
import { tooMany } from "../lib/errors";
import { RateLimiter } from "../lib/rate-limit";
import { submitAppFeedback, submitFeedbackSchema } from "../services/app-feedback";

/**
 * In-app founder feedback & wish box endpoint for signed-in workspace users.
 * Stores the entry in app_feedback and sends a best-effort plain-text notification
 * to the configured support/founder email without ever blocking on mail delivery.
 */
export function appFeedbackRoutes() {
  const perUser = new RateLimiter(10, 60 * 60_000);
  return new Hono<AppEnv>()
    .use("*", requireAuth)
    .post("/", async (c) => {
      const auth = c.var.auth;
      const body = await parseBody(c, submitFeedbackSchema);
      if (!perUser.take(auth.userId)) {
        throw tooMany("You've sent quite a few notes recently. Try again a little later.");
      }
      const item = await submitAppFeedback(c.var.deps, auth, body);
      return c.json({ ok: true, id: item.id, createdAt: item.createdAt }, 201);
    });
}
