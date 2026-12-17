import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { Client, makeTestApp } from "./helpers";
import { auditLogs, members, mnetEnrollments, mnetGrants, mnetPolicies, mnetSessions, notifications, users } from "@/server/db/schema";
import { hash } from "@/server/services/mnet";
import { endMnetEnrollments } from "@/server/services/mnet-control";
import { changeGrant, mnetPeopleKept, ownerInBrowser, pruneMnetSessions } from "@/server/services/mnet-sharing";
import type { Deps } from "@/server/context";
import type { MnetCheckResult, MnetDeviceView, MnetSharing, MnetWorkspaceDevice } from "@/shared/mnet";

// Who can use a device (docs/mnet-enrollment.md, "Who can use a device"). The same journeys and refusals run on
// better-sqlite3 (mnet-permissions.test.ts) and on Cloudflare's own D1 engine (mnet-permissions-d1.test.ts): a write
// that only one of them accepts broke joining in production once.

export const SECRET = "test-service-secret-".padEnd(48, "x");
const DAY = 86_400_000;

export function permissionSuite(engine: string, open: () => Promise<{ db?: Deps["db"]; close: () => Promise<void> }>) {
  describe(`Mnet permissions on ${engine}`, () => {
    let opened: Awaited<ReturnType<typeof open>>;
    let ctx: Awaited<ReturnType<typeof makeTestApp>>;
    let calls: { path: string; body: { enrollments?: { id: string; sharing: MnetSharing }[]; enrollment_ids?: string[] } }[];
    /** Milliseconds added to the server's clock. */
    let ahead = 0;
    let ws: string;
    interface Person { c: Client; id: string; email: string }
    let bidur: Person, sam: Person, maya: Person, stranger: Person;
    let strangerWs: string;

    async function service<T = MnetDeviceView>(path: string, body: unknown) {
      const r = await ctx.app.request(`/api/mnet/service/${path}`, {
        method: "POST", headers: { host: "localhost", "content-type": "application/json", authorization: `Bearer ${SECRET}` }, body: JSON.stringify(body),
      });
      return { status: r.status, body: await r.json() as T & { error?: { code: string; message: string } } };
    }
    const device = (enrollmentId: string, op: string, rest: Record<string, unknown> = {}) => service("device", { enrollmentId, op, ...rest });
    const check = async (id: string) => (await service<{ results: MnetCheckResult[] }>("check", { enrollmentIds: [id] })).body.results[0];
    const grant = (p: Person, id: string, kind: string, targetId: string, level: string) => p.c.call("PUT", `/api/mnet/enrollments/${id}/grants`, { kind, targetId, level });
    const listed = async (p: Person, workspaceId = ws) => {
      const r = await p.c.get(`/api/mnet/workspace-devices?workspaceId=${workspaceId}`);
      expect(r.status).toBe(200);
      return r.body.devices as MnetWorkspaceDevice[];
    };
    const pairs = (s?: { grants: { kind: string; id: string; level: string }[] }) => (s?.grants ?? []).map((g) => `${g.kind}:${g.id}:${g.level}`);
    const unseen = async (id: string) => (await ctx.db.select().from(mnetEnrollments).where(eq(mnetEnrollments.id, id)).get())!.joinSeenAt === null;

    async function person(email: string, name: string, org?: string): Promise<Person> {
      const c = new Client(ctx.app);
      await c.signup(email, name, ...(org === undefined ? [] : [org]));
      const u = (await ctx.db.select().from(users).where(eq(users.email, email)).get())!;
      await ctx.db.update(users).set({ emailVerified: true }).where(eq(users.id, u.id));
      return { c, id: u.id, email };
    }
    async function joinTeam(p: Person, role: string) {
      const invite = await bidur.c.post("/api/team/invites", { email: p.email, role });
      expect(invite.status, JSON.stringify(invite.body)).toBe(201);
      expect((await p.c.post(`/api/invites/${invite.body.link.split("/invite/")[1]}/accept`)).status).toBe(200);
    }
    async function enroll(p: Person, name: string, opts: { platform?: string; key?: string; workspaceId?: string } = {}): Promise<string> {
      ahead += 1000; // each device joins later than the one before
      const made = await p.c.post("/api/mnet/add-codes", { workspaceId: opts.workspaceId ?? ws });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      const r = await service<{ enrollmentId: string }>("redeem", { code: made.body.code, deviceKey: await hash(opts.key ?? name), deviceName: name, platform: opts.platform ?? "android" });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body.enrollmentId;
    }
    /** Two devices of Bidur's: the older phone, and a newer PC the phone has confirmed. */
    async function twoDevices() {
      const phone = await enroll(bidur, "Bidur's Galaxy S23");
      const pc = await enroll(bidur, "Bidur's PC", { platform: "windows" });
      expect((await device(phone, "seen", { sessions: [], joins: [pc] })).status).toBe(200);
      return { phone, pc };
    }

    beforeAll(async () => {
      opened = await open();
      ctx = await makeTestApp({ MNET_DEVICE_BRIDGE: "on", MNET_SERVICE_SECRET: SECRET, MNET_CONTROL_URL: "https://control.example.test", MNET_ENROLL: "on" }, {
        db: opened.db,
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          const req = new Request(input, init);
          const path = new URL(req.url).pathname;
          if (req.method === "POST") calls.push({ path, body: await req.json() as never });
          if (path === "/api/multies/presence") {
            const rows = await ctx.db.select({ id: mnetEnrollments.id }).from(mnetEnrollments).where(eq(mnetEnrollments.status, "active"));
            return Response.json({ devices: rows.map((r) => ({ enrollment_id: r.id, online: true, last_seen_ms: 1_800_000_000_000 })) });
          }
          return Response.json({ removed: 0, updated: 0 });
        }) as typeof fetch,
      });
      ctx.deps.now = () => new Date(Date.now() + ahead);
      calls = [];
      const tag = engine.replace(/\W/g, "").toLowerCase();
      bidur = await person(`mnet-perm-bidur-${tag}@example.test`, "Bidur", "Fintex");
      sam = await person(`mnet-perm-sam-${tag}@example.test`, "Sam", "");
      maya = await person(`mnet-perm-maya-${tag}@example.test`, "Maya", "");
      stranger = await person(`mnet-perm-other-${tag}@example.test`, "Olga Other", "Elsewhere");
      ws = (await ctx.db.select().from(members).where(eq(members.userId, bidur.id)).get())!.organizationId;
      strangerWs = (await ctx.db.select().from(members).where(eq(members.userId, stranger.id)).get())!.organizationId;
      await joinTeam(sam, "member");
      await joinTeam(maya, "admin");
    }, 240_000);
    afterAll(async () => { await opened?.close(); });
    beforeEach(async () => {
      calls = [];
      ahead += 61_000; // a new minute for the limits
      await ctx.db.delete(mnetEnrollments);
      await ctx.db.delete(mnetSessions);
      await ctx.db.delete(mnetPolicies);
      await ctx.db.delete(notifications);
      await ctx.db.run(sql`DELETE FROM api_rate_limits`);
    });

    // --- Defaults and joining ------------------------------------------------------------------------------------

    it("gives a new device to its owner's devices only, and says so in service/check", async () => {
      const id = await enroll(bidur, "Bidur's iPhone", { platform: "ios" });
      expect(await check(id)).toEqual({
        id, allowed: true, userId: bidur.id, userName: "Bidur", workspaceId: ws, role: "owner",
        sharing: { rev: 1, deviceName: "Bidur's iPhone", grants: [{ kind: "mine", id: "", level: "control" }], alwaysAllowed: true, alwaysStop: 0, always: [], paused: false },
      });
      expect(await check("enr_unknown")).toEqual({ id: "enr_unknown", allowed: false, userId: null, userName: null, workspaceId: null, role: null });
      expect((await bidur.c.call("DELETE", `/api/mnet/enrollments/${id}`)).status).toBe(200);
      const gone = await check(id);
      expect(gone.allowed).toBe(false);
      expect(gone).not.toHaveProperty("sharing");
    });

    it("lets the team see a new device when the workspace says so, and nothing more", async () => {
      expect((await maya.c.call("PUT", `/api/mnet/policy?workspaceId=${ws}`, { alwaysAllowed: true, fresh: "see" })).body).toEqual({ alwaysAllowed: true, fresh: "see" });
      const id = await enroll(bidur, "Bidur's PC", { platform: "windows" });
      expect(pairs((await check(id)).sharing)).toEqual(["mine::control", "everyone::see"]);
      const row = (await listed(sam)).find((x) => x.id === id)!;
      expect(row).toMatchObject({ mine: false, shared: true, access: "see" });
    });

    it("keeps a device's sharing, place and history when the same key joins again without leaving, and nothing for another person", async () => {
      const { phone, pc } = await twoDevices();
      await grant(bidur, pc, "person", sam.id, "view");
      await grant(bidur, pc, "device", phone, "control");
      await bidur.c.post(`/api/mnet/enrollments/${pc}/stop-always`);
      await device(pc, "session_start", { sessionId: "before", viewerEnrollmentId: phone, level: "view", unattended: false });
      const old = (await check(pc)).sharing!;
      const phoneRev = (await check(phone)).sharing!.rev;
      await grant(bidur, phone, "device", pc, "view");
      await ctx.db.delete(notifications);
      const again = await enroll(bidur, "PC, renamed", { key: "Bidur's PC", platform: "windows" });
      const now = (await check(again)).sharing!;
      expect(pairs(now)).toEqual(pairs(old));
      expect(now).toMatchObject({ deviceName: "PC, renamed", alwaysStop: 1 });
      expect(now.rev).toBeGreaterThan(old.rev);
      // What pointed at it points at the new row, with a new rev for the device that holds it.
      const held = (await check(phone)).sharing!;
      expect(pairs(held)).toContain(`device:${again}:view`);
      expect(held.rev).toBe(phoneRev + 2);
      // It stays confirmed, keeps its place and its history, and is not announced as new.
      const view = (await device(again, "get")).body;
      expect(view.history!.map((h) => h.id)).toEqual(["before"]);
      expect(await ctx.db.select().from(notifications)).toHaveLength(0);
      const newer = await enroll(bidur, "Newer tablet");
      expect((await device(newer, "remove", { enrollmentId2: again })).status).toBe(403);
      // Sam joins with the very same key: his device starts with the defaults.
      const samRow = await enroll(sam, "Sam's PC", { key: "Bidur's PC", platform: "windows" });
      expect(pairs((await check(samRow)).sharing)).toEqual(["mine::control"]);
      expect((await device(samRow, "get")).body.history).toEqual([]);
      expect((await check(again)).allowed).toBe(false);
      expect(pairs((await check(phone)).sharing)).toEqual(["mine::control"]);
    });

    it("does not give access back when an owner took it all away and the device joins again", async () => {
      const id = await enroll(bidur, "Bidur's PC", { platform: "windows" });
      expect((await grant(bidur, id, "mine", "", "none")).body.grants).toEqual([]);
      expect(pairs((await check(id)).sharing)).toEqual([]);
      const again = await enroll(bidur, "Bidur's PC", { platform: "windows" });
      expect(pairs((await check(again)).sharing)).toEqual([]);
      // Removed and added again later: a fresh start, with a rev above any the device has seen.
      const before = (await check(again)).sharing!.rev;
      await bidur.c.call("DELETE", `/api/mnet/enrollments/${again}`);
      const fresh = (await check(await enroll(bidur, "Bidur's PC", { platform: "windows" }))).sharing!;
      expect(pairs(fresh)).toEqual(["mine::control"]);
      expect(fresh.rev).toBeGreaterThan(before);
    });

    it("never gives back what an owner took away when the device leaves by itself and returns, however often", async () => {
      await maya.c.call("PUT", `/api/mnet/policy?workspaceId=${ws}`, { alwaysAllowed: true, fresh: "see" });
      const back = () => enroll(bidur, "Bidur's PC", { platform: "windows" });
      const leave = (id: string) => service("left", { enrollmentIds: [id] });
      const grants = async (id: string) => pairs((await check(id)).sharing);
      let pc = await back();
      await grant(bidur, pc, "mine", "", "none");
      await grant(bidur, pc, "everyone", "", "none");
      for (let i = 0; i < 3; i++) {
        await leave(pc);
        pc = await back();
        expect(await grants(pc), `return ${i + 1}`).toEqual([]);
      }
      // Replaced while it holds nothing, then left: still the same device.
      pc = await back();
      await leave(pc);
      pc = await back();
      expect(await grants(pc)).toEqual([]);
      // Removed by a person: it starts anew, and goes on as a device nobody changed.
      await bidur.c.call("DELETE", `/api/mnet/enrollments/${pc}`);
      pc = await back();
      expect(await grants(pc)).toEqual(["mine::control", "everyone::see"]);
      await leave(pc);
      expect(await grants(await back())).toEqual(["mine::control", "everyone::see"]);
    });

    it("brings back what its owner chose when the device leaves by itself and returns, and counts none of it while it is away", async () => {
      const back = () => enroll(bidur, "Bidur's PC", { platform: "windows" });
      const leave = (id: string) => service("left", { enrollmentIds: [id] });
      let pc = await back();
      await grant(bidur, pc, "person", sam.id, "view");
      await grant(bidur, pc, "mine", "", "none");
      await grant(bidur, pc, "person", maya.id, "control");
      const before = (await check(pc)).sharing!;
      await leave(pc);
      expect((await check(pc)).allowed).toBe(false);
      expect((await listed(sam)).map((x) => x.id)).not.toContain(pc);
      pc = await back();
      const now = (await check(pc)).sharing!;
      expect(pairs(now).sort()).toEqual([`person:${maya.id}:control`, `person:${sam.id}:view`].sort());
      expect(now.rev).toBeGreaterThan(before.rev);
      expect((await listed(sam)).find((x) => x.id === pc)).toMatchObject({ access: "view" });
      // Someone it was shared with leaves the workspace while it is away: that does not come back with it.
      await leave(pc);
      await endMnetEnrollments(ctx.deps, { userId: sam.id, workspaceId: ws }, "member_removed");
      pc = await back();
      expect(pairs((await check(pc)).sharing)).toEqual([`person:${maya.id}:control`]);
    });

    it("starts a device anew when it returns through another membership of its owner", async () => {
      const back = () => enroll(sam, "Sam's PC", { platform: "windows" });
      let pc = await back();
      await grant(sam, pc, "mine", "", "none");
      await grant(sam, pc, "person", maya.id, "control");
      await service("left", { enrollmentIds: [pc] });
      // Sam leaves the workspace and is invited again while the device is away.
      const row = (await ctx.db.select().from(members).where(and(eq(members.userId, sam.id), eq(members.organizationId, ws))).get())!;
      await ctx.db.delete(members).where(eq(members.id, row.id));
      await ctx.db.insert(members).values({ ...row, id: `${row.id}n`, createdAt: new Date(ctx.deps.now().getTime()) });
      pc = await back();
      expect(pairs((await check(pc)).sharing)).toEqual(["mine::control"]);
    });

    it("keeps the defaults of a device nobody changed, however often it leaves and returns", async () => {
      let id = await enroll(bidur, "Bidur's PC", { platform: "windows" });
      for (let i = 0; i < 3; i++) {
        // Stopping Always allow takes nothing away from who may open it.
        if (i === 1) await bidur.c.post(`/api/mnet/enrollments/${id}/stop-always`);
        await service("left", { enrollmentIds: [id] });
        id = await enroll(bidur, "Bidur's PC", { platform: "windows" });
        expect(pairs((await check(id)).sharing), `return ${i + 1}`).toEqual(["mine::control"]);
      }
    });

    it("gives a device the previous release enrolled during the rollout what the migration gave the others", async () => {
      const m = (await ctx.db.select().from(members).where(eq(members.userId, bidur.id)).get())!;
      const insert = (id: string, key: string) => ctx.db.run(sql`INSERT INTO mnet_enrollments (id, user_id, workspace_id, membership_id, device_key, device_name, platform, status, created_at)
        VALUES (${id}, ${bidur.id}, ${ws}, ${m.id}, ${key}, 'Between releases', 'android', 'active', ${Date.now()})`);
      await insert("enr_between", "between");
      expect(pairs((await check("enr_between")).sharing)).toEqual(["mine::control"]);
      // Only then: a device whose owner took the grant away has a higher rev and stays closed.
      await grant(bidur, "enr_between", "mine", "", "none");
      expect(pairs((await check("enr_between")).sharing)).toEqual([]);
    });

    // --- Grants --------------------------------------------------------------------------------------------------

    it("shares with a person, a device and everyone, changes a level and takes it away, with a rev and a notice each time", async () => {
      const { phone, pc } = await twoDevices();
      calls = [];
      const r = await grant(bidur, pc, "person", sam.id, "view");
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ rev: 2, grants: [{ kind: "mine", id: "", name: "", level: "control" }, { kind: "person", id: sam.id, name: "Sam", level: "view" }], always: [], paused: false });
      expect((await grant(bidur, pc, "person", sam.id, "view")).body.rev).toBe(2); // nothing changed
      expect((await grant(bidur, pc, "person", sam.id, "control")).body.rev).toBe(3);
      expect((await grant(bidur, pc, "device", phone, "control")).body.grants[1]).toEqual({ kind: "device", id: phone, name: "Bidur's Galaxy S23", level: "control" });
      expect((await grant(bidur, pc, "everyone", "", "see")).body.rev).toBe(5);
      const last = await grant(bidur, pc, "person", sam.id, "none");
      expect(pairs(last.body)).toEqual(["mine::control", `device:${phone}:control`, "everyone::see"]);
      expect((await grant(bidur, pc, "person", sam.id, "none")).body.rev).toBe(6);
      const sent = calls.filter((c) => c.path === "/api/multies/sharing");
      expect(sent.map((c) => c.body.enrollments![0].sharing.rev)).toEqual([2, 3, 4, 5, 6]);
      expect(sent[4].body.enrollments).toEqual([{ id: pc, sharing: (await check(pc)).sharing }]);
      const logged = await ctx.db.select().from(auditLogs).where(and(eq(auditLogs.action, "mnet.grant_changed"), eq(auditLogs.targetId, pc)));
      expect(logged).toHaveLength(5);
      // Owners and admins read the audit log: it says that who can use the device changed, never who, what or how much.
      expect(logged.map((l) => JSON.parse(l.metadata!))).toEqual(Array(5).fill({ via: "multies" }));
      for (const l of logged) expect(JSON.stringify(l)).not.toMatch(new RegExp(`${sam.id}|${phone}|person|everyone|"see"|"view"|"control"`));
    });

    it("refuses a target that cannot have access", async () => {
      const { pc } = await twoDevices();
      const samPhone = await enroll(sam, "Sam's phone");
      const elsewhere = await enroll(stranger, "Elsewhere PC", { workspaceId: strangerWs });
      for (const [kind, id] of [["person", bidur.id], ["person", stranger.id], ["person", "usr_nobody"], ["device", samPhone], ["device", pc], ["device", elsewhere], ["device", "enr_nothing"], ["person", samPhone], ["device", sam.id]]) {
        expect((await grant(bidur, pc, kind, id, "view")).status, `${kind} ${id}`).toBe(400);
        expect((await device(pc, "grant", { kind, targetId: id, level: "view" })).status, `${kind} ${id} at the device`).toBe(400);
      }
      for (const bad of [{ kind: "mine", targetId: sam.id, level: "view" }, { kind: "everyone", targetId: "x", level: "view" }, { kind: "person", targetId: "", level: "view" }, { kind: "admin", targetId: "", level: "view" },
        { kind: "mine", targetId: "", level: "full" }, { kind: "mine", targetId: "", level: "view", always: true }, { kind: "mine", level: "view" }]) {
        expect((await bidur.c.call("PUT", `/api/mnet/enrollments/${pc}/grants`, bad)).status, JSON.stringify(bad)).toBe(400);
      }
      expect(pairs((await check(pc)).sharing)).toEqual(["mine::control"]);
      expect((await check(pc)).sharing!.rev).toBe(1);
    });

    it("keeps everyone else, admins included, away from a device's sharing, name, history and stop", async () => {
      const { pc } = await twoDevices();
      await grant(bidur, pc, "person", sam.id, "control");
      const rev = (await check(pc)).sharing!.rev;
      for (const p of [sam, maya, stranger]) {
        expect((await grant(p, pc, "person", p.id, "control")).status, p.email).toBe(403);
        expect((await grant(p, pc, "everyone", "", "control")).status).toBe(403);
        expect((await grant(p, pc, "person", sam.id, "none")).status).toBe(403);
        expect((await p.c.call("PATCH", `/api/mnet/enrollments/${pc}`, { deviceName: "Mine now" })).status).toBe(403);
        expect((await p.c.post(`/api/mnet/enrollments/${pc}/stop-always`)).status).toBe(403);
        expect((await p.c.post(`/api/mnet/enrollments/${pc}/confirm`)).status).toBe(403);
        expect((await p.c.get(`/api/mnet/enrollments/${pc}/sessions`)).status).toBe(403);
      }
      const anyone = new Client(ctx.app);
      expect((await anyone.call("PUT", `/api/mnet/enrollments/${pc}/grants`, { kind: "everyone", targetId: "", level: "control" })).status).toBe(401);
      const now = (await check(pc)).sharing!;
      expect(now.rev).toBe(rev);
      expect(pairs(now)).toEqual(["mine::control", `person:${sam.id}:control`]);
      // An unknown id and somebody else's answer the same.
      expect((await grant(bidur, "enr_nothing", "mine", "", "view")).body).toEqual((await grant(sam, pc, "mine", "", "view")).body);
    });

    it("holds at most 50 live grants on a device, and one that no longer counts takes no place", async () => {
      const pc = await enroll(bidur, "Bidur's PC", { platform: "windows" });
      const at = Date.now();
      await ctx.db.run(sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 60)
        INSERT INTO mnet_grants (id, enrollment_id, workspace_id, kind, target_id, level, created_at, updated_at) SELECT 'mgr_dead' || i, ${pc}, ${ws}, 'device', 'enr_dead' || i, 'view', ${at}, ${at} FROM n`);
      expect((await grant(bidur, pc, "person", sam.id, "view")).status).toBe(200);
      expect(await ctx.db.select().from(mnetGrants).where(eq(mnetGrants.enrollmentId, pc))).toHaveLength(2);
      const m = (await ctx.db.select().from(members).where(eq(members.userId, bidur.id)).get())!;
      await ctx.db.run(sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 48)
        INSERT INTO mnet_enrollments (id, user_id, workspace_id, membership_id, device_key, device_name, platform, status, created_at) SELECT 'enr_own' || i, ${bidur.id}, ${ws}, ${m.id}, 'own' || i, 'Own ' || i, 'linux', 'active', ${at} FROM n`);
      await ctx.db.run(sql`INSERT INTO mnet_grants (id, enrollment_id, workspace_id, kind, target_id, level, created_at, updated_at) SELECT 'mgr_' || id, ${pc}, ${ws}, 'device', id, 'view', ${at}, ${at} FROM mnet_enrollments WHERE id LIKE 'enr_own%'`);
      const full = await grant(bidur, pc, "person", maya.id, "view");
      expect(full.status).toBe(409);
      expect(full.body.error.code).toBe("mnet_limit");
      expect((await device(pc, "grant", { kind: "everyone", targetId: "", level: "see" })).status).toBe(409);
      // Changing one that is there still works, and so does taking one away to make room.
      expect((await grant(bidur, pc, "person", sam.id, "control")).body.grants).toHaveLength(50);
      expect((await grant(bidur, pc, "person", sam.id, "none")).body.grants).toHaveLength(49);
      expect((await grant(bidur, pc, "person", maya.id, "view")).status).toBe(200);
    });

    it("two changes at once both count, and the rev goes up for each", async () => {
      const pc = await enroll(bidur, "Bidur's PC", { platform: "windows" });
      const both = await Promise.all([grant(bidur, pc, "person", sam.id, "view"), grant(bidur, pc, "person", maya.id, "control"), device(pc, "grant", { kind: "everyone", targetId: "", level: "see" })]);
      expect(both.map((r) => r.status)).toEqual([200, 200, 200]);
      const now = (await check(pc)).sharing!;
      expect(now.rev).toBe(4);
      expect(now.grants).toHaveLength(4);
    });

    // --- Losing access -------------------------------------------------------------------------------------------

    it("ends what was shared with someone who leaves, even when the clean-up fails, and coming back starts with nothing", async () => {
      const { phone, pc } = await twoDevices();
      await grant(bidur, pc, "person", sam.id, "control");
      await grant(bidur, phone, "person", sam.id, "view");
      const until = ctx.deps.now().getTime() + DAY;
      await device(pc, "always", { always: [{ kind: "person", targetId: sam.id, level: "view", until }], paused: false, stopSeen: 0 });
      expect((await check(pc)).sharing!.always).toEqual([{ kind: "person", id: sam.id, level: "view", until }]);
      const row = (await ctx.db.select().from(members).where(and(eq(members.userId, sam.id), eq(members.organizationId, ws))).get())!;
      // Membership gone straight from the database, so no hook ran: every read already ignores it.
      await ctx.db.delete(members).where(eq(members.id, row.id));
      expect(pairs((await check(pc)).sharing)).toEqual(["mine::control"]);
      expect((await check(pc)).sharing!.always).toEqual([]);
      expect((await device(pc, "get")).body.grants).toHaveLength(1);
      expect((await device(pc, "get")).body.people.map((p) => p.id)).not.toContain(sam.id);
      expect((await grant(bidur, phone, "person", sam.id, "view")).status).toBe(400);
      // Back with a new membership: the old grant, still stored, is older than it and stays dead.
      expect(await ctx.db.select().from(mnetGrants).where(eq(mnetGrants.targetId, sam.id))).toHaveLength(1);
      await ctx.db.insert(members).values({ ...row, id: `${row.id}b`, createdAt: new Date(ctx.deps.now().getTime() + 60_000) });
      ahead += 120_000;
      expect(pairs((await check(pc)).sharing)).toEqual(["mine::control"]);
      expect((await listed(sam)).map((x) => x.id)).not.toContain(pc);
      // Shared again, it counts again.
      expect(pairs((await grant(bidur, pc, "person", sam.id, "see")).body)).toEqual(["mine::control", `person:${sam.id}:see`]);
      expect((await listed(sam)).find((x) => x.id === pc)).toMatchObject({ access: "see" });
      // Disabled, banned or made a guest: the same, at once.
      for (const [off, on] of [
        [sql`UPDATE members SET disabled_at = 1 WHERE id = ${`${row.id}b`}`, sql`UPDATE members SET disabled_at = NULL WHERE id = ${`${row.id}b`}`],
        [sql`UPDATE members SET role = 'guest' WHERE id = ${`${row.id}b`}`, sql`UPDATE members SET role = 'member' WHERE id = ${`${row.id}b`}`],
        [sql`UPDATE users SET banned = 1 WHERE id = ${sam.id}`, sql`UPDATE users SET banned = 0 WHERE id = ${sam.id}`],
      ]) {
        await ctx.db.run(off);
        expect(pairs((await check(pc)).sharing)).toEqual(["mine::control"]);
        await ctx.db.run(on);
        expect((await check(pc)).sharing!.grants).toHaveLength(2);
      }
      // The ordinary way out drops the grants and raises the rev.
      const rev = (await check(pc)).sharing!.rev;
      await endMnetEnrollments(ctx.deps, { userId: sam.id, workspaceId: ws }, "member_removed");
      expect(await ctx.db.select().from(mnetGrants).where(eq(mnetGrants.targetId, sam.id))).toHaveLength(0);
      expect((await check(pc)).sharing!.rev).toBe(rev + 1);
    });

    it("drops grants to a device that is removed or leaves", async () => {
      const { phone, pc } = await twoDevices();
      const tablet = await enroll(bidur, "Tablet");
      for (const t of [phone, tablet]) await grant(bidur, pc, "device", t, "view");
      const rev = (await check(pc)).sharing!.rev;
      await bidur.c.call("DELETE", `/api/mnet/enrollments/${tablet}`);
      await service("left", { enrollmentIds: [phone] });
      const now = (await check(pc)).sharing!;
      expect(pairs(now)).toEqual(["mine::control"]);
      expect(now.rev).toBe(rev + 2);
      expect((await device(phone, "get")).status).toBe(403);
      expect((await device("enr_nothing", "get")).status).toBe(403);
    });

    // --- The Devices page ----------------------------------------------------------------------------------------

    it("lists own devices with their sharing, others only when shared, and the rest to admins by name only", async () => {
      const { pc } = await twoDevices();
      const samPhone = await enroll(sam, "Sam's phone");
      const samIphone = await enroll(sam, "Sam's iPhone", { platform: "ios" });
      const samPc = await enroll(sam, "Sam's PC", { platform: "windows" });
      await grant(sam, samPhone, "person", bidur.id, "control");
      await grant(sam, samPhone, "everyone", "", "see");
      await grant(sam, samIphone, "person", maya.id, "control");
      const mine = await listed(sam);
      expect(mine.map((x) => x.id).sort()).toEqual([samIphone, samPc, samPhone].sort());
      expect(mine.every((x) => x.mine && x.shared && x.sharing && !("access" in x))).toBe(true);
      expect(pairs(mine.find((x) => x.id === samPhone)!.sharing)).toEqual(["mine::control", `person:${bidur.id}:control`, "everyone::see"]);
      const asOwner = await listed(bidur);
      expect(asOwner.slice(0, 2).every((x) => x.mine)).toBe(true); // own first
      expect(asOwner.find((x) => x.id === samPhone)).toEqual({ id: samPhone, deviceName: "Sam's phone", platform: "android", userId: sam.id, userName: "Sam", mine: false, online: true, lastSeen: expect.any(String), shared: true, access: "control" });
      expect(asOwner.find((x) => x.id === samPc)).toEqual({ id: samPc, deviceName: "Sam's PC", platform: "windows", userId: sam.id, userName: "Sam", mine: false, online: null, lastSeen: null, shared: false, access: "none" });
      const asAdmin = await listed(maya);
      expect(asAdmin).toHaveLength(5);
      expect(asAdmin.some((x) => "sharing" in x)).toBe(false);
      expect(asAdmin.find((x) => x.id === samPhone)).toMatchObject({ shared: true, access: "see" });
      expect(asAdmin.find((x) => x.id === samIphone)).toMatchObject({ shared: true, access: "see" }); // an iPhone can't be opened
      expect(asAdmin.find((x) => x.id === pc)).toMatchObject({ shared: false, access: "none" });
      expect((await stranger.c.get(`/api/mnet/workspace-devices?workspaceId=${ws}`)).status).toBe(403);
    });

    it("renames a device, and refuses a name that could mislead", async () => {
      const { phone, pc } = await twoDevices();
      expect((await bidur.c.call("PATCH", `/api/mnet/enrollments/${pc}`, { deviceName: "  Studio PC " })).body).toEqual({ deviceName: "Studio PC" });
      expect((await check(pc)).sharing).toMatchObject({ deviceName: "Studio PC", rev: 2 });
      expect((await device(phone, "rename", { deviceName: "Old phone" })).body.device).toEqual({ id: phone, name: "Old phone", platform: "android" });
      for (const deviceName of ["", "x".repeat(41), "evil‮name", "two\nlines"]) {
        expect((await bidur.c.call("PATCH", `/api/mnet/enrollments/${pc}`, { deviceName })).status).toBe(400);
        expect((await device(pc, "rename", { deviceName })).status).toBe(400);
      }
      const logged = await ctx.db.select().from(auditLogs).where(eq(auditLogs.action, "mnet.device_renamed"));
      expect(JSON.stringify(logged)).not.toContain("Studio");
    });

    it("lists people who can be given access, to members only", async () => {
      expect((await bidur.c.get(`/api/mnet/people?workspaceId=${ws}`)).body).toEqual({ people: [{ id: maya.id, name: "Maya" }, { id: sam.id, name: "Sam" }] });
      expect((await sam.c.get(`/api/mnet/people?workspaceId=${ws}`)).body.people.map((p: { name: string }) => p.name)).toEqual(["Bidur", "Maya"]);
      expect((await stranger.c.get(`/api/mnet/people?workspaceId=${ws}`)).status).toBe(403);
      expect((await bidur.c.get("/api/mnet/people")).status).toBe(400);
      expect((await bidur.c.get(`/api/mnet/people?workspaceId=${ws}&workspaceId=${ws}`)).status).toBe(400);
    });

    it("lists the first people by name in a workspace of more than 500, and finds the others by name", async () => {
      const at = Date.now() - DAY;
      const numbers = sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 600)`;
      // Added from Z to A, so the first ones read are the last by name.
      await ctx.db.run(sql`${numbers} INSERT INTO users (id, name, email, email_verified, created_at, updated_at) SELECT 'usr_big' || (1000 + i), 'Crowd ' || (2000 - i), 'big' || i || '@example.test', 1, ${at}, ${at} FROM n`);
      await ctx.db.run(sql`INSERT INTO members (id, organization_id, user_id, role, kind, created_at) SELECT 'mem_' || id, ${ws}, id, 'member', 'human', ${at} FROM users WHERE id LIKE 'usr_big%'`);
      try {
        const people = async (q?: string, who: Person = bidur) => {
          const r = await who.c.get(`/api/mnet/people?workspaceId=${ws}${q === undefined ? "" : `&q=${encodeURIComponent(q)}`}`);
          expect(r.status, JSON.stringify(r.body)).toBe(200);
          return r.body as { people: { id: string; name: string }[]; more?: boolean };
        };
        const first = await people();
        expect(first.people).toHaveLength(500);
        expect(first.more).toBe(true);
        expect([first.people[0].name, first.people[499].name]).toEqual(["Crowd 1400", "Crowd 1899"]);
        // Never the person who asks, though the list may have been read for someone else just before.
        const forMaya = await people(undefined, maya);
        expect([forMaya.people[0].name, forMaya.people[499].name, forMaya.more]).toEqual(["Bidur", "Crowd 1898", true]);
        expect(forMaya.people.map((p) => p.id)).not.toContain(maya.id);
        const searches = async () => {
          expect(await people("maya")).toEqual({ people: [{ id: maya.id, name: "Maya" }] });
          expect((await people("crowd 1999")).people.map((p) => p.name)).toEqual(["Crowd 1999"]);
          expect(await people("crowd")).toMatchObject({ more: true });
          expect((await people("crowd 18")).people).toHaveLength(100);
          // Searched for as written: % and _ are letters like any other.
          expect((await people("%")).people).toEqual([]);
          expect((await people("Crowd 1_00")).people).toEqual([]);
          expect((await people("bidur")).people).toEqual([]); // never the person who asks
          expect((await people(" ")).people).toHaveLength(500);
          // The longest search, also in letters of several bytes, works on every engine.
          expect((await people("x".repeat(100))).people).toEqual([]);
          expect((await people("क".repeat(100))).people).toEqual([]);
        };
        await searches(); // from the workspace's people, kept for a minute
        // A workspace too big to keep whole: its first page is kept, and each search reads the database.
        mnetPeopleKept.max = 550;
        ahead += 61_000;
        expect((await people()).people[499].name).toBe("Crowd 1899");
        await searches();
        expect((await bidur.c.get(`/api/mnet/people?workspaceId=${ws}&q=${"x".repeat(101)}`)).status).toBe(400);
        expect((await bidur.c.get(`/api/mnet/people?workspaceId=${ws}&q=a&q=b`)).status).toBe(400);
        expect((await bidur.c.get(`/api/mnet/people?workspaceId=${ws}&x=1`)).status).toBe(400);
        expect((await bidur.c.get(`/api/mnet/policy?workspaceId=${ws}&q=a`)).status).toBe(400);
        expect((await stranger.c.get(`/api/mnet/people?workspaceId=${ws}&q=maya`)).status).toBe(403);
      } finally {
        mnetPeopleKept.max = 10_000;
        await ctx.db.run(sql`DELETE FROM members WHERE id LIKE 'mem_usr_big%'`);
        await ctx.db.run(sql`DELETE FROM users WHERE id LIKE 'usr_big%'`);
      }
    });

    it("lets owners and admins change the rules, members read them, and turning Always allow off stops it everywhere for good", async () => {
      const { pc } = await twoDevices();
      const samPc = await enroll(sam, "Sam's PC", { platform: "windows" });
      await grant(sam, samPc, "person", bidur.id, "view");
      await device(samPc, "always", { always: [{ kind: "person", targetId: bidur.id, level: "view", until: ctx.deps.now().getTime() + DAY }], paused: false, stopSeen: 0 });
      const put = (p: Person, body: unknown) => p.c.call("PUT", `/api/mnet/policy?workspaceId=${ws}`, body);
      expect((await sam.c.get(`/api/mnet/policy?workspaceId=${ws}`)).body).toEqual({ alwaysAllowed: true, fresh: "none" });
      expect((await put(sam, { alwaysAllowed: false, fresh: "see" })).status).toBe(403);
      expect((await put(stranger, { alwaysAllowed: false, fresh: "see" })).status).toBe(403);
      expect((await stranger.c.get(`/api/mnet/policy?workspaceId=${ws}`)).status).toBe(403);
      for (const bad of [{ alwaysAllowed: false }, { alwaysAllowed: "no", fresh: "none" }, { alwaysAllowed: true, fresh: "view" }, { alwaysAllowed: true, fresh: "none", extra: 1 }]) expect((await put(maya, bad)).status).toBe(400);
      expect((await ctx.db.select().from(mnetPolicies))).toHaveLength(0);
      calls = [];
      expect((await put(maya, { alwaysAllowed: false, fresh: "none" })).body).toEqual({ alwaysAllowed: false, fresh: "none" });
      expect((await check(samPc)).sharing).toMatchObject({ alwaysAllowed: false, alwaysStop: 1, always: [] });
      expect(calls.filter((c) => c.path === "/api/multies/sharing").flatMap((c) => c.body.enrollments!.map((e) => e.id))).toEqual(expect.arrayContaining([pc, samPc]));
      await put(maya, { alwaysAllowed: true, fresh: "none" });
      expect((await check(samPc)).sharing).toMatchObject({ alwaysAllowed: true, alwaysStop: 1, always: [] });
      expect(await ctx.db.select().from(auditLogs).where(eq(auditLogs.action, "mnet.policy_changed"))).not.toHaveLength(0);
    });

    // --- Always allow --------------------------------------------------------------------------------------------

    it("keeps the device's copy of Always allow for showing, and only ever stops it from Multies", async () => {
      const { phone, pc } = await twoDevices();
      await grant(bidur, pc, "person", sam.id, "view");
      const now = ctx.deps.now().getTime();
      const copy = [{ kind: "device", targetId: phone, level: "control", until: null }, { kind: "person", targetId: sam.id, level: "control", until: now + 90 * DAY }];
      calls = [];
      const stored = await device(pc, "always", { always: copy, paused: true, stopSeen: 0 });
      expect(stored.status).toBe(200);
      // Never shown above the grant: Sam was given View.
      expect((await check(pc)).sharing).toMatchObject({ rev: 2, paused: true, always: [{ kind: "device", id: phone, level: "control", until: null }, { kind: "person", id: sam.id, level: "view", until: now + 90 * DAY }] });
      expect(calls.filter((c) => c.path === "/api/multies/sharing")).toHaveLength(1);
      await device(pc, "always", { always: copy, paused: true, stopSeen: 0 });
      expect(calls.filter((c) => c.path === "/api/multies/sharing")).toHaveLength(1); // the same copy again is not a change
      const own = (await listed(bidur)).find((x) => x.id === pc)!.sharing!;
      expect(own).toMatchObject({ paused: true, always: [{ name: "Bidur's Galaxy S23" }, { name: "Sam" }] });
      // Stop: gone at once, with a higher number for the device.
      const stopped = await bidur.c.post(`/api/mnet/enrollments/${pc}/stop-always`);
      expect(stopped.body).toMatchObject({ rev: 3, always: [], paused: false });
      expect((await check(pc)).sharing).toMatchObject({ alwaysStop: 1, always: [] });
      // A copy that was on its way when it was stopped does not bring it back. One made after the stop counts.
      expect((await device(pc, "always", { always: copy, paused: false, stopSeen: 0 })).body.alwaysStop).toBe(1);
      expect((await check(pc)).sharing!.always).toEqual([]);
      await device(pc, "always", { always: copy, paused: false, stopSeen: 1 });
      expect((await check(pc)).sharing!.always).toHaveLength(2);
      // With the grant gone there is nothing to show either.
      await grant(bidur, pc, "person", sam.id, "none");
      await grant(bidur, pc, "mine", "", "see");
      expect((await check(pc)).sharing!.always).toEqual([]);
    });

    it("refuses an Always allow copy for all my devices, everyone, or a person without an end within 90 days", async () => {
      const { phone, pc } = await twoDevices();
      await grant(bidur, pc, "person", sam.id, "view");
      const now = ctx.deps.now().getTime();
      const entry = { kind: "person", targetId: sam.id, level: "view", until: now + DAY };
      const send = (always: unknown[], rest = {}) => device(pc, "always", { always, paused: false, stopSeen: 0, ...rest });
      for (const bad of [
        [{ kind: "mine", targetId: "", level: "view", until: null }], [{ kind: "everyone", targetId: "", level: "view", until: now + DAY }],
        [{ ...entry, until: null }], [{ ...entry, until: now + 92 * DAY }], [{ ...entry, level: "see" }], [{ ...entry, until: undefined }], [{ ...entry, until: "soon" }],
        [entry, { ...entry, level: "control" }], Array.from({ length: 51 }, (_, i) => ({ kind: "device", targetId: `enr_${i}`, level: "view", until: null })),
      ]) expect((await send(bad)).status, JSON.stringify(bad).slice(0, 120)).toBe(400);
      expect((await send([entry], { paused: "no" })).status).toBe(400);
      expect((await send([entry], { stopSeen: undefined })).status).toBe(400);
      expect((await check(pc)).sharing!.always).toEqual([]);
      expect((await send([entry])).status).toBe(200);
      // An entry whose time is over is not shown, without anyone reporting it.
      ahead += 2 * DAY;
      expect((await check(pc)).sharing!.always).toEqual([]);
      ahead -= 2 * DAY;
      // A damaged copy reads as nothing and never breaks the check.
      await ctx.db.run(sql`UPDATE mnet_enrollments SET always_copy = '{broken' WHERE id = ${pc}`);
      expect((await check(pc)).sharing!.always).toEqual([]);
      expect((await device(phone, "get")).status).toBe(200);
    });

    // --- History and notices -------------------------------------------------------------------------------------

    it("keeps who used a device once per session, tells the owner when nobody was asked, and shows it to the owner only", async () => {
      const { phone, pc } = await twoDevices();
      const samPhone = await enroll(sam, "Sam's phone");
      await ctx.db.delete(notifications);
      const start = { sessionId: "s-1", viewerEnrollmentId: samPhone, level: "view", unattended: true };
      const twice = await Promise.all([device(pc, "session_start", start), device(pc, "session_start", start)]);
      expect(twice.map((r) => r.status)).toEqual([200, 200]);
      expect((await device(pc, "session_level", { sessionId: "s-1", level: "control" })).status).toBe(200);
      await device(pc, "session_level", { sessionId: "s-1", level: "view" }); // controlled once, controlled in the history
      const told = await ctx.db.select().from(notifications);
      expect(told).toHaveLength(1);
      expect(told[0]).toMatchObject({ userId: bidur.id, orgId: ws, type: "security.mnet_opened", entityType: "mnet_device", entityId: pc, title: "Sam opened Bidur's PC without asking" });
      ahead += 60_000;
      await device(pc, "session_end", { sessionId: "s-1", endedBy: "host" });
      await device(pc, "session_end", { sessionId: "s-1", endedBy: "lost" }); // the first end counts
      const view = (await device(pc, "get")).body;
      const session = { id: "s-1", viewer: "Sam", viewerDevice: "Sam's phone", level: "control", unattended: true, startedMs: expect.any(Number), endedMs: expect.any(Number), endedBy: "host" };
      expect(view.history).toEqual([session]);
      expect((await device(phone, "get")).body.notices).toEqual([{ kind: "opened", session, device: "Bidur's PC" }]);
      const page = await bidur.c.get(`/api/mnet/enrollments/${pc}/sessions`);
      expect(page.body.sessions).toEqual([{ id: "s-1", viewer: "Sam", viewerDevice: "Sam's phone", own: false, level: "control", unattended: true, startedAt: expect.stringMatching(/Z$/), endedAt: expect.stringMatching(/Z$/), endedBy: "host" }]);
      // Asked sessions are history, not a notice. One that never ended is closed by the next.
      await device(pc, "session_start", { sessionId: "s-2", viewerEnrollmentId: phone, level: "view", unattended: false });
      await device(pc, "session_start", { sessionId: "s-3", viewerEnrollmentId: phone, level: "view", unattended: true });
      const after = (await device(pc, "get")).body;
      expect(after.history!.map((h) => [h.id, h.endedBy])).toEqual(expect.arrayContaining([["s-3", ""], ["s-2", "lost"], ["s-1", "host"]]));
      expect((await ctx.db.select().from(notifications)).map((n) => n.title)).toContain("Bidur's Galaxy S23 opened Bidur's PC without asking");
      // The phone is told about Sam, not about its own visit; the PC about both.
      expect((await device(phone, "get")).body.notices!.map((n) => n.kind === "opened" && n.session.id)).toEqual(["s-1"]);
      expect(after.notices).toHaveLength(2);
    });

    it("refuses a session with a device from elsewhere, and leaves another device's sessions alone", async () => {
      const { phone, pc } = await twoDevices();
      const samPhone = await enroll(sam, "Sam's phone");
      const elsewhere = await enroll(stranger, "Elsewhere PC", { workspaceId: strangerWs });
      for (const viewerEnrollmentId of [elsewhere, "enr_nothing", pc]) {
        expect((await device(pc, "session_start", { sessionId: "x", viewerEnrollmentId, level: "view", unattended: true })).status).toBe(400);
      }
      // Sam's phone knows the session id and reports it first, as its own. It cannot keep Bidur's PC from recording it.
      await device(samPhone, "session_start", { sessionId: "shared-id", viewerEnrollmentId: pc, level: "view", unattended: false });
      await device(pc, "session_start", { sessionId: "shared-id", viewerEnrollmentId: samPhone, level: "control", unattended: true });
      await device(samPhone, "session_end", { sessionId: "shared-id", endedBy: "viewer" });
      await device(phone, "session_end", { sessionId: "shared-id", endedBy: "viewer" });
      expect((await device(pc, "get")).body.history).toEqual([expect.objectContaining({ id: "shared-id", endedMs: 0, level: "control" })]);
      // Nor can another person mark it as seen: Sam's phone marks only its own report.
      expect((await device(samPhone, "seen", { sessions: ["shared-id"], joins: [] })).status).toBe(200);
      expect((await device(phone, "get")).body.notices).toHaveLength(1);
      expect((await device(phone, "seen", { sessions: ["shared-id"], joins: [] })).body.notices).toEqual([]);
    });

    it("takes a late report about a viewer that was removed or left since, but never one from another workspace", async () => {
      const { pc } = await twoDevices();
      const report = async (viewer: string, sessionId: string) => {
        const started = await device(pc, "session_start", { sessionId, viewerEnrollmentId: viewer, level: "control", unattended: true });
        if (started.status !== 200) return started.status;
        const ended = await device(pc, "session_end", { sessionId, endedBy: "permission" });
        expect(ended.status).toBe(200);
        return ended.body.history!.find((h) => h.id === sessionId);
      };
      const visit = (viewerDevice: string) => expect.objectContaining({ viewer: "Sam", viewerDevice, level: "control", unattended: true, endedBy: "permission" });
      const removed = await enroll(sam, "Sam's phone");
      await maya.c.call("DELETE", `/api/mnet/enrollments/${removed}`);
      expect(await report(removed, "after-removal")).toEqual(visit("Sam's phone"));
      const left = await enroll(sam, "Sam's tablet");
      await service("left", { enrollmentIds: [left] });
      expect(await report(left, "after-leaving")).toEqual(visit("Sam's tablet"));
      // Sam's membership ends: his devices end with it, and the visit is still in the owner's history and notices.
      const member = await enroll(sam, "Sam's laptop");
      await ctx.db.delete(notifications);
      await endMnetEnrollments(ctx.deps, { userId: sam.id, workspaceId: ws }, "member_removed");
      const row = (await ctx.db.select().from(members).where(and(eq(members.userId, sam.id), eq(members.organizationId, ws))).get())!;
      await ctx.db.delete(members).where(eq(members.id, row.id));
      expect(await report(member, "after-membership")).toEqual(visit("Sam's laptop"));
      await ctx.db.insert(members).values(row);
      expect((await ctx.db.select().from(notifications)).map((n) => n.title)).toEqual(["Sam opened Bidur's PC without asking"]);
      // Gone for longer than history is kept: not a late report any more.
      await ctx.db.run(sql`UPDATE mnet_enrollments SET removed_at = ${ctx.deps.now().getTime() - 91 * DAY} WHERE id = ${left}`);
      expect(await report(left, "long-gone")).toBe(400);
      // Another workspace's device, active or removed.
      const elsewhere = await enroll(stranger, "Elsewhere PC", { workspaceId: strangerWs });
      expect(await report(elsewhere, "elsewhere")).toBe(400);
      await stranger.c.call("DELETE", `/api/mnet/enrollments/${elsewhere}`);
      expect(await report(elsewhere, "elsewhere-removed")).toBe(400);
    });

    it("stops a device that reports without end", async () => {
      const { phone, pc } = await twoDevices();
      const at = ctx.deps.now().getTime() - 60_000;
      await ctx.db.run(sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 120) INSERT INTO mnet_sessions (id, workspace_id, host_enrollment_id, host_user_id, host_key, session_id, level, unattended, started_at)
        SELECT ${pc} || '.f' || i, ${ws}, ${pc}, ${bidur.id}, ${await hash("Bidur's PC")}, 'f' || i, 'view', 0, ${at} FROM n`);
      expect((await device(pc, "session_start", { sessionId: "more", viewerEnrollmentId: phone, level: "view", unattended: true })).status).toBe(429);
      expect((await device(pc, "session_start", { sessionId: "f1", viewerEnrollmentId: phone, level: "view", unattended: true })).status).toBe(200); // known already
      const view = (await device(pc, "get")).body;
      expect(view.history).toHaveLength(50);
      expect((await bidur.c.get(`/api/mnet/enrollments/${pc}/sessions`)).body.sessions).toHaveLength(100);
    });

    it("keeps history 90 days, and drops a person's name when their account goes", async () => {
      const { pc } = await twoDevices();
      const samPhone = await enroll(sam, "Sam's phone");
      await device(pc, "session_start", { sessionId: "old", viewerEnrollmentId: samPhone, level: "view", unattended: true });
      const age = (days: number) => ctx.db.run(sql`UPDATE mnet_sessions SET started_at = ${ctx.deps.now().getTime() - days * DAY} WHERE session_id = 'old'`);
      await age(89);
      expect(await pruneMnetSessions(ctx.deps)).toBe(0);
      await device(pc, "session_start", { sessionId: "new", viewerEnrollmentId: samPhone, level: "view", unattended: true });
      await age(91);
      await ctx.db.run(sql`UPDATE notifications SET created_at = ${ctx.deps.now().getTime() - 91 * DAY} WHERE type = 'security.mnet_opened' AND id = (SELECT MIN(id) FROM notifications WHERE type = 'security.mnet_opened')`);
      expect(await pruneMnetSessions(ctx.deps)).toBe(1);
      expect(await ctx.db.select().from(notifications).where(eq(notifications.type, "security.mnet_opened"))).toHaveLength(1);
      const left = await ctx.db.select().from(mnetSessions);
      expect(left.map((s) => s.id)).toEqual([`${pc}.new`]);
      // What the foreign key leaves when the account is deleted: the name is not read, and the next prune clears it.
      await ctx.db.run(sql`UPDATE mnet_sessions SET viewer_user_id = NULL, viewer_enrollment_id = NULL`);
      expect((await device(pc, "get")).body.history).toEqual([expect.objectContaining({ viewer: "Former member", viewerDevice: "" })]);
      expect((await bidur.c.get(`/api/mnet/enrollments/${pc}/sessions`)).body.sessions[0]).toMatchObject({ viewer: "Former member", own: false });
      await pruneMnetSessions(ctx.deps);
      expect((await ctx.db.select().from(mnetSessions).get())!.viewerName).toBeNull();
    });

    // --- New devices ---------------------------------------------------------------------------------------------

    it("keeps history, notices and the other devices' keys from a new device until a confirmed older one, or Multies, confirms it", async () => {
      const phone = await enroll(bidur, "Bidur's Galaxy S23");
      expect((await device(phone, "get")).body).toMatchObject({ history: [], notices: [] }); // the first device waits for nobody
      const added = await enroll(bidur, "Pixel 7");
      expect((await ctx.db.select().from(notifications)).map((n) => [n.type, n.title, n.entityId])).toContainEqual(["security.mnet_joined", "Pixel 7 joined your account", added]);
      const view = (await device(added, "get")).body;
      expect(view).not.toHaveProperty("history");
      expect(view).not.toHaveProperty("notices");
      expect(view.devices).toEqual([{ id: phone, name: "Bidur's Galaxy S23", platform: "android" }]);
      const older = (await device(phone, "get")).body;
      expect(older.notices).toEqual([{ kind: "joined", id: added, name: "Pixel 7", atMs: expect.any(Number) }]);
      expect(older.devices).toEqual([{ id: added, name: "Pixel 7", platform: "android", deviceKey: await hash("Pixel 7") }]);
      expect((await listed(bidur)).find((x) => x.id === added)!.unconfirmedSince).toMatch(/Z$/);
      expect((await listed(bidur)).find((x) => x.id === phone)).not.toHaveProperty("unconfirmedSince");
      expect((await device(phone, "seen", { sessions: [], joins: [added] })).body.notices).toEqual([]);
      expect((await device(added, "get")).body).toMatchObject({ history: [], notices: [], devices: [{ id: phone, deviceKey: await hash("Bidur's Galaxy S23") }] });
      // Or the owner, signed in to Multies.
      const third = await enroll(bidur, "Tablet");
      calls = [];
      expect((await bidur.c.post(`/api/mnet/enrollments/${third}/confirm`)).body).toEqual({ confirmed: true });
      // Control keeps a device's answer for a moment, so it is told: for the new device and those that showed the question.
      const told = () => calls.filter((c) => c.path === "/api/multies/sharing").flatMap((c) => c.body.enrollments!.map((e) => e.id)).sort();
      expect(told()).toEqual([phone, added, third].sort());
      calls = [];
      expect((await bidur.c.post(`/api/mnet/enrollments/${third}/confirm`)).status).toBe(200);
      expect(told()).toEqual([]); // nothing changed
      expect((await device(third, "get")).body).toHaveProperty("history");
      expect((await device(phone, "get")).body.notices).toEqual([]);
    });

    it("never lets a new device hide itself, confirm another, hide its own visit or remove an older device", async () => {
      const phone = await enroll(bidur, "Bidur's Galaxy S23");
      const first = await enroll(bidur, "Unknown 1");
      const second = await enroll(bidur, "Unknown 2");
      const samPhone = await enroll(sam, "Sam's phone");
      await device(phone, "session_start", { sessionId: "visit", viewerEnrollmentId: first, level: "view", unattended: true });
      for (const [who, sessions, joins] of [
        [first, [], [first]], [first, [], [phone]], [first, [], [second]], [second, [], [first]], [second, [], [second]], [first, ["visit"], []], [second, ["visit"], []],
        [samPhone, [], [first]], [samPhone, ["visit"], []], [phone, [], [phone]], [phone, [], [samPhone]], [phone, [], ["enr_nothing"]], [phone, ["nothing"], []], [phone, ["visit"], [samPhone]],
      ] as [string, string[], string[]][]) {
        expect((await device(who, "seen", { sessions, joins })).status, JSON.stringify([who, sessions, joins])).toBe(403);
      }
      expect([await unseen(first), await unseen(second), await unseen(samPhone)]).toEqual([true, true, false]); // Sam's only device waits for nobody
      expect((await device(phone, "get")).body.notices).toHaveLength(3);
      for (const [who, target] of [[first, phone], [first, first], [first, second], [second, first], [samPhone, first], [first, samPhone], [phone, samPhone], [phone, phone], [phone, "enr_nothing"]]) {
        expect((await device(who, "remove", { enrollmentId2: target })).status, `${who} removes ${target}`).toBe(403);
      }
      expect((await ctx.db.select().from(mnetEnrollments).where(eq(mnetEnrollments.status, "active")))).toHaveLength(4);
      // Confirmed, it still cannot hide its own visit, confirm itself or remove the older phone.
      await device(phone, "seen", { sessions: [], joins: [first] });
      expect((await device(first, "seen", { sessions: ["visit"], joins: [] })).status).toBe(403);
      expect((await device(first, "get")).body.notices!.some((n) => n.kind === "opened")).toBe(false);
      expect((await device(first, "remove", { enrollmentId2: phone })).status).toBe(403);
      // "It wasn't me", from the older phone: gone now, with control told. Asking twice is fine.
      calls = [];
      expect((await device(phone, "remove", { enrollmentId2: second })).status).toBe(200);
      expect((await device(phone, "remove", { enrollmentId2: second })).status).toBe(200);
      expect(calls.filter((c) => c.path === "/api/multies/revoked").map((c) => c.body.enrollment_ids)).toEqual([[second]]);
      expect((await check(second)).allowed).toBe(false);
      expect((await device(second, "get")).status).toBe(403);
    });

    it("keeps a new device waiting when the older one leaves, and knows the owner's own phone when it returns", async () => {
      const phone = await enroll(bidur, "Bidur's phone", { key: "phone-key" });
      const intruder = await enroll(bidur, "Pixel 7");
      const flagged = async () => (await listed(bidur)).filter((x) => x.unconfirmedSince).map((x) => x.id);
      expect(await flagged()).toEqual([intruder]);
      // The phone leaves. Nobody confirmed the other one, so it still waits, now as the only device.
      expect((await service<{ removed: number }>("left", { enrollmentIds: [phone] })).body.removed).toBe(1);
      expect((await device(intruder, "get")).body).not.toHaveProperty("history");
      expect(await flagged()).toEqual([intruder]);
      // The phone returns with its key: it was confirmed, so it is, and it keeps its place before the other.
      const back = await enroll(bidur, "Bidur's phone", { key: "phone-key" });
      expect((await device(back, "get")).body.notices).toEqual([expect.objectContaining({ kind: "joined", id: intruder })]);
      expect(await flagged()).toEqual([intruder]);
      expect((await device(intruder, "seen", { sessions: [], joins: [back] })).status).toBe(403);
      expect((await device(intruder, "remove", { enrollmentId2: back })).status).toBe(403);
      expect((await device(back, "remove", { enrollmentId2: intruder })).status).toBe(200);
    });

    it("never leaves anyone stuck: the owner can always confirm in Multies, also the only device", async () => {
      const phone = await enroll(bidur, "Bidur's phone");
      const second = await enroll(bidur, "Second");
      await bidur.c.call("DELETE", `/api/mnet/enrollments/${phone}`);
      const third = await enroll(bidur, "Third"); // another device is there, though it waits itself
      for (const id of [second, third]) expect((await device(id, "get")).body).not.toHaveProperty("history");
      expect((await device(second, "seen", { sessions: [], joins: [third] })).status).toBe(403);
      for (const id of [second, third]) {
        expect((await bidur.c.post(`/api/mnet/enrollments/${id}/confirm`)).status).toBe(200);
        expect((await device(id, "get")).body).toHaveProperty("history");
      }
      expect((await device(second, "get")).body.notices).toEqual([]);
      // With no other device there, a new one waits for nobody.
      for (const id of [second, third]) await bidur.c.call("DELETE", `/api/mnet/enrollments/${id}`);
      expect((await device(await enroll(bidur, "Fresh start"), "get")).body).toHaveProperty("history");
    });

    it("makes a device its owner removed wait again when it returns, though it was confirmed once", async () => {
      const { pc } = await twoDevices();
      await bidur.c.call("DELETE", `/api/mnet/enrollments/${pc}`);
      const again = await enroll(bidur, "Bidur's PC", { platform: "windows" });
      expect(await unseen(again)).toBe(true);
      expect((await device(again, "get")).body).not.toHaveProperty("history");
    });

    it("lets a waiting device raise one notice a day for its owner, and keeps all its sessions in the history", async () => {
      const phone = await enroll(bidur, "Bidur's phone");
      const waiting = await enroll(bidur, "Pixel 7");
      const samPhone = await enroll(sam, "Sam's phone");
      await ctx.db.delete(notifications);
      for (let i = 0; i < 4; i++) await device(waiting, "session_start", { sessionId: `w${i}`, viewerEnrollmentId: samPhone, level: "view", unattended: true });
      expect(await ctx.db.select().from(notifications)).toHaveLength(1);
      expect((await device(phone, "get")).body.notices!.filter((n) => n.kind === "opened")).toHaveLength(1);
      expect(await ctx.db.select().from(mnetSessions)).toHaveLength(4);
      ahead += DAY + 1000;
      await device(waiting, "session_start", { sessionId: "next day", viewerEnrollmentId: samPhone, level: "view", unattended: true }); // not a valid id
      await device(waiting, "session_start", { sessionId: "nextday", viewerEnrollmentId: samPhone, level: "view", unattended: true });
      expect(await ctx.db.select().from(notifications)).toHaveLength(2);
    });

    // --- Limits for the shared database ---------------------------------------------------------------------------

    it("caps sessions a day for one person and for one workspace", async () => {
      const viewer = await enroll(sam, "Sam's phone");
      const { phone, pc } = await twoDevices();
      const start = (host: string, sessionId: string) => device(host, "session_start", { sessionId, viewerEnrollmentId: viewer, level: "view", unattended: false });
      const fill = (who: string, hits: number) => ctx.db.run(sql`UPDATE api_rate_limits SET hits = ${hits} WHERE key = ${`mnet-sessions:${who}`}`);
      expect((await start(pc, "one")).status).toBe(200);
      await fill(`${ws}:${bidur.id}`, 499);
      expect((await start(pc, "two")).status).toBe(200);
      for (const host of [pc, phone]) {
        const over = await start(host, "three");
        expect(over.status).toBe(429);
        expect(over.body.error!.code).toBe("mnet_capacity");
      }
      expect((await start(pc, "two")).status).toBe(200); // the same report again is still fine
      expect((await device(pc, "session_end", { sessionId: "two", endedBy: "viewer" })).body.history![0]).toMatchObject({ id: "two", endedBy: "viewer" });
      await fill(`${ws}:${bidur.id}`, 1);
      await fill(ws, 5000);
      expect((await start(pc, "four")).status).toBe(429);
      ahead += DAY + 1000;
      expect((await start(pc, "four")).status).toBe(200);
    });

    const counter = async (key: string) => Number((await ctx.db.all<{ hits: number }>(sql`SELECT hits FROM api_rate_limits WHERE key = ${key}`))[0]?.hits ?? 0);
    const setCounter = (key: string, hits: number) => ctx.db.run(sql`INSERT INTO api_rate_limits (key, hits, reset_at) VALUES (${key}, ${hits}, ${ctx.deps.now().getTime() + DAY})
      ON CONFLICT (key) DO UPDATE SET hits = excluded.hits, reset_at = excluded.reset_at`);

    it("counts the sessions of a device that waits against a small day of its own, never its owner's or the workspace's", async () => {
      const { phone, pc } = await twoDevices();
      const waiting = await enroll(bidur, "Pixel 7");
      const viewer = await enroll(sam, "Sam's phone");
      const start = (host: string, sessionId: string) => device(host, "session_start", { sessionId, viewerEnrollmentId: viewer, level: "view", unattended: true });
      const person = `mnet-sessions:${ws}:${bidur.id}`, workspace = `mnet-sessions:${ws}`;
      let taken = 0;
      while (taken < 60 && (await start(waiting, `w${taken}`)).status === 200) taken++;
      expect(taken).toBe(20);
      expect([await counter(person), await counter(workspace)]).toEqual([0, 0]);
      // Another device that waits has a day of its own, and full days of the owner and the workspace do not stop it.
      await setCounter(person, 500);
      await setCounter(workspace, 5000);
      expect((await start(await enroll(bidur, "Pixel 8"), "other")).status).toBe(200);
      await ctx.db.run(sql`DELETE FROM api_rate_limits WHERE key IN (${person}, ${workspace})`);
      await ctx.db.delete(notifications);
      expect((await start(pc, "real")).status).toBe(200);
      expect((await ctx.db.select().from(notifications)).map((n) => n.title)).toEqual(["Sam opened Bidur's PC without asking"]);
      // Confirmed, it counts with its owner's other devices.
      expect((await device(phone, "seen", { sessions: [], joins: [waiting] })).status).toBe(200);
      expect((await start(waiting, "confirmed")).status).toBe(200);
      expect([await counter(person), await counter(workspace)]).toEqual([2, 2]);
    }, 120_000);

    it("lets a workspace's day grow with its active devices", async () => {
      const { pc } = await twoDevices();
      const viewer = await enroll(sam, "Sam's phone");
      const start = (sessionId: string) => device(pc, "session_start", { sessionId, viewerEnrollmentId: viewer, level: "view", unattended: false });
      const workspace = `mnet-sessions:${ws}`;
      await setCounter(workspace, 5000);
      expect((await start("small")).status).toBe(429);
      const m = (await ctx.db.select().from(members).where(eq(members.userId, sam.id)).get())!;
      const at = ctx.deps.now().getTime();
      await ctx.db.run(sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 237) INSERT INTO mnet_enrollments (id, user_id, workspace_id, membership_id, device_key, device_name, platform, status, created_at)
        SELECT 'enr_many' || i, ${sam.id}, ${ws}, ${m.id}, 'many' || i, 'Many', 'windows', 'active', ${at} FROM n`);
      await setCounter(workspace, 5999); // 240 devices: 6,000
      expect((await start("large")).status).toBe(200);
      expect((await start("over")).status).toBe(429);
      await ctx.db.run(sql`UPDATE mnet_enrollments SET status = 'removed' WHERE id = 'enr_many1'`);
      await setCounter(workspace, 5974); // 239 devices: 5,975
      expect((await start("fewer")).status).toBe(200);
      expect((await start("fewest")).status).toBe(429);
    });

    it("still tells the owner once a day for each device when a limit refuses a session opened without asking", async () => {
      const { phone, pc } = await twoDevices();
      const viewer = await enroll(sam, "Sam's phone");
      const start = (host: string, sessionId: string, unattended = true, viewerEnrollmentId = viewer) => device(host, "session_start", { sessionId, viewerEnrollmentId, level: "view", unattended });
      const told = async () => (await ctx.db.select().from(notifications)).map((n) => ({ type: n.type, entityId: n.entityId, userId: n.userId, title: n.title, actorName: n.actorName }));
      const summary = (id: string, name: string) => ({ type: "security.mnet_opened", entityId: id, userId: bidur.id, title: `${name} was opened without asking more often than Mnet can record today`, actorName: null });
      expect((await start(pc, "listed")).status).toBe(200);
      for (const [key, hits] of [[`mnet-sessions:${ws}:${bidur.id}`, 500], [`mnet-sessions:${ws}`, 5000]] as const) {
        await ctx.db.delete(notifications);
        await ctx.db.run(sql`DELETE FROM api_rate_limits`);
        await setCounter(key, hits);
        expect((await start(pc, "asked", false)).status).toBe(429);
        expect((await start(pc, "nobody", true, "enr_unknown")).status).toBe(400);
        expect((await start(pc, "listed")).status).toBe(200); // known already
        expect(await told()).toEqual([]);
        for (const id of ["r1", "r1", "r2"]) {
          const r = await start(pc, id);
          expect([r.status, r.body.error!.code]).toEqual([429, "mnet_capacity"]);
        }
        expect(await told()).toEqual([summary(pc, "Bidur's PC")]);
        expect((await start(phone, "r3")).status).toBe(429);
        expect(await told()).toHaveLength(2);
        expect(await told()).toContainEqual(summary(phone, "Bidur's Galaxy S23"));
      }
      // The device reports a refused session again later. Once the day has turned it is kept, and told as usual.
      ahead += DAY + 1000;
      await ctx.db.delete(notifications);
      expect((await start(pc, "r1")).status).toBe(200);
      expect(await told()).toEqual([{ type: "security.mnet_opened", entityId: pc, userId: bidur.id, title: "Sam opened Bidur's PC without asking", actorName: "Sam" }]);
      await ctx.db.delete(notifications);
      await setCounter(`mnet-sessions:${ws}`, 5000);
      expect((await start(pc, "r4")).status).toBe(429);
      expect(await told()).toEqual([summary(pc, "Bidur's PC")]);
      // One device's hour, and the day of a device that waits, are limits too.
      await ctx.db.delete(notifications);
      await ctx.db.run(sql`DELETE FROM api_rate_limits`);
      const at = ctx.deps.now().getTime() - 60_000;
      await ctx.db.run(sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 120) INSERT INTO mnet_sessions (id, workspace_id, host_enrollment_id, host_user_id, host_key, session_id, level, unattended, started_at)
        SELECT ${phone} || '.h' || i, ${ws}, ${phone}, ${bidur.id}, ${await hash("Bidur's Galaxy S23")}, 'h' || i, 'view', 0, ${at} FROM n`);
      expect((await start(phone, "r5")).status).toBe(429);
      const waiting = await enroll(bidur, "Pixel 7");
      await setCounter(`mnet-sessions:${ws}:${bidur.id}:${await hash("Pixel 7")}`, 20);
      expect((await start(waiting, "w1")).status).toBe(429);
      const summaries = (await told()).filter((n) => n.title.includes("more often"));
      expect(summaries).toHaveLength(2);
      expect(summaries).toEqual(expect.arrayContaining([summary(phone, "Bidur's Galaxy S23"), summary(waiting, "Pixel 7")]));
    });

    it("counts no grant on the Devices list that was stored for another workspace, nor lists another workspace's device", async () => {
      const pc = await enroll(bidur, "Bidur's PC", { platform: "windows" });
      await grant(bidur, pc, "everyone", "", "see");
      const at = ctx.deps.now().getTime();
      await ctx.db.run(sql`INSERT INTO mnet_grants (id, enrollment_id, workspace_id, kind, target_id, level, created_at, updated_at) VALUES ('mgr_elsewhere', ${pc}, ${strangerWs}, 'person', ${sam.id}, 'control', ${at}, ${at})`);
      expect((await listed(sam)).find((x) => x.id === pc)).toMatchObject({ mine: false, access: "see" });
      // A grant row that names this workspace, on a device of another one.
      const elsewhere = await enroll(stranger, "Elsewhere PC", { workspaceId: strangerWs });
      await ctx.db.run(sql`INSERT INTO mnet_grants (id, enrollment_id, workspace_id, kind, target_id, level, created_at, updated_at) VALUES ('mgr_here', ${elsewhere}, ${ws}, 'everyone', '', 'control', ${at}, ${at})`);
      for (const p of [sam, maya, bidur]) expect((await listed(p)).map((x) => x.id), p.email).not.toContain(elsewhere);
    });

    it("the clean-up goes on until it has caught up, within a limit for one run", async () => {
      const { pc } = await twoDevices();
      const old = ctx.deps.now().getTime() - 91 * DAY;
      const add = (n: number) => ctx.db.run(sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${n}) INSERT INTO mnet_sessions (id, workspace_id, host_enrollment_id, host_user_id, host_key, session_id, level, unattended, started_at)
        SELECT ${pc} || '.o' || i, ${ws}, ${pc}, ${bidur.id}, 'k', 'o' || i, 'view', 0, ${old} FROM n`);
      await add(2500);
      expect(await pruneMnetSessions(ctx.deps)).toBe(2500);
      expect(await ctx.db.select().from(mnetSessions)).toHaveLength(0);
      await add(50);
      expect(await pruneMnetSessions(ctx.deps, 10, 3)).toBe(30);
      expect(await pruneMnetSessions(ctx.deps, 10, 3)).toBe(20);
    });

    it("gives one workspace's devices at most their share, so the others' go on", async () => {
      const pc = await enroll(bidur, "Bidur's PC", { platform: "windows" });
      const other = await enroll(stranger, "Elsewhere PC", { workspaceId: strangerWs });
      // Control lets one workspace's devices make 120 calls a minute and 45 more at once: none of those is refused here.
      let answered = 0;
      for (let i = 0; i < 190; i++) if ((await device(pc, "get")).status === 200) answered++;
      expect(answered).toBe(180);
      expect((await device(other, "get")).status).toBe(200);
      expect((await check(pc)).allowed).toBe(true);
    });

    // --- Damaged or odd rows ---------------------------------------------------------------------------------------

    it("passes on no grant with an unknown kind or level", async () => {
      const pc = await enroll(bidur, "Bidur's PC", { platform: "windows" });
      const at = ctx.deps.now().getTime();
      for (const [i, kind, level] of [[1, "everyone", "full"], [2, "team", "view"]] as const) {
        await ctx.db.run(sql`INSERT INTO mnet_grants (id, enrollment_id, workspace_id, kind, target_id, level, created_at, updated_at) VALUES (${`mgr_odd${i}`}, ${pc}, ${ws}, ${kind}, '', ${level}, ${at}, ${at})`);
      }
      expect(pairs((await check(pc)).sharing)).toEqual(["mine::control"]);
      expect((await device(pc, "get")).body.grants).toHaveLength(1);
      expect((await listed(sam)).map((x) => x.id)).not.toContain(pc);
    });

    it("reads around damaged entries in an Always allow copy, and never fails anyone else's check", async () => {
      const { phone, pc } = await twoDevices();
      const good = { kind: "device", id: phone, level: "view", until: null };
      for (const copy of ['["x"]', '[1, null, [2]]', '"text"', '{"a":1}', JSON.stringify([{ ...good, level: "full" }]), JSON.stringify([{ ...good, until: "soon" }]), JSON.stringify([{ kind: "device" }])]) {
        await ctx.db.run(sql`UPDATE mnet_enrollments SET always_copy = ${copy} WHERE id = ${pc}`);
        const r = await service<{ results: MnetCheckResult[] }>("check", { enrollmentIds: [pc, phone] });
        expect(r.status, copy).toBe(200);
        expect(r.body.results.map((x) => x.sharing!.always), copy).toEqual([[], []]);
      }
      await ctx.db.run(sql`UPDATE mnet_enrollments SET always_copy = ${JSON.stringify(["x", good, 7])} WHERE id = ${pc}`);
      expect((await check(pc)).sharing!.always).toEqual([good]);
      expect((await listed(bidur)).find((x) => x.id === pc)!.sharing!.always).toHaveLength(1);
    });

    it("does not give access back when the previous release joins the same key again after a roll back", async () => {
      const pc = await enroll(bidur, "Bidur's PC", { platform: "windows" });
      await grant(bidur, pc, "mine", "", "none");
      await grant(bidur, pc, "person", sam.id, "view");
      const before = (await check(pc)).sharing!;
      const row = (await ctx.db.select().from(mnetEnrollments).where(eq(mnetEnrollments.id, pc)).get())!;
      const at = ctx.deps.now().getTime();
      // What release 09524085 writes: the row retired, a new one without the new columns.
      await ctx.db.run(sql`UPDATE mnet_enrollments SET status = 'removed', removed_at = ${at}, removed_by = 'replaced' WHERE id = ${pc}`);
      await ctx.db.run(sql`INSERT INTO mnet_enrollments (id, user_id, workspace_id, membership_id, device_key, device_name, platform, status, created_at)
        VALUES ('enr_rolledback', ${row.userId}, ${ws}, ${row.membershipId}, ${row.deviceKey}, ${row.deviceName}, 'windows', 'active', ${at})`);
      const after = (await check("enr_rolledback")).sharing!;
      expect(pairs(after)).toEqual([`person:${sam.id}:view`]); // its own choices, moved
      expect(after.rev).toBeGreaterThan(before.rev);
      expect(await unseen("enr_rolledback")).toBe(false);
      expect((await check("enr_rolledback")).sharing!.rev).toBe(after.rev); // settled, not done again every minute
    });

    it("deletes the grants of a device that is removed or ends with its owner's membership, and keeps one's that left by itself only until its owner's membership ends", async () => {
      const rows = async (id: string) => (await ctx.db.select().from(mnetGrants).where(eq(mnetGrants.enrollmentId, id))).length;
      const ownerLeft = () => endMnetEnrollments(ctx.deps, { userId: bidur.id, workspaceId: ws }, "member_removed");
      const ends: [string, (id: string) => Promise<unknown>][] = [
        ["removed by its owner", (id) => bidur.c.call("DELETE", `/api/mnet/enrollments/${id}`)], ["removed by an admin", (id) => maya.c.call("DELETE", `/api/mnet/enrollments/${id}`)],
        ["owner left", ownerLeft],
      ];
      for (const [how, end] of ends) {
        const id = await enroll(bidur, "Bidur's PC", { platform: "windows" });
        expect((await grant(bidur, id, "person", sam.id, "view")).status).toBe(200);
        expect(await rows(id)).toBe(2);
        await end(id);
        expect(await rows(id), how).toBe(0);
      }
      // Left by itself: kept with the device, so it returns as it was (above), counting nowhere meanwhile.
      const id = await enroll(bidur, "Bidur's PC", { platform: "windows" });
      await grant(bidur, id, "person", sam.id, "view");
      await service("left", { enrollmentIds: [id] });
      expect(await rows(id)).toBe(2);
      expect((await listed(sam)).map((x) => x.id)).not.toContain(id);
      await ownerLeft();
      expect(await rows(id)).toBe(0);
    });

    it("accepts a change that a newer one replaced at once, and records both", async () => {
      const pc = await enroll(bidur, "Bidur's PC", { platform: "windows" });
      const who = await ownerInBrowser(ctx.deps, new Headers({ cookie: bidur.c.cookie, host: "localhost" }), pc);
      const logged = async () => (await ctx.db.select().from(auditLogs).where(and(eq(auditLogs.action, "mnet.grant_changed"), eq(auditLogs.targetId, pc)))).length;
      // Right after this change is written, before its answer is read, another tab sets Control.
      let armed = true;
      const db = new Proxy(ctx.db, { get(t, k) {
        const real = Reflect.get(t, k) as unknown;
        if (k !== "all") return real;
        return async (q: never) => {
          if (armed && (await ctx.db.select().from(mnetGrants).where(and(eq(mnetGrants.enrollmentId, pc), eq(mnetGrants.level, "view")))).length) {
            armed = false;
            await changeGrant(ctx.deps, who, { kind: "person", targetId: sam.id, level: "control" });
          }
          return (real as (q: never) => unknown).call(t, q);
        };
      } });
      const r = await changeGrant({ ...ctx.deps, db } as never, who, { kind: "person", targetId: sam.id, level: "view" });
      expect(armed).toBe(false);
      expect(pairs(r)).toEqual(["mine::control", `person:${sam.id}:control`]); // the answer is what counts now
      expect(await logged()).toBe(2);
    });

    // --- The service route ---------------------------------------------------------------------------------------

    it("refuses a malformed op, and acts for nobody without the secret", async () => {
      const { pc } = await twoDevices();
      for (const bad of [{ op: "get" }, { enrollmentId: pc }, { enrollmentId: pc, op: "unknown" }, { enrollmentId: pc, op: "get", extra: 1 }, { enrollmentId: "../x", op: "get" },
        { enrollmentId: pc, op: "session_end", sessionId: "x", endedBy: "me" }, { enrollmentId: pc, op: "session_start", sessionId: "bad id", viewerEnrollmentId: pc, level: "view", unattended: true },
        { enrollmentId: pc, op: "seen", sessions: Array.from({ length: 201 }, (_, i) => `s${i}`), joins: [] }]) {
        expect((await service("device", bad)).status, JSON.stringify(bad).slice(0, 100)).toBe(400);
      }
      const bare = await ctx.app.request("/api/mnet/service/device", { method: "POST", headers: { host: "localhost", "content-type": "application/json", cookie: bidur.c.cookie }, body: JSON.stringify({ enrollmentId: pc, op: "get" }) });
      expect(bare.status).toBe(401);
    });
  });
}
