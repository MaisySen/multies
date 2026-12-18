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
import { assertMaisyAccess } from "../services/ask-r110";
import { library, saveAnswer, editEntry, removeEntry, runHandoff } from "../services/maisy-library";
import { transcribe, transcribeKeyFor } from "../services/ai/transcribe";
import { bodyLimit } from "hono/body-limit";
import { flagOnNow } from "../services/console/flag-gate";

const body = async (c: Context<AppEnv>) => (await c.req.json().catch(() => ({}))) as Record<string, unknown>;

export function askRoutes() {
  return new Hono<AppEnv>()
    .use("*", requireAuth)
    .use("*", async (c, next) => { if (!flagOnNow(c, "askR110")) throw new HttpError(404, "not_found", "Page not found."); c.header("Cache-Control", "private, no-store"); await next(); })
    .get("/state", async (c) => c.json(await askState(c.var.deps, c.var.auth)))
    .get("/workspace-state", async (c) => c.json(await askState(c.var.deps, c.var.auth)))
    .get("/library", async (c) => c.json(await library(c.var.deps, c.var.auth, undefined, c.req.query("cursor"))))
    .get("/library/:id", async (c) => c.json((await library(c.var.deps, c.var.auth, c.req.param("id"))).items[0]))
    .post("/library/:id", async (c) => c.json(await saveAnswer(c.var.deps, c.var.auth, c.req.param("id"))))
    .patch("/library/:id", async (c) => c.json(await editEntry(c.var.deps, c.var.auth, c.req.param("id"), await body(c))))
    .delete("/library/:id", async (c) => c.json(await removeEntry(c.var.deps, c.var.auth, c.req.param("id"), c.req.query("revision"))))
    .post("/handoffs/:id", async (c) => c.json(await runHandoff(c.var.deps, c.var.auth, c.req.param("id"))))
    .get("/voice", async (c) => {
      await assertMaisyAccess(c.var.deps, c.var.auth);
      const { provider } = await transcribeKeyFor(c.var.deps, c.var.auth.orgId);
      return c.json({ provider });
    })
    .put("/voice", bodyLimit({ maxSize: 5 * 1024 * 1024 }), async (c) => {
      const { deps, auth } = c.var;
      await assertMaisyAccess(deps, auth);
      const mime = c.req.header("Content-Type")?.split(";")[0].trim().toLowerCase() ?? "";
      if (!/^audio\/(webm|ogg|mp4|m4a|x-m4a|mpeg|wav|x-wav)$/.test(mime))
        throw new HttpError(422, "bad_audio", "Choose a WebM, Ogg, M4A, MP3 or WAV recording.");
      const { provider, apiKey } = await transcribeKeyFor(deps, auth.orgId);
      if (c.req.query("provider") !== provider)
        throw new HttpError(409, "voice_provider_changed", "The transcription provider changed. Review it again.");
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      if (!bytes.length || bytes.length > 5 * 1024 * 1024) throw new HttpError(422, "bad_audio", "Choose a recording up to 5 MB.");
      let text: string;
      try { text = await transcribe(provider, apiKey, bytes, mime, deps.fetch); }
      catch { throw new HttpError(502, "voice_failed", "Transcription failed. Your question has not been sent."); }
      if (!text.trim()) throw new HttpError(422, "no_speech", "No speech detected. Try again.");
      return c.json({ text });
    })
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
