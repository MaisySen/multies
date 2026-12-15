import { Hono, type Context } from "hono";
import { parseMnetObject } from "../services/mnet-json";
import { z } from "zod";
import type { AppEnv } from "../context";
import { HttpError } from "../lib/errors";
import { checkRateLimit, rateLimit } from "../lib/rate-limit";
import { verifySessionCookieToken } from "../lib/crypto";
import { decideMnet, exchangeMnet, listMnet, mnetRequest, mnetProof, prepareMnet, revokeMnet, mnetLaunch, mnetLaunchInfo, ownMnetDevices, mnetCheck, checkMnet, mnetWorkspaceId } from "../services/mnet";
import {
  createAddCode, mnetAddCodeRequest, mnetServiceExchange, mnetServiceIds, mnetServiceRedeem, removeEnrollment, serviceCheck, serviceExchange,
  serviceLeft, serviceRedeem, workspaceDevices,
} from "../services/mnet-enroll";

async function body<T>(c: { req: { raw: Request } }, schema: z.ZodType<T>, limit = 8192): Promise<T> {
  const reader = c.req.raw.body?.getReader();
  if (!reader) throw new HttpError(400, "invalid_request", "Mnet request is invalid.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); throw new Error("oversize"); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return schema.parse(parseMnetObject(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  } catch { throw new HttpError(400, "invalid_request", "Mnet request is invalid."); }
  finally { reader.releaseLock(); }
}

const SERVICE_PATH = /^\/api\/mnet\/service\//;
// Signed-in people's Devices page calls: limited per person, not per address, so a shared office address is fine.
const PERSON_PATH = /^\/api\/mnet\/(workspace-devices$|add-codes$|enrollments\/)/;

/** Constant time: both sides are hashed first, so neither the length nor any prefix of the secret leaks. */
async function sameSecret(given: string, secret: string) {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(given)), crypto.subtle.digest("SHA-256", enc.encode(secret))]);
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

const deferFor = (c: Context<AppEnv>) => {
  try { const ctx = c.executionCtx; return (p: Promise<unknown>) => ctx.waitUntil(p); } catch { return undefined; }
};

export function mnetRoutes() {
  const r = new Hono<AppEnv>();
  r.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    c.header("Pragma", "no-cache");
    c.header("Referrer-Policy", "no-referrer");
    if (!c.var.deps.config.mnetDeviceBridge) return c.json({ error: { code: "not_found", message: "Not found." } }, 404);
    await next();
  });
  // Mnet control makes every service call from one address. It authenticates first and then has its own generous
  // budget; only calls without the right secret meet the per-address handoff limiter.
  const serviceLimiter = rateLimit("api", () => "mnet-service");
  const handoffLimiter = rateLimit("handoff", async (c) => PERSON_PATH.test(c.req.path)
    ? `mnet-person:${(await verifySessionCookieToken(c.req.header("cookie"), c.var.deps.config.appSecret)) ?? c.var.ip}`
    : `mnet:${c.var.ip}`, { countReads: true });
  r.use("*", async (c, next) => {
    if (!SERVICE_PATH.test(c.req.path)) return handoffLimiter(c, next);
    const secret = c.var.deps.config.mnet?.serviceSecret;
    if (!secret) return c.json({ error: { code: "not_found", message: "Not found." } }, 404);
    const given = /^Bearer (.+)$/.exec(c.req.header("authorization") ?? "")?.[1] ?? "";
    if (!given || !(await sameSecret(given, secret))) {
      const limited = await checkRateLimit(c, "handoff", `mnet:${c.var.ip}`, { countReads: true });
      if (limited) return limited;
      throw new HttpError(401, "mnet_service_denied", "Not allowed.");
    }
    // Server to server only: a browser's cookies or Origin never reach these routes.
    if (c.req.header("cookie") || c.req.header("origin")) throw new HttpError(403, "mnet_denied", "Mnet access is unavailable.");
    return serviceLimiter(c, next);
  });
  r.get("/authorize", async (c) => {
    const parsed = mnetLaunch.safeParse(c.req.query());
    if (!parsed.success || Object.keys(c.req.query()).some((key) => c.req.queries(key)!.length !== 1)) throw new HttpError(400, "invalid_request", "Mnet sign in link is invalid.");
    return c.json(await mnetLaunchInfo(c.var.deps, c.req.raw.headers, parsed.data));
  });
  r.post("/authorizations", async (c) => c.json(await prepareMnet(c.var.deps, c.req.raw.headers, await body(c, mnetRequest)), 201));
  r.post("/authorizations/:id/decision", async (c) => {
    const decision = await body(c, z.object({ decision: z.enum(["allow", "decline"]) }).strict());
    return c.json(await decideMnet(c.var.deps, c.req.raw.headers, c.req.param("id"), decision.decision === "allow"));
  });
  r.post("/token", async (c) => {
    // Native proof exchange never accepts or emits browser-session cookies.
    if (c.req.header("cookie") || c.req.header("origin")) throw new HttpError(403, "mnet_denied", "Mnet access is unavailable.");
    return c.json(await exchangeMnet(c.var.deps, await body(c, mnetProof)));
  });
  r.post("/check", async (c) => {
    if (c.req.header("cookie") || c.req.header("origin")) throw new HttpError(403, "mnet_denied", "Mnet access is unavailable.");
    return c.json(await checkMnet(c.var.deps, c.req.header("authorization")?.replace(/^Bearer /, "") ?? "", await body(c, mnetCheck)));
  });
  r.get("/approved-devices", async (c) => c.json(await ownMnetDevices(c.var.deps, c.req.raw.headers)));
  r.get("/devices", async (c) => c.json(await listMnet(c.var.deps, c.req.header("authorization")?.replace(/^Bearer /, "") ?? "")));
  r.delete("/devices/:id", async (c) => c.json(await revokeMnet(c.var.deps, c.req.raw.headers, c.req.param("id"))));

  // Mnet control only (service secret, checked above).
  r.post("/service/exchange", async (c) => c.json(await serviceExchange(c.var.deps, await body(c, mnetServiceExchange))));
  r.post("/service/redeem", async (c) => c.json(await serviceRedeem(c.var.deps, await body(c, mnetServiceRedeem))));
  r.post("/service/check", async (c) => c.json(await serviceCheck(c.var.deps, (await body(c, mnetServiceIds, 65_536)).enrollmentIds)));
  r.post("/service/left", async (c) => c.json(await serviceLeft(c.var.deps, (await body(c, mnetServiceIds, 65_536)).enrollmentIds)));
  r.all("/service/*", (c) => c.json({ error: { code: "not_found", message: "Not found." } }, 404));

  // The Devices page (browser session, existing CSRF rules).
  r.get("/workspace-devices", async (c) => {
    const query = c.req.query();
    const parsed = z.object({ workspaceId: mnetWorkspaceId }).strict().safeParse(query);
    if (!parsed.success || Object.keys(query).some((key) => c.req.queries(key)!.length !== 1)) throw new HttpError(400, "invalid_request", "Mnet request is invalid.");
    return c.json(await workspaceDevices(c.var.deps, c.req.raw.headers, parsed.data.workspaceId));
  });
  r.delete("/enrollments/:id", async (c) => c.json(await removeEnrollment(c.var.deps, c.req.raw.headers, c.req.param("id"), deferFor(c))));
  r.post("/add-codes", async (c) => c.json(await createAddCode(c.var.deps, c.req.raw.headers, (await body(c, mnetAddCodeRequest)).workspaceId), 201));
  return r;
}
