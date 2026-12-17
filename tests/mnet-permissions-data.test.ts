import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, like, sql } from "drizzle-orm";
import { strFromU8, unzipSync } from "fflate";
import { Client, makeTestApp } from "./helpers";
import { SECRET } from "./mnet-permissions-suite";
import { hash } from "@/server/services/mnet";
import { notifications, members, mnetEnrollments, mnetGrants, mnetPolicies, mnetSessions, users } from "@/server/db/schema";
import { beforeUserDelete, exportWorkspace, personalData } from "@/server/services/privacy";
import { runMaintenance } from "@/server/services/maintenance";
import { linkFor } from "@/server/services/suite/notify";
import type { AuthContext } from "@/server/context";

// Where Mnet's permissions meet the rest of the product: export, deletion, the hourly prune, rate limits, a workspace
// that is turned off, and a database that fails.

let ctx: Awaited<ReturnType<typeof makeTestApp>>;
let bidur: { c: Client; id: string }, sam: { c: Client; id: string };
let ws: string, pc: string, samPhone: string;

const raw = (path: string, body: unknown) => ctx.app.request(`/api/mnet/service/${path}`, { method: "POST", headers: { host: "localhost", "content-type": "application/json", authorization: `Bearer ${SECRET}` }, body: JSON.stringify(body) });
async function person(email: string, name: string, org: string) {
  const c = new Client(ctx.app);
  await c.signup(email, name, org);
  const u = (await ctx.db.select().from(users).where(eq(users.email, email)).get())!;
  await ctx.db.update(users).set({ emailVerified: true }).where(eq(users.id, u.id));
  return { c, id: u.id };
}
async function enroll(p: { c: Client }, name: string) {
  const made = await p.c.post("/api/mnet/add-codes", { workspaceId: ws });
  const r = await raw("redeem", { code: made.body.code, deviceKey: await hash(name), deviceName: name, platform: "windows" });
  expect(r.status).toBe(200);
  return ((await r.json()) as { enrollmentId: string }).enrollmentId;
}
const exported = async (p: { id: string }, role: string) => {
  const stream = exportWorkspace(ctx.deps, { userId: p.id, orgId: ws, role, email: "x@example.test" } as AuthContext);
  const files = unzipSync(new Uint8Array(await new Response(stream).arrayBuffer()));
  return (name: string) => JSON.parse(strFromU8(files[`data/${name}.json`])) as Record<string, unknown>[];
};

beforeEach(async () => {
  ctx = await makeTestApp({ MNET_DEVICE_BRIDGE: "on", MNET_SERVICE_SECRET: SECRET, MNET_CONTROL_URL: "https://control.example.test", MNET_ENROLL: "on" }, { fetch: (async () => Response.json({ devices: [] })) as unknown as typeof fetch });
  bidur = await person("mnet-data-bidur@example.test", "Bidur", "Fintex");
  sam = await person("mnet-data-sam@example.test", "Sam", "");
  ws = (await ctx.db.select().from(members).where(eq(members.userId, bidur.id)).get())!.organizationId;
  const invite = await bidur.c.post("/api/team/invites", { email: "mnet-data-sam@example.test", role: "admin" });
  expect((await sam.c.post(`/api/invites/${invite.body.link.split("/invite/")[1]}/accept`)).status).toBe(200);
  pc = await enroll(bidur, "Bidur's PC");
  samPhone = await enroll(sam, "Sam's phone");
  await bidur.c.call("PUT", `/api/mnet/enrollments/${pc}/grants`, { kind: "person", targetId: sam.id, level: "view" });
  await sam.c.call("PUT", `/api/mnet/policy?workspaceId=${ws}`, { alwaysAllowed: true, fresh: "see" });
  expect((await raw("device", { enrollmentId: pc, op: "session_start", sessionId: "s1", viewerEnrollmentId: samPhone, level: "view", unattended: true })).status).toBe(200);
}, 60_000);

describe("Mnet permissions: export and deletion", () => {
  it("exports the workspace's rules and the exporting person's own devices, never a teammate's", async () => {
    const own = await exported(bidur, "owner");
    expect(own("mnet_policies")).toEqual([expect.objectContaining({ workspace_id: ws, always_allowed: 1, fresh: "see" })]);
    expect(own("mnet_devices").map((r) => r.id)).toEqual([pc]);
    expect(own("mnet_grants").map((r) => [r.kind, r.target_id, r.level]).sort()).toEqual([["mine", "", "control"], ["person", sam.id, "view"]]);
    expect(own("mnet_sessions")).toEqual([expect.objectContaining({ host_enrollment_id: pc, viewer_name: "Sam", unattended: 1 })]);
    const admins = await exported(sam, "admin");
    expect(admins("mnet_devices").map((r) => r.id)).toEqual([samPhone]);
    expect(admins("mnet_grants").every((r) => r.enrollment_id === samPhone)).toBe(true);
    expect(admins("mnet_sessions")).toEqual([]);
    // Nobody signed in (a workspace key): the rules only.
    expect((await exported({ id: "" }, "admin"))("mnet_grants")).toEqual([]);
  });

  it("gives a person their own devices, grants and history in their own export", async () => {
    const data = await personalData(ctx.deps, bidur.id);
    expect(data.mnet.devices).toHaveLength(1);
    expect(data.mnet.whoCanUseThem).toHaveLength(2);
    expect(data.mnet.history).toHaveLength(1);
    expect(data.mnet.devicesYouOpened).toEqual([]);
    // Sam, who opened Bidur's PC: that he did, when and how far. Not whose it was, its name or its id.
    const sams = (await personalData(ctx.deps, sam.id)).mnet;
    expect(sams.history).toEqual([]);
    expect(sams.devicesYouOpened).toEqual([{ workspace_id: ws, from_device_id: samPhone, level: "view", started_at: expect.any(Number), ended_at: null }]);
    expect(JSON.stringify(sams.devicesYouOpened)).not.toMatch(new RegExp(`Bidur|${bidur.id}|${pc}`));
  });

  it("exports what a device that left by itself keeps for when it comes back", async () => {
    expect((await raw("left", { enrollmentIds: [pc] })).status).toBe(200);
    const kept = (await personalData(ctx.deps, bidur.id)).mnet.whoCanUseThem as { enrollment_id: string; kind: string }[];
    expect(kept.map((g) => [g.enrollment_id, g.kind]).sort()).toEqual([[pc, "mine"], [pc, "person"]]);
    expect((await exported(bidur, "owner"))("mnet_grants")).toHaveLength(2);
  });

  it("deletes a person's devices, grants and history with them, and their name from others' history", async () => {
    await raw("device", { enrollmentId: samPhone, op: "session_start", sessionId: "s2", viewerEnrollmentId: pc, level: "view", unattended: false });
    await beforeUserDelete(ctx.deps, sam.id);
    expect((await ctx.db.select().from(mnetSessions).where(eq(mnetSessions.hostUserId, bidur.id)).get())!.viewerName).toBeNull();
    const told = await ctx.db.select().from(notifications).where(eq(notifications.type, "security.mnet_opened"));
    expect(told.map((n) => [n.title, n.actorName])).toEqual([["Former member opened Bidur's PC without asking", null]]);
    await ctx.db.delete(users).where(eq(users.id, sam.id));
    expect((await ctx.db.select().from(mnetEnrollments)).map((r) => r.id)).toEqual([pc]);
    expect((await ctx.db.select().from(mnetGrants)).map((r) => r.kind)).toEqual(["mine"]);
    const left = await ctx.db.select().from(mnetSessions);
    expect(left).toEqual([expect.objectContaining({ hostEnrollmentId: pc, viewerUserId: null, viewerEnrollmentId: null, viewerName: null })]);
    expect((await ctx.db.select().from(mnetPolicies).get())!.updatedBy).toBeNull(); // the rule stays, who set it does not
  });

  it("deletes everything with the workspace", async () => {
    await ctx.db.run(sql`DELETE FROM organizations WHERE id = ${ws}`); // what deleteWorkspace ends with (services/team.ts)
    for (const table of ["mnet_enrollments", "mnet_grants", "mnet_policies", "mnet_sessions"]) expect(await ctx.db.all(sql.raw(`SELECT COUNT(*) AS n FROM ${table}`)), table).toEqual([{ n: 0 }]);
  });

  it("prunes old history in the product's scheduled clean-up", async () => {
    await ctx.db.run(sql`UPDATE mnet_sessions SET started_at = ${Date.now() - 91 * 86_400_000}`);
    await runMaintenance(ctx.deps);
    expect(await ctx.db.select().from(mnetSessions)).toHaveLength(0);
  });
});

describe("Mnet permissions: limits and failures", () => {
  it("gives devices their own budget, apart from the minute check and joins", async () => {
    await ctx.db.run(sql`DELETE FROM api_rate_limits`);
    let refused = 0;
    for (let i = 0; i < 302; i++) if ((await raw("device", { enrollmentId: "enr_nothing", op: "get" })).status === 429) refused++;
    expect(refused).toBe(2);
    expect((await raw("check", { enrollmentIds: [pc] })).status).toBe(200); // a device call that is refused costs only this budget
    expect((await raw("left", { enrollmentIds: [] })).status).toBe(200);
    expect((await raw("redeem", { code: await hash("x"), deviceKey: await hash("y"), deviceName: "x", platform: "ios" })).status).toBe(403);
  });

  it("lets one person work through their devices without running into the Allow page's limit", async () => {
    await ctx.db.run(sql`DELETE FROM api_rate_limits`);
    for (let i = 0; i < 60; i++) expect((await bidur.c.call("PUT", `/api/mnet/enrollments/${pc}/grants`, { kind: "person", targetId: sam.id, level: i % 2 ? "view" : "control" })).status).toBe(200);
    expect((await bidur.c.get(`/api/mnet/workspace-devices?workspaceId=${ws}`)).status).toBe(200);
    // Without a session the ordinary 20 a minute for each address stays.
    const anyone = new Client(ctx.app);
    const answers: number[] = [];
    for (let i = 0; i < 22; i++) answers.push((await anyone.call("GET", `/api/mnet/people?workspaceId=${ws}`, undefined, { "cf-connecting-ip": "198.51.100.9" })).status);
    expect(answers.slice(0, 20).every((s) => s === 401)).toBe(true);
    expect(answers[21]).toBe(429);
  });

  it("in a workspace that is turned off, devices keep their permissions and access can still be taken away", async () => {
    ctx.deps.config.mnetEnroll = false; // the platform wide default; no workspace has its own setting here
    expect((await bidur.c.get(`/api/mnet/workspace-devices?workspaceId=${ws}`)).status).toBe(403);
    expect((await bidur.c.call("PUT", `/api/mnet/enrollments/${pc}/grants`, { kind: "everyone", targetId: "", level: "view" })).status).toBe(403);
    expect((await bidur.c.call("PUT", `/api/mnet/enrollments/${pc}/grants`, { kind: "person", targetId: sam.id, level: "none" })).status).toBe(200);
    expect((await bidur.c.post(`/api/mnet/enrollments/${pc}/stop-always`)).status).toBe(200);
    expect((await bidur.c.post(`/api/mnet/enrollments/${pc}/confirm`)).status).toBe(200);
    expect((await raw("device", { enrollmentId: pc, op: "get" })).status).toBe(200);
    expect(((await (await raw("check", { enrollmentIds: [pc] })).json()) as { results: { sharing: { grants: unknown[] } }[] }).results[0].sharing.grants).toHaveLength(1);
  });

  it("answers 503, not a refusal, when the database fails during a device's own call", async () => {
    // The first statement is the test database's rate limit counter (production counts at the edge), then Mnet's own.
    const real = ctx.db.all.bind(ctx.db);
    const all = vi.spyOn(ctx.db, "all").mockImplementationOnce(real as never).mockImplementation(() => { throw new Error("database gone"); });
    const r = await raw("device", { enrollmentId: pc, op: "get" });
    all.mockRestore();
    expect(r.status).toBe(503);
    expect(await r.text()).not.toContain("gone");
  });

  it("opens a notice on the device it is about", async () => {
    const told = await ctx.db.select().from(notifications).where(and(eq(notifications.userId, bidur.id), like(notifications.type, "security.mnet_%")));
    expect(told.map((n) => [n.type, linkFor(n)]).sort()).toEqual([["security.mnet_joined", `/app/devices?device=${pc}`], ["security.mnet_opened", `/app/devices?device=${pc}`]]);
  });
});
