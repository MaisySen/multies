import { describe, expect, it } from "vitest";
import { WorkerReadyBindings } from "@/entry/worker-ready-bindings";
import { attachPrivateConsoleVersion, privateConsoleVersion } from "@/entry/private-console-version";
import { idpPlugins } from "@/server/auth/providers";
import { firstOperatorNotBlocked, claimFirstOperatorGrant, finishFirstOperatorGrant } from "@/server/auth/first-operator-ledger";
import { readFirstOperatorCommand } from "@/server/auth/first-operator-command";
import { operatorAccessAudit } from "@/server/db/schema";
import { eq } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";

describe("Wave R3 operator recovery and binding refresh", () => {
  it("WorkerReadyBindings reuses matching stamps, reboots on binding changes, and never clears newer boots on failure", async () => {
    const ready = new WorkerReadyBindings<string>();
    expect(ready.primed).toBe(false);

    let count = 0;
    const v1 = await ready.get(["v1", "cmd1"], async () => `boot-${++count}`);
    expect(v1).toBe("boot-1");
    expect(ready.primed).toBe(true);
    expect(await ready.get(["v1", "cmd1"], async () => `boot-${++count}`)).toBe("boot-1");
    expect(await ready.get(["v1", "cmd2"], async () => `boot-${++count}`)).toBe("boot-2");

    let rejectOld!: (err: Error) => void;
    const slowOld = ready.get(["v2", "old"], () => new Promise<string>((_res, rej) => { rejectOld = rej; }));
    const newer = await ready.get(["v2", "new"], async () => "boot-new");
    expect(newer).toBe("boot-new");
    rejectOld(new Error("old failed"));
    await expect(slowOld).rejects.toThrow("old failed");
    expect(await ready.get(["v2", "new"], async () => "should-not-run")).toBe("boot-new");
  });

  it("privateConsoleVersion only attaches version header for matching staging probe origin and GET /api/account/providers", async () => {
    const env = {
      PRIVATE_CONSOLE_PROOF_ORIGIN: "https://preview.multies.si",
      CF_VERSION_METADATA: { id: "12345678-1234-1234-1234-1234567890ab" },
    };
    const matchReq = new Request("https://preview.multies.si/api/account/providers", { method: "GET" });
    const queryReq = new Request("https://preview.multies.si/api/account/providers?x=1", { method: "GET" });
    const otherReq = new Request("https://preview.multies.si/api/config", { method: "GET" });
    const wrongOrigin = privateConsoleVersion(env, matchReq, "https://multies.si");
    expect(wrongOrigin).toBeUndefined();

    const build = privateConsoleVersion(env, matchReq, "https://preview.multies.si");
    expect(build).toBe("12345678-1234-1234-1234-1234567890ab");
    expect(privateConsoleVersion(env, queryReq, "https://preview.multies.si")).toBeUndefined();
    expect(privateConsoleVersion(env, otherReq, "https://preview.multies.si")).toBeUndefined();

    const out = attachPrivateConsoleVersion(new Response("ok"), build);
    expect(out.headers.get("X-Multies-Stage-Version")).toBe(build);
    expect(out.headers.get("Cache-Control")).toBe("no-store");
  });

  it("never exposes FIRST_OPERATOR_COMMAND via /api/config and parses strict grant/revoke commands", async () => {
    const ctx = await makeTestApp({
      FIRST_OPERATOR_COMMAND: JSON.stringify(["grant", "deadbeef1234", ["not-valid"]]),
      RELEASE: "deadbeef1234",
    });
    const c = new Client(ctx.app);
    const res = await c.get("/api/config");
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain("not-valid");
    expect(res.body).not.toHaveProperty("firstOperatorCommand");
    expect(readFirstOperatorCommand(ctx.deps.config, ctx.deps.now().getTime())).toBeNull();
  });

  it("blocks pending or revoked initial operator grant and allows applied grant", async () => {
    const ctx = await makeTestApp();
    const policy = {
      approvalId: "appr_1",
      origin: "http://localhost",
      issuer: "https://example.auth0.com/",
      audience: "client_1",
      userId: "usr_first",
      email: "first@example.test",
      subject: "auth0|first",
      startsAt: ctx.deps.now().getTime() - 10_000,
      expiresAt: ctx.deps.now().getTime() + 60_000,
    };

    expect(await firstOperatorNotBlocked(ctx.deps, "usr_other")).toBe(true);
    expect(await claimFirstOperatorGrant(ctx.deps, policy)).toBe(true);
    expect(await firstOperatorNotBlocked(ctx.deps, "usr_first")).toBe(false);

    expect(await finishFirstOperatorGrant(ctx.deps, policy)).toBe(true);
    expect(await firstOperatorNotBlocked(ctx.deps, "usr_first")).toBe(true);

    await ctx.db.insert(operatorAccessAudit).values({
      id: "first_operator_v1_disable",
      action: "role_change",
      actorId: "release-owner:first-operator:" + "a".repeat(64),
      targetId: "usr_first",
      observedOperator: true,
      requestedOperator: false,
      requestedAt: ctx.deps.now(),
      outcome: "applied",
    });
    expect(await firstOperatorNotBlocked(ctx.deps, "usr_first")).toBe(false);
    const rows = await ctx.db.select().from(operatorAccessAudit).where(eq(operatorAccessAudit.targetId, "usr_first")).all();
    expect(rows.length).toBe(2);
  });

  it("wires idpPlugins with activeApproval when Auth0 is configured", async () => {
    const ctx = await makeTestApp({
      AUTH0_DOMAIN: "example.auth0.com",
      AUTH0_CLIENT_ID: "cid_1",
      AUTH0_CLIENT_SECRET: "csec_1",
    });
    const plugins = idpPlugins(ctx.deps, () => undefined);
    expect(plugins.length).toBe(1);
  });
});
