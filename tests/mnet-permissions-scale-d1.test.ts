import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { Client, makeTestApp } from "./helpers";
import { openD1 } from "./d1";
import { applyMigrations, migrationDriver } from "@/server/db";
import { MIGRATIONS } from "@/server/db/migrations.generated";
import { members, users } from "@/server/db/schema";
import { serviceCheck, workspaceDevices } from "@/server/services/mnet-enroll";
import { pushSharing } from "@/server/services/mnet-sharing";
import { SECRET } from "./mnet-permissions-suite";
import type { MnetCheckResult } from "@/shared/mnet";

// Migration 0216 on Cloudflare's own engine with the live release's rows in the database, and the largest minute check
// Mnet control can send: 200 devices with 50 grants and a full Always allow copy each.

let d1: Awaited<ReturnType<typeof openD1>>;
let ctx: Awaited<ReturnType<typeof makeTestApp>>;
let owner: Client;
let ws: string;
let ownerId: string;
let posted: string[] = [];
let read = 0;
const driver = () => migrationDriver((d1.db as unknown as { $client: unknown }).$client);
const insert = (id: string, userId: string, membershipId: string, status: string, at: number) => d1.db.run(sql`INSERT INTO mnet_enrollments
  (id, user_id, workspace_id, membership_id, device_key, device_name, platform, status, created_at) VALUES (${id}, ${userId}, ${ws}, ${membershipId}, ${`key ${id}`}, ${`Device ${id}`}, 'android', ${status}, ${at})`);

beforeAll(async () => {
  d1 = await openD1({ migrated: false, onRead: (rows) => { read += rows; } });
  await applyMigrations(driver(), MIGRATIONS.filter((m) => m.name !== "0216_mnet_permissions"));
  ctx = await makeTestApp({ MNET_DEVICE_BRIDGE: "on", MNET_SERVICE_SECRET: SECRET, MNET_CONTROL_URL: "https://control.example.test", MNET_ENROLL: "on" },
    { db: d1.db, fetch: (async (_u: unknown, init?: RequestInit) => { if (typeof init?.body === "string") posted.push(init.body); return Response.json({ devices: [] }); }) as typeof fetch });
  owner = new Client(ctx.app);
  await owner.signup("mnet-scale-owner@example.test", "Bidur");
  ownerId = (await d1.db.select().from(users).get())!.id;
  await d1.db.update(users).set({ emailVerified: true });
  ws = (await d1.db.select().from(members).get())!.organizationId;
}, 240_000);
afterAll(async () => { await d1?.close(); });

describe("Mnet permissions at full size on Cloudflare D1", () => {
  it("upgrades devices that joined before: control for their owner's devices, nothing to confirm, and the check answers", async () => {
    const m = (await d1.db.select().from(members).get())!;
    await insert("enr_first", ownerId, m.id, "active", 1_796_000_000_000);
    await insert("enr_second", ownerId, m.id, "active", 1_796_000_001_000);
    await insert("enr_left", ownerId, m.id, "removed", 1_796_000_002_000);
    expect(await applyMigrations(driver())).toEqual(["0216_mnet_permissions.sql"]);
    expect(await applyMigrations(driver())).toEqual([]);
    expect(await d1.db.all(sql`SELECT enrollment_id, kind, target_id, level, created_at FROM mnet_grants ORDER BY enrollment_id`)).toEqual([
      { enrollment_id: "enr_first", kind: "mine", target_id: "", level: "control", created_at: 1_796_000_000_000 },
      { enrollment_id: "enr_second", kind: "mine", target_id: "", level: "control", created_at: 1_796_000_001_000 },
    ]);
    const { results } = await serviceCheck(ctx.deps, ["enr_first", "enr_second", "enr_left"]);
    expect(results.map((r) => [r.allowed, r.sharing?.rev, r.sharing?.grants])).toEqual([
      [true, 1, [{ kind: "mine", id: "", level: "control" }]], [true, 1, [{ kind: "mine", id: "", level: "control" }]], [false, undefined, undefined],
    ]);
    const list = await owner.get(`/api/mnet/workspace-devices?workspaceId=${ws}`);
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain("unconfirmedSince");
  });

  it("answers the largest check, 200 devices with 50 grants and 50 Always allow entries each, in under 2 million characters", async () => {
    // Four people with 50 devices each. Every device: mine, 49 people, and 50 Always allow entries.
    const at = Date.now() - 1000;
    await d1.db.run(sql`DELETE FROM mnet_enrollments`);
    await d1.db.run(sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 60) INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
      SELECT 'usr_0000000000000' || (100 + i), 'Person With A Longer Name ' || i, 'scale' || i || '@example.test', 1, ${at}, ${at} FROM n`);
    await d1.db.run(sql`INSERT INTO members (id, organization_id, user_id, role, kind, created_at) SELECT 'mem_' || id, ${ws}, id, 'member', 'human', ${at} FROM users WHERE email LIKE 'scale%'`);
    await d1.db.run(sql`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 199) INSERT INTO mnet_enrollments (id, user_id, workspace_id, membership_id, device_key, device_name, platform, status, created_at, join_seen_at, always_copy)
      SELECT 'enr_0000000000000' || (100 + i), 'usr_0000000000000' || (101 + i / 50), ${ws}, 'mem_usr_0000000000000' || (101 + i / 50), 'scale key ' || i, 'A device with a long enough name ' || i, 'windows', 'active', ${at}, ${at},
        (SELECT json_group_array(json_object('kind', 'person', 'id', u.id, 'level', 'view', 'until', 1999999999999)) FROM (SELECT id FROM users WHERE email LIKE 'scale%' ORDER BY id DESC LIMIT 50) u) FROM n`);
    await d1.db.run(sql`INSERT INTO mnet_grants (id, enrollment_id, workspace_id, kind, target_id, level, created_at, updated_at) SELECT 'mgr_m' || id, id, workspace_id, 'mine', '', 'control', ${at}, ${at} FROM mnet_enrollments`);
    await d1.db.run(sql`INSERT INTO mnet_grants (id, enrollment_id, workspace_id, kind, target_id, level, created_at, updated_at)
      SELECT 'mgr_' || e.id || p.id, e.id, e.workspace_id, 'person', p.id, 'control', ${at}, ${at} FROM mnet_enrollments e JOIN (SELECT id FROM users WHERE email LIKE 'scale%' ORDER BY id DESC LIMIT 49) p`);
    const ids = (await d1.db.all<{ id: string }>(sql`SELECT id FROM mnet_enrollments`)).map((r) => r.id);
    expect(ids).toHaveLength(200);

    const started = Date.now();
    const r = await ctx.app.request("/api/mnet/service/check", { method: "POST", headers: { host: "localhost", "content-type": "application/json", authorization: `Bearer ${SECRET}` }, body: JSON.stringify({ enrollmentIds: ids }) });
    const text = await r.text();
    expect(r.status).toBe(200);
    const { results } = JSON.parse(text) as { results: MnetCheckResult[] };
    expect(results.every((x) => x.allowed && x.sharing!.grants.length === 50 && x.sharing!.always.length >= 48)).toBe(true);
    console.info(`service/check, 200 devices at full size: ${text.length} characters, ${Date.now() - started} ms`);
    expect(text.length).toBeLessThan(2_000_000);

    // The notice after a change is sent in parts, each far below that.
    posted = [];
    await pushSharing(ctx.deps, { workspaceId: ws });
    expect(posted.flatMap((b) => (JSON.parse(b) as { enrollments: { id: string }[] }).enrollments.map((e) => e.id)).sort()).toEqual([...ids].sort());
    expect(Math.max(...posted.map((b) => b.length))).toBeLessThan(250_000);

    // The page's list, for a person with 50 of these devices and the rest shared with them.
    const headers = new Headers({ cookie: owner.cookie, host: "localhost" });
    const page = await workspaceDevices(ctx.deps, headers, ws);
    expect(page.devices).toHaveLength(100);
    expect(page.truncated).toBe(true);
    expect((await d1.db.select().from(users).where(eq(users.id, ownerId)).get())!.name).toBe("Bidur");
  }, 120_000);

  it("checks one device with at most 40 rows read by default, and under 1,000 with 50 grants and 50 entries", async () => {
    const id = (await d1.db.all<{ id: string }>(sql`SELECT id FROM mnet_enrollments ORDER BY id LIMIT 1`))[0].id;
    read = 0;
    await serviceCheck(ctx.deps, [id]);
    const full = read;
    await d1.db.run(sql`DELETE FROM mnet_grants WHERE enrollment_id = ${id} AND kind = 'person'`);
    await d1.db.run(sql`UPDATE mnet_enrollments SET always_copy = NULL WHERE id = ${id}`);
    read = 0;
    await serviceCheck(ctx.deps, [id]);
    const plain = read;
    console.info(`rows read by one device's check: ${plain} with the default grant, ${full} with 50 grants and 50 Always allow entries`);
    expect(plain).toBeGreaterThan(0);
    expect(plain).toBeLessThan(40);
    expect(full).toBeLessThan(1000);
  });
});
