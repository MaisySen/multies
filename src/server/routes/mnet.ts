import { Hono, type Context } from "hono";
import { parseMnetObject } from "../services/mnet-json";
import { z } from "zod";
import type { AppEnv, Deps } from "../context";
import { HttpError } from "../lib/errors";
import { RATE_LIMITS, RateLimiter, rateLimit } from "../lib/rate-limit";
import { verifySessionCookieToken } from "../lib/crypto";
import { decideMnet, exchangeMnet, listMnet, mnetRequest, mnetProof, prepareMnet, revokeMnet, mnetLaunch, mnetLaunchInfo, ownMnetDevices, mnetCheck, checkMnet } from "../services/mnet";
import {
  createAddCode, mnetAddCodeRequest, mnetServiceExchange, mnetServiceIds, mnetServiceRedeem, removeEnrollment, serviceCheck, serviceExchange,
  serviceLeft, serviceRedeem, workspaceDevices,
} from "../services/mnet-enroll";
import { wakeMnetControl } from "../services/mnet-control";
import { mnetDeviceOp, serviceDevice } from "../services/mnet-device";
import {
  changeGrant, confirmJoin, deviceHistory, listPeople, mnetGrantRequest, mnetPeopleQuery, mnetPolicyRequest, mnetRenameRequest, mnetWorkspaceQuery, ownerInBrowser,
  readPolicy, renameDevice, stopAlways, writePolicy,
} from "../services/mnet-sharing";
import { MNET_STATE_MAX_CHARS, MNET_STATE_SCOPE, readState, writeState } from "../services/mnet-state";

// --- Mnet control's stored state (contract Addendum 2 B). The blob is opaque: never decoded, parsed or logged. ---
const STATE_INT = /^(0|[1-9][0-9]{0,14})$/;
const STATE_ID = /^[A-Za-z0-9_-]{22}$/;
const STATE_SHA = /^[A-Za-z0-9_-]{43}$/;
const STATE_BODY = /^[A-Za-z0-9_-]{60,900000}$/;
const STATE_MESSAGES: Record<string, string> = {
  invalid_request: "Mnet request is invalid.",
  state_missing: "No Mnet state is stored for this server, but devices are enrolled.",
  state_too_large: "The Mnet state is too large.",
  state_checksum: "The Mnet state does not match its checksum.",
  state_superseded: "Another Mnet server has taken over this state.",
  state_conflict: "The Mnet state changed since it was read.",
  state_scope_limit: "Too many Mnet servers keep their state here.",
  state_unavailable: "Mnet state storage is not available right now.",
};
const stateError = (c: Context<AppEnv>, status: 400 | 409 | 412 | 413 | 503, code: string, extra: Record<string, unknown> = {}) =>
  c.json({ error: { code, message: STATE_MESSAGES[code] }, ...extra }, status);
function stateScope(c: Context<AppEnv>): string | null {
  const all = c.req.queries("scope");
  return all?.length === 1 && MNET_STATE_SCOPE.test(all[0]) ? all[0] : null;
}
const b64url = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
/** The raw blob, at most 900,000 bytes. Not the JSON reader: no 8192 limit and no parsing. */
async function stateBody(c: Context<AppEnv>): Promise<{ text: string; bytes: Uint8Array<ArrayBuffer> } | "too_large" | "invalid"> {
  const declared = Number(c.req.header("content-length") ?? "0");
  if (declared > MNET_STATE_MAX_CHARS) return "too_large";
  const reader = c.req.raw.body?.getReader();
  if (!reader) return "invalid";
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MNET_STATE_MAX_CHARS) { await reader.cancel().catch(() => undefined); return "too_large"; }
      chunks.push(value);
    }
  } catch { return "invalid"; }
  finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.byteLength; }
  try { return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), bytes }; } catch { return "invalid"; }
}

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

/** The query string as `schema` says, each key exactly once and nothing else. */
function queryOf<T>(c: Context<AppEnv>, schema: z.ZodType<T>): T {
  const query = c.req.query();
  const parsed = schema.safeParse(query);
  if (!parsed.success || Object.keys(query).some((key) => c.req.queries(key)!.length !== 1)) throw new HttpError(400, "invalid_request", "Mnet request is invalid.");
  return parsed.data;
}
/** ?workspaceId=, exactly once and nothing else. */
const workspaceOf = (c: Context<AppEnv>) => queryOf(c, mnetWorkspaceQuery).workspaceId;

const SERVICE_PATH = /^\/api\/mnet\/service\//;
const DEVICE_PATH = "/api/mnet/service/device";
const JOIN_PATH = /^\/api\/mnet\/service\/(exchange|redeem)$/;
/** Per address counts of service calls without the right secret, kept in memory for this isolate (one Deps each). */
const refused = new WeakMap<Deps, RateLimiter>();
const refusedFor = (d: Deps) => {
  let limiter = refused.get(d);
  if (!limiter) { limiter = new RateLimiter(RATE_LIMITS.handoff, 60_000); refused.set(d, limiter); }
  return limiter;
};
/**
 * A join that fails on the database is "try again" for Mnet control (503), never a refusal it would show the person
 * (Addendum 3, item 10). Refusals and bad requests keep their own answers.
 */
async function joining<T>(d: Deps, run: () => Promise<T>, where = "mnet.join", message = "Mnet cannot add devices right now. Try again in a moment."): Promise<T> {
  try { return await run(); } catch (err) {
    if (err instanceof HttpError) throw err;
    d.reportError?.(err, { where });
    throw new HttpError(503, "mnet_unavailable", message);
  }
}
// Browser calls made with a Multies session (the Allow page steps, approved devices, the Devices page): limited per
// person when a signed session cookie is present, so many people behind one office address can each join; without one
// they fall back to the address. Native and service calls keep their own keys.
const PERSON_PATH = /^\/api\/mnet\/(authorize$|authorizations(\/|$)|approved-devices$|add-codes$)/;
// The Devices page reads its list again every 30 seconds and after each change, and someone going through their devices
// makes many changes, so a signed in person has the app's ordinary 300 a minute there.
const DEVICES_PATH = /^\/api\/mnet\/(workspace-devices$|people$|policy$|enrollments\/)/;

/** Constant time: both sides are hashed first, so neither the length nor any prefix of the secret leaks. */
async function sameSecret(given: string, secret: string) {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(given)), crypto.subtle.digest("SHA-256", enc.encode(secret))]);
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/** The signed session this browser carries, only to count its calls. Every route still checks the session itself. */
const sessionOf = (c: Context<AppEnv>) => verifySessionCookieToken(c.req.header("cookie"), c.var.deps.config.appSecret);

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
  // Mnet control makes every service call from one address and authenticates first. Then two budgets (Addendum 3,
  // item 9): joins (exchange, redeem) can be started by anyone who reaches control, even with a made-up code, so they
  // share 300 a minute that can never use up the 600 a minute of check, left and the stored state. Both ride existing
  // scopes under their own keys ("app" is 300 a minute, "api" 600), so production counts them in its edge bindings.
  const joinLimiter = rateLimit("app", () => "mnet-service-join");
  const serviceLimiter = rateLimit("api", () => "mnet-service");
  // Devices acting for themselves have their own 300 a minute, so however many ask, the minute check and joins go on.
  const deviceLimiter = rateLimit("app", () => "mnet-service-device");
  const devicesPageLimiter = rateLimit("app", async (c) => `mnet-devices:${await sessionOf(c)}`, { countReads: true });
  const handoffLimiter = rateLimit("handoff", async (c) => {
    const person = PERSON_PATH.test(c.req.path) ? await sessionOf(c) : null;
    return person ? `mnet-person:${person}` : `mnet:${c.var.ip}`;
  }, { countReads: true });
  r.use("*", async (c, next) => {
    if (!SERVICE_PATH.test(c.req.path)) return (DEVICES_PATH.test(c.req.path) && await sessionOf(c) ? devicesPageLimiter : handoffLimiter)(c, next);
    const secret = c.var.deps.config.mnet?.serviceSecret;
    if (!secret) return c.json({ error: { code: "not_found", message: "Not found." } }, 404);
    const given = /^Bearer (.+)$/.exec(c.req.header("authorization") ?? "")?.[1] ?? "";
    if (!given || !(await sameSecret(given, secret))) {
      // Counted in this isolate only: a call without the secret never writes to the database (Addendum 3, item 11).
      if (!refusedFor(c.var.deps).take(`mnet:${c.var.ip}`)) {
        c.header("retry-after", "60");
        return c.json({ error: { code: "rate_limited", message: "Too many requests. Slow down and try again shortly." } }, 429);
      }
      throw new HttpError(401, "mnet_service_denied", "Not allowed.");
    }
    // Server to server only: a browser's cookies or Origin never reach these routes.
    if (c.req.header("cookie") || c.req.header("origin")) throw new HttpError(403, "mnet_denied", "Mnet access is unavailable.");
    return (JOIN_PATH.test(c.req.path) ? joinLimiter : c.req.path === DEVICE_PATH ? deviceLimiter : serviceLimiter)(c, next);
  });
  r.get("/authorize", async (c) => {
    const parsed = mnetLaunch.safeParse(c.req.query());
    if (!parsed.success || Object.keys(c.req.query()).some((key) => c.req.queries(key)!.length !== 1)) throw new HttpError(400, "invalid_request", "Mnet sign in link is invalid.");
    // Someone is adding a device: wake control's sleeping host while they sign in and allow (never delays this answer).
    if (parsed.data.capability === "enroll") wakeMnetControl(c.var.deps, deferFor(c));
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
  r.post("/service/exchange", async (c) => c.json(await joining(c.var.deps, async () => serviceExchange(c.var.deps, await body(c, mnetServiceExchange), deferFor(c)))));
  r.post("/service/redeem", async (c) => c.json(await joining(c.var.deps, async () => serviceRedeem(c.var.deps, await body(c, mnetServiceRedeem), deferFor(c)))));
  r.post("/service/check", async (c) => c.json(await serviceCheck(c.var.deps, (await body(c, mnetServiceIds, 65_536)).enrollmentIds)));
  r.post("/service/left", async (c) => c.json(await serviceLeft(c.var.deps, (await body(c, mnetServiceIds, 65_536)).enrollmentIds)));
  // One device acting for itself (contract, section 4). 503 on a database failure, so control says "try again".
  r.post("/service/device", async (c) => c.json(await joining(c.var.deps, async () => serviceDevice(c.var.deps, await body(c, mnetDeviceOp, 16_384), deferFor(c)),
    "mnet.device", "Multies can't do that right now. Try again in a moment.")));
  r.get("/service/state", async (c) => {
    const scope = stateScope(c);
    if (!scope) return stateError(c, 400, "invalid_request");
    let found: Awaited<ReturnType<typeof readState>>;
    try { found = await readState(c.var.deps, scope, c.req.header("x-mnet-state-init") === "force"); } catch { return stateError(c, 503, "state_unavailable"); }
    if (found === "missing") return stateError(c, 409, "state_missing");
    if (found === "none") return c.body("", 200, { "Content-Type": "text/plain", "X-Mnet-State-Exists": "false" });
    return c.body(found.data, 200, {
      "Content-Type": "text/plain", "X-Mnet-State-Exists": "true", "X-Mnet-State-Generation": String(found.generation),
      "X-Mnet-State-Epoch": String(found.epoch), "X-Mnet-State-Write-Id": found.writeId, "X-Mnet-State-Sha256": found.sha256,
    });
  });
  r.put("/service/state", async (c) => {
    const scope = stateScope(c);
    const h = (name: string) => c.req.header(name);
    const base = h("x-mnet-state-base"), epoch = h("x-mnet-state-epoch"), claim = h("x-mnet-state-claim");
    const writeId = h("x-mnet-state-write-id"), writer = h("x-mnet-state-writer"), sha256 = h("x-mnet-state-sha256");
    const headersOk = !!scope && STATE_INT.test(base ?? "") && (epoch === undefined) !== (claim === undefined)
      && (claim === undefined || claim === "true") && (epoch === undefined || STATE_INT.test(epoch))
      && STATE_ID.test(writeId ?? "") && STATE_ID.test(writer ?? "") && STATE_SHA.test(sha256 ?? "");
    if (!headersOk) return stateError(c, 400, "invalid_request");
    const blob = await stateBody(c);
    if (blob === "too_large") return stateError(c, 413, "state_too_large");
    if (blob === "invalid" || !STATE_BODY.test(blob.text) || !blob.text.startsWith("TU5T")) return stateError(c, 400, "invalid_request");
    if (b64url(await crypto.subtle.digest("SHA-256", blob.bytes)) !== sha256) return stateError(c, 400, "state_checksum");
    let r: Awaited<ReturnType<typeof writeState>>;
    try {
      r = await writeState(c.var.deps, scope!, { base: Number(base), epoch: epoch === undefined ? null : Number(epoch), writeId: writeId!, writer: writer!, sha256: sha256!, data: blob.text });
    } catch { return stateError(c, 503, "state_unavailable"); }
    if (r.status === 200) return c.json({ generation: r.generation, epoch: r.epoch });
    if (r.code === "state_scope_limit") return stateError(c, 409, r.code);
    if (r.code === "state_superseded") return stateError(c, 409, r.code, { generation: r.generation, epoch: r.epoch });
    return stateError(c, 412, r.code, { generation: r.generation, epoch: r.epoch, writeId: r.writeId });
  });
  r.all("/service/*", (c) => c.json({ error: { code: "not_found", message: "Not found." } }, 404));

  // The Devices page (browser session, existing CSRF rules).
  r.get("/workspace-devices", async (c) => {
    return c.json(await workspaceDevices(c.var.deps, c.req.raw.headers, workspaceOf(c)));
  });
  r.get("/people", async (c) => {
    const { workspaceId, q } = queryOf(c, mnetPeopleQuery);
    return c.json(await listPeople(c.var.deps, c.req.raw.headers, workspaceId, q));
  });
  r.get("/policy", async (c) => c.json(await readPolicy(c.var.deps, c.req.raw.headers, workspaceOf(c))));
  r.put("/policy", async (c) => {
    const workspaceId = workspaceOf(c);
    return c.json(await writePolicy(c.var.deps, c.req.raw.headers, workspaceId, await body(c, mnetPolicyRequest), deferFor(c)));
  });
  // A person's own device. An owner or admin of the workspace gets the same 403 as anyone else.
  const own = (c: Context<AppEnv>, needsFlag = true) => ownerInBrowser(c.var.deps, c.req.raw.headers, c.req.param("id") ?? "", needsFlag);
  r.put("/enrollments/:id/grants", async (c) => {
    const g = await body(c, mnetGrantRequest);
    // Taking access away never depends on Mnet still being turned on for the workspace.
    return c.json(await changeGrant(c.var.deps, await own(c, g.level !== "none"), g, deferFor(c)));
  });
  r.patch("/enrollments/:id", async (c) => {
    const { deviceName } = await body(c, mnetRenameRequest);
    return c.json(await renameDevice(c.var.deps, await own(c), deviceName, deferFor(c)));
  });
  r.post("/enrollments/:id/stop-always", async (c) => c.json(await stopAlways(c.var.deps, await own(c, false), deferFor(c))));
  // Always there for the owner, so that a device that waits can never be stuck.
  r.post("/enrollments/:id/confirm", async (c) => c.json(await confirmJoin(c.var.deps, await own(c, false), deferFor(c))));
  r.get("/enrollments/:id/sessions", async (c) => c.json(await deviceHistory(c.var.deps, c.req.raw.headers, c.req.param("id"))));
  r.delete("/enrollments/:id", async (c) => c.json(await removeEnrollment(c.var.deps, c.req.raw.headers, c.req.param("id"), deferFor(c))));
  r.post("/add-codes", async (c) => {
    wakeMnetControl(c.var.deps, deferFor(c)); // the code is about to be scanned: wake control's sleeping host now
    return c.json(await createAddCode(c.var.deps, c.req.raw.headers, (await body(c, mnetAddCodeRequest)).workspaceId), 201);
  });
  return r;
}
