/**
 * R110 + Module 12 Workspace AI Ask routes: /api/ask. People signed in only (project guests and keys never reach it).
 * Supports both synchronous JSON POST /api/ask and SSE streaming POST /api/ask/stream, plus thread settings and
 * audited Action Proposals (/api/ask/proposals/:id/apply|dismiss).
 */
import { Hono, type Context } from "hono";
import type { AppEnv } from "../context";
import { requireAuth } from "../middleware";
import { HttpError } from "../lib/errors";
import {
  askQuestion, askState, pickAskRecords, decideCard, deletePrompt, deleteThread, getThread, listPrompts, listThreads,
  savePrompt, saveToDoc, updateThreadSettings,
} from "../services/ask-r110";
import { decideProposal } from "../services/ai/tools/apply-proposal";
import { meaningSearch } from "../services/ask-td1";
import { flagOnNow } from "../services/console/flag-gate";

const body = async (c: Context<AppEnv>) => (await c.req.json().catch(() => ({}))) as Record<string, unknown>;

export function askRoutes() {
  return new Hono<AppEnv>()
    .use("*", requireAuth)
    .use("*", async (c, next) => { if (!flagOnNow(c, "askR110")) throw new HttpError(404, "not_found", "Page not found."); c.header("Cache-Control", "private, no-store"); await next(); })
    .get("/state", async (c) => c.json(await askState(c.var.deps, c.var.auth)))
    .get("/workspace-state", async (c) => c.json(await askState(c.var.deps, c.var.auth)))
    .get("/search", async (c) => {
      if (!flagOnNow(c, "askTd1")) throw new HttpError(404, "not_found", "Page not found.");
      return c.json(await meaningSearch(c.var.deps, c.var.auth, c.req.query("q")));
    })
    .post("/records", async (c) => c.json(await pickAskRecords(c.var.deps, c.var.auth, (await body(c)).query)))
    .post("/", async (c) => c.json(await askQuestion(c.var.deps, c.var.auth, await body(c))))
    .post("/stream", async (c) => {
      const input = await body(c);
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        async start(controller) {
          const send = (ev: string, data: unknown) => {
            controller.enqueue(encoder.encode(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`));
          };
          try {
            const res = await askQuestion(c.var.deps, c.var.auth, input, (ev) => send(ev.type, ev.data));
            send("result", res);
          } catch (err) {
            const code = err instanceof HttpError ? err.code : "error";
            const message = err instanceof HttpError ? err.message : "Failed to complete request.";
            send("error", { code, message });
          } finally {
            controller.close();
          }
        },
      });
      return new Response(stream, {
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "private, no-cache, no-store",
        },
      });
    })
    .get("/threads", async (c) => c.json({ threads: await listThreads(c.var.deps, c.var.auth, c.req.query("q")) }))
    .get("/threads/:id", async (c) => c.json(await getThread(c.var.deps, c.var.auth, c.req.param("id"))))
    .patch("/threads/:id", async (c) => c.json(await updateThreadSettings(c.var.deps, c.var.auth, c.req.param("id"), await body(c))))
    .delete("/threads/:id", async (c) => c.json(await deleteThread(c.var.deps, c.var.auth, c.req.param("id"))))
    .post("/cards/:id/apply", async (c) => c.json({ card: await decideCard(c.var.deps, c.var.auth, c.req.param("id"), "apply", await body(c)) }))
    .post("/cards/:id/dismiss", async (c) => c.json({ card: await decideCard(c.var.deps, c.var.auth, c.req.param("id"), "dismiss") }))
    .post("/proposals/:id/apply", async (c) => c.json({ proposal: await decideProposal(c.var.deps, c.var.auth, c.req.param("id"), "apply", await body(c)) }))
    .post("/proposals/:id/dismiss", async (c) => c.json({ proposal: await decideProposal(c.var.deps, c.var.auth, c.req.param("id"), "dismiss") }))
    .post("/messages/:id/doc", async (c) => { const b = (await c.req.json().catch(() => ({}))) as { share?: unknown }; return c.json(await saveToDoc(c.var.deps, c.var.auth, c.req.param("id"), { share: b?.share })); })
    .get("/prompts", async (c) => c.json(await listPrompts(c.var.deps, c.var.auth)))
    .post("/prompts", async (c) => c.json(await savePrompt(c.var.deps, c.var.auth, await body(c))))
    .delete("/prompts/:id", async (c) => c.json(await deletePrompt(c.var.deps, c.var.auth, c.req.param("id"))));
}
