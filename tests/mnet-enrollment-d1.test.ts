import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { Client, makeTestApp } from "./helpers";
import { openD1 } from "./d1";
import { atomically } from "@/server/db";
import { hash } from "@/server/services/mnet";
import { members, mnetAddCodes, mnetEnrollments, users } from "@/server/db/schema";

// Joining on Cloudflare's own database engine. On 17 December 2026 every real join failed with a 503 while all the
// better-sqlite3 tests passed: the write goes through a D1 batch, which those tests cannot reach.

const SECRET = "test-service-secret-".padEnd(48, "x");
const verifier = "v".repeat(64);
let d1: Awaited<ReturnType<typeof openD1>>;
let ctx: Awaited<ReturnType<typeof makeTestApp>>;
let owner: Client;
let workspaceId: string;

async function service(path: string, body: unknown) {
  const r = await ctx.app.request(`/api/mnet/service/${path}`, {
    method: "POST", headers: { host: "localhost", "content-type": "application/json", authorization: `Bearer ${SECRET}` }, body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
}

beforeAll(async () => {
  d1 = await openD1();
  ctx = await makeTestApp({ MNET_DEVICE_BRIDGE: "on", MNET_SERVICE_SECRET: SECRET, MNET_CONTROL_URL: "https://control.example.test", MNET_ENROLL: "on" },
    { db: d1.db, fetch: (async () => Response.json({ devices: [], removed: 0 })) as unknown as typeof fetch });
  owner = new Client(ctx.app);
  await owner.signup("mnet-d1-owner@example.test", "Robin Owner");
  const user = (await d1.db.select().from(users).where(eq(users.email, "mnet-d1-owner@example.test")).get())!;
  await d1.db.update(users).set({ emailVerified: true }).where(eq(users.id, user.id));
  workspaceId = (await d1.db.select().from(members).where(eq(members.userId, user.id)).get())!.organizationId;
}, 180_000);
afterAll(async () => { await d1?.close(); });

describe("Mnet enrollment on Cloudflare D1", () => {
  it.each(["ios", "android"])("joins a phone (%s) that scans an add code, once", async (platform) => {
    const made = await owner.post("/api/mnet/add-codes", { workspaceId });
    expect(made.status).toBe(201);
    const body = { code: made.body.code, deviceKey: await hash(`key code ${platform}`), deviceName: "Scanned phone", platform };
    const both = await Promise.all([service("redeem", body), service("redeem", body)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 403]);
    const joined = both.find((r) => r.status === 200)!.body;
    expect(joined).toMatchObject({ workspaceId, platform, deviceName: "Scanned phone", role: "owner" });
    expect((await service("redeem", body)).status).toBe(403);
    expect((await d1.db.select().from(mnetAddCodes).where(eq(mnetAddCodes.codeHash, await hash(made.body.code))).get())!.usedAt).toBeTruthy();
    expect((await service("check", { enrollmentIds: [joined.enrollmentId] })).body.results[0].allowed).toBe(true);
    expect((await service("left", { enrollmentIds: [joined.enrollmentId] })).body).toEqual({ removed: 1 });
    expect((await service("check", { enrollmentIds: [joined.enrollmentId] })).body.results[0].allowed).toBe(false);
  });

  it("joins a phone approved through Continue with Multies, and replaces its row when it joins again", async () => {
    const deviceKey = await hash("key approval");
    const join = async (n: number) => {
      const launch = { redirectUri: "mnet://multies/callback", deviceKey, challenge: await hash(verifier), state: await hash(`state ${n}`), platform: "ios" };
      const asked = await owner.post("/api/mnet/authorizations", { ...launch, capability: "enroll", deviceName: "Approved phone", workspaceId });
      expect(asked.status).toBe(201);
      const allowed = await owner.post(`/api/mnet/authorizations/${asked.body.id}/decision`, { decision: "allow" });
      expect(allowed.status).toBe(200);
      return service("exchange", { ...launch, code: allowed.body.code, verifier, workspaceId });
    };
    const first = await join(1), second = await join(2);
    expect([first.status, second.status]).toEqual([200, 200]);
    const rows = await d1.db.select().from(mnetEnrollments).where(eq(mnetEnrollments.deviceKey, deviceKey));
    expect(rows.filter((r) => r.status === "active").map((r) => r.id)).toEqual([second.body.enrollmentId]);
    expect(rows).toHaveLength(2);
  });

  it("undoes every statement when one fails", async () => {
    await expect(atomically(d1.db, [
      sql`UPDATE mnet_enrollments SET device_name = ${"half done"}`,
      sql`INSERT INTO mnet_enrollments (id) VALUES (${"enr_incomplete"})`,
    ])).rejects.toThrow();
    expect(await d1.db.select().from(mnetEnrollments).where(eq(mnetEnrollments.deviceName, "half done"))).toHaveLength(0);
  });
});
