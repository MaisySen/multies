import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import { signUpAs } from "./console-kit";
import { hash } from "@/server/services/mnet";
import { invalidateFlagOverrides, FLAG_MEMO_MS } from "@/server/services/console/flags";
import { members, users } from "@/server/db/schema";

// Mnet for chosen workspaces: the workspace scoped flag "mnetEnroll" (off by default, turned on per workspace in the
// operator console). Joining needs it; devices that already joined never depend on it.

const SECRET = "test-service-secret-".padEnd(48, "f");
const CONTROL = "https://control.example.test";
const PASSWORD = "a-strong-password";
const verifier = "v".repeat(64);
let ctx: Awaited<ReturnType<typeof makeTestApp>>;
let signups = 0;

async function person(email: string, name: string, workspace = "Own") {
  const c = new Client(ctx.app);
  const r = await c.call("POST", "/api/auth/sign-up/email", { name, email, password: PASSWORD }, { "cf-connecting-ip": `198.51.100.${++signups}` });
  if (r.status !== 200) throw new Error(`signup failed: ${r.status}`);
  if (workspace) await c.patch("/api/org", { name: workspace });
  const u = (await ctx.db.select().from(users).where(eq(users.email, email)).get())!;
  await ctx.db.update(users).set({ emailVerified: true }).where(eq(users.id, u.id));
  return { c, id: u.id, workspaceId: (await ctx.db.select().from(members).where(eq(members.userId, u.id)).get())!.organizationId };
}
async function service(path: string, body: unknown) {
  const r = await ctx.app.request(`/api/mnet/service/${path}`, { method: "POST", headers: { host: "localhost", "content-type": "application/json", authorization: `Bearer ${SECRET}` }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
}
async function phone(seed: string) {
  return { redirectUri: "mnet://multies/callback", deviceKey: await hash(`key ${seed}`), challenge: await hash(verifier), state: await hash(`state ${seed}`), platform: "android", capability: "enroll", deviceName: "Phone" };
}
const launchQuery = (launch: Record<string, string>) => `/api/mnet/authorize?${new URLSearchParams(launch)}`;

let ops: Client;
async function setFlag(orgId: string, value: boolean | null) {
  const path = `/api/console/flags/mnetEnroll/workspaces/${orgId}`;
  const r = value === null ? await ops.call("DELETE", path, { reason: "Mnet pilot ends here" }) : await ops.put(path, { value, reason: "Mnet pilot for this workspace" });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}

beforeEach(async () => {
  ctx = await makeTestApp({ MNET_DEVICE_BRIDGE: "on", MNET_SERVICE_SECRET: SECRET, MNET_CONTROL_URL: CONTROL }, { fetch: (async () => Response.json({ devices: [] })) as typeof fetch });
  ({ c: ops } = await signUpAs(ctx, "mnet-ops@ops.test", "ops_admin", "Ops HQ"));
});

describe("Mnet for chosen workspaces", () => {
  it("is off for every workspace until an operator turns it on for one, and then only that one", async () => {
    const pilot = await person("mnet-flag-pilot@example.test", "Pia Pilot", "Pilot Team");
    const other = await person("mnet-flag-other@example.test", "Oli Other", "Other Team");
    const launch = await phone("pilot");
    // Off everywhere by default: no workspace offered, nothing to prepare, no codes, no list, false in the config.
    expect((await pilot.c.get(launchQuery(launch))).body.workspaces).toEqual([]);
    expect((await pilot.c.post("/api/mnet/authorizations", { ...launch, workspaceId: pilot.workspaceId })).status).toBe(403);
    expect((await pilot.c.post("/api/mnet/add-codes", { workspaceId: pilot.workspaceId })).status).toBe(403);
    expect((await pilot.c.get(`/api/mnet/workspace-devices?workspaceId=${pilot.workspaceId}`)).status).toBe(403);
    expect((await pilot.c.get("/api/config")).body.mnetEnroll).toBe(false);
    expect((await pilot.c.get("/api/account/me")).body.flags?.mnetEnroll).toBeUndefined();

    await setFlag(pilot.workspaceId, true);

    // On for the pilot workspace, at once in this isolate (the console change drops the flag cache).
    expect((await pilot.c.get(launchQuery(launch))).body.workspaces).toEqual([{ id: pilot.workspaceId, name: "Pilot Team" }]);
    expect((await pilot.c.get("/api/account/me")).body.flags).toMatchObject({ mnetEnroll: true });
    const code = (await pilot.c.post("/api/mnet/add-codes", { workspaceId: pilot.workspaceId })).body.code as string;
    const joined = await service("redeem", { code, deviceKey: await hash("key pilot device"), deviceName: "Pilot phone", platform: "android" });
    expect(joined.status).toBe(200);
    expect((await pilot.c.get(`/api/mnet/workspace-devices?workspaceId=${pilot.workspaceId}`)).body.devices).toHaveLength(1);
    // Still off for every other workspace.
    expect((await other.c.get(launchQuery(await phone("other")))).body.workspaces).toEqual([]);
    expect((await other.c.post("/api/mnet/add-codes", { workspaceId: other.workspaceId })).status).toBe(403);
    expect((await other.c.get("/api/account/me")).body.flags?.mnetEnroll).toBeUndefined();
  });

  it("offers only turned on workspaces to a person in several, and says so when there are none", async () => {
    const owner = await person("mnet-flag-multi@example.test", "Max Multi", "First Team");
    const invite = await owner.c.post("/api/team/invites", { email: "mnet-flag-member@example.test", role: "member" });
    const member = await person("mnet-flag-member@example.test", "Mia Member", "Mia Own");
    expect((await member.c.post(`/api/invites/${invite.body.link.split("/invite/")[1]}/accept`)).status).toBe(200);
    await setFlag(owner.workspaceId, true);
    const ids = (await member.c.get(launchQuery(await phone("multi")))).body.workspaces.map((w: { id: string }) => w.id);
    expect(ids).toEqual([owner.workspaceId]);
    expect((await member.c.post("/api/mnet/authorizations", { ...(await phone("own")), workspaceId: member.workspaceId })).status).toBe(403);
    expect((await member.c.post("/api/mnet/authorizations", { ...(await phone("team")), workspaceId: owner.workspaceId })).status).toBe(201);
  });

  it("stops new joins when turned off again, but devices that joined keep working until removed", async () => {
    const pilot = await person("mnet-flag-off@example.test", "Fay Off", "Off Team");
    await setFlag(pilot.workspaceId, true);
    const code = (await pilot.c.post("/api/mnet/add-codes", { workspaceId: pilot.workspaceId })).body.code as string;
    const enrollment = (await service("redeem", { code, deviceKey: await hash("key kept"), deviceName: "Kept phone", platform: "android" })).body.enrollmentId as string;
    // An approval allowed while on, and an add code made while on.
    const launch = await phone("approved before");
    const prepared = await pilot.c.post("/api/mnet/authorizations", { ...launch, workspaceId: pilot.workspaceId });
    const allowed = await pilot.c.post(`/api/mnet/authorizations/${prepared.body.id}/decision`, { decision: "allow" });
    const pending = await pilot.c.post("/api/mnet/authorizations", { ...(await phone("pending")), workspaceId: pilot.workspaceId });
    const spare = (await pilot.c.post("/api/mnet/add-codes", { workspaceId: pilot.workspaceId })).body.code as string;

    await setFlag(pilot.workspaceId, false);

    const { capability: _c, deviceName: _n, ...binding } = launch;
    expect((await service("exchange", { ...binding, code: allowed.body.code, verifier, workspaceId: pilot.workspaceId })).status).toBe(403);
    expect((await service("redeem", { code: spare, deviceKey: await hash("key late"), deviceName: "Late phone", platform: "android" })).status).toBe(403);
    expect((await pilot.c.post(`/api/mnet/authorizations/${pending.body.id}/decision`, { decision: "allow" })).status).toBe(403);
    expect((await pilot.c.post("/api/mnet/add-codes", { workspaceId: pilot.workspaceId })).status).toBe(403);
    expect((await pilot.c.get(`/api/mnet/workspace-devices?workspaceId=${pilot.workspaceId}`)).status).toBe(403);
    // The device that joined is still allowed, still reported left, and can still be removed.
    expect((await service("check", { enrollmentIds: [enrollment] })).body.results[0].allowed).toBe(true);
    expect((await pilot.c.del(`/api/mnet/enrollments/${enrollment}`)).status).toBe(200);
    expect((await service("check", { enrollmentIds: [enrollment] })).body.results[0].allowed).toBe(false);
    // The older desktop list flow does not use the flag.
    const desktop = { redirectUri: "http://127.0.0.1:32145/mnet/callback", deviceKey: await hash("desk"), challenge: await hash(verifier), state: await hash("desk state"), platform: "linux", workspaceId: pilot.workspaceId };
    expect((await pilot.c.post("/api/mnet/authorizations", desktop)).status).toBe(201);
  });

  it("refuses joins when the flag cannot be read, and leaves devices that joined alone", async () => {
    const pilot = await person("mnet-flag-unreadable@example.test", "Una Readable", "Read Team");
    await setFlag(pilot.workspaceId, true);
    const code = (await pilot.c.post("/api/mnet/add-codes", { workspaceId: pilot.workspaceId })).body.code as string;
    const enrollment = (await service("redeem", { code, deviceKey: await hash("key read"), deviceName: "Read phone", platform: "android" })).body.enrollmentId as string;
    const spare = (await pilot.c.post("/api/mnet/add-codes", { workspaceId: pilot.workspaceId })).body.code as string;
    await ctx.db.run(sql`ALTER TABLE feature_flag_overrides RENAME TO feature_flag_overrides_away`);
    invalidateFlagOverrides(ctx.deps);
    try {
      expect((await pilot.c.post("/api/mnet/add-codes", { workspaceId: pilot.workspaceId })).status).toBe(503);
      expect((await pilot.c.post("/api/mnet/authorizations", { ...(await phone("unread")), workspaceId: pilot.workspaceId })).status).toBe(503);
      expect((await service("redeem", { code: spare, deviceKey: await hash("key unread"), deviceName: "Unread phone", platform: "android" })).status).toBe(503);
      expect((await service("check", { enrollmentIds: [enrollment] })).body.results[0].allowed).toBe(true);
      expect((await service("left", { enrollmentIds: [] })).status).toBe(200);
    } finally {
      await ctx.db.run(sql`ALTER TABLE feature_flag_overrides_away RENAME TO feature_flag_overrides`);
      invalidateFlagOverrides(ctx.deps);
    }
    expect((await service("redeem", { code: spare, deviceKey: await hash("key unread"), deviceName: "Unread phone", platform: "android" })).status).toBe(200);
  });

  it("can only be turned on by an operator, never by the workspace's own owner or admin", async () => {
    const owner = await person("mnet-flag-self@example.test", "Sam Self", "Self Team");
    const path = `/api/console/flags/mnetEnroll/workspaces/${owner.workspaceId}`;
    expect((await owner.c.put(path, { value: true, reason: "Turning it on myself" })).status).toBe(403);
    expect((await owner.c.put("/api/console/flags/mnetEnroll/global", { value: true, reason: "Turning it on myself" })).status).toBe(403);
    expect((await owner.c.post("/api/mnet/add-codes", { workspaceId: owner.workspaceId })).status).toBe(403);
    // Operators see it in the registry as a workspace flag that can change without a deploy.
    const listed = await ops.get("/api/console/flags/mnetEnroll");
    expect(listed.status).toBe(200);
    expect(JSON.stringify(listed.body)).toContain("\"scope\":\"workspace\"");
    expect(JSON.stringify(listed.body)).toContain("\"runtime\":true");
    expect(FLAG_MEMO_MS).toBe(60_000);
  });
});
