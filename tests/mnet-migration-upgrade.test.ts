import { describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { Client } from "./helpers";
import { createApp } from "@/server/app";
import { applyMigrations, migrate, migrationDriver } from "@/server/db";
import { MIGRATIONS } from "@/server/db/migrations.generated";
import { openSqlite } from "@/server/db/node";
import { loadConfig } from "@/server/config";
import { StaticResolver } from "@/server/services/dns/resolver";
import { LogOutbound } from "@/server/services/mail/outbound";
import { nullLogger } from "@/server/lib/logger";
import { hash } from "@/server/services/mnet";
import { members, mnetDevices, sessions, users } from "@/server/db/schema";
import type { Deps } from "@/server/context";

// Mnet's two migrations land on top of the release that is live (0209 to 0213 from another branch). They only add
// tables and columns, so the running release keeps working once they are applied and before the new code is live.

const OURS = ["0214_mnet_enrollment", "0215_mnet_control_state"];

describe("Mnet migrations on top of the live release", () => {
  it("come right after the live release's last migration and only add tables, indexes and columns", () => {
    const names = MIGRATIONS.map((m) => m.name);
    expect(names.slice(-2)).toEqual(OURS);
    expect(names[names.length - 3]).toBe("0213_forms_crm_v3_complete");
    expect(names.filter((n) => /^021[45]_/.test(n))).toEqual(OURS);
    for (const statement of MIGRATIONS.filter((m) => OURS.includes(m.name)).flatMap((m) => m.statements)) {
      const s = statement.replace(/\s+/g, " ").trim();
      const add = /^ALTER TABLE \w+ ADD COLUMN \w+ \w+( NOT NULL DEFAULT '[a-z]+')?;$/.test(s);
      const create = /^CREATE (TABLE|INDEX|UNIQUE INDEX) /.test(s);
      expect(add || create, s.slice(0, 80)).toBe(true);
      // Foreign key actions (ON DELETE ...) are part of a new table, not a statement that changes data.
      expect(s.replace(/ON DELETE (CASCADE|SET NULL)/g, "")).not.toMatch(/\b(DROP|DELETE|UPDATE|RENAME)\b/i);
    }
  });

  it("upgrade a database that holds the live release's data, and the live release's writes keep working", async () => {
    const db = openSqlite(":memory:");
    const driver = migrationDriver((db as unknown as { $client: unknown }).$client);
    const live = MIGRATIONS.filter((m) => !OURS.includes(m.name));
    expect(await applyMigrations(driver, live)).toHaveLength(live.length);
    const deps: Deps = {
      db, config: loadConfig({ APP_SECRET: "u".repeat(40), ADMIN_MFA_REQUIRED: "off", MNET_DEVICE_BRIDGE: "on" }),
      dns: new StaticResolver(), outbound: new LogOutbound(), now: () => new Date(), fetch: (async () => { throw new Error("no network"); }) as typeof fetch, log: nullLogger,
    };
    // Data the live release has: an account, a workspace, a session and a desktop list approval.
    const browser = new Client(createApp(deps));
    const email = await browser.signup("mnet-upgrade-live@example.test", "Uma Upgrade");
    await db.update(users).set({ emailVerified: true }).where(eq(users.email, email));
    const member = (await db.select().from(members).get())!;
    const session = (await db.select().from(sessions).where(eq(sessions.userId, member.userId)).get())!;
    const liveInsert = async (id: string) => db.run(sql`INSERT INTO mnet_devices
      (id, user_id, session_id, workspace_id, membership_id, device_key, challenge, state, platform, redirect_uri, status, expires_at)
      VALUES (${id}, ${member.userId}, ${session.id}, ${member.organizationId}, ${member.id}, ${await hash("live key")}, ${await hash("c")}, ${await hash("s")}, 'linux', 'http://127.0.0.1:32145/mnet/callback', 'pending', ${Date.now() + 60_000})`);
    await liveInsert("before-upgrade");

    expect(await migrate(db)).toEqual(OURS.map((n) => `${n}.sql`));
    expect(await migrate(db)).toEqual([]);

    // Existing rows are kept and read as list approvals; the live release's insert (no new columns) still works.
    const kept = (await db.select().from(mnetDevices).where(eq(mnetDevices.id, "before-upgrade")).get())!;
    expect(kept).toMatchObject({ capability: "list", deviceName: null, status: "pending", membershipId: member.id });
    await liveInsert("after-upgrade");
    expect((await db.select().from(mnetDevices).where(eq(mnetDevices.id, "after-upgrade")).get())!.capability).toBe("list");
    // The new tables exist and start empty.
    for (const table of ["mnet_enrollments", "mnet_add_codes", "mnet_control_state"]) {
      expect(await db.all(sql.raw(`SELECT COUNT(*) AS n FROM ${table}`))).toEqual([{ n: 0 }]);
    }
    // The new code works on the upgraded database: the person signs in and the desktop list approval still runs.
    const app = createApp(deps);
    const again = new Client(app);
    expect((await again.login(email)).status).toBe(200);
    const request = { workspaceId: member.organizationId, deviceKey: await hash("new key"), challenge: await hash("v".repeat(64)), state: await hash("st"), platform: "linux", redirectUri: "http://127.0.0.1:32145/mnet/callback" };
    expect((await again.post("/api/mnet/authorizations", request)).status).toBe(201);
  });
});
