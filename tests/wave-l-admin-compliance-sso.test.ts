import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import { verifiedDomain } from "./priv1a-world";
import {
  mailboxAccessLog,
  messages,
  notifications,
  organizations,
  sessions,
  users,
} from "@/server/db/schema";
import { clearAuthCache } from "@/server/auth/guards";
import { forgetOrgSecurityPolicy } from "@/server/services/workspace-security";
import type { WorkspaceRole } from "@/shared/roles";
import { c14nExclusive, parseXmlStrict } from "@/server/lib/saml-xmldsig";

function derTlv(tag: number, content: Uint8Array): Uint8Array<ArrayBuffer> {
  const len = content.length;
  const lenBytes = len < 0x80 ? [len] : len <= 0xff ? [0x81, len] : [0x82, len >> 8, len & 0xff];
  const out = new Uint8Array(new ArrayBuffer(1 + lenBytes.length + len));
  out[0] = tag;
  out.set(lenBytes, 1);
  out.set(content, 1 + lenBytes.length);
  return out;
}
function derSeq(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const body = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { body.set(p, off); off += p.length; }
  return derTlv(0x30, body);
}
async function createTestRsaIdp() {
  const kp = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", kp.publicKey));
  const oidSha256Rsa = derSeq([new Uint8Array([0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]), new Uint8Array([0x05, 0x00])]);
  const cn = derSeq([derTlv(0x31, derSeq([new Uint8Array([0x06, 0x03, 0x55, 0x04, 0x03]), derTlv(0x0c, new TextEncoder().encode("IdP"))]))]);
  const validity = derSeq([derTlv(0x17, new TextEncoder().encode("250101000000Z")), derTlv(0x17, new TextEncoder().encode("350101000000Z"))]);
  const tbs = derSeq([new Uint8Array([0x02, 0x01, 0x01]), oidSha256Rsa, cn, validity, cn, spki]);
  const certSig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", kp.privateKey, tbs));
  const sigBitString = new Uint8Array(1 + certSig.length);
  sigBitString[0] = 0;
  sigBitString.set(certSig, 1);
  const certDer = derSeq([tbs, oidSha256Rsa, derTlv(0x03, sigBitString)]);
  const certB64 = Buffer.from(certDer).toString("base64");
  const certPem = `-----BEGIN CERTIFICATE-----\n${certB64}\n-----END CERTIFICATE-----`;
  return { privateKey: kp.privateKey, certB64, certPem };
}
async function signSamlResponse(opts: { privateKey: CryptoKey; certB64: string; issuer: string; recipient: string; audience: string; email: string; id?: string; embeddedCertB64?: string }) {
  const id = opts.id ?? `_a_${Math.random().toString(36).slice(2, 10)}`;
  const now = Date.now();
  const nb = new Date(now - 60_000).toISOString();
  const noa = new Date(now + 5 * 60_000).toISOString();
  const bodyBeforeSig = `<saml:Issuer>${opts.issuer}</saml:Issuer>`;
  const bodyAfterSig = `<saml:Subject><saml:NameID>${opts.email}</saml:NameID><saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData NotOnOrAfter="${noa}" Recipient="${opts.recipient}"/></saml:SubjectConfirmation></saml:Subject><saml:Conditions NotBefore="${nb}" NotOnOrAfter="${noa}"><saml:AudienceRestriction><saml:Audience>${opts.audience}</saml:Audience></saml:AudienceRestriction></saml:Conditions>`;
  const unsignedAssertion = `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${id}" IssueInstant="${nb}" Version="2.0">${bodyBeforeSig}${bodyAfterSig}</saml:Assertion>`;
  const targetCanon = c14nExclusive(parseXmlStrict(unsignedAssertion));
  const digestB64 = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(targetCanon))).toString("base64");
  const signedInfoXml = `<ds:SignedInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:CanonicalizationMethod Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"/><ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/><ds:Reference URI="#${id}"><ds:Transforms><ds:Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"/><ds:Transform Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"/></ds:Transforms><ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/><ds:DigestValue>${digestB64}</ds:DigestValue></ds:Reference></ds:SignedInfo>`;
  const siCanon = c14nExclusive(parseXmlStrict(signedInfoXml));
  const sigB64 = Buffer.from(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", opts.privateKey, new TextEncoder().encode(siCanon))).toString("base64");
  const sigXml = `<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#">${signedInfoXml}<ds:SignatureValue>${sigB64}</ds:SignatureValue><ds:KeyInfo><ds:X509Data><ds:X509Certificate>${opts.embeddedCertB64 ?? opts.certB64}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></ds:Signature>`;
  const xml = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_resp_${id}" Version="2.0" IssueInstant="${nb}"><saml:Issuer>${opts.issuer}</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status><saml:Assertion ID="${id}" IssueInstant="${nb}" Version="2.0">${bodyBeforeSig}${sigXml}${bodyAfterSig}</saml:Assertion></samlp:Response>`;
  return Buffer.from(xml).toString("base64");
}

let ipCounter = 100;
class IpClient extends Client {
  ip = `10.12.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;
  override call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    return super.call(method, path, body, { "cf-connecting-ip": this.ip, ...headers });
  }
}

async function setupEnterpriseWorkspace(envExtra: Record<string, string> = {}, fetchImpl?: typeof fetch) {
  let clock = new Date();
  const ctx = await makeTestApp(
    { PEOPLE_R126: "on", MAIL_ARCHIVE_R111: "on", ...envExtra } as never,
    fetchImpl ? { fetch: fetchImpl } : {},
  );
  ctx.deps.now = () => clock;
  const owner = new IpClient(ctx.app);
  await owner.signup("owner@acme.io", "Olive Owner", "Acme Corp");
  await owner.post("/api/org/plan", { plan: "enterprise" });
  const me = await owner.get("/api/account/me");
  const orgId = me.body.organization.id as string;
  const orgRow = await ctx.deps.db.select({ slug: organizations.slug }).from(organizations).where(eq(organizations.id, orgId)).get();
  const orgSlug = orgRow?.slug ?? orgId;
  const ownerId = me.body.user.id as string;
  const domainId = await verifiedDomain(ctx, owner, "acme.io");
  const teamBox = await owner.post("/api/mailboxes", {
    domainId,
    localPart: "team",
    displayName: "Team Inbox",
  });
  return {
    ctx,
    owner,
    ownerId,
    orgId,
    orgSlug,
    domainId,
    teamMailboxId: teamBox.body.mailbox.id as string,
    now: () => clock,
    advanceHours(h: number) {
      clock = new Date(clock.getTime() + h * 3_600_000);
    },
    advanceDays(d: number) {
      clock = new Date(clock.getTime() + d * 86_400_000);
    },
  };
}

async function joinMember(
  ctx: Awaited<ReturnType<typeof makeTestApp>>,
  owner: Client,
  email: string,
  name: string,
  role: WorkspaceRole = "member",
  mailboxIds: string[] = [],
) {
  const inv = await owner.post("/api/team/invites", { email, role, mailboxIds });
  expect(inv.status).toBe(201);
  const c = new IpClient(ctx.app);
  await c.signup(email, name, "");
  const token = inv.body.link.split("/invite/")[1];
  const acc = await c.post(`/api/invites/${token}/accept`);
  expect(acc.status).toBe(200);
  const me = await c.get("/api/account/me");
  return { c, userId: me.body.user.id as string };
}

describe("Wave L: MPLAT-9 Admin Console, Usage Reports & One-Flow Onboard/Offboard", () => {
  it("enforces role permissions on overview and usage report JSON/CSV", async () => {
    const { ctx, owner, teamMailboxId } = await setupEnterpriseWorkspace();
    const billing = await joinMember(ctx, owner, "bill@acme.io", "Bill Finance", "billing_admin");
    const member = await joinMember(ctx, owner, "dev@acme.io", "Dev Member", "member", [teamMailboxId]);

    expect((await member.c.get("/api/org/admin/overview")).status).toBe(403);
    expect((await member.c.get("/api/org/admin/usage-report")).status).toBe(403);

    const ov = await billing.c.get("/api/org/admin/overview");
    expect(ov.status).toBe(200);
    expect(ov.body.counts.members).toBe(3);
    expect(ov.body.recentAudit).toEqual([]); // billing_admin does not read security audit log

    const ownerOv = await owner.get("/api/org/admin/overview");
    expect(ownerOv.status).toBe(200);
    expect(ownerOv.body.counts.verifiedDomains).toBe(1);

    const repJson = await owner.get("/api/org/admin/usage-report");
    expect(repJson.status).toBe(200);
    expect(repJson.body.report.totals.members).toBe(3);

    const rawCsv = await ctx.app.request("/api/org/admin/usage-report?format=csv", {
      headers: { cookie: owner.cookie, host: "localhost" },
    });
    expect(rawCsv.status).toBe(200);
    expect(await rawCsv.text()).toContain("section,name_or_address");
  });

  it("completes one-flow person onboard (licence + space + channel) and one-flow offboard (task transfer + revoke sessions)", async () => {
    const { ctx, owner, teamMailboxId } = await setupEnterpriseWorkspace();
    const unitRes = await owner.post("/api/org/units", { name: "Platform", kind: "team" });
    expect(unitRes.status).toBe(201);
    const unitId = unitRes.body.unit.id as string;
    const chanRes = await owner.post(`/api/spaces/${unitId}/channel`, { name: "platform-team" });
    expect(chanRes.status).toBe(201);
    const channelId = chanRes.body.channel.id as string;

    const teammate = await joinMember(ctx, owner, "teammate@acme.io", "Taylor Teammate", "member", [teamMailboxId]);

    const onboardRes = await owner.post("/api/org/admin/people/onboard", {
      email: "alex@acme.io",
      role: "team_lead",
      licenceTier: "business",
      title: "Staff Engineer",
      mailboxIds: [teamMailboxId],
      unitIds: [unitId],
      managerUserId: teammate.userId,
      startDate: "2026-12-01",
    });
    expect(onboardRes.status).toBe(201);

    const alex = new IpClient(ctx.app);
    await alex.signup("alex@acme.io", "Alex Starter", "");
    const tok = onboardRes.body.link.split("/invite/")[1];
    const acc = await alex.post(`/api/invites/${tok}/accept`);
    expect(acc.status).toBe(200);
    const alexMe = await alex.get("/api/account/me");
    const alexId = alexMe.body.user.id as string;

    // Verify licence tier, unit membership, and auto-joined space channel
    const teamList = await owner.get("/api/team");
    const alexRow = teamList.body.members.find((m: { userId: string }) => m.userId === alexId);
    expect(alexRow.licenceTier).toBe("business");
    expect(alexRow.unitIds).toContain(unitId);

    const spaceDetails = await alex.get(`/api/spaces/${unitId}`);
    expect(spaceDetails.status).toBe(200);
    expect((spaceDetails.body.channels as { id: string }[]).map((ch) => ch.id)).toContain(channelId);

    // Assign a task to Alex and create a personal mailbox for Alex before offboarding
    const projRes = await owner.post("/api/projects", { name: "Infra", unitId });
    expect(projRes.status).toBe(201);
    const projId = projRes.body.project.id as string;
    const taskRes = await owner.post("/api/tasks", { projectId: projId, title: "Rotate deploy keys", assignee: `member:${alexId}` });
    expect(taskRes.status).toBe(201);
    const taskId = taskRes.body.task.id as string;

    const pBoxRes = await owner.post("/api/mailboxes", {
      domainId: (await owner.get("/api/domains")).body.domains[0].id,
      localPart: "alex.personal",
      displayName: "Alex Personal",
      type: "personal",
      ownerUserId: alexId,
    });
    expect(pBoxRes.status).toBe(201);

    // One-flow offboard Alex -> transfer work to teammate, revoke sessions, remove from units
    const offRes = await owner.post(`/api/org/admin/people/${alexId}/offboard`, {
      transferToUserId: teammate.userId,
      revokeSessions: true,
      removeFromUnits: true,
      reason: "End of contract",
    });
    expect(offRes.status).toBe(200);
    expect(offRes.body.receipt.tasksTransferred).toBe(1);
    expect(offRes.body.receipt.sessionsRevoked).toBeGreaterThanOrEqual(1);
    expect(offRes.body.receipt.unitsRemoved).toBe(1);
    expect(offRes.body.receipt.orphanMailboxes).toBe(1);

    clearAuthCache();
    expect((await alex.get("/api/account/me")).status).toBe(401);

    const movedTask = await owner.get(`/api/tasks/${taskId}`);
    expect(movedTask.body.task.assignee.id).toBe(teammate.userId);

    const history = await owner.get("/api/org/admin/offboardings");
    expect(history.status).toBe(200);
    expect(history.body.offboardings[0].targetEmail).toBe("alex@acme.io");
  });
});

describe("Wave L: MPLAT-10 Delegation Admin & Compliance eDiscovery Search", () => {
  it("lists metadata-only delegations, manages orphans, and logs/notifies Enterprise compliance search", async () => {
    const { ctx, owner, orgId, domainId } = await setupEnterpriseWorkspace();
    const pat = await joinMember(ctx, owner, "pat@acme.io", "Pat Private", "member");
    const sam = await joinMember(ctx, owner, "sam@acme.io", "Sam Delegate", "member");
    const secAdmin = await joinMember(ctx, owner, "sec@acme.io", "Sec Officer", "security_admin");

    const patBox = await owner.post("/api/mailboxes", {
      domainId,
      localPart: "pat.personal",
      displayName: "Pat Personal",
      type: "personal",
      ownerUserId: pat.userId,
    });
    expect(patBox.status).toBe(201);
    const patMailboxId = patBox.body.mailbox.id as string;

    // Put a confidential message inside Pat's personal mailbox
    await ctx.deps.db.insert(messages).values({
      id: "msg_pat_secret_1",
      orgId,
      mailboxId: patMailboxId,
      folder: "inbox",
      threadId: "thr_pat_secret_1",
      fromAddress: "legal@vendor.example",
      fromName: "Vendor Legal",
      to: JSON.stringify([{ address: "pat.personal@acme.io" }]),
      subject: "NDA Settlement Clause 9",
      text: "Confidential termination clause details",
      snippet: "Confidential termination clause",
      date: new Date("2026-12-01T08:00:00Z"),
      isRead: false,
    });

    // Pat shares mailbox with Sam with expiry
    const futureExpiry = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const shareRes = await pat.c.put(`/api/mailboxes/${patMailboxId}/sharing/${sam.userId}`, {
      level: "read",
      expiresAt: futureExpiry,
      note: "Holiday cover",
    });
    expect(shareRes.status).toBe(200);
    expect(shareRes.body.shares[0].expiresAt).toBeTruthy();

    // Admin sees delegation inventory metadata without seeing mail content
    const delList = await secAdmin.c.get("/api/org/delegations");
    expect(delList.status).toBe(200);
    expect(delList.body.delegations).toHaveLength(1);
    expect(delList.body.delegations[0].delegateEmail).toBe("sam@acme.io");
    expect(JSON.stringify(delList.body)).not.toContain("Settlement Clause");

    // Compliance search validation + personal mailbox logging & owner notification
    expect((await pat.c.post("/api/org/compliance/search", { query: "Settlement", reason: "Valid compliance reason" })).status).toBe(403);
    expect((await secAdmin.c.post("/api/org/compliance/search", { query: "Settlement", reason: "short" })).status).toBe(422);

    const cmpRes = await secAdmin.c.post("/api/org/compliance/search", {
      query: "Settlement",
      reason: "Regulatory discovery request #442",
      matterRef: "REG-442",
      scopes: ["mail", "tasks", "docs", "chat"],
      includePersonal: true,
    });
    expect(cmpRes.status).toBe(200);
    expect(cmpRes.body.hits).toHaveLength(1);
    expect(cmpRes.body.hits[0].personal).toBe(true);
    expect(cmpRes.body.search.notifiedOwners).toContain(pat.userId);

    const malRows = await ctx.deps.db.select().from(mailboxAccessLog).where(and(eq(mailboxAccessLog.mailboxId, patMailboxId), eq(mailboxAccessLog.action, "compliance_search")));
    expect(malRows).toHaveLength(1);
    const patNotifs = await ctx.deps.db.select().from(notifications).where(and(eq(notifications.userId, pat.userId), eq(notifications.type, "security.compliance_search")));
    expect(patNotifs).toHaveLength(1);

    // Export compliance search as CSV
    const cmpExport = await ctx.app.request(`/api/org/compliance/searches/${cmpRes.body.search.id}/export?format=csv`, {
      headers: { cookie: secAdmin.c.cookie, host: "localhost" },
    });
    expect(cmpExport.status).toBe(200);
    expect(await cmpExport.text()).toContain("REG-442");

    // Security admin revokes delegation
    const revDel = await secAdmin.c.del(`/api/org/delegations/${patMailboxId}/${sam.userId}`);
    expect(revDel.status).toBe(200);
    expect((await secAdmin.c.get("/api/org/delegations")).body.delegations).toHaveLength(0);

    // Offboard Pat -> creates orphan mailbox -> reassign to Sam
    await owner.post(`/api/org/admin/people/${pat.userId}/offboard`, {});
    const afterOff = await owner.get("/api/org/delegations");
    expect(afterOff.body.orphans).toHaveLength(1);

    const assignOrphan = await owner.post(`/api/org/delegations/orphans/${patMailboxId}/reassign`, {
      mode: "assign_owner",
      ownerUserId: sam.userId,
    });
    expect(assignOrphan.status).toBe(200);
    expect(assignOrphan.body.ownerUserId).toBe(sam.userId);
  });
});

describe("Wave L: MPLAT-11 Policies, Enforced MFA, Sessions, Enterprise SSO & SCIM 2.0", () => {
  it("enforces workspace MFA grace period, session lifetime, and admin session revocation", async () => {
    const world = await setupEnterpriseWorkspace();
    const { ctx, owner } = world;
    const member = await joinMember(ctx, owner, "bob@acme.io", "Bob User", "member");
    await ctx.deps.db.update(users).set({ twoFactorEnabled: true }).where(eq(users.id, world.ownerId));

    // 1) Admin enforces MFA for all with 1-day grace
    const polRes = await owner.put("/api/org/policies", {
      mfaScope: "all",
      mfaGraceDays: 1,
      sessionMaxHours: 720,
    });
    expect(polRes.status).toBe(200);
    expect(polRes.body.policy.mfaScope).toBe("all");
    forgetOrgSecurityPolicy(world.orgId);

    // Member within 1-day grace sees grace warning
    clearAuthCache();
    const bobMe = await member.c.get("/api/account/me");
    expect(bobMe.status).toBe(200);
    expect(bobMe.body.mfa.blocked).toBe(false);
    expect(bobMe.body.mfa.daysLeft).toBeGreaterThanOrEqual(1);

    // 2) Admin inspects sessions (no tokens returned) and revokes Bob's session
    const sessList = await owner.get("/api/org/security/sessions");
    expect(sessList.status).toBe(200);
    expect(JSON.stringify(sessList.body)).not.toContain("token");
    const bobSess = sessList.body.sessions.find((s: { userId: string }) => s.userId === member.userId);
    expect(bobSess).toBeTruthy();

    const revRes = await owner.post(`/api/org/security/sessions/${bobSess.id}/revoke`, {});
    expect(revRes.status).toBe(200);
    clearAuthCache();
    expect((await member.c.get("/api/tasks")).status).toBe(401);

    // 3) Advance 2 days (> 1-day grace) and re-login -> blocked from normal endpoints by MFA enforcement, allowed on /api/account/*
    world.advanceDays(2);
    expect((await member.c.login("bob@acme.io")).status).toBe(200);
    expect((await member.c.post(`/api/account/workspaces/${world.orgId}/switch`, {})).status).toBe(200);
    clearAuthCache();
    const blockedMe = await member.c.get("/api/account/me");
    expect(blockedMe.status).toBe(200);
    expect(blockedMe.body.mfa.blocked).toBe(true);
    expect((await member.c.get("/api/tasks")).status).toBe(403);

    // 4) Enforce 4h session max lifetime -> session expires 5h after login
    expect((await owner.put("/api/org/policies", { sessionMaxHours: 4 })).status).toBe(200);
    forgetOrgSecurityPolicy(world.orgId);
    expect((await member.c.login("bob@acme.io")).status).toBe(200);
    await ctx.deps.db.update(sessions).set({ createdAt: world.now() }).where(eq(sessions.userId, member.userId));
    expect((await member.c.post(`/api/account/workspaces/${world.orgId}/switch`, {})).status).toBe(200);
    clearAuthCache();
    expect((await member.c.get("/api/account/me")).status).toBe(200);

    world.advanceHours(5);
    clearAuthCache();
    expect((await member.c.get("/api/account/me")).status).toBe(401);
  });

  it("configures Enterprise OIDC & SAML providers, discovers domains, and provisions sessions via SSO callbacks", async () => {
    const fakeFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://cloudflare-dns.com/dns-query")) {
        return new Response(JSON.stringify({ Answer: [{ type: 1, data: "93.184.216.34" }] }), {
          status: 200,
          headers: { "content-type": "application/dns-json" },
        });
      }
      if (url.includes("/token")) {
        return new Response(JSON.stringify({ access_token: "tok_123" }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.includes("/userinfo")) {
        return new Response(JSON.stringify({ email: "entra.user@acme.io", name: "Entra User" }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("not mocked", { status: 500 });
    };

    const { ctx, owner, orgSlug } = await setupEnterpriseWorkspace({}, fakeFetch);

    // Create Microsoft Entra ID OIDC provider
    const oidcRes = await owner.post("/api/org/sso/providers", {
      vendor: "microsoft",
      protocol: "oidc",
      name: "Microsoft Entra",
      enabled: true,
      domains: ["acme.io"],
      clientId: "ms-client-id",
      clientSecret: "super-secret-value",
      authorizationUrl: "https://idp.acme-sso.com/authorize",
      tokenUrl: "https://idp.acme-sso.com/token",
      userinfoUrl: "https://idp.acme-sso.com/userinfo",
      jitProvisioning: true,
    });
    expect(oidcRes.status).toBe(201);
    expect(oidcRes.body.provider.hasClientSecret).toBe(true);
    expect(JSON.stringify(oidcRes.body)).not.toContain("super-secret-value");

    // Discovery by email domain
    const disc = await owner.get("/api/sso/discover?email=alice@acme.io");
    expect(disc.status).toBe(200);
    expect(disc.body.found).toBe(true);
    expect(disc.body.provider.id).toBe(oidcRes.body.provider.id);

    // Require SSO for workspace now works using enabled workspace provider
    expect((await owner.put("/api/org/sso", { required: true })).status).toBe(200);

    // Start OIDC -> get state & follow callback -> JIT provision + session satisfies requireSso
    const startRes = await ctx.app.request(`/api/sso/start/${oidcRes.body.provider.id}?next=/app/tasks`, { headers: { host: "localhost" } });
    expect(startRes.status).toBe(302);
    const redirUrl = new URL(startRes.headers.get("location")!);
    const state = redirUrl.searchParams.get("state")!;
    const stateCookie = startRes.headers.get("set-cookie")?.split(";")[0] ?? "";

    const cbRes = await ctx.app.request(`/api/sso/oidc/${oidcRes.body.provider.id}/callback?code=auth_code_1&state=${encodeURIComponent(state)}`, {
      headers: { host: "localhost", cookie: stateCookie },
    });
    expect(cbRes.status).toBe(302);
    const sessionCookies = cbRes.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

    clearAuthCache();
    const ssoMe = await ctx.app.request("/api/account/me", { headers: { host: "localhost", cookie: sessionCookies } });
    expect(ssoMe.status).toBe(200);
    const ssoMeBody = await ssoMe.json() as { user: { email: string }; session: { loginMethod: string; ssoBlocked: boolean } };
    expect(ssoMeBody.user.email).toBe("entra.user@acme.io");
    expect(ssoMeBody.session.loginMethod).toBe(`sso:${oidcRes.body.provider.id}`);
    expect(ssoMeBody.session.ssoBlocked).toBe(false);

    // Configure SAML 2.0 + test SP Metadata XML + cryptographically signed ACS POST
    const idp = await createTestRsaIdp();
    const samlRes = await owner.post("/api/org/sso/providers", {
      vendor: "custom",
      protocol: "saml",
      name: "Okta SAML",
      enabled: true,
      domains: ["okta-acme.io"],
      samlSsoUrl: "https://okta.acme-sso.com/sso",
      samlEntityId: "https://okta.acme-sso.com/metadata",
      samlCertPem: idp.certPem,
      jitProvisioning: true,
    });
    expect(samlRes.status).toBe(201);

    const mdRes = await ctx.app.request(`/api/sso/metadata/${orgSlug}`, { headers: { host: "localhost" } });
    expect(mdRes.status).toBe(200);
    expect(await mdRes.text()).toContain("urn:oasis:names:tc:SAML:2.0:metadata");

    const baseUrl = ctx.deps.config.appUrl.replace(/\/+$/, "");
    const recipient = `${baseUrl}/api/sso/saml/${orgSlug}/acs`;
    const audience = `${baseUrl}/api/sso/metadata/${orgSlug}`;

    const badXml = Buffer.from(
      `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status><saml:Assertion><ds:X509Certificate>WRONGCERT</ds:X509Certificate><saml:Subject><saml:NameID>saml@okta-acme.io</saml:NameID></saml:Subject></saml:Assertion></samlp:Response>`,
    ).toString("base64");
    const badAcs = await ctx.app.request(`/api/sso/saml/${orgSlug}/acs`, {
      method: "POST",
      headers: { host: "localhost", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ SAMLResponse: badXml }).toString(),
    });
    expect(badAcs.status).toBe(401);

    const goodXml = await signSamlResponse({
      privateKey: idp.privateKey,
      certB64: idp.certB64,
      issuer: "https://okta.acme-sso.com/metadata",
      recipient,
      audience,
      email: "saml.user@okta-acme.io",
    });
    const goodAcs = await ctx.app.request(`/api/sso/saml/${orgSlug}/acs`, {
      method: "POST",
      headers: { host: "localhost", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ SAMLResponse: goodXml }).toString(),
    });
    expect(goodAcs.status).toBe(302);
  });

  it("handles SCIM 2.0 Users & Groups lifecycle with bearer tokens", async () => {
    const { ctx, owner } = await setupEnterpriseWorkspace();

    const tokRes = await owner.post("/api/org/scim/tokens", { name: "Okta SCIM" });
    expect(tokRes.status).toBe(201);
    const scimSecret = tokRes.body.secret as string;
    expect(scimSecret.startsWith("scim_")).toBe(true);

    const scimCall = (method: string, path: string, body?: unknown) =>
      ctx.app.request(`/api/scim/v2${path}`, {
        method,
        headers: {
          host: "localhost",
          authorization: `Bearer ${scimSecret}`,
          ...(body ? { "content-type": "application/scim+json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });

    // Unauthenticated rejected with SCIM 401
    expect((await ctx.app.request("/api/scim/v2/Users", { headers: { host: "localhost" } })).status).toBe(401);

    // ServiceProviderConfig
    expect((await scimCall("GET", "/ServiceProviderConfig")).status).toBe(200);

    // Provision SCIM user
    const createUser = await scimCall("POST", "/Users", {
      externalId: "ext_user_99",
      userName: "scim.alice@acme.io",
      displayName: "SCIM Alice",
      title: "Security Engineer",
      active: true,
    });
    expect(createUser.status).toBe(201);
    const uJson = (await createUser.json()) as { id: string; userName: string };
    expect(uJson.userName).toBe("scim.alice@acme.io");

    // Filter by userName
    const filterRes = await scimCall("GET", `/Users?filter=${encodeURIComponent('userName eq "scim.alice@acme.io"')}`);
    expect(filterRes.status).toBe(200);
    const listJson = (await filterRes.json()) as { totalResults: number };
    expect(listJson.totalResults).toBe(1);

    // Provision & update SCIM Group -> syncs to org_units
    const createGroup = await scimCall("POST", "/Groups", {
      externalId: "ext_grp_eng",
      displayName: "SCIM Engineering",
      members: [{ value: uJson.id }],
    });
    expect(createGroup.status).toBe(201);
    const gJson = (await createGroup.json()) as { id: string; members: { value: string }[] };
    expect(gJson.members).toHaveLength(1);

    const spaceRes = await owner.get(`/api/spaces/${gJson.id}`);
    expect(spaceRes.status).toBe(200);

    // Deactivate SCIM user -> disables member & revokes sessions
    const patchDeact = await scimCall("PATCH", `/Users/${uJson.id}`, {
      Operations: [{ op: "Replace", path: "active", value: false }],
    });
    expect(patchDeact.status).toBe(200);
    const patchBody = (await patchDeact.json()) as { active: boolean };
    expect(patchBody.active).toBe(false);

    // Delete SCIM group & user
    expect((await scimCall("DELETE", `/Groups/${gJson.id}`)).status).toBe(204);
    expect((await scimCall("DELETE", `/Users/${uJson.id}`)).status).toBe(204);

    // Revoke SCIM token -> subsequent calls return 401
    expect((await owner.del(`/api/org/scim/tokens/${tokRes.body.token.id}`)).status).toBe(200);
    expect((await scimCall("GET", "/Users")).status).toBe(401);
  });
});
