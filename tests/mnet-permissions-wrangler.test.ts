import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { sql } from "drizzle-orm";
import { openD1 } from "./d1";
import { applyMigrations, migrate, migrationDriver } from "@/server/db";
import { MIGRATIONS } from "@/server/db/migrations.generated";

// Migration 0216 the way a release applies it: `wrangler d1 migrations apply` reading the .sql files, on wrangler's
// local database (no account, nothing leaves this computer). Then the written repair steps, word for word from
// docs/mnet-enrollment.md, for a database the migration left halfway.

const NAME = "0216_mnet_permissions";
const SEED = `INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES ('usr_w', 'Bidur', 'wrangler@example.test', 1, 1, 1);
INSERT INTO organizations (id, name, slug, created_at) VALUES ('org_w', 'Fintex', 'fintex-w', 1);
INSERT INTO members (id, organization_id, user_id, role, kind, created_at) VALUES ('mem_w', 'org_w', 'usr_w', 'owner', 'human', 1);
INSERT INTO mnet_enrollments (id, user_id, workspace_id, membership_id, device_key, device_name, platform, status, created_at) VALUES ('enr_on', 'usr_w', 'org_w', 'mem_w', 'k1', 'Phone', 'android', 'active', 5);
INSERT INTO mnet_enrollments (id, user_id, workspace_id, membership_id, device_key, device_name, platform, status, created_at) VALUES ('enr_off', 'usr_w', 'org_w', 'mem_w', 'k2', 'Old', 'android', 'removed', 4);`;
const AFTER = [{ enrollment_id: "enr_on", workspace_id: "org_w", kind: "mine", target_id: "", level: "control" }];
let dir: string;
const wrangler = (...args: string[]) => {
  const r = spawnSync(process.execPath, [path.resolve("node_modules/wrangler/bin/wrangler.js"), "d1", ...args, "--local", "--persist-to", path.join(dir, "state"), "--config", path.join(dir, "wrangler.json")],
    { encoding: "utf8", cwd: dir, maxBuffer: 1e8, env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false", CLOUDFLARE_API_TOKEN: "", CLOUDFLARE_ACCOUNT_ID: "" } });
  return { ok: r.status === 0, text: `${r.stdout}\n${r.stderr}` };
};
const put = (name: string, text?: string) => {
  const to = path.join(dir, "migrations", `${name}.sql`);
  if (text === undefined) copyFileSync(path.resolve("drizzle", `${name}.sql`), to); else writeFileSync(to, text);
};
const columns = "SELECT name FROM pragma_table_info('mnet_enrollments')";

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "mnet-wrangler-"));
  mkdirSync(path.join(dir, "migrations"));
  writeFileSync(path.join(dir, "wrangler.json"), JSON.stringify({ ...JSON.parse(readFileSync("tests/fixtures/d1-wrangler.json", "utf8")), d1_databases: [{ binding: "DB", database_name: "test", database_id: "00000000-0000-0000-0000-000000000000", migrations_dir: "migrations" }] }));
  for (const f of readdirSync("drizzle").filter((x) => x.endsWith(".sql") && x < NAME)) put(f.replace(/\.sql$/, ""));
  writeFileSync(path.join(dir, "seed.sql"), SEED);
});
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

describe("migration 0216 through wrangler", () => {
  it("leaves nothing behind when it fails, then applies to a database with devices in it", async () => {
    // The 199 before it, put there by the product's own runner: it and wrangler keep one record of what ran.
    const start = await openD1({ migrated: false, at: path.join(dir, "state") });
    const driver = migrationDriver((start.db as unknown as { $client: unknown }).$client);
    await applyMigrations(driver, MIGRATIONS.filter((m) => m.name !== NAME));
    await start.close();
    expect(wrangler("migrations", "list", "test").text).toMatch(/No migrations to apply/);
    expect(wrangler("execute", "test", "--file", path.join(dir, "seed.sql")).ok).toBe(true);
    // The same file with a statement that fails at its end.
    put(NAME, `${readFileSync(path.resolve("drizzle", `${NAME}.sql`), "utf8")}\n--> statement-breakpoint\nINSERT INTO no_such_table VALUES (1);\n`);
    const broken = wrangler("migrations", "apply", "test");
    expect(broken.text).toMatch(/no such table/);
    const left = wrangler("execute", "test", "--json", "--command", `${columns} WHERE name = 'sharing_rev' UNION ALL SELECT name FROM sqlite_master WHERE name LIKE 'mnet_grant%'`);
    expect((JSON.parse(left.text.slice(left.text.indexOf("["), left.text.lastIndexOf("]") + 1)) as { results: unknown[] }[])[0].results).toEqual([]);
    put(NAME);
    const done = wrangler("migrations", "apply", "test");
    expect(done.ok, done.text.slice(-600)).toBe(true);
    expect(wrangler("migrations", "list", "test").text).toMatch(/No migrations to apply/);
    // The product reads that database and has nothing of its own left to apply: both keep one record of what ran.
    const d1 = await openD1({ migrated: false, at: path.join(dir, "state") });
    try {
      expect(await migrate(d1.db)).toEqual([]);
      expect(await d1.db.all(sql`SELECT enrollment_id, workspace_id, kind, target_id, level FROM mnet_grants`)).toEqual(AFTER);
      expect(await d1.db.all(sql`SELECT id, sharing_rev, always_stop, join_seen_at FROM mnet_enrollments ORDER BY id`)).toEqual([
        { id: "enr_off", sharing_rev: 1, always_stop: 0, join_seen_at: 4 }, { id: "enr_on", sharing_rev: 1, always_stop: 0, join_seen_at: 5 },
      ]);
    } finally { await d1.close(); }
  }, 240_000);

  const doc = readFileSync("docs/mnet-enrollment.md", "utf8").replace(/\r\n/g, "\n");
  const steps = /```sql\n([\s\S]*?DROP TABLE IF EXISTS mnet_sessions[\s\S]*?)```/.exec(doc)![1].split("\n").map((l) => l.trim()).filter(Boolean);
  const statements = MIGRATIONS.find((m) => m.name === NAME)!.statements;

  it(`the written repair steps bring back a database left after any of its ${statements.length} statements`, async () => {
    expect(steps).toHaveLength(12);
    const base = new Database(":memory:");
    await applyMigrations(migrationDriver(base), MIGRATIONS.filter((m) => m.name !== NAME));
    await migrationDriver(base).atomic(SEED.split("\n"));
    const image = base.serialize();
    for (let done = 1; done <= statements.length; done++) {
      const db = new Database(image); // a copy for each place it could stop
      db.pragma("foreign_keys = ON");
      const driver = migrationDriver(db);
      for (const s of statements.slice(0, done)) await driver.atomic([s]);
      const there = new Set((await driver.all(columns)).map((r) => r.name));
      for (const s of steps) {
        const column = /DROP COLUMN (\w+)/.exec(s)?.[1];
        if (!column || there.has(column)) await driver.atomic([s]);
      }
      expect(await applyMigrations(driver), `after ${done}`).toEqual([`${NAME}.sql`]);
      expect(await driver.all("SELECT enrollment_id, workspace_id, kind, target_id, level FROM mnet_grants")).toEqual(AFTER);
      db.close();
    }
  }, 120_000);

  it("and on Cloudflare's engine, left halfway", async () => {
    const d1 = await openD1({ migrated: false });
    try {
      const driver = migrationDriver((d1.db as unknown as { $client: unknown }).$client);
      await applyMigrations(driver, MIGRATIONS.filter((m) => m.name !== NAME));
      await driver.atomic(SEED.split("\n"));
      await driver.atomic(statements.slice(0, 10));
      await expect(applyMigrations(driver)).rejects.toThrow(/duplicate column/);
      for (const s of steps) await driver.atomic([s]);
      expect(await applyMigrations(driver)).toEqual([`${NAME}.sql`]);
      expect(await d1.db.all(sql`SELECT enrollment_id, workspace_id, kind, target_id, level FROM mnet_grants`)).toEqual(AFTER);
    } finally { await d1.close(); }
  }, 240_000);
});
