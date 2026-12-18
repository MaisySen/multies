import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { Client, makeTestApp } from "./helpers";
import { openD1 } from "./d1";
import { members, users } from "@/server/db/schema";
import { serviceCheck, workspaceDevices } from "@/server/services/mnet-enroll";
import { mnetDeviceOp, serviceDevice } from "@/server/services/mnet-device";
import { SECRET } from "./mnet-permissions-suite";

// Rows D1 bills as read, at the two sizes the independent review measured. The database is shared by the whole product,
// so what one device or one open page costs must not grow with the workspace or with 90 days of history.

const SIZES = [{ people: 40, devices: 30, sessions: 300 }, { people: 3000, devices: 2000, sessions: 20_000 }];
let d1: Awaited<ReturnType<typeof openD1>>;
let ctx: Awaited<ReturnType<typeof makeTestApp>>;
let owner: Client, ws: string, ownerId: string, memberId: string;
let read = 0;
const cost = async (f: () => Promise<unknown>) => { read = 0; await f(); return read; };
const op = (body: Record<string, unknown>) => serviceDevice(ctx.deps, mnetDeviceOp.parse({ enrollmentId: "enr_host", ...body }));

beforeAll(async () => {
  d1 = await openD1({ onRead: (rows) => { read += rows; } });
  ctx = await makeTestApp({ MNET_DEVICE_BRIDGE: "on", MNET_SERVICE_SECRET: SECRET, MNET_CONTROL_URL: "https://control.example.test", MNET_ENROLL: "on" },
    { db: d1.db, fetch: (async () => Response.json({ devices: [] })) as unknown as typeof fetch });
  owner = new Client(ctx.app);
  await owner.signup("mnet-cost-owner@example.test", "Bidur");
  await d1.db.update(users).set({ emailVerified: true });
  const m = (await d1.db.select().from(members).get())!;
  [ws, memberId, ownerId] = [m.organizationId, m.id, m.userId];
}, 240_000);
afterAll(async () => { await d1?.close(); });

async function fill({ people, devices, sessions }: (typeof SIZES)[number]) {
  const at = Date.now() - 60_000;
  for (const t of ["mnet_sessions", "mnet_enrollments"]) await d1.db.run(sql.raw(`DELETE FROM ${t}`));
  await d1.db.run(sql`DELETE FROM users WHERE id LIKE 'usr_c1%' AND id != ${ownerId}`);
  const n = (count: number) => sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${count})`;
  await d1.db.run(sql`${n(people)} INSERT INTO users (id, name, email, email_verified, created_at, updated_at) SELECT 'usr_c' || (100000 + i), 'Person ' || i, 'cost' || i || '@example.test', 1, ${at}, ${at} FROM n`);
  await d1.db.run(sql`INSERT INTO members (id, organization_id, user_id, role, kind, created_at) SELECT 'mem_' || id, ${ws}, id, 'member', 'human', ${at} FROM users WHERE id LIKE 'usr_c1%' AND id != ${ownerId}`);
  // One device each, shared as "See" with everyone, which is what the workspace's rule for new devices can give.
  await d1.db.run(sql`${n(devices)} INSERT INTO mnet_enrollments (id, user_id, workspace_id, membership_id, device_key, device_name, platform, status, created_at, join_seen_at)
    SELECT 'enr_c' || (100000 + i), 'usr_c' || (100000 + i), ${ws}, 'mem_usr_c' || (100000 + i), 'k' || i, 'Device ' || i, 'windows', 'active', ${at}, ${at} FROM n`);
  await d1.db.run(sql`INSERT INTO mnet_enrollments (id, user_id, workspace_id, membership_id, device_key, device_name, platform, status, created_at, join_seen_at)
    VALUES ('enr_host', ${ownerId}, ${ws}, ${memberId}, 'hostkey', 'Bidur PC', 'windows', 'active', ${at}, ${at})`);
  for (const [kind, level] of [["mine", "control"], ["everyone", "see"]]) {
    await d1.db.run(sql`INSERT INTO mnet_grants (id, enrollment_id, workspace_id, kind, target_id, level, created_at, updated_at) SELECT ${kind} || id, id, workspace_id, ${kind}, '', ${level}, ${at}, ${at} FROM mnet_enrollments`);
  }
  // Ninety days of sessions on the owner's device, all opened without asking and all seen.
  await d1.db.run(sql`${n(sessions)} INSERT INTO mnet_sessions (id, workspace_id, host_enrollment_id, host_user_id, host_key, session_id, viewer_enrollment_id, viewer_user_id, viewer_name, level, unattended, started_at, ended_at, ended_by, seen_at)
    SELECT 'enr_host.s' || i, ${ws}, 'enr_host', ${ownerId}, 'hostkey', 's' || i, 'enr_c' || (100001 + i % 30), 'usr_c' || (100001 + i % 30), 'Person', 'view', 1, ${at} - 7200000 - i * 300, ${at} - 7200000 - i * 300 + 100, 'viewer', ${at} FROM n`);
}

describe("what Mnet permissions cost on Cloudflare D1", () => {
  it.each(SIZES)("$people people, $devices devices, $sessions sessions", async (size) => {
    await fill(size);
    const headers = new Headers({ cookie: owner.cookie, host: "localhost" });
    const rows = {
      get: await cost(() => op({ op: "get" })),
      session_start: await cost(() => op({ op: "session_start", sessionId: "new", viewerEnrollmentId: "enr_c100001", level: "view", unattended: true })),
      session_end: await cost(() => op({ op: "session_end", sessionId: "new", endedBy: "viewer" })),
      seen: await cost(() => op({ op: "seen", sessions: ["new", "s1"], joins: [] })),
      rename: await cost(() => op({ op: "rename", deviceName: "Another name" })),
      devicesPage: await cost(() => workspaceDevices(ctx.deps, headers, ws)),
      historyPage: await cost(() => owner.get("/api/mnet/enrollments/enr_host/sessions")),
      // The first 500 by name: a workspace of more than 500 is read whole, then kept for a minute for lists and searches.
      peoplePage: await cost(() => owner.get(`/api/mnet/people?workspaceId=${ws}`)),
      peoplePageAgain: await cost(() => owner.get(`/api/mnet/people?workspaceId=${ws}`)),
      peopleSearch: await cost(() => owner.get(`/api/mnet/people?workspaceId=${ws}&q=${encodeURIComponent("Person 29")}`)),
      check: await cost(() => serviceCheck(ctx.deps, Array.from({ length: Math.min(200, size.devices) }, (_, i) => `enr_c${100001 + i}`))),
      // A day busy enough that the workspace's active devices are counted to know how far it may go.
      sessionStartBusyDay: await cost(async () => {
        await d1.db.run(sql`INSERT INTO api_rate_limits (key, hits, reset_at) VALUES (${`mnet-sessions:${ws}`}, 5000, ${Date.now() + 86_400_000})
          ON CONFLICT (key) DO UPDATE SET hits = 5000, reset_at = excluded.reset_at`);
        read = 0;
        // Refused in the small workspace (fewer than 200 devices keep the floor), recorded in the large one.
        await op({ op: "session_start", sessionId: "busy", viewerEnrollmentId: "enr_c100001", level: "view", unattended: true }).catch((e: { status?: number }) => expect(e.status).toBe(429));
      }),
    };
    await d1.db.run(sql`DELETE FROM api_rate_limits`);
    console.info("rows read", JSON.stringify(size), JSON.stringify(rows));
    // The large workspace is bounded by what one answer can show, not by its size.
    expect(rows.get).toBeLessThan(2500);
    expect(Math.max(rows.session_start, rows.session_end, rows.seen, rows.rename)).toBeLessThan(700);
    expect(rows.devicesPage).toBeLessThan(2500);
    expect(rows.historyPage).toBeLessThan(700);
    // Reading every member costs about three rows each, once a minute; the rest of the time it is the caller's own check.
    expect(rows.peoplePage).toBeLessThan(200 + size.people * 4);
    expect(rows.peoplePageAgain).toBeLessThan(200);
    expect(rows.peopleSearch).toBeLessThan(200 + size.people * 4);
    expect(rows.sessionStartBusyDay).toBeLessThan(700 + size.devices * 2);
    expect(rows.check).toBeLessThan(200 * 15);
  }, 300_000);
});
