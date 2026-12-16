import { beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import { meter } from "./d1-meter";
import { hash } from "@/server/services/mnet";
import { members, mnetControlState, mnetEnrollments, users } from "@/server/db/schema";

// Mnet control's registry stored in Multies (contract Addendum 2 B, C, H). The blobs here are opaque test strings
// of the right form; Multies never decodes one.

const SECRET = "test-service-secret-".padEnd(48, "y");
const CONTROL = "https://control.example.test";
const DAY = 86_400_000;

let ctx: Awaited<ReturnType<typeof makeTestApp>>;
let fetched: { url: string; auth: string | null }[];
let controlDown: boolean;

async function fakeControl(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = new Request(input, init);
  fetched.push({ url: req.url, auth: req.headers.get("authorization") });
  if (controlDown) throw new Error("connect ECONNREFUSED");
  return new Response("ok");
}

const blob = (seed: string, length = 200) => {
  let s = "TU5T";
  for (let i = 0; s.length < length; i++) s += createHash("sha256").update(`${seed}:${i}`).digest("base64url");
  return s.slice(0, length);
};
const sha = (s: string) => createHash("sha256").update(s).digest("base64url");
let n = 0;
const wid = () => `w${String(++n).padStart(21, "0")}`;
const WRITER = "writer_aaaaaaaaaaaaaaa";

interface Put { base: number; epoch?: number; claim?: boolean; writeId?: string; data?: string; sha?: string; headers?: Record<string, string>; scope?: string }
async function put(p: Put) {
  const data = p.data ?? blob(`b${p.base}${p.writeId ?? ""}`);
  const headers: Record<string, string> = {
    host: "localhost", authorization: `Bearer ${SECRET}`, "content-type": "text/plain",
    "x-mnet-state-base": String(p.base), "x-mnet-state-write-id": p.writeId ?? wid(), "x-mnet-state-writer": WRITER,
    "x-mnet-state-sha256": p.sha ?? sha(data),
    ...(p.claim ? { "x-mnet-state-claim": "true" } : { "x-mnet-state-epoch": String(p.epoch ?? 0) }),
    ...p.headers,
  };
  const r = await ctx.app.request(`/api/mnet/service/state?scope=${p.scope ?? "mnet.example.test"}`, { method: "PUT", headers, body: data });
  return { status: r.status, body: await r.json() };
}
async function get(scope = "mnet.example.test", headers: Record<string, string> = {}) {
  const r = await ctx.app.request(`/api/mnet/service/state?scope=${scope}`, { headers: { host: "localhost", authorization: `Bearer ${SECRET}`, ...headers } });
  return { status: r.status, text: await r.text(), headers: r.headers };
}
const rows = (scope = "mnet.example.test") => ctx.db.select({ generation: mnetControlState.generation, epoch: mnetControlState.epoch }).from(mnetControlState).where(eq(mnetControlState.scope, scope));

beforeEach(async () => {
  fetched = [];
  controlDown = false;
  ctx = await makeTestApp({ MNET_DEVICE_BRIDGE: "on", MNET_SERVICE_SECRET: SECRET, MNET_CONTROL_URL: CONTROL, MNET_ENROLL: "on" }, { fetch: fakeControl as typeof fetch });
});

describe("Mnet control state: reads and writes", () => {
  it("claims, writes, answers a retried write once, and refuses superseded and conflicting writes", async () => {
    const none = await get();
    expect(none.status).toBe(200);
    expect(none.headers.get("x-mnet-state-exists")).toBe("false");
    expect(none.text).toBe("");
    expect((await put({ base: 0, epoch: 0, scope: "fresh.example.test" })).body).toMatchObject({ error: { code: "state_conflict" }, generation: 0, epoch: 0, writeId: "" });

    const first = blob("first");
    const claimId = wid();
    expect((await put({ base: 0, claim: true, writeId: claimId, data: first }))).toEqual({ status: 200, body: { generation: 1, epoch: 1 } });
    const read = await get();
    expect(read.status).toBe(200);
    expect(read.text).toBe(first);
    expect(read.headers.get("content-type")).toBe("text/plain");
    expect(Object.fromEntries(["exists", "generation", "epoch", "write-id", "sha256"].map((k) => [k, read.headers.get(`x-mnet-state-${k}`)])))
      .toEqual({ exists: "true", generation: "1", epoch: "1", "write-id": claimId, sha256: sha(first) });

    const again = wid();
    expect((await put({ base: 1, epoch: 1, writeId: again })).body).toEqual({ generation: 2, epoch: 1 });
    expect((await put({ base: 1, epoch: 1, writeId: again })).body).toEqual({ generation: 2, epoch: 1 });
    expect(await rows()).toHaveLength(2);

    expect((await put({ base: 2, claim: true })).body).toEqual({ generation: 3, epoch: 2 });
    const stale = await put({ base: 3, epoch: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body).toEqual({ error: { code: "state_superseded", message: expect.any(String) }, generation: 3, epoch: 2 });
    const behind = await put({ base: 1, epoch: 2 });
    expect(behind.status).toBe(412);
    expect(behind.body).toMatchObject({ error: { code: "state_conflict" }, generation: 3, epoch: 2, writeId: expect.stringMatching(/^w/) });
    expect((await put({ base: 2, claim: true })).status).toBe(412);
    expect((await put({ base: 3, epoch: 3 })).status).toBe(412);
    expect(await rows()).toHaveLength(3);
  });

  it("stores exactly one of 20 concurrent writes on one base", async () => {
    expect((await put({ base: 0, claim: true })).status).toBe(200);
    const results = await Promise.all(Array.from({ length: 20 }, () => put({ base: 1, epoch: 1 })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 412)).toHaveLength(19);
    expect(await rows()).toHaveLength(2);
  });

  it("answers state_missing while devices are enrolled and no state exists, unless control forces a start", async () => {
    const owner = new Client(ctx.app);
    await owner.signup("mnet-state-owner@example.test");
    const user = (await ctx.db.select().from(users).where(eq(users.email, "mnet-state-owner@example.test")).get())!;
    const member = (await ctx.db.select().from(members).where(eq(members.userId, user.id)).get())!;
    await ctx.db.insert(mnetEnrollments).values({ id: "enr_state0000000000", userId: user.id, workspaceId: member.organizationId, membershipId: member.id, deviceKey: await hash("k"), deviceName: "Phone", platform: "android", status: "active", createdAt: new Date() });
    const missing = await get();
    expect(missing.status).toBe(409);
    expect(JSON.parse(missing.text)).toEqual({ error: { code: "state_missing", message: expect.any(String) } });
    const forced = await get("mnet.example.test", { "x-mnet-state-init": "force" });
    expect(forced.status).toBe(200);
    expect(forced.headers.get("x-mnet-state-exists")).toBe("false");
    await ctx.db.update(mnetEnrollments).set({ status: "removed" });
    expect((await get()).headers.get("x-mnet-state-exists")).toBe("false");
    // Force never replaces a state that exists.
    expect((await put({ base: 0, claim: true })).status).toBe(200);
    expect((await get("mnet.example.test", { "x-mnet-state-init": "force" })).headers.get("x-mnet-state-generation")).toBe("1");
  });

  it("keeps state for at most four deployments", async () => {
    for (const scope of ["a.example.test", "b.example.test", "c.example.test", "d.example.test"]) expect((await put({ base: 0, claim: true, scope })).status).toBe(200);
    const fifth = await put({ base: 0, claim: true, scope: "e.example.test" });
    expect(fifth.status).toBe(409);
    expect(fifth.body.error.code).toBe("state_scope_limit");
    expect((await put({ base: 1, claim: true, scope: "a.example.test" })).status).toBe(200);
  });

  it("refuses a body over 900,000 characters, a bad checksum and malformed bodies, headers and scopes", async () => {
    const big = blob("big", 900_000);
    const t0 = performance.now();
    expect((await put({ base: 0, claim: true, data: big })).body).toEqual({ generation: 1, epoch: 1 });
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(5000);
    expect((await get()).text).toBe(big);
    expect((await put({ base: 1, epoch: 1, data: `${big}A` })).body.error.code).toBe("state_too_large");
    expect((await put({ base: 1, epoch: 1, data: `${big}A` })).status).toBe(413);
    const ok = blob("ok");
    expect((await put({ base: 1, epoch: 1, data: ok, sha: sha("something else") })).body.error.code).toBe("state_checksum");
    for (const data of ["TU5T" + "A".repeat(55), "XXXX" + "A".repeat(100), "TU5T" + "A=".repeat(50), "TU5T" + "A".repeat(80) + "\u00e9"]) {
      expect((await put({ base: 1, epoch: 1, data })).body.error.code, data.slice(0, 8)).toBe("invalid_request");
    }
    const bad: Record<string, string>[] = [
      { "x-mnet-state-claim": "true" }, { "x-mnet-state-epoch": "-1" }, { "x-mnet-state-base": "01" }, { "x-mnet-state-base": "" },
      { "x-mnet-state-write-id": "short" }, { "x-mnet-state-writer": "has space aaaaaaaaaaaa" }, { "x-mnet-state-sha256": "x" },
    ];
    for (const headers of bad) expect((await put({ base: 1, epoch: 1, data: ok, headers })).status, JSON.stringify(headers)).toBe(400);
    expect((await put({ base: 1, claim: true, data: ok, headers: { "x-mnet-state-claim": "yes" } })).status).toBe(400);
    for (const scope of ["", "UPPER.example.test", "-lead.example.test", "a".repeat(64), "mnet.example.test&scope=other.example.test"]) {
      expect((await put({ base: 1, epoch: 1, data: ok, scope })).status, scope).toBe(400);
      expect((await get(scope)).status, scope).toBe(400);
    }
    expect((await ctx.app.request("/api/mnet/service/state", { headers: { host: "localhost", authorization: `Bearer ${SECRET}` } })).status).toBe(400);
    expect(await rows()).toHaveLength(1);
  });

  it("keeps the newest 5 generations and the newest of each of the last 7 UTC days", async () => {
    const now = Date.UTC(2026, 11, 15, 12, 0, 0);
    ctx.deps.now = () => new Date(now);
    const scope = "prune.example.test";
    // Generations 1 to 20, one every 12 hours, the newest 6 hours ago.
    const seeded = Array.from({ length: 20 }, (_, i) => ({ generation: i + 1, createdAt: now - 6 * 3_600_000 - (19 - i) * 12 * 3_600_000 }));
    for (const r of seeded) await ctx.db.insert(mnetControlState).values({ scope, generation: r.generation, epoch: 1, writeId: `seed${String(r.generation).padStart(18, "0")}`, writer: WRITER, sha256: sha("x"), size: 60, createdAt: r.createdAt, data: blob("seed") });
    expect((await put({ base: 20, epoch: 1, scope })).body).toEqual({ generation: 21, epoch: 1 });
    const all = [...seeded, { generation: 21, createdAt: now }];
    const since = (Math.floor(now / DAY) - 6) * DAY;
    const newestPerDay = new Map<number, number>();
    for (const r of all) if (r.createdAt >= since) newestPerDay.set(Math.floor(r.createdAt / DAY), Math.max(newestPerDay.get(Math.floor(r.createdAt / DAY)) ?? 0, r.generation));
    const expected = new Set([17, 18, 19, 20, 21, ...newestPerDay.values()]);
    expect((await rows(scope)).map((r) => r.generation).sort((a, b) => a - b)).toEqual([...expected].sort((a, b) => a - b));
    expect(expected.has(21)).toBe(true);
    expect([...expected].length).toBeLessThan(13);
  });

  it("writes about four database rows for an accepted write once the scope is full", async () => {
    expect((await put({ base: 0, claim: true })).status).toBe(200);
    for (let g = 1; g < 6; g++) expect((await put({ base: g, epoch: 1 })).status).toBe(200);
    const take = meter(ctx.db);
    take();
    expect((await put({ base: 6, epoch: 1 })).status).toBe(200);
    const byTable = take.byTable();
    // One insert and one pruned row, each once for the table and once for its primary key index.
    expect(byTable.mnet_control_state).toBe(4);
    expect(await rows()).toHaveLength(5);
  });
});

describe("Mnet control state: the service gate", () => {
  it("needs the secret, refuses cookies and Origin, and answers 404 when off or for other methods", async () => {
    const data = blob("gate");
    const raw = (method: string, headers: Record<string, string>, path = "/api/mnet/service/state?scope=mnet.example.test") => ctx.app.request(path, {
      method, body: method === "PUT" ? data : undefined,
      headers: { host: "localhost", "content-type": "text/plain", "x-mnet-state-base": "0", "x-mnet-state-claim": "true", "x-mnet-state-write-id": wid(), "x-mnet-state-writer": WRITER, "x-mnet-state-sha256": sha(data), ...headers },
    });
    for (const method of ["GET", "PUT"]) {
      expect((await raw(method, {})).status).toBe(401);
      expect((await raw(method, { authorization: "Bearer wrong" })).status).toBe(401);
      expect((await raw(method, { authorization: `Bearer ${SECRET}`, cookie: "a=b" })).status).toBe(403);
      expect((await raw(method, { authorization: `Bearer ${SECRET}`, origin: "http://localhost" })).status).toBe(403);
    }
    for (const method of ["POST", "DELETE", "PATCH"]) expect((await raw(method, { authorization: `Bearer ${SECRET}` })).status, method).toBe(404);
    expect((await raw("GET", { authorization: `Bearer ${SECRET}` }, "/api/mnet/service/state/extra?scope=mnet.example.test")).status).toBe(404);
    expect(await rows()).toHaveLength(0);
    const offEnvs: Record<string, string>[] = [{ MNET_DEVICE_BRIDGE: "on" }, { MNET_SERVICE_SECRET: SECRET }];
    for (const env of offEnvs) {
      ctx = await makeTestApp(env, { fetch: fakeControl as typeof fetch });
      expect((await raw("GET", { authorization: `Bearer ${SECRET}` })).status).toBe(404);
      expect((await raw("PUT", { authorization: `Bearer ${SECRET}` })).status).toBe(404);
    }
  });

  it("serves 120 authenticated state reads in a row and keeps the 8192 byte limit on the JSON service routes", async () => {
    for (let i = 0; i < 120; i++) expect((await get("mnet.example.test", { "cf-connecting-ip": "203.0.113.9" })).status, `read ${i}`).toBe(200);
    const json = (path: string, body: string) => ctx.app.request(`/api/mnet/service/${path}`, { method: "POST", headers: { host: "localhost", "content-type": "application/json", authorization: `Bearer ${SECRET}` }, body });
    const exchange = { code: await hash("c"), verifier: "v".repeat(64), workspaceId: "org_x", deviceKey: await hash("k"), platform: "android", redirectUri: "mnet://multies/callback", state: await hash("s"), challenge: await hash("v".repeat(64)) };
    expect((await json("exchange", JSON.stringify(exchange))).status).toBe(403);
    expect((await json("exchange", JSON.stringify({ ...exchange, pad: "x".repeat(8200) }))).status).toBe(400);
    expect((await json("redeem", JSON.stringify({ code: await hash("c"), deviceKey: await hash("k"), deviceName: "x".repeat(8200), platform: "android" }))).status).toBe(400);
    expect((await json("check", JSON.stringify({ enrollmentIds: ["a".repeat(70_000)] }))).status).toBe(400);
  });
});

describe("Waking Mnet control", () => {
  it("wakes control at most once a minute, without the secret, only when someone starts adding a device", async () => {
    const owner = new Client(ctx.app);
    await owner.signup("mnet-wake@example.test");
    const user = (await ctx.db.select().from(users).where(eq(users.email, "mnet-wake@example.test")).get())!;
    await ctx.db.update(users).set({ emailVerified: true }).where(eq(users.id, user.id));
    const workspaceId = (await ctx.db.select().from(members).where(eq(members.userId, user.id)).get())!.organizationId;
    const launch = (capability: string, platform = "android", redirectUri = "mnet://multies/callback") => new URLSearchParams({ redirectUri, deviceKey: "", challenge: "", state: "", platform, capability });
    const q = async (capability: string, platform?: string, redirectUri?: string) => {
      const p = launch(capability, platform, redirectUri);
      for (const k of ["deviceKey", "challenge", "state"]) p.set(k, await hash(`${k} wake`));
      return `/api/mnet/authorize?${p}`;
    };
    const wakes = () => fetched.filter((f) => f.url === `${CONTROL}/healthz`);

    expect((await owner.get(await q("list", "linux", "http://127.0.0.1:32145/mnet/callback"))).status).toBe(200);
    expect(wakes()).toHaveLength(0);
    expect((await owner.get(await q("enroll"))).status).toBe(200);
    expect(wakes()).toEqual([{ url: `${CONTROL}/healthz`, auth: null }]);
    expect((await owner.post("/api/mnet/add-codes", { workspaceId })).status).toBe(201);
    expect((await new Client(ctx.app).get(await q("enroll"))).status).toBe(401);
    expect(wakes()).toHaveLength(1);

    const real = ctx.deps.now;
    ctx.deps.now = () => new Date(real().getTime() + 61_000);
    controlDown = true;
    expect((await owner.post("/api/mnet/add-codes", { workspaceId })).status).toBe(201);
    expect(wakes()).toHaveLength(2);
    ctx.deps.now = () => new Date(real().getTime() + 122_000);
    expect((await owner.get(await q("enroll"))).status).toBe(200);
    expect(wakes()).toHaveLength(3);
    expect(wakes().every((w) => w.auth === null)).toBe(true);
  });

  it("does not wake anything when the control URL is unset", async () => {
    ctx = await makeTestApp({ MNET_DEVICE_BRIDGE: "on", MNET_SERVICE_SECRET: SECRET, MNET_ENROLL: "on" }, { fetch: fakeControl as typeof fetch });
    const owner = new Client(ctx.app);
    await owner.signup("mnet-wake-off@example.test");
    const user = (await ctx.db.select().from(users).where(eq(users.email, "mnet-wake-off@example.test")).get())!;
    await ctx.db.update(users).set({ emailVerified: true }).where(eq(users.id, user.id));
    const workspaceId = (await ctx.db.select().from(members).where(eq(members.userId, user.id)).get())!.organizationId;
    // Adding devices is off without control's address, and nothing is woken.
    expect((await owner.post("/api/mnet/add-codes", { workspaceId })).status).toBe(404);
    expect(fetched).toEqual([]);
  });
});
