import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import { signUpAs } from "./console-kit";
import { hash } from "@/server/services/mnet";
import { invalidateFlagOverrides, FLAG_MEMO_MS } from "@/server/services/console/flags";
import { members, users } from "@/server/db/schema";
import { mergeConfigFlags } from "@/web/lib/queries";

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
    // What the web app shows: the public config (off for everyone) merged with each person's own flags.
    const shown = async (c: Client) => {
      const me = (await c.get("/api/account/me")).body;
      return (mergeConfigFlags((await c.get("/api/config")).body, me.flags, me.workspaceFlags) as unknown as Record<string, unknown>).mnetEnroll;
    };
    expect(await shown(pilot.c)).toBe(true);
    expect(await shown(other.c)).toBe(false);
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
    // Declining still works: it only sends the device back.
    expect((await pilot.c.post(`/api/mnet/authorizations/${pending.body.id}/decision`, { decision: "decline" })).body).toMatchObject({ declined: true });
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

  it("ends every device of one workspace with the operator statement in the docs, and no other", async () => {
    const doc = readFileSync("docs/mnet-enrollment.md", "utf8");
    const statement = /--command "(UPDATE mnet_enrollments [^"]+)"/.exec(doc)?.[1];
    expect(statement).toBeDefined();
    const ended = await person("mnet-flag-ended@example.test", "Eve Ended", "Ended Team");
    const kept = await person("mnet-flag-kept@example.test", "Kim Kept", "Kept Team");
    const join = async (p: typeof ended, seed: string) => {
      await setFlag(p.workspaceId, true);
      const code = (await p.c.post("/api/mnet/add-codes", { workspaceId: p.workspaceId })).body.code as string;
      return (await service("redeem", { code, deviceKey: await hash(`key ${seed}`), deviceName: "Phone", platform: "android" })).body.enrollmentId as string;
    };
    const gone = [await join(ended, "ended one"), await join(ended, "ended two")];
    const stays = await join(kept, "kept one");
    expect((await ended.c.get(`/api/mnet/workspace-devices?workspaceId=${ended.workspaceId}`)).body.devices).toHaveLength(2);

    await ctx.db.run(sql.raw(statement!.replace("<workspace id>", ended.workspaceId)));

    const results = (await service("check", { enrollmentIds: [...gone, stays] })).body.results as { allowed: boolean }[];
    expect(results.map((r) => r.allowed)).toEqual([false, false, true]);
    expect((await ended.c.get(`/api/mnet/workspace-devices?workspaceId=${ended.workspaceId}`)).body.devices).toEqual([]);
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
    // The workspace's Flags tab offers it as changeable (not set at deploy, not platform only).
    const row = ((await ops.get(`/api/console/flags/workspaces/${owner.workspaceId}?q=mnetEnroll`)).body.items as { key: string; blocked: string | null }[]).find((r) => r.key === "mnetEnroll");
    expect(row).toMatchObject({ key: "mnetEnroll", blocked: null });
  });
});

describe("the workspace an enroll launch preselects", () => {
  async function invite(owner: Awaited<ReturnType<typeof person>>, guest: Awaited<ReturnType<typeof person>>, email: string) {
    const inv = await owner.c.post("/api/team/invites", { email, role: "member" });
    expect(inv.status).toBe(201);
    expect((await guest.c.post(`/api/invites/${inv.body.link.split("/invite/")[1]}/accept`)).status).toBe(200);
  }
  async function joinWith(p: Awaited<ReturnType<typeof person>>, workspaceId: string, key: string) {
    const code = (await p.c.post("/api/mnet/add-codes", { workspaceId })).body.code as string;
    const r = await service("redeem", { code, deviceKey: await hash(key), deviceName: "Phone", platform: "android" });
    expect(r.status).toBe(200);
    return r.body.enrollmentId as string;
  }
  const launchFor = async (p: Awaited<ReturnType<typeof person>>, key: string) => {
    const launch = { ...(await phone("suggest")), deviceKey: await hash(key) };
    const r = await p.c.get(launchQuery(launch));
    expect(r.status).toBe(200);
    return r.body as { workspaces: { id: string }[]; suggestedWorkspaceId?: string | null };
  };

  it("suggests only where this person last joined this device, if still offered, and never from someone else", async () => {
    const pat = await person("mnet-suggest-pat@example.test", "Pat Person", "Pat Own");
    const bob = await person("mnet-suggest-bob@example.test", "Bob Boss", "Bob Team");
    const cara = await person("mnet-suggest-cara@example.test", "Cara Chief", "Cara Team");
    await invite(bob, pat, "mnet-suggest-pat@example.test");
    await invite(cara, pat, "mnet-suggest-pat@example.test");
    for (const w of [pat.workspaceId, bob.workspaceId, cara.workspaceId]) await setFlag(w, true);
    const current = (await pat.c.get("/api/account/me")).body.organization.id as string;

    // Several offered and no history for this device: the current workspace first, nothing chosen.
    const fresh = await launchFor(pat, "key phone one");
    expect(fresh.workspaces).toHaveLength(3);
    expect(fresh.workspaces[0].id).toBe(current);
    expect(fresh.suggestedWorkspaceId).toBeNull();

    // Joined Bob's workspace with this device: that one, also after the device was removed (Join again).
    const inBob = await joinWith(pat, bob.workspaceId, "key phone one");
    expect((await launchFor(pat, "key phone one")).suggestedWorkspaceId).toBe(bob.workspaceId);
    expect((await pat.c.del(`/api/mnet/enrollments/${inBob}`)).status).toBe(200);
    expect((await launchFor(pat, "key phone one")).suggestedWorkspaceId).toBe(bob.workspaceId);
    // The latest join of the device wins.
    await joinWith(pat, cara.workspaceId, "key phone one");
    expect((await launchFor(pat, "key phone one")).suggestedWorkspaceId).toBe(cara.workspaceId);
    // A workspace no longer offered is not suggested, and nothing else is chosen instead.
    await setFlag(cara.workspaceId, false);
    const without = await launchFor(pat, "key phone one");
    expect(without.workspaces.map((w) => w.id)).not.toContain(cara.workspaceId);
    expect(without.suggestedWorkspaceId).toBeNull();

    // Someone else's device in a shared workspace never decides for this person.
    await joinWith(bob, bob.workspaceId, "key bobs phone");
    expect((await launchFor(pat, "key bobs phone")).suggestedWorkspaceId).toBeNull();
    // A different device of this person has no history either.
    expect((await launchFor(pat, "key phone two")).suggestedWorkspaceId).toBeNull();
  });

  it("chooses the only workspace offered, and sends no suggestion for the desktop list flow", async () => {
    const solo = await person("mnet-suggest-solo@example.test", "Sol Solo", "Solo Team");
    const boss = await person("mnet-suggest-boss@example.test", "Bea Boss", "Boss Team");
    await invite(boss, solo, "mnet-suggest-solo@example.test");
    await setFlag(boss.workspaceId, true);
    const only = await launchFor(solo, "key solo");
    expect(only.workspaces.map((w) => w.id)).toEqual([boss.workspaceId]);
    expect(only.suggestedWorkspaceId).toBe(boss.workspaceId);
    const desktop = { redirectUri: "http://127.0.0.1:32145/mnet/callback", deviceKey: await hash("desk"), challenge: await hash(verifier), state: await hash("desk state"), platform: "linux" };
    const list = await solo.c.get(`/api/mnet/authorize?${new URLSearchParams(desktop)}`);
    expect(list.status).toBe(200);
    expect("suggestedWorkspaceId" in list.body).toBe(false);
  });
});
