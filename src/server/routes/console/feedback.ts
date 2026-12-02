import { Hono } from "hono";
import type { AppEnv } from "../../context";
import { parseBody } from "../../middleware";
import { operatorSession, requireOperator } from "../../auth/operator";
import { operatorAction, reasonSchema } from "../../services/console/audit";
import { listAppFeedback, updateAppFeedback, updateFeedbackSchema, type FeedbackRow } from "../../services/app-feedback";

const patchBodySchema = updateFeedbackSchema.extend({ reason: reasonSchema });
type FeedbackChange = { before: FeedbackRow; after: FeedbackRow };

export function consoleFeedbackRoutes() {
  return new Hono<AppEnv>()
    .use("*", operatorSession)
    .get("/", requireOperator("feedback.read"), async (c) => {
      c.header("cache-control", "no-store");
      const status = c.req.query("status");
      const kind = c.req.query("kind");
      const q = c.req.query("q");
      const limit = Number(c.req.query("limit") ?? 50);
      const offset = Number(c.req.query("offset") ?? 0);
      return c.json(await listAppFeedback(c.var.deps, {
        status,
        kind,
        q,
        limit: Number.isFinite(limit) ? limit : 50,
        offset: Number.isFinite(offset) ? offset : 0,
      }));
    })
    .patch("/:id", requireOperator("feedback.manage"), async (c) => {
      const id = c.req.param("id");
      const body = await parseBody(c, patchBodySchema);
      const { reason, ...patch } = body;
      const auth = c.var.auth;
      const res = await operatorAction(c, {
        action: "feedback.updated",
        targetType: "app_feedback",
        targetId: id,
        reason,
        before: (x: FeedbackChange) => x.before,
        after: (x: FeedbackChange) => x.after,
      }, () => updateAppFeedback(c.var.deps, { userId: auth.userId }, id, patch));
      return c.json({ ok: true, item: res.after });
    });
}
