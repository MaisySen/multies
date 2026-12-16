import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import { hash } from "@/server/services/mnet";
import { contentReports, members, mnetEnrollments, users } from "@/server/db/schema";
import { authFor } from "@/server/auth/options";
import { actOnReport } from "@/server/services/suite/reports-r35";
import { maybeAutoSuspend, recordAbuse } from "@/server/services/abuse";

// Mnet for Multies: who may add devices (the mnetEnroll signal, workspace guests), the per person limit on the Allow
// page steps, and the revocation hooks the enrollment tests do not reach. Mnet control is a fake fetch.

const SECRET = "test-service-secret-".padEnd(48, "z");
const CONTROL = "https://control.example.test";
const PASSWORD = "a-strong-password";
const verifier = "v".repeat(64);
// MNET_ENROLL turns the workspace flag on for every workspace; tests/mnet-workspace-flag.test.ts covers choosing workspaces.
const ENV = { MNET_DEVICE_BRIDGE: "on", MNET_SERVICE_SECRET: SECRET, MNET_CONTROL_URL: CONTROL, MNET_ENROLL: "on" };

let ctx: Awaited<ReturnType<typeof makeTestApp>>;
let revoked: string[];
let signups = 0;

async function fakeControl(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = new Request(input, init);
  const url = new URL(req.url);
  if (url.pathname === "/api/multies/revoked") {
    const ids = (JSON.parse(await req.text()) as { enrollment_ids: string[] }).enrollment_ids;
    revoked.push(...ids);
    return Response.json({ removed: ids.length });
  }
  if (url.pathname === "/api/multies/presence") return Response.json({ devices: [] });
  return new Response("ok");
}

/** A confirmed account with its own workspace. Each sign up from its own address (Better Auth allows 5 a minute from one). */
async function person(email: string, name: string, workspace = "Own") {
  const c = new Client(ctx.app);
  const r = await c.call("POST", "/api/auth/sign-up/email", { name, email, password: PASSWORD }, { "cf-connecting-ip": `198.51.100.${++signups}` });
  if (r.status !== 200) throw new Error(`signup failed: ${r.status}`);
  expect((await c.get("/api/account/me")).status).toBe(200);
  if (workspace) await c.patch("/api/org", { name: workspace });
  const u = (await ctx.db.select().from(users).where(eq(users.email, email)).get())!;
  await ctx.db.update(users).set({ emailVerified: true }).where(eq(users.id, u.id));
  return { c, id: u.id, workspaceId: (await ctx.db.select().from(members).where(eq(members.userId, u.id)).get())!.organizationId };
}
async function join(owner: Client, email: string, name: string) {
  const invite = await owner.post("/api/team/invites", { email, role: "member" });
  expect(invite.status).toBe(201);
  const p = await person(email, name, "");
  expect((await p.c.post(`/api/invites/${invite.body.link.split("/invite/")[1]}/accept`)).status).toBe(200);
  return p;
}
async function service(path: string, body: unknown) {
  const r = await ctx.app.request(`/api/mnet/service/${path}`, { method: "POST", headers: { host: "localhost", "content-type": "application/json", authorization: `Bearer ${SECRET}` }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
}
async function addCode(c: Client, workspaceId: string) {
  const r = await c.post("/api/mnet/add-codes", { workspaceId });
  expect(r.status).toBe(201);
  return r.body.code as string;
}
async function enroll(c: Client, workspaceId: string, seed: string) {
  const r = await service("redeem", { code: await addCode(c, workspaceId), deviceKey: await hash(`key ${seed}`), deviceName: `Device ${seed}`, platform: "android" });
  expect(r.status).toBe(200);
  return r.body.enrollmentId as string;
}
async function allowed(id: string) {
  return (await service("check", { enrollmentIds: [id] })).body.results[0].allowed as boolean;
}
const status = async (id: string) => (await ctx.db.select().from(mnetEnrollments).where(eq(mnetEnrollments.id, id)).get())?.status ?? "gone";
async function phone(seed: string) {
  return { redirectUri: "mnet://multies/callback", deviceKey: await hash(`key ${seed}`), challenge: await hash(verifier), state: await hash(`state ${seed}`), platform: "android", capability: "enroll", deviceName: "Phone" };
}

beforeEach(async () => {
  revoked = [];
  ctx = await makeTestApp(ENV, { fetch: fakeControl as typeof fetch });
});

describe("Mnet: the signal that adding devices is set up", () => {
  it("answers mnetEnroll only with the bridge, the secret and control's address all set, and never their values", async () => {
    const owner = await person("mnet-signal@example.test", "Sig Nal");
    const config = await owner.c.get("/api/config");
    expect(config.body).toMatchObject({ mnetDeviceBridge: true, mnetEnroll: true });
    const text = JSON.stringify(config.body);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("control.example.test");
    expect((await new Client(ctx.app).get("/api/config")).body.mnetEnroll).toBeUndefined(); // signed out: not a public switch
    const partial: Record<string, string>[] = [
      { MNET_DEVICE_BRIDGE: "on", MNET_SERVICE_SECRET: SECRET, MNET_ENROLL: "on" },
      { MNET_DEVICE_BRIDGE: "on", MNET_CONTROL_URL: CONTROL, MNET_ENROLL: "on" },
      { MNET_SERVICE_SECRET: SECRET, MNET_CONTROL_URL: CONTROL, MNET_ENROLL: "on" },
      { MNET_DEVICE_BRIDGE: "on", MNET_SERVICE_SECRET: "too-short", MNET_CONTROL_URL: CONTROL, MNET_ENROLL: "on" },
      { MNET_DEVICE_BRIDGE: "on", MNET_SERVICE_SECRET: SECRET, MNET_CONTROL_URL: "http://control.example.test", MNET_ENROLL: "on" },
      { MNET_DEVICE_BRIDGE: "on", MNET_SERVICE_SECRET: SECRET, MNET_CONTROL_URL: CONTROL },
    ];
    for (const env of partial) {
      ctx = await makeTestApp(env, { fetch: fakeControl as typeof fetch });
      const p = await person(`mnet-signal-${++signups}@example.test`, "Sig Nal");
      expect((await p.c.get("/api/config")).body.mnetEnroll, JSON.stringify(env)).toBe(false);
      // 404 while the server settings are incomplete; 403 when only the workspace's flag is off.
      expect([403, 404]).toContain((await p.c.post("/api/mnet/add-codes", { workspaceId: p.workspaceId })).status);
    }
  });
});

describe("Mnet: workspace guests", () => {
  it("keeps guests out of enrolling, add codes and the device list, and drops a member made a guest at the next check", async () => {
    const owner = await person("mnet-guest-owner@example.test", "Owen Owner", "Team");
    const mate = await join(owner.c, "mnet-guest-mate@example.test", "Gus Guest");
    const ws = owner.workspaceId;
    const device = await enroll(mate.c, ws, "mate phone");
    const launch = await phone("mate approval");
    const p = await mate.c.post("/api/mnet/authorizations", { ...launch, workspaceId: ws });
    expect(p.status).toBe(201);
    const decided = await mate.c.post(`/api/mnet/authorizations/${p.body.id}/decision`, { decision: "allow" });
    expect(decided.status).toBe(200);
    const unused = await addCode(mate.c, ws);
    expect(await allowed(device)).toBe(true);

    await ctx.db.update(members).set({ role: "guest" }).where(eq(members.userId, mate.id));

    expect(await allowed(device)).toBe(false);
    const { capability: _c, deviceName: _n, ...binding } = launch;
    expect((await service("exchange", { ...binding, code: decided.body.code, verifier, workspaceId: ws })).status).toBe(403);
    expect((await service("redeem", { code: unused, deviceKey: await hash("key guest"), deviceName: "Guest phone", platform: "android" })).status).toBe(403);
    expect((await mate.c.post("/api/mnet/add-codes", { workspaceId: ws })).status).toBe(403);
    expect((await mate.c.get(`/api/mnet/workspace-devices?workspaceId=${ws}`)).status).toBe(403);
    const { workspaceId: _w, ...q } = { ...(await phone("guest launch")), workspaceId: ws };
    const info = await mate.c.get(`/api/mnet/authorize?${new URLSearchParams(q)}`);
    expect(info.status).toBe(200);
    expect(info.body.workspaces.map((w: { id: string }) => w.id)).not.toContain(ws);
    expect((await mate.c.post("/api/mnet/authorizations", { ...(await phone("guest again")), workspaceId: ws })).status).toBe(403);
    // The owner no longer sees the guest's device.
    expect((await owner.c.get(`/api/mnet/workspace-devices?workspaceId=${ws}`)).body.devices.map((d: { id: string }) => d.id)).not.toContain(device);
    // The older list-only flow is unchanged for a guest.
    const desktop = { redirectUri: "http://127.0.0.1:32145/mnet/callback", deviceKey: await hash("guest desk"), challenge: await hash(verifier), state: await hash("guest desk state"), platform: "linux", workspaceId: ws };
    expect((await mate.c.post("/api/mnet/authorizations", desktop)).status).toBe(201);
  });
});

describe("Mnet: the Allow page behind one office address", () => {
  it("limits signed-in approval steps per person and unauthenticated calls per address", async () => {
    const office = { "cf-connecting-ip": "203.0.113.77" };
    const people: Awaited<ReturnType<typeof person>>[] = [];
    for (let i = 0; i < 8; i++) people.push(await person(`mnet-office-${i}@example.test`, `Office ${i}`));
    for (const [i, p] of people.entries()) {
      const launch = await phone(`office ${i}`);
      const { workspaceId: _w, ...q } = { ...launch, workspaceId: p.workspaceId };
      expect((await p.c.call("GET", `/api/mnet/authorize?${new URLSearchParams(q)}`, undefined, office)).status, `person ${i} launch`).toBe(200);
      const prepared = await p.c.call("POST", "/api/mnet/authorizations", { ...launch, workspaceId: p.workspaceId }, office);
      expect(prepared.status, `person ${i} prepare`).toBe(201);
      expect((await p.c.call("POST", `/api/mnet/authorizations/${prepared.body.id}/decision`, { decision: "allow" }, office)).status, `person ${i} allow`).toBe(200);
    }
    // 24 steps from one address all went through; one person is still held to 20 a minute.
    const first = people[0];
    const { workspaceId: _w, ...q } = { ...(await phone("office again")), workspaceId: first.workspaceId };
    const mine: number[] = [];
    for (let i = 0; i < 18; i++) mine.push((await first.c.call("GET", `/api/mnet/authorize?${new URLSearchParams(q)}`, undefined, office)).status);
    expect(mine.slice(0, 17).every((s) => s === 200)).toBe(true);
    expect(mine.at(-1)).toBe(429);
    // Without a session the address is the key, as before.
    const anon = new Client(ctx.app);
    const theirs: number[] = [];
    for (let i = 0; i < 21; i++) theirs.push((await anon.call("GET", `/api/mnet/authorize?${new URLSearchParams(q)}`, undefined, office)).status);
    expect(theirs.slice(0, 20).every((s) => s === 401)).toBe(true);
    expect(theirs.at(-1)).toBe(429);
  });
});

describe("Mnet: revocation hooks", () => {
  let owner: Awaited<ReturnType<typeof person>>;
  let mate: Awaited<ReturnType<typeof person>>;
  beforeEach(async () => {
    owner = await person("mnet-hook-owner@example.test", "Hook Owner", "Hooks");
    mate = await join(owner.c, "mnet-hook-mate@example.test", "Hook Mate");
  });

  it("ends devices and tells control when an operator bans someone through the admin API", async () => {
    const device = await enroll(mate.c, owner.workspaceId, "admin ban");
    const ops = await person("mnet-hook-ops@example.test", "Op Erator", "Ops");
    await ctx.db.update(users).set({ role: "admin" }).where(eq(users.id, ops.id));
    await authFor(ctx.deps).api.banUser({ headers: new Headers({ cookie: ops.c.cookie, host: "localhost" }), body: { userId: mate.id } });
    expect((await ctx.db.select().from(users).where(eq(users.id, mate.id)).get())!.banned).toBe(true);
    expect(revoked).toEqual([device]);
    expect(await status(device)).toBe("removed");
    expect(await allowed(device)).toBe(false);
  });

  it("ends devices and tells control when a content report suspends someone", async () => {
    const device = await enroll(mate.c, owner.workspaceId, "report ban");
    const ops = await person("mnet-hook-reports@example.test", "Re Viewer", "Reviews");
    await ctx.db.insert(contentReports).values({ id: "rpt_mnet_hook", reporterUserId: owner.id, orgId: owner.workspaceId, targetType: "user", targetUserId: mate.id, reason: "spam", createdAt: new Date() });
    await actOnReport(ctx.deps, { userId: ops.id }, "rpt_mnet_hook", { action: "suspend_user" });
    expect(revoked).toEqual([device]);
    expect(await allowed(device)).toBe(false);
  });

  it("ends every device and tells control when the spam rule suspends a new workspace", async () => {
    const mine = await enroll(owner.c, owner.workspaceId, "auto owner");
    const theirs = await enroll(mate.c, owner.workspaceId, "auto mate");
    for (let i = 0; i < 3; i++) await recordAbuse(ctx.deps, owner.workspaceId, "outbound_held", 1, "held for the test");
    expect(await maybeAutoSuspend(ctx.deps, owner.workspaceId, 1)).toBe(true);
    expect(revoked.sort()).toEqual([mine, theirs].sort());
    expect(await allowed(mine)).toBe(false);
    expect(await allowed(theirs)).toBe(false);
  });

  it("tells control before a deleted workspace takes its enrollments with it", async () => {
    const mine = await enroll(owner.c, owner.workspaceId, "deleted owner");
    const theirs = await enroll(mate.c, owner.workspaceId, "deleted mate");
    const r = await owner.c.call("DELETE", "/api/account/workspace", { password: PASSWORD });
    expect(r.status).toBe(200);
    expect(revoked.sort()).toEqual([mine, theirs].sort());
    expect(await status(mine)).toBe("gone");
    expect(await allowed(mine)).toBe(false);
  });

  it("tells control before a deleted account takes its enrollments with it", async () => {
    const theirs = await enroll(mate.c, owner.workspaceId, "account mate");
    const mine = await enroll(owner.c, owner.workspaceId, "account owner");
    const r = await mate.c.call("DELETE", "/api/account", { confirm: "DELETE", password: PASSWORD });
    expect(r.status).toBe(200);
    expect(revoked).toEqual([theirs]);
    expect(await status(theirs)).toBe("gone");
    expect(await allowed(theirs)).toBe(false);
    expect(await allowed(mine)).toBe(true);
  });
});
