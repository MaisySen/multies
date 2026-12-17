import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import { createApp } from "@/server/app";
import { hash, redirectFits } from "@/server/services/mnet";
import { auditLogs, members, mnetAddCodes, mnetDevices, mnetEnrollments, organizations, users } from "@/server/db/schema";
import { banUser } from "@/server/services/console/users";
import { suspendWorkspace } from "@/server/services/console/moderation";
import { scimDeleteUser, scimPatchUser } from "@/server/services/scim";

// Mnet for Multies enrollment: Android return address, enroll approvals, Mnet control's service routes, the Devices
// page API and revocation notices. Mnet control is a fake fetch; nothing here leaves the process.

const SECRET = "test-service-secret-".padEnd(48, "x");
const CONTROL = "https://control.example.test";
const verifier = "v".repeat(64);

interface Call { url: string; method: string; auth: string | null; body: unknown }
let calls: Call[];
/** What the fake control answers for presence. Default: control holds every enrollment, all online. */
let presence: (workspaceId: string) => Promise<Response>;

async function fakeControl(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = new Request(input, init);
  const text = req.method === "POST" ? await req.text() : "";
  calls.push({ url: req.url, method: req.method, auth: req.headers.get("authorization"), body: text ? JSON.parse(text) : null });
  const url = new URL(req.url);
  if (url.pathname === "/api/multies/presence") return presence(url.searchParams.get("workspace_id") ?? "");
  if (url.pathname === "/api/multies/revoked") return Response.json({ removed: (JSON.parse(text).enrollment_ids as string[]).length });
  return new Response("not found", { status: 404 });
}

let ctx: Awaited<ReturnType<typeof makeTestApp>>;
let owner: Client;
let ownerId: string;
let workspaceId: string;

async function verified(email: string) {
  const u = (await ctx.db.select().from(users).where(eq(users.email, email)).get())!;
  await ctx.db.update(users).set({ emailVerified: true }).where(eq(users.id, u.id));
  return u.id;
}
async function service(path: string, body: unknown, headers: Record<string, string> = {}) {
  const r = await ctx.app.request(`/api/mnet/service/${path}`, {
    method: "POST",
    headers: { host: "localhost", "content-type": "application/json", authorization: `Bearer ${SECRET}`, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
}
async function phone(seed: string, name = "Test Phone") {
  return {
    redirectUri: "mnet://multies/callback", deviceKey: await hash(`key ${seed}`), challenge: await hash(verifier),
    state: await hash(`state ${seed}`), platform: "android", capability: "enroll", deviceName: name,
  };
}
async function approve(client: Client, launch: Record<string, string>, ws = workspaceId) {
  const p = await client.post("/api/mnet/authorizations", { ...launch, workspaceId: ws });
  expect(p.status).toBe(201);
  const a = await client.post(`/api/mnet/authorizations/${p.body.id}/decision`, { decision: "allow" });
  expect(a.status).toBe(200);
  return { id: p.body.id as string, code: a.body.code as string, redirectTo: a.body.redirectTo as string };
}
async function exchangeBody(launch: Record<string, string>, code: string, ws = workspaceId) {
  const { capability: _c, deviceName: _n, ...binding } = launch;
  return { ...binding, code, verifier, workspaceId: ws };
}
async function addCode(client: Client, ws = workspaceId) {
  const r = await client.post("/api/mnet/add-codes", { workspaceId: ws });
  expect(r.status).toBe(201);
  return r.body.code as string;
}
async function enrollWithCode(client: Client, seed: string, ws = workspaceId) {
  const r = await service("redeem", { code: await addCode(client, ws), deviceKey: await hash(`key ${seed}`), deviceName: `Device ${seed}`, platform: "android" });
  expect(r.status).toBe(200);
  return r.body.enrollmentId as string;
}
async function allowed(id: string) {
  const r = await service("check", { enrollmentIds: [id] });
  expect(r.status).toBe(200);
  return r.body.results[0].allowed as boolean;
}
const revokedIds = () => calls.filter((c) => c.url.endsWith("/api/multies/revoked")).flatMap((c) => (c.body as { enrollment_ids: string[] }).enrollment_ids);
/** A second person who joins the owner's workspace as a member. */
async function teammate(email: string, name: string) {
  const invite = await owner.post("/api/team/invites", { email, role: "member" });
  expect(invite.status).toBe(201);
  const mate = new Client(ctx.app);
  await mate.signup(email, name, "");
  const id = await verified(email);
  expect((await mate.post(`/api/invites/${invite.body.link.split("/invite/")[1]}/accept`)).status).toBe(200);
  return { mate, id };
}

beforeEach(async () => {
  calls = [];
  presence = async () => {
    const rows = await ctx.db.select({ id: mnetEnrollments.id }).from(mnetEnrollments).where(eq(mnetEnrollments.status, "active"));
    return Response.json({ devices: rows.map((r) => ({ enrollment_id: r.id, online: true, last_seen_ms: 1_800_000_000_000, mesh_ip: "100.64.0.2" })) });
  };
  ctx = await makeTestApp({ MNET_DEVICE_BRIDGE: "on", MNET_SERVICE_SECRET: SECRET, MNET_CONTROL_URL: CONTROL, MNET_ENROLL: "on" }, { fetch: fakeControl as typeof fetch });
  owner = new Client(ctx.app);
  await owner.signup("mnet-enroll-owner@example.test", "Robin Owner");
  ownerId = await verified("mnet-enroll-owner@example.test");
  workspaceId = (await ctx.db.select().from(members).where(eq(members.userId, ownerId)).get())!.organizationId;
});

describe("Mnet enrollment: launch and approval", () => {
  it("accepts the Android return address only in its exact form, only to enroll", async () => {
    const launch = await phone("a");
    const { workspaceId: _w, ...q } = { ...launch, workspaceId };
    const info = await owner.get(`/api/mnet/authorize?${new URLSearchParams(q)}`);
    expect(info.status).toBe(200);
    expect(info.body).toMatchObject({ capabilities: ["enroll"], deviceName: "Test Phone", name: "Robin Owner", workspaces: [{ id: workspaceId, name: "Acme" }] });
    // Refused at parsing, before any sign in check: sent without a session, each from its own address, so the
    // per address limit is not what this test checks.
    let n = 0;
    const anon = new Client(ctx.app);
    const from = () => ({ "cf-connecting-ip": `198.51.100.${++n}` });
    const get = (path: string) => anon.call("GET", path, undefined, from());
    const post = (path: string, body: unknown) => anon.call("POST", path, body, from());
    for (const redirectUri of ["mnet://multies/callback/", "mnet://multies/callback?x=1", "mnet://multies/callback#f", "MNET://multies/callback", "mnet://evil/callback", "mnet://multies/other", "http://127.0.0.1:32145/mnet/callback", "mnet:/multies/callback"]) {
      expect((await get(`/api/mnet/authorize?${new URLSearchParams({ ...q, redirectUri })}`)).status, redirectUri).toBe(400);
      expect((await post("/api/mnet/authorizations", { ...launch, redirectUri, workspaceId })).status, redirectUri).toBe(400);
    }
    // Android never takes the list capability; desktop never takes the app's address.
    const { capability: _c, ...noCapability } = q;
    expect((await get(`/api/mnet/authorize?${new URLSearchParams(noCapability)}`)).status).toBe(400);
    expect((await get(`/api/mnet/authorize?${new URLSearchParams({ ...q, capability: "list" })}`)).status).toBe(400);
    expect((await post("/api/mnet/authorizations", { ...launch, platform: "linux", workspaceId })).status).toBe(400);
    for (const deviceName of ["", "   ", "x".repeat(41), "bad\nname", "tab\tname", "evil\u202ename"]) {
      expect((await post("/api/mnet/authorizations", { ...launch, deviceName, workspaceId })).status, JSON.stringify(deviceName)).toBe(400);
    }
    expect(await ctx.db.select().from(mnetDevices)).toHaveLength(0);
    const { redirectTo, id } = await approve(owner, { ...launch, deviceName: "  Edited Name  " });
    const back = new URL(redirectTo);
    expect(`${back.protocol}//${back.host}${back.pathname}`).toBe("mnet://multies/callback");
    expect(back.searchParams.get("state")).toBe(launch.state);
    expect(back.searchParams.get("workspaceId")).toBe(workspaceId);
    expect(back.searchParams.get("code")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const row = (await ctx.db.select().from(mnetDevices).where(eq(mnetDevices.id, id)).get())!;
    expect(row).toMatchObject({ capability: "enroll", deviceName: "Edited Name", platform: "android", status: "approved" });
  });

  it("enrolls once through service/exchange and refuses a replayed code", async () => {
    const launch = await phone("b");
    const { code } = await approve(owner, launch);
    const r = await service("exchange", await exchangeBody(launch, code));
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      enrollmentId: expect.stringMatching(/^enr_[0-9a-z]{16}$/), userId: ownerId, userName: "Robin Owner", workspaceId, workspaceName: "Acme",
      deviceKey: launch.deviceKey, deviceName: "Test Phone", platform: "android", role: "owner",
    });
    // Identifiers and codes in the form Mnet control accepts.
    for (const v of [r.body.enrollmentId, r.body.userId, r.body.workspaceId]) expect(v).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
    expect(code).toMatch(/^[A-Za-z0-9._~-]{16,512}$/);
    expect((await service("exchange", await exchangeBody(launch, code))).status).toBe(403);
    const rows = await ctx.db.select().from(mnetEnrollments);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "active", userId: ownerId, deviceKey: launch.deviceKey });
    expect((await ctx.db.select().from(mnetDevices).get())!).toMatchObject({ status: "enrolled", codeHash: null, credentialHash: null });
    const logged = await ctx.db.select().from(auditLogs).where(eq(auditLogs.action, "mnet.enrollment_created"));
    expect(logged).toHaveLength(1);
    expect(JSON.stringify(logged)).not.toContain(code);
  });

  it("refuses a wrong verifier, state, device key, workspace, platform or address without consuming the code", async () => {
    const launch = await phone("c");
    const { code } = await approve(owner, launch);
    const good = await exchangeBody(launch, code);
    for (const extra of [{ verifier: "x".repeat(64) }, { state: await hash("other state") }, { deviceKey: await hash("other key") }, { workspaceId: "foreign" }, { challenge: await hash("w".repeat(64)) }]) {
      expect((await service("exchange", { ...good, ...extra })).status, JSON.stringify(extra)).toBe(403);
    }
    for (const extra of [{ platform: "linux" }, { redirectUri: "mnet://multies/callback/" }, { deviceName: "extra" }]) {
      expect((await service("exchange", { ...good, ...extra })).status, JSON.stringify(extra)).toBe(400);
    }
    expect(await ctx.db.select().from(mnetEnrollments)).toHaveLength(0);
    const results = await Promise.all([service("exchange", good), service("exchange", good)]);
    expect(results.map((x) => x.status).sort()).toEqual([200, 403]);
    expect(await ctx.db.select().from(mnetEnrollments)).toHaveLength(1);
  });

  it("keeps /token for list approvals only and refuses an enroll approval there", async () => {
    const desktop = { redirectUri: "http://127.0.0.1:32145/mnet/callback", deviceKey: await hash("desk key"), challenge: await hash(verifier), state: await hash("desk state"), platform: "linux", capability: "enroll" };
    const { code } = await approve(owner, desktop);
    const { capability: _c, ...proof } = desktop;
    const token = await ctx.app.request("/api/mnet/token", { method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: JSON.stringify({ ...proof, code, verifier, workspaceId }) });
    expect(token.status).toBe(403);
    // The refused /token call did not consume it: Mnet control can still finish the join.
    const r = await service("exchange", await exchangeBody(desktop, code));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ platform: "linux", deviceName: "Linux computer" });
    // A list approval exchanged at /token cannot join a network.
    const list = { ...desktop, capability: "list", state: await hash("list state") };
    const listed = await approve(owner, list);
    expect((await service("exchange", await exchangeBody(list, listed.code))).status).toBe(403);
  });

  it("turns enrolling off without the service secret while the desktop list flow keeps working", async () => {
    ctx = await makeTestApp({ MNET_DEVICE_BRIDGE: "on", MNET_SERVICE_SECRET: "too-short", MNET_ENROLL: "on" }, { fetch: fakeControl as typeof fetch });
    const off = new Client(ctx.app);
    await off.signup("mnet-off-secret@example.test");
    await verified("mnet-off-secret@example.test");
    const ws = (await ctx.db.select().from(members).get())!.organizationId;
    expect((await service("check", { enrollmentIds: [] })).status).toBe(404);
    expect((await off.post("/api/mnet/add-codes", { workspaceId: ws })).status).toBe(404);
    const launch = await phone("d");
    expect((await off.post("/api/mnet/authorizations", { ...launch, workspaceId: ws })).status).toBe(404);
    const desktop = { redirectUri: "http://127.0.0.1:32145/mnet/callback", deviceKey: await hash("desk"), challenge: await hash(verifier), state: await hash("desk state"), platform: "linux" };
    expect((await off.post("/api/mnet/authorizations", { ...desktop, workspaceId: ws })).status).toBe(201);
  });
});

describe("Mnet enrollment: service routes", () => {
  it("needs the exact secret and refuses cookies, Origin, unknown fields, duplicate keys and oversize bodies", async () => {
    const body = { enrollmentIds: [] };
    const raw = (headers: Record<string, string>) => ctx.app.request("/api/mnet/service/check", { method: "POST", headers: { host: "localhost", "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    expect((await raw({})).status).toBe(401);
    for (const authorization of [`Bearer ${SECRET}x`, `Bearer ${SECRET.slice(0, -1)}`, SECRET, `Basic ${SECRET}`, "Bearer "]) expect((await raw({ authorization })).status, authorization).toBe(401);
    expect((await service("check", body, { cookie: owner.cookie })).status).toBe(403);
    expect((await service("check", body, { origin: "http://localhost" })).status).toBe(403);
    expect((await service("check", { enrollmentIds: [], extra: 1 })).status).toBe(400);
    expect((await service("check", '{"enrollmentIds":[],"enrollmentIds":["x"]}')).status).toBe(400);
    expect((await service("check", '{"enrollmentIds":[],"enrollment\\u0049ds":["x"]}')).status).toBe(400);
    expect((await service("check", { enrollmentIds: Array.from({ length: 201 }, (_, i) => `id${i}`) })).status).toBe(400);
    expect((await service("redeem", { code: await hash("c"), deviceKey: await hash("k"), deviceName: "x".repeat(9000), platform: "android" })).status).toBe(400);
    expect((await service("nothing-here", body)).status).toBe(404);
    expect((await service("check", body)).status).toBe(200);
  });

  it("gives authenticated service calls their own budget; unauthenticated calls stay limited per address", async () => {
    for (let i = 0; i < 120; i++) expect((await service("check", { enrollmentIds: [] }, { "cf-connecting-ip": "203.0.113.7" })).status, `call ${i}`).toBe(200);
    const statuses: number[] = [];
    for (let i = 0; i < 22; i++) statuses.push((await service("check", { enrollmentIds: [] }, { authorization: "Bearer wrong", "cf-connecting-ip": "203.0.113.8" })).status);
    expect(statuses.slice(0, 20).every((s) => s === 401)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
    // The address that was refused can still make authenticated calls.
    expect((await service("check", { enrollmentIds: [] }, { "cf-connecting-ip": "203.0.113.8" })).status).toBe(200);
  });

  it("adds an iPhone as an iPhone, and no other kind of device", async () => {
    const body = { code: await addCode(owner), deviceKey: await hash("key iphone"), deviceName: "Robin's iPhone", platform: "ios" };
    expect((await service("redeem", { ...body, platform: "tv" })).status).toBe(400);
    const joined = await service("redeem", body);
    expect(joined.status).toBe(200);
    expect(joined.body).toMatchObject({ deviceName: "Robin's iPhone", platform: "ios" });
    const fits = (platform: string, redirectUri: string, capability: string) => redirectFits({ platform, redirectUri, capability });
    expect(fits("ios", "mnet://multies/callback", "enroll")).toBe(true);
    expect(fits("ios", "mnet://multies/callback", "list")).toBe(false);
    expect(fits("ios", "http://127.0.0.1:32145/mnet/callback", "enroll")).toBe(false);
    await ctx.db.delete(mnetEnrollments).where(eq(mnetEnrollments.id, joined.body.enrollmentId));
  });

  it("redeems an add code once and refuses reuse and expiry", async () => {
    const r = await owner.post("/api/mnet/add-codes", { workspaceId });
    expect(r.status).toBe(201);
    expect(r.body).toEqual({ code: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), expiresIn: 300, url: `${ctx.deps.config.appUrl}/mnet/add?c=${r.body.code}` });
    expect(r.body.code).toMatch(/^[A-Za-z0-9._~-]{16,512}$/);
    const stored = (await ctx.db.select().from(mnetAddCodes).get())!;
    expect(stored.codeHash).toBe(await hash(r.body.code));
    const body = { code: r.body.code, deviceKey: await hash("key e"), deviceName: "  Front Desk Phone ", platform: "android" };
    const first = await service("redeem", body);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ userId: ownerId, workspaceId, workspaceName: "Acme", deviceName: "Front Desk Phone", platform: "android", role: "owner" });
    expect(Object.keys(first.body).sort()).toEqual(["deviceKey", "deviceName", "enrollmentId", "platform", "role", "userId", "userName", "workspaceId", "workspaceName"]);
    for (const v of [first.body.enrollmentId, first.body.userId, first.body.workspaceId]) expect(v).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
    expect((await service("redeem", body)).status).toBe(403);
    expect((await service("redeem", { ...body, deviceKey: await hash("key f") })).status).toBe(403);
    const later = await addCode(owner);
    const real = ctx.deps.now;
    ctx.deps.now = () => new Date(real().getTime() + 301_000);
    expect((await service("redeem", { ...body, code: later })).status).toBe(403);
    ctx.deps.now = real;
    expect((await service("redeem", { ...body, code: await hash("never issued") })).status).toBe(403);
    const audits = await ctx.db.select().from(auditLogs).where(eq(auditLogs.action, "mnet.add_code_created"));
    expect(audits).toHaveLength(2);
    expect(JSON.stringify(audits)).not.toContain(r.body.code);
    // Not eligible in another workspace.
    const other = new Client(ctx.app);
    await other.signup("mnet-other@example.test");
    await verified("mnet-other@example.test");
    expect((await other.post("/api/mnet/add-codes", { workspaceId })).status).toBe(403);
  });

  it("re-enrolling the same key replaces the old row, also when two joins race", async () => {
    const first = await enrollWithCode(owner, "same");
    const second = await enrollWithCode(owner, "same");
    expect(second).not.toBe(first);
    const old = (await ctx.db.select().from(mnetEnrollments).where(eq(mnetEnrollments.id, first)).get())!;
    expect(old).toMatchObject({ status: "removed", removedBy: "replaced" });
    expect(await allowed(first)).toBe(false);
    expect(await allowed(second)).toBe(true);
    const [a, b] = [await addCode(owner), await addCode(owner)];
    const key = await hash("key race");
    const raced = await Promise.all([a, b].map((code) => service("redeem", { code, deviceKey: key, deviceName: "Race", platform: "android" })));
    expect(raced.map((x) => x.status)).toEqual([200, 200]);
    expect(await ctx.db.select().from(mnetEnrollments).where(and(eq(mnetEnrollments.deviceKey, key), eq(mnetEnrollments.status, "active")))).toHaveLength(1);
    expect(revokedIds()).toEqual([]);
  });

  it("checks live eligibility without a browser session and refuses unknown ids", async () => {
    const id = await enrollWithCode(owner, "g");
    await ctx.db.delete((await import("@/server/db/schema")).sessions);
    const ok = await service("check", { enrollmentIds: [id, "enr_unknown", id] });
    expect(ok.body.results).toEqual([
      { id, allowed: true, userId: ownerId, userName: "Robin Owner", workspaceId, role: "owner", sharing: { rev: 1, deviceName: "Device g", grants: [{ kind: "mine", id: "", level: "control" }], alwaysAllowed: true, alwaysStop: 0, always: [], paused: false } },
      { id: "enr_unknown", allowed: false, userId: null, userName: null, workspaceId: null, role: null },
    ]);
    const states: [string, () => Promise<unknown>, () => Promise<unknown>][] = [
      ["member disabled", () => ctx.db.update(members).set({ disabledAt: new Date() }).where(eq(members.userId, ownerId)), () => ctx.db.update(members).set({ disabledAt: null }).where(eq(members.userId, ownerId))],
      ["workspace suspended", () => ctx.db.update(organizations).set({ suspendedAt: new Date() }), () => ctx.db.update(organizations).set({ suspendedAt: null })],
      ["demo workspace", () => ctx.db.update(organizations).set({ isDemo: true }), () => ctx.db.update(organizations).set({ isDemo: false })],
      ["user banned", () => ctx.db.update(users).set({ banned: true }).where(eq(users.id, ownerId)), () => ctx.db.update(users).set({ banned: false }).where(eq(users.id, ownerId))],
      ["email unverified", () => ctx.db.update(users).set({ emailVerified: false }).where(eq(users.id, ownerId)), () => ctx.db.update(users).set({ emailVerified: true }).where(eq(users.id, ownerId))],
      ["agent membership", () => ctx.db.update(members).set({ kind: "agent" }).where(eq(members.userId, ownerId)), () => ctx.db.update(members).set({ kind: "human" }).where(eq(members.userId, ownerId))],
    ];
    for (const [name, change, restore] of states) {
      await change();
      expect(await allowed(id), name).toBe(false);
      await restore();
      expect(await allowed(id), `${name} restored`).toBe(true);
    }
    // The exact membership row: removing it and joining again does not bring the device back.
    const membership = (await ctx.db.select().from(members).where(eq(members.userId, ownerId)).get())!;
    await ctx.db.delete(members).where(eq(members.id, membership.id));
    expect(await allowed(id)).toBe(false);
    await ctx.db.insert(members).values({ ...membership, id: "mem_rejoined" });
    expect(await allowed(id)).toBe(false);
  });

  it("checks 200 ids in one call within the database's bound variable limit", async () => {
    const id = await enrollWithCode(owner, "many");
    const ids = [id, ...Array.from({ length: 199 }, (_, i) => `enr_fake${i}`)];
    const r = await service("check", { enrollmentIds: ids });
    expect(r.status).toBe(200);
    expect(r.body.results).toHaveLength(200);
    expect(r.body.results.filter((x: { allowed: boolean }) => x.allowed).map((x: { id: string }) => x.id)).toEqual([id]);
  });

  it("marks devices that left on the Mnet side as removed without calling control back", async () => {
    const id = await enrollWithCode(owner, "left");
    const before = calls.length;
    expect((await service("left", { enrollmentIds: [id, "enr_unknown"] })).body).toEqual({ removed: 1 });
    expect((await service("left", { enrollmentIds: [id] })).body).toEqual({ removed: 0 });
    expect(calls.length).toBe(before);
    expect((await ctx.db.select().from(mnetEnrollments).where(eq(mnetEnrollments.id, id)).get())!).toMatchObject({ status: "removed", removedBy: "device" });
    expect(await ctx.db.select().from(auditLogs).where(eq(auditLogs.action, "mnet.enrollment_left"))).toHaveLength(1);
    expect(await allowed(id)).toBe(false);
  });
});

describe("Mnet enrollment: Devices page and revocation", () => {
  it("lists a member their own devices and those shared with them, and lets only the owner of a device or an admin remove it", async () => {
    const { mate, id: mateId } = await teammate("mnet-mate@example.test", "Sam Member");
    const mine = await enrollWithCode(owner, "owner device");
    const theirs = await enrollWithCode(mate, "mate device");
    const seen = await mate.get(`/api/mnet/workspace-devices?workspaceId=${workspaceId}`);
    expect(seen.status).toBe(200);
    expect(seen.body.canRemoveAll).toBe(false);
    expect(seen.body.truncated).toBe(false);
    const own = {
      id: theirs, deviceName: "Device mate device", platform: "android", userId: mateId, userName: "Sam Member", mine: true, online: true, lastSeen: new Date(1_800_000_000_000).toISOString(),
      shared: true, sharing: { rev: 1, grants: [{ kind: "mine", id: "", name: "", level: "control" }], always: [], paused: false },
    };
    expect(seen.body.devices).toEqual([own]); // nobody else's, until its owner shares it
    expect((await owner.call("PUT", `/api/mnet/enrollments/${mine}/grants`, { kind: "person", targetId: mateId, level: "view" })).status).toBe(200);
    expect((await mate.get(`/api/mnet/workspace-devices?workspaceId=${workspaceId}`)).body.devices).toEqual([own, {
      id: mine, deviceName: "Device owner device", platform: "android", userId: ownerId, userName: "Robin Owner", mine: false, online: true, lastSeen: new Date(1_800_000_000_000).toISOString(), shared: true, access: "view",
    }]);
    expect((await owner.get(`/api/mnet/workspace-devices?workspaceId=${workspaceId}`)).body.canRemoveAll).toBe(true);
    // Someone outside the workspace (owner of their own) sees and removes nothing here.
    const outsider = new Client(ctx.app);
    await outsider.signup("mnet-outsider@example.test", "Out Sider", "Elsewhere");
    await verified("mnet-outsider@example.test");
    expect((await outsider.get(`/api/mnet/workspace-devices?workspaceId=${workspaceId}`)).status).toBe(403);
    expect((await outsider.del(`/api/mnet/enrollments/${theirs}`)).status).toBe(403);
    expect((await mate.get(`/api/mnet/workspace-devices?workspaceId=${workspaceId}&workspaceId=${workspaceId}`)).status).toBe(400);
    // A member cannot remove someone else's device, but can remove their own.
    expect((await mate.del(`/api/mnet/enrollments/${mine}`)).status).toBe(403);
    expect(await allowed(mine)).toBe(true);
    expect((await mate.del(`/api/mnet/enrollments/${theirs}`)).body).toEqual({ removed: true });
    expect(await allowed(theirs)).toBe(false);
    expect(revokedIds()).toEqual([theirs]);
    expect(calls.find((c) => c.url.endsWith("/revoked"))!.auth).toBe(`Bearer ${SECRET}`);
    // An admin removes anyone's device in their workspace.
    const again = await enrollWithCode(mate, "mate second");
    await ctx.db.update(members).set({ role: "admin" }).where(eq(members.userId, mateId));
    expect((await mate.del(`/api/mnet/enrollments/${mine}`)).status).toBe(200);
    expect((await owner.del(`/api/mnet/enrollments/${again}`)).status).toBe(200);
    expect((await owner.del(`/api/mnet/enrollments/${again}`)).status).toBe(403);
    const removed = await ctx.db.select().from(auditLogs).where(eq(auditLogs.action, "mnet.enrollment_removed"));
    expect(removed.map((a) => a.targetId).sort()).toEqual([theirs, mine, again].sort());
  });

  it("lists devices with no online state and prunes nothing when control cannot be reached", async () => {
    const id = await enrollWithCode(owner, "offline control");
    await ctx.db.update(mnetEnrollments).set({ createdAt: new Date(Date.now() - 3_600_000) });
    for (const fail of [async () => { throw new Error("connect ECONNREFUSED"); }, async () => new Response("bad gateway", { status: 502 }), async () => Response.json({ devices: "nope" }), async () => new Response(null, { status: 302, headers: { location: "https://elsewhere.example.test/" } })]) {
      presence = fail;
      const r = await owner.get(`/api/mnet/workspace-devices?workspaceId=${workspaceId}`);
      expect(r.status).toBe(200);
      expect(r.body.devices).toEqual([expect.objectContaining({ id, online: null, lastSeen: null })]);
    }
    expect((await ctx.db.select().from(mnetEnrollments).get())!.status).toBe("active");
    const presenceCall = calls.find((c) => c.url.includes("/presence"))!;
    expect(presenceCall.url).toBe(`${CONTROL}/api/multies/presence?workspace_id=${encodeURIComponent(workspaceId)}`);
    expect(presenceCall.auth).toBe(`Bearer ${SECRET}`);
  });

  it("shows a device control has never seen as known but with no last seen time", async () => {
    const never = await enrollWithCode(owner, "never seen");
    const odd = await enrollWithCode(owner, "odd time");
    presence = async () => Response.json({ devices: [
      { enrollment_id: never, online: false, last_seen_ms: 0, mesh_ip: "" },
      { enrollment_id: odd, online: true, last_seen_ms: -5, mesh_ip: "100.64.0.9" },
    ] });
    const r = await owner.get(`/api/mnet/workspace-devices?workspaceId=${workspaceId}`);
    expect(r.status).toBe(200);
    expect(r.body.devices.find((x: { id: string }) => x.id === never)).toMatchObject({ online: false, lastSeen: null });
    expect(r.body.devices.find((x: { id: string }) => x.id === odd)).toMatchObject({ online: true, lastSeen: null });
  });

  it("treats an older device missing from control's list as gone and keeps a fresh one", async () => {
    const old = await enrollWithCode(owner, "old");
    const fresh = await enrollWithCode(owner, "fresh");
    const there = await enrollWithCode(owner, "there");
    await ctx.db.update(mnetEnrollments).set({ createdAt: new Date(Date.now() - 6 * 60_000) }).where(eq(mnetEnrollments.id, old));
    await ctx.db.update(mnetEnrollments).set({ createdAt: new Date(Date.now() - 6 * 60_000) }).where(eq(mnetEnrollments.id, there));
    presence = async () => Response.json({ devices: [{ enrollment_id: there, online: false, last_seen_ms: 1_800_000_000_000 }] });
    const before = calls.length;
    const r = await owner.get(`/api/mnet/workspace-devices?workspaceId=${workspaceId}`);
    expect(r.body.devices.map((x: { id: string }) => x.id).sort()).toEqual([fresh, there].sort());
    expect(r.body.devices.find((x: { id: string }) => x.id === fresh)).toMatchObject({ online: false, lastSeen: null });
    expect(r.body.devices.find((x: { id: string }) => x.id === there)).toMatchObject({ online: false, lastSeen: new Date(1_800_000_000_000).toISOString() });
    expect((await ctx.db.select().from(mnetEnrollments).where(eq(mnetEnrollments.id, old)).get())!).toMatchObject({ status: "removed", removedBy: "device" });
    expect(await ctx.db.select().from(auditLogs).where(eq(auditLogs.action, "mnet.enrollment_left"))).toHaveLength(1);
    // Only the presence read: a device that left is not reported back to control.
    expect(calls.slice(before).map((c) => new URL(c.url).pathname)).toEqual(["/api/multies/presence"]);
  });

  it("ends a person's devices and tells control when they are removed, disabled or banned", async () => {
    const { id: mateId } = await teammate("mnet-gone@example.test", "Alex Leaving");
    const mate = new Client(ctx.app);
    await mate.login("mnet-gone@example.test");
    const enroll = () => enrollWithCode(mate, `d${Math.random()}`);

    const removedDevice = await enroll();
    expect((await owner.del(`/api/team/members/${mateId}`)).status).toBe(200);
    expect(revokedIds()).toEqual([removedDevice]);
    expect(await allowed(removedDevice)).toBe(false);
    expect((await ctx.db.select().from(mnetEnrollments).where(eq(mnetEnrollments.id, removedDevice)).get())!.status).toBe("removed");

    const back = await teammate("mnet-back@example.test", "Pat Back");
    const backClient = new Client(ctx.app);
    await backClient.login("mnet-back@example.test");
    calls = [];
    const disabled = await enrollWithCode(backClient, "scim disabled");
    await scimPatchUser(ctx.deps, workspaceId, back.id, { active: false });
    expect(revokedIds()).toEqual([disabled]);
    expect(await allowed(disabled)).toBe(false);
    await scimPatchUser(ctx.deps, workspaceId, back.id, { active: true });
    expect(await allowed(disabled)).toBe(false);
    await backClient.login("mnet-back@example.test"); // deactivation ended their sessions in this workspace

    calls = [];
    const banned = await enrollWithCode(backClient, "banned");
    await banUser(ctx.deps, back.id, { reason: "test" });
    expect(revokedIds()).toEqual([banned]);
    expect(await allowed(banned)).toBe(false);
    const ended = await ctx.db.select().from(auditLogs).where(eq(auditLogs.action, "mnet.enrollments_ended"));
    expect(ended.map((a) => (JSON.parse(a.metadata ?? "{}") as { reason: string }).reason).sort()).toEqual(["member_disabled", "member_removed", "user_banned"]);
  });

  it("ends every device in a suspended workspace and on SCIM removal, and survives control being down", async () => {
    const one = await enrollWithCode(owner, "one");
    const two = await enrollWithCode(owner, "two");
    await suspendWorkspace(ctx.deps, workspaceId, "Testing suspension.");
    expect(revokedIds().sort()).toEqual([one, two].sort());
    expect(await allowed(one)).toBe(false);
    await ctx.db.update(organizations).set({ suspendedAt: null }).where(eq(organizations.id, workspaceId));

    const { id: mateId, mate } = await teammate("mnet-scim@example.test", "Kim Scim");
    const device = await enrollWithCode(mate, "scim removed");
    ctx.deps.fetch = (async () => { throw new Error("control down"); }) as typeof fetch;
    expect(await scimDeleteUser(ctx.deps, workspaceId, mateId)).toBeTruthy();
    expect((await ctx.db.select().from(mnetEnrollments).where(eq(mnetEnrollments.id, device)).get())!.status).toBe("removed");
    expect(await allowed(device)).toBe(false);
  });

  it("refuses new joins and the Devices list without control's address, still removes older devices, and never reaches the network", async () => {
    // An enrollment made while control's address was set; then the same database restarts without the address.
    const id = await enrollWithCode(owner, "quiet");
    let reached = 0;
    const deps = { ...ctx.deps, config: { ...ctx.deps.config, mnet: { serviceSecret: SECRET, controlUrl: null } }, fetch: (async () => { reached++; throw new Error("no network"); }) as typeof fetch };
    ctx = { ...ctx, deps, app: createApp(deps) };
    owner = new Client(ctx.app);
    expect((await owner.login("mnet-enroll-owner@example.test")).status).toBe(200);
    expect((await owner.post("/api/mnet/add-codes", { workspaceId })).status).toBe(404);
    expect((await owner.get("/api/config")).body).toMatchObject({ mnetDeviceBridge: true });
    expect((await owner.get("/api/config")).body.mnetEnroll).toBe(false);
    expect((await owner.get(`/api/mnet/workspace-devices?workspaceId=${workspaceId}`)).status).toBe(403);
    expect((await owner.del(`/api/mnet/enrollments/${id}`)).status).toBe(200);
    expect(await allowed(id)).toBe(false);
    expect(reached).toBe(0);
  });
});
