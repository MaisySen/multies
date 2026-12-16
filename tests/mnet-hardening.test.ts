import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import { meter } from "./d1-meter";
import { hash } from "@/server/services/mnet";
import { members, mnetAddCodes, mnetDevices, mnetEnrollments, users } from "@/server/db/schema";

// Mnet for Multies after the security review (contract Addendum 3, items 9 to 11): joins cannot use up the budget
// of checks and the stored state, a database failure in a join is "try again" (503), and a call without the service
// secret writes nothing to the database.

const SECRET = "test-service-secret-".padEnd(48, "h");
const verifier = "v".repeat(64);
let ctx: Awaited<ReturnType<typeof makeTestApp>>;
let owner: Client;
let workspaceId: string;

async function service(path: string, body?: unknown, headers: Record<string, string> = {}, method = "POST") {
  const r = await ctx.app.request(`/api/mnet/service/${path}`, {
    method, headers: { host: "localhost", "content-type": "application/json", authorization: `Bearer ${SECRET}`, ...headers },
    body: method === "POST" ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}
async function addCode() {
  const r = await owner.post("/api/mnet/add-codes", { workspaceId });
  expect(r.status).toBe(201);
  return r.body.code as string;
}

beforeEach(async () => {
  ctx = await makeTestApp({ MNET_DEVICE_BRIDGE: "on", MNET_SERVICE_SECRET: SECRET, MNET_CONTROL_URL: "https://control.example.test", MNET_ENROLL: "on" }, { fetch: (async () => new Response("", { status: 404 })) as typeof fetch });
  owner = new Client(ctx.app);
  await owner.signup("mnet-hardening@example.test", "Hana Hardening");
  const u = (await ctx.db.select().from(users).where(eq(users.email, "mnet-hardening@example.test")).get())!;
  await ctx.db.update(users).set({ emailVerified: true }).where(eq(users.id, u.id));
  workspaceId = (await ctx.db.select().from(members).where(eq(members.userId, u.id)).get())!.organizationId;
});

describe("Mnet service budgets (H3)", () => {
  it("lets joins with made-up codes use up only their own budget, never the one checks and the state need", async () => {
    const statuses: number[] = [];
    // What control sends when outsiders try to join with made-up add codes, as fast as they can.
    for (let i = 0; i < 600; i++) {
      statuses.push((await service("redeem", { code: await hash(`made-up ${i}`), deviceKey: await hash(`key ${i}`), deviceName: "Phone", platform: "android" })).status);
    }
    expect(statuses.slice(0, 300).every((s) => s === 403)).toBe(true);
    expect(statuses.slice(300).every((s) => s === 429)).toBe(true);
    expect((await service("exchange", { code: await hash("c"), verifier, workspaceId, deviceKey: await hash("k"), platform: "android", redirectUri: "mnet://multies/callback", state: await hash("s"), challenge: await hash(verifier) })).status).toBe(429);
    // Checks, left and the stored state are untouched.
    expect((await service("check", { enrollmentIds: [] })).status).toBe(200);
    expect((await service("left", { enrollmentIds: [] })).status).toBe(200);
    expect((await service("state?scope=mnet.example.test", undefined, {}, "GET")).status).toBe(200);
  }, 120_000);
});

describe("Mnet joins when the database fails (L3)", () => {
  it("answers 503, not a refusal, and leaves the add code usable for a retry", async () => {
    const code = await addCode();
    const body = { code, deviceKey: await hash("key db"), deviceName: "Phone", platform: "android" };
    const db = ctx.deps.db as unknown as Record<string, unknown>;
    db.run = () => { throw new Error("D1_ERROR: SQLITE_IOERR: disk I/O error"); };
    const failed = await service("redeem", body);
    delete db.run;
    expect(failed.status).toBe(503);
    expect(failed.body.error.code).toBe("mnet_unavailable");
    expect((await ctx.db.select().from(mnetAddCodes).get())!.usedAt).toBeNull();
    expect(await ctx.db.select().from(mnetEnrollments)).toHaveLength(0);
    expect((await service("redeem", body)).status).toBe(200);
  });

  it("answers 503 when the first read fails, for exchange and redeem", async () => {
    const launch = { redirectUri: "mnet://multies/callback", deviceKey: await hash("key x"), challenge: await hash(verifier), state: await hash("state x"), platform: "android", capability: "enroll", deviceName: "Phone" };
    const p = await owner.post("/api/mnet/authorizations", { ...launch, workspaceId });
    expect(p.status).toBe(201);
    const a = await owner.post(`/api/mnet/authorizations/${p.body.id}/decision`, { decision: "allow" });
    const { capability: _c, deviceName: _n, ...binding } = launch;
    const exchange = { ...binding, code: a.body.code, verifier, workspaceId };
    const redeem = { code: await addCode(), deviceKey: await hash("key y"), deviceName: "Phone", platform: "android" };
    const db = ctx.deps.db as unknown as Record<string, unknown>;
    db.select = () => { throw new Error("D1_ERROR: SQLITE_IOERR: disk I/O error"); };
    const results = [await service("exchange", exchange), await service("redeem", redeem)];
    delete db.select;
    expect(results.map((r) => r.status)).toEqual([503, 503]);
    expect((await ctx.db.select().from(mnetDevices).get())!.status).toBe("approved");
    expect((await service("exchange", exchange)).status).toBe(200);
    expect((await service("redeem", redeem)).status).toBe(200);
  });
});

describe("Mnet service calls without the secret (L5)", () => {
  it("write nothing to the database and are still limited per address", async () => {
    const take = meter(ctx.db);
    take();
    const statuses: number[] = [];
    for (let i = 0; i < 22; i++) statuses.push((await service("check", { enrollmentIds: [] }, { authorization: "Bearer wrong", "cf-connecting-ip": "203.0.113.31" })).status);
    expect(take.byTable()).toEqual({});
    expect(take()).toBe(0);
    expect(statuses.slice(0, 20).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(20)).toEqual([429, 429]);
    // Another address, and the right secret from the refused one, are not affected.
    expect((await service("check", { enrollmentIds: [] }, { authorization: "Bearer wrong", "cf-connecting-ip": "203.0.113.32" })).status).toBe(401);
    expect((await service("check", { enrollmentIds: [] }, { "cf-connecting-ip": "203.0.113.31" })).status).toBe(200);
  });
});
