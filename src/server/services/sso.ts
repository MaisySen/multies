import { and, desc, eq } from "drizzle-orm";
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";
import type { AuthContext, Deps } from "../context";
import { domains, members, organizations, orgSsoDomains, orgSsoProviders, sessions, users } from "../db/schema";
import { authFor } from "../auth";
import { decryptSecret, encryptSecret, fromB64, hmacSha256Hex, newId, randomToken, safeEqual, toB64 } from "../lib/crypto";
import { badRequest, conflict, forbidden, HttpError, notFound, planLimit, unauthorized } from "../lib/errors";
import { requirePerson } from "../lib/actor-kind";
import { assertPublicHost, checkUrlShape, UnsafeUrlError } from "../lib/safe-fetch";
import { verifySamlResponse } from "../lib/saml-xmldsig";
import { audit } from "./audit";
import { getPlan, assertPlanFeature } from "./plans";
import { seatsUsed as seatCounts } from "./team";
import {
  SSO_VENDOR_PRESETS,
  type SsoProtocol,
  type SsoProviderView,
  type SsoVendor,
} from "@/shared/admin-compliance";
import { hasWorkspacePermission, isInvitableRole, isLicenceTier, type WorkspaceRole } from "@/shared/roles";
import { sql } from "drizzle-orm";

type SsoActor = Pick<AuthContext, "orgId" | "userId" | "email" | "role" | "sessionId">;

const DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function normalizeDomains(raw: string[] | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const item of raw) {
    const d = item.trim().toLowerCase();
    if (!d) continue;
    if (!DOMAIN_RE.test(d)) throw badRequest(`"${item}" is not a valid domain name.`);
    if (!out.includes(d)) out.push(d);
  }
  if (out.length > 20) throw badRequest("Attach up to 20 domains per SSO provider.");
  return out;
}

function presentProvider(
  row: typeof orgSsoProviders.$inferSelect,
  orgSlug: string,
  appUrl: string,
): SsoProviderView {
  let domainsList: string[];
  try {
    domainsList = JSON.parse(row.domainsJson) as string[];
  } catch {
    domainsList = [];
  }
  const base = appUrl.replace(/\/+$/, "");
  return {
    id: row.id,
    vendor: row.vendor,
    protocol: row.protocol,
    name: row.name,
    enabled: !!row.enabled,
    enforced: !!row.enforced,
    domains: domainsList,
    issuerUrl: row.issuerUrl ?? null,
    clientId: row.clientId ?? null,
    hasClientSecret: !!row.clientSecretEnc,
    authorizationUrl: row.authorizationUrl ?? null,
    tokenUrl: row.tokenUrl ?? null,
    userinfoUrl: row.userinfoUrl ?? null,
    samlSsoUrl: row.samlSsoUrl ?? null,
    samlEntityId: row.samlEntityId ?? null,
    hasSamlCert: !!row.samlCertPem,
    jitProvisioning: !!row.jitProvisioning,
    defaultRole: row.defaultRole,
    defaultLicenceTier: row.defaultLicenceTier,
    oidcCallbackUrl: `${base}/api/sso/oidc/${row.id}/callback`,
    samlAcsUrl: `${base}/api/sso/saml/${orgSlug}/acs`,
    samlMetadataUrl: `${base}/api/sso/metadata/${orgSlug}`,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

async function assertSsoAdmin(deps: Deps, auth: SsoActor) {
  if (!hasWorkspacePermission(auth.role, "security.sso.manage")) {
    throw forbidden("Only the workspace owner or a security admin can configure Enterprise SSO.");
  }
  await assertPlanFeature(deps.db, auth.orgId, "sso");
}

async function syncProviderDomains(
  deps: Deps,
  orgId: string,
  providerId: string,
  domainsList: string[],
  nowMs: number,
) {
  for (const d of domainsList) {
    const existing = await deps.db.select().from(orgSsoDomains).where(eq(orgSsoDomains.domain, d)).get();
    if (existing && existing.orgId !== orgId) {
      throw conflict(`Domain "${d}" is already claimed by another workspace's SSO configuration.`);
    }
  }
  const orgDomains = await deps.db.select().from(domains).where(eq(domains.orgId, orgId));
  const verifiedSet = new Set(orgDomains.filter((d) => d.status === "verified").map((d) => d.name.toLowerCase()));

  await deps.db.delete(orgSsoDomains).where(eq(orgSsoDomains.providerId, providerId));
  for (const d of domainsList) {
    await deps.db
      .insert(orgSsoDomains)
      .values({
        domain: d,
        orgId,
        providerId,
        verified: verifiedSet.has(d),
        createdAt: nowMs,
      })
      .onConflictDoUpdate({
        target: orgSsoDomains.domain,
        set: { providerId, verified: verifiedSet.has(d) },
      });
  }
}

export async function listSsoProviders(deps: Deps, auth: SsoActor): Promise<SsoProviderView[]> {
  await assertSsoAdmin(deps, auth);
  const [org, rows] = await Promise.all([
    deps.db.select({ slug: organizations.slug }).from(organizations).where(eq(organizations.id, auth.orgId)).get(),
    deps.db.select().from(orgSsoProviders).where(eq(orgSsoProviders.orgId, auth.orgId)).orderBy(desc(orgSsoProviders.updatedAt)),
  ]);
  const slug = org?.slug ?? auth.orgId;
  return rows.map((r) => presentProvider(r, slug, deps.config.appUrl));
}

export interface CreateSsoProviderInput {
  vendor: SsoVendor;
  protocol: SsoProtocol;
  name: string;
  enabled?: boolean;
  enforced?: boolean;
  domains?: string[];
  issuerUrl?: string | null;
  clientId?: string | null;
  clientSecret?: string | null;
  authorizationUrl?: string | null;
  tokenUrl?: string | null;
  userinfoUrl?: string | null;
  samlSsoUrl?: string | null;
  samlEntityId?: string | null;
  samlCertPem?: string | null;
  jitProvisioning?: boolean;
  defaultRole?: string;
  defaultLicenceTier?: string;
}

function validateUrlOptional(u: string | null | undefined, label: string): string | null {
  const s = u?.trim() || null;
  if (!s) return null;
  let parsed: URL;
  try {
    parsed = checkUrlShape(s);
  } catch (err) {
    throw badRequest(err instanceof UnsafeUrlError ? `${label} must point to a public https:// host.` : `${label} must be a valid URL.`);
  }
  if (parsed.protocol !== "https:") {
    throw badRequest(`${label} must use https://.`);
  }
  return parsed.toString();
}

function cleanRole(role: string | undefined): string {
  const r = role ?? "member";
  if (!isInvitableRole(r) || r === "admin" || r === "security_admin" || r === "billing_admin") {
    throw badRequest("JIT default role must be member, team_lead, or guest.");
  }
  return r;
}

export async function createSsoProvider(
  deps: Deps,
  auth: SsoActor,
  input: CreateSsoProviderInput,
  ip?: string | null,
): Promise<SsoProviderView> {
  requirePerson(auth, "Configuring SSO");
  await assertSsoAdmin(deps, auth);
  const name = input.name.trim();
  if (!name) throw badRequest("Give this SSO connection a name.");
  const domainList = normalizeDomains(input.domains);
  for (const d of domainList) {
    const existing = await deps.db.select().from(orgSsoDomains).where(eq(orgSsoDomains.domain, d)).get();
    if (existing && existing.orgId !== auth.orgId) {
      throw conflict(`Domain "${d}" is already claimed by another workspace's SSO configuration.`);
    }
  }
  const preset = SSO_VENDOR_PRESETS[input.vendor];
  const authorizationUrl =
    input.protocol === "oidc"
      ? validateUrlOptional(input.authorizationUrl || preset.authorizationUrl, "Authorization URL")
      : null;
  const tokenUrl =
    input.protocol === "oidc" ? validateUrlOptional(input.tokenUrl || preset.tokenUrl, "Token URL") : null;
  const userinfoUrl =
    input.protocol === "oidc" ? validateUrlOptional(input.userinfoUrl || preset.userinfoUrl, "Userinfo URL") : null;
  const issuerUrl = validateUrlOptional(input.issuerUrl, "Issuer URL");
  const samlSsoUrl = input.protocol === "saml" ? validateUrlOptional(input.samlSsoUrl, "SAML SSO URL") : null;
  if (input.protocol === "oidc" && (!authorizationUrl || !tokenUrl || !input.clientId?.trim())) {
    throw badRequest("OIDC requires a client ID, authorization URL, and token URL.");
  }
  if (input.protocol === "saml" && !samlSsoUrl) {
    throw badRequest("SAML 2.0 requires the Identity Provider SSO URL.");
  }

  const defaultRole = cleanRole(input.defaultRole);
  const defaultLicenceTier = isLicenceTier(input.defaultLicenceTier) ? input.defaultLicenceTier : "standard";
  const clientSecretEnc = input.clientSecret?.trim()
    ? await encryptSecret(deps.config.appSecret, input.clientSecret.trim())
    : null;

  const id = newId("sso");
  const nowMs = deps.now().getTime();
  await deps.db.insert(orgSsoProviders).values({
    id,
    orgId: auth.orgId,
    vendor: input.vendor,
    protocol: input.protocol,
    name: name.slice(0, 80),
    enabled: input.enabled ?? true,
    enforced: input.enforced ?? false,
    domainsJson: JSON.stringify(domainList),
    issuerUrl,
    clientId: input.clientId?.trim() || null,
    clientSecretEnc,
    authorizationUrl,
    tokenUrl,
    userinfoUrl,
    samlSsoUrl,
    samlEntityId: input.samlEntityId?.trim() || null,
    samlCertPem: input.samlCertPem?.trim() || null,
    jitProvisioning: input.jitProvisioning ?? true,
    defaultRole,
    defaultLicenceTier,
    createdBy: auth.userId,
    createdAt: nowMs,
    updatedAt: nowMs,
  });

  if (domainList.length) {
    await syncProviderDomains(deps, auth.orgId, id, domainList, nowMs);
  }

  await audit(deps.db, {
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "sso.provider_created",
    targetType: "sso_provider",
    targetId: id,
    metadata: { vendor: input.vendor, protocol: input.protocol, name, domains: domainList },
    ip,
  });

  const [row, org] = await Promise.all([
    deps.db.select().from(orgSsoProviders).where(eq(orgSsoProviders.id, id)).get(),
    deps.db.select({ slug: organizations.slug }).from(organizations).where(eq(organizations.id, auth.orgId)).get(),
  ]);
  return presentProvider(row!, org?.slug ?? auth.orgId, deps.config.appUrl);
}

export async function updateSsoProvider(
  deps: Deps,
  auth: SsoActor,
  id: string,
  patch: Partial<CreateSsoProviderInput>,
  ip?: string | null,
): Promise<SsoProviderView> {
  requirePerson(auth, "Updating SSO");
  await assertSsoAdmin(deps, auth);

  const row = await deps.db
    .select()
    .from(orgSsoProviders)
    .where(and(eq(orgSsoProviders.id, id), eq(orgSsoProviders.orgId, auth.orgId)))
    .get();
  if (!row) throw notFound("SSO provider");

  const nowMs = deps.now().getTime();
  const domainList = patch.domains !== undefined ? normalizeDomains(patch.domains) : undefined;
  if (domainList) {
    await syncProviderDomains(deps, auth.orgId, id, domainList, nowMs);
  }

  const nextSecret =
    patch.clientSecret !== undefined
      ? patch.clientSecret?.trim()
        ? await encryptSecret(deps.config.appSecret, patch.clientSecret.trim())
        : null
      : row.clientSecretEnc;

  await deps.db
    .update(orgSsoProviders)
    .set({
      ...(patch.name !== undefined ? { name: patch.name.trim().slice(0, 80) } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.enforced !== undefined ? { enforced: patch.enforced } : {}),
      ...(domainList !== undefined ? { domainsJson: JSON.stringify(domainList) } : {}),
      ...(patch.issuerUrl !== undefined ? { issuerUrl: validateUrlOptional(patch.issuerUrl, "Issuer URL") } : {}),
      ...(patch.clientId !== undefined ? { clientId: patch.clientId?.trim() || null } : {}),
      ...(patch.clientSecret !== undefined ? { clientSecretEnc: nextSecret } : {}),
      ...(patch.authorizationUrl !== undefined ? { authorizationUrl: validateUrlOptional(patch.authorizationUrl, "Authorization URL") } : {}),
      ...(patch.tokenUrl !== undefined ? { tokenUrl: validateUrlOptional(patch.tokenUrl, "Token URL") } : {}),
      ...(patch.userinfoUrl !== undefined ? { userinfoUrl: validateUrlOptional(patch.userinfoUrl, "Userinfo URL") } : {}),
      ...(patch.samlSsoUrl !== undefined ? { samlSsoUrl: validateUrlOptional(patch.samlSsoUrl, "SAML SSO URL") } : {}),
      ...(patch.samlEntityId !== undefined ? { samlEntityId: patch.samlEntityId?.trim() || null } : {}),
      ...(patch.samlCertPem !== undefined ? { samlCertPem: patch.samlCertPem?.trim() || null } : {}),
      ...(patch.jitProvisioning !== undefined ? { jitProvisioning: patch.jitProvisioning } : {}),
      ...(patch.defaultRole !== undefined ? { defaultRole: cleanRole(patch.defaultRole) } : {}),
      ...(patch.defaultLicenceTier !== undefined && isLicenceTier(patch.defaultLicenceTier)
        ? { defaultLicenceTier: patch.defaultLicenceTier }
        : {}),
      updatedAt: nowMs,
    })
    .where(eq(orgSsoProviders.id, id));

  await audit(deps.db, {
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "sso.provider_updated",
    targetType: "sso_provider",
    targetId: id,
    metadata: { enabled: patch.enabled ?? row.enabled },
    ip,
  });

  const [updated, org] = await Promise.all([
    deps.db.select().from(orgSsoProviders).where(eq(orgSsoProviders.id, id)).get(),
    deps.db.select({ slug: organizations.slug }).from(organizations).where(eq(organizations.id, auth.orgId)).get(),
  ]);
  return presentProvider(updated!, org?.slug ?? auth.orgId, deps.config.appUrl);
}

export async function deleteSsoProvider(deps: Deps, auth: SsoActor, id: string, ip?: string | null) {
  requirePerson(auth, "Removing SSO provider");
  await assertSsoAdmin(deps, auth);
  const row = await deps.db
    .select()
    .from(orgSsoProviders)
    .where(and(eq(orgSsoProviders.id, id), eq(orgSsoProviders.orgId, auth.orgId)))
    .get();
  if (!row) throw notFound("SSO provider");
  await deps.db.delete(orgSsoProviders).where(eq(orgSsoProviders.id, id));
  await audit(deps.db, {
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "sso.provider_deleted",
    targetType: "sso_provider",
    targetId: id,
    metadata: { name: row.name, protocol: row.protocol },
    ip,
  });
  return { ok: true };
}

export async function hasEnabledWorkspaceSso(deps: Deps, orgId: string): Promise<boolean> {
  const row = await deps.db
    .select({ id: orgSsoProviders.id })
    .from(orgSsoProviders)
    .where(and(eq(orgSsoProviders.orgId, orgId), eq(orgSsoProviders.enabled, true)))
    .limit(1)
    .get();
  return !!row;
}

export async function discoverSsoByEmail(deps: Deps, email: string) {
  const clean = email.trim().toLowerCase();
  const at = clean.lastIndexOf("@");
  if (at <= 0 || at === clean.length - 1) return { found: false as const };
  const domain = clean.slice(at + 1);
  if (!DOMAIN_RE.test(domain)) return { found: false as const };

  const match = await deps.db
    .select({
      providerId: orgSsoProviders.id,
      name: orgSsoProviders.name,
      vendor: orgSsoProviders.vendor,
      protocol: orgSsoProviders.protocol,
      enabled: orgSsoProviders.enabled,
      orgName: organizations.name,
      orgSlug: organizations.slug,
    })
    .from(orgSsoDomains)
    .innerJoin(orgSsoProviders, eq(orgSsoProviders.id, orgSsoDomains.providerId))
    .innerJoin(organizations, eq(organizations.id, orgSsoProviders.orgId))
    .where(eq(orgSsoDomains.domain, domain))
    .get();

  if (!match || !match.enabled) return { found: false as const };
  return {
    found: true as const,
    provider: {
      id: match.providerId,
      name: match.name,
      vendor: match.vendor,
      protocol: match.protocol,
      orgName: match.orgName,
      orgSlug: match.orgSlug,
      startUrl: `/api/sso/start/${match.providerId}`,
    },
  };
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function buildSamlSpMetadataXml(appUrl: string, orgSlug: string): string {
  const base = appUrl.replace(/\/+$/, "");
  const entityId = escapeXml(`${base}/api/sso/metadata/${orgSlug}`);
  const acsUrl = escapeXml(`${base}/api/sso/saml/${orgSlug}/acs`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${entityId}">
  <md:SPSSODescriptor AuthnRequestsSigned="false" WantAssertionsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>
    <md:AssertionConsumerService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="${acsUrl}" index="1" isDefault="true" />
  </md:SPSSODescriptor>
</md:EntityDescriptor>`;
}

export function safeNextPath(next: string | null | undefined): string {
  if (!next) return "/app/my-work";
  const trimmed = next.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) return "/app/my-work";
  return trimmed;
}

export async function signSsoState(secret: string, payload: Record<string, unknown>): Promise<string> {
  const json = JSON.stringify(payload);
  const b64 = toB64(new TextEncoder().encode(json)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const sig = await hmacSha256Hex(secret, b64);
  return `${b64}.${sig}`;
}

export async function verifySsoState<T = Record<string, unknown>>(secret: string, token: string): Promise<T | null> {
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const b64 = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = await hmacSha256Hex(secret, b64);
  if (!safeEqual(sig, expected)) return null;
  try {
    const padded = b64.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64.length % 4)) % 4);
    const bytes = fromB64(padded);
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  } catch {
    return null;
  }
}

export async function startSsoLogin(
  deps: Deps,
  providerId: string,
  nextPath: string | null | undefined,
): Promise<{ redirectUrl: string; stateToken: string }> {
  const provider = await deps.db.select().from(orgSsoProviders).where(eq(orgSsoProviders.id, providerId)).get();
  if (!provider || !provider.enabled) throw notFound("SSO provider");
  const org = await deps.db.select({ slug: organizations.slug }).from(organizations).where(eq(organizations.id, provider.orgId)).get();
  const slug = org?.slug ?? provider.orgId;
  const nonce = randomToken(16);
  const exp = deps.now().getTime() + 10 * 60_000;
  const stateToken = await signSsoState(deps.config.appSecret, {
    pid: provider.id,
    nonce,
    next: safeNextPath(nextPath),
    exp,
  });
  const base = deps.config.appUrl.replace(/\/+$/, "");

  if (provider.protocol === "oidc") {
    if (!provider.authorizationUrl || !provider.clientId) {
      throw badRequest("This OIDC provider is missing its authorization URL or client ID.");
    }
    const url = new URL(provider.authorizationUrl);
    url.searchParams.set("client_id", provider.clientId);
    url.searchParams.set("redirect_uri", `${base}/api/sso/oidc/${provider.id}/callback`);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", "openid email profile");
    url.searchParams.set("state", stateToken);
    url.searchParams.set("nonce", nonce);
    return { redirectUrl: url.toString(), stateToken };
  }

  if (!provider.samlSsoUrl) {
    throw badRequest("This SAML provider is missing its SSO URL.");
  }
  const reqId = `_${randomToken(12)}`;
  const issueInstant = deps.now().toISOString();
  const entityId = escapeXml(`${base}/api/sso/metadata/${slug}`);
  const acsUrl = escapeXml(`${base}/api/sso/saml/${slug}/acs`);
  const samlRequest = `<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${reqId}" Version="2.0" IssueInstant="${issueInstant}" AssertionConsumerServiceURL="${acsUrl}" ProtocolBinding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST"><saml:Issuer>${entityId}</saml:Issuer><samlp:NameIDPolicy Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress" AllowCreate="true"/></samlp:AuthnRequest>`;
  const encoded = toB64(new TextEncoder().encode(samlRequest));
  const url = new URL(provider.samlSsoUrl);
  url.searchParams.set("SAMLRequest", encoded);
  url.searchParams.set("RelayState", stateToken);
  return { redirectUrl: url.toString(), stateToken };
}

async function resolveOrProvisionSsoMember(
  deps: Deps,
  provider: typeof orgSsoProviders.$inferSelect,
  emailRaw: string,
  nameRaw: string | null | undefined,
  ip: string | null | undefined,
): Promise<{ userId: string; headers: Headers; orgId: string }> {
  const email = emailRaw.trim().toLowerCase();
  const at = email.lastIndexOf("@");
  if (at <= 0) throw unauthorized("Identity provider did not return a valid email address.");
  const domain = email.slice(at + 1);
  let allowedDomains: string[];
  try {
    allowedDomains = JSON.parse(provider.domainsJson) as string[];
  } catch {
    allowedDomains = [];
  }
  if (!allowedDomains.length) {
    throw forbidden("This SSO connection has no verified domains configured. Ask a workspace admin to attach an email domain.");
  }
  if (!allowedDomains.includes(domain)) {
    throw forbidden(`Your email domain "${domain}" is not enabled for this SSO connection.`);
  }

  let user = await deps.db.select().from(users).where(eq(users.email, email)).get();
  if (!user) {
    if (!provider.jitProvisioning) {
      throw forbidden("Just-in-time provisioning is disabled. Ask a workspace admin to invite your account first.");
    }
    const uid = newId("usr");
    const now = deps.now();
    await deps.db.insert(users).values({
      id: uid,
      email,
      name: (nameRaw?.trim() || email.split("@")[0]!).slice(0, 100),
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    user = (await deps.db.select().from(users).where(eq(users.id, uid)).get())!;
  } else if (!user.emailVerified && allowedDomains.includes(domain)) {
    await deps.db.update(users).set({ emailVerified: true, updatedAt: deps.now() }).where(eq(users.id, user.id));
  }

  let member = await deps.db
    .select()
    .from(members)
    .where(and(eq(members.organizationId, provider.orgId), eq(members.userId, user.id)))
    .get();
  if (!member) {
    if (!provider.jitProvisioning) {
      throw forbidden("You are not a member of this workspace. Ask an admin to add you before signing in with SSO.");
    }
    const plan = await getPlan(deps.db, provider.orgId);
    const used = await seatCounts(deps.db, provider.orgId, deps.now());
    if (used.members + used.pendingInvites >= plan.limits.seats) {
      throw planLimit(`This workspace's ${plan.limits.seats} seats are full.`);
    }
    const mid = newId("mem");
    const role = (isInvitableRole(provider.defaultRole) ? provider.defaultRole : "member") as WorkspaceRole;
    await deps.db.insert(members).values({
      id: mid,
      organizationId: provider.orgId,
      userId: user.id,
      role,
      kind: "human",
      createdAt: deps.now(),
    });
    if (isLicenceTier(provider.defaultLicenceTier)) {
      await deps.db.run(
        sql`update members set licence_tier = ${provider.defaultLicenceTier} where id = ${mid} and organization_id = ${provider.orgId}`,
      );
    }
    member = (await deps.db.select().from(members).where(eq(members.id, mid)).get())!;
  }
  if (member.disabledAt) {
    throw forbidden("This account is paused in this workspace. Contact your workspace administrator.");
  }

  const created = await authFor(deps).api.mobileWebSession({ body: { userId: user.id }, returnHeaders: true });
  await deps.db
    .update(sessions)
    .set({
      activeOrganizationId: provider.orgId,
      loginMethod: `sso:${provider.id}`,
    })
    .where(eq(sessions.id, created.response.sessionId));

  await audit(deps.db, {
    orgId: provider.orgId,
    actorUserId: user.id,
    actorEmail: email,
    action: "sso.signed_in",
    targetType: "sso_provider",
    targetId: provider.id,
    metadata: { vendor: provider.vendor, protocol: provider.protocol },
    ip,
  });

  return { userId: user.id, headers: created.headers, orgId: provider.orgId };
}

async function guardedOidcFetch(deps: Deps, rawUrl: string, label: string, init: RequestInit): Promise<Response> {
  let url: URL;
  try {
    url = checkUrlShape(rawUrl);
    if (url.protocol !== "https:") throw new UnsafeUrlError(`${label} must use https://.`);
    await assertPublicHost(deps.fetch, url.hostname);
  } catch {
    throw new HttpError(400, "invalid_sso_url", `${label} must point to a public https:// endpoint.`);
  }
  const res = await deps.fetch(url.toString(), { ...init, redirect: "manual" });
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel();
    throw new HttpError(401, "sso_exchange_failed", `${label} attempted an unexpected redirect.`);
  }
  return res;
}

async function resolveOidcJwks(deps: Deps, issuerUrl: string): Promise<{ jwks: JSONWebKeySet; issuer: string }> {
  const trimmed = issuerUrl.replace(/\/+$/, "");
  const discRes = await guardedOidcFetch(deps, `${trimmed}/.well-known/openid-configuration`, "OIDC discovery URL", {
    headers: { accept: "application/json" },
  });
  let jwksUri = `${trimmed}/.well-known/jwks.json`;
  let expectedIssuer = trimmed;
  if (discRes.ok) {
    const disc = (await discRes.json()) as { jwks_uri?: string; issuer?: string };
    if (typeof disc.jwks_uri === "string" && disc.jwks_uri.startsWith("https://")) {
      jwksUri = disc.jwks_uri;
    }
    if (typeof disc.issuer === "string" && disc.issuer.trim()) {
      expectedIssuer = disc.issuer.trim();
    }
  } else {
    await discRes.body?.cancel();
  }
  const jwksRes = await guardedOidcFetch(deps, jwksUri, "OIDC JWKS URL", {
    headers: { accept: "application/json" },
  });
  if (!jwksRes.ok) {
    await jwksRes.body?.cancel();
    throw unauthorized("Failed to fetch OIDC signing keys (JWKS).");
  }
  const jwks = (await jwksRes.json()) as JSONWebKeySet;
  if (!jwks || !Array.isArray(jwks.keys) || jwks.keys.length === 0) {
    throw unauthorized("OIDC JWKS endpoint returned no verification keys.");
  }
  return { jwks, issuer: expectedIssuer };
}

export async function completeOidcCallback(
  deps: Deps,
  providerId: string,
  code: string,
  state: string,
  stateCookie: string | undefined,
  ip?: string | null,
) {
  const provider = await deps.db.select().from(orgSsoProviders).where(eq(orgSsoProviders.id, providerId)).get();
  if (!provider || !provider.enabled || provider.protocol !== "oidc") throw notFound("SSO provider");
  const parsed = await verifySsoState<{ pid: string; exp: number; next?: string }>(deps.config.appSecret, state);
  if (!parsed || parsed.pid !== provider.id || parsed.exp < deps.now().getTime()) {
    throw new HttpError(400, "invalid_sso_state", "Sign-in state expired or invalid. Try signing in again.");
  }
  if (!stateCookie || !safeEqual(stateCookie, state)) {
    throw new HttpError(400, "invalid_sso_state", "Sign-in state mismatch. Try signing in again.");
  }
  if (!provider.tokenUrl || !provider.clientId) throw badRequest("OIDC provider configuration is incomplete.");

  const base = deps.config.appUrl.replace(/\/+$/, "");
  const secret = provider.clientSecretEnc ? await decryptSecret(deps.config.appSecret, provider.clientSecretEnc) : "";
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: `${base}/api/sso/oidc/${provider.id}/callback`,
    client_id: provider.clientId,
    ...(secret ? { client_secret: secret } : {}),
  });

  const tokRes = await guardedOidcFetch(deps, provider.tokenUrl, "Token URL", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: body.toString(),
  });
  if (!tokRes.ok) {
    await tokRes.body?.cancel();
    throw new HttpError(401, "sso_exchange_failed", "The identity provider rejected the authorization code.");
  }
  const tokJson = (await tokRes.json()) as { access_token?: string; id_token?: string };
  let email: string | undefined;
  let name: string | undefined;

  if (tokJson.id_token) {
    if (!provider.issuerUrl) {
      throw unauthorized("OIDC Issuer URL must be configured to verify id_token signatures.");
    }
    const { jwks, issuer } = await resolveOidcJwks(deps, provider.issuerUrl);
    try {
      const { payload } = await jwtVerify(tokJson.id_token, createLocalJWKSet(jwks), {
        audience: provider.clientId,
        issuer,
        currentDate: deps.now(),
      });
      if (payload.email_verified === false) {
        throw unauthorized("Identity provider account email is not verified.");
      }
      if (typeof payload.email === "string") email = payload.email;
      if (typeof payload.name === "string") name = payload.name;
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw unauthorized("OIDC ID token signature or claims verification failed.");
    }
  }
  if ((!email || !name) && provider.userinfoUrl && tokJson.access_token) {
    const uiRes = await guardedOidcFetch(deps, provider.userinfoUrl, "Userinfo URL", {
      headers: { authorization: `Bearer ${tokJson.access_token}`, accept: "application/json" },
    });
    if (uiRes.ok) {
      const ui = (await uiRes.json()) as { email?: string; email_verified?: boolean; name?: string; preferred_username?: string };
      if (ui.email_verified === false) {
        throw unauthorized("Identity provider account email is not verified.");
      }
      email = email ?? ui.email ?? ui.preferred_username;
      name = name ?? ui.name;
    } else {
      await uiRes.body?.cancel();
    }
  }
  if (!email) throw unauthorized("The identity provider did not provide an email address.");

  const session = await resolveOrProvisionSsoMember(deps, provider, email, name, ip);
  return {
    headers: session.headers,
    orgId: session.orgId,
    redirectTo: safeNextPath(parsed.next),
  };
}

export async function completeSamlAcs(
  deps: Deps,
  orgSlugOrId: string,
  samlResponseB64: string,
  relayState: string | undefined,
  ip?: string | null,
) {
  const org = await deps.db
    .select({ id: organizations.id, slug: organizations.slug })
    .from(organizations)
    .where(eq(organizations.slug, orgSlugOrId))
    .get();
  const orgId = org?.id ?? orgSlugOrId;
  const orgSlug = org?.slug ?? orgSlugOrId;
  const provider = await deps.db
    .select()
    .from(orgSsoProviders)
    .where(and(eq(orgSsoProviders.orgId, orgId), eq(orgSsoProviders.protocol, "saml"), eq(orgSsoProviders.enabled, true)))
    .orderBy(desc(orgSsoProviders.updatedAt))
    .limit(1)
    .get();
  if (!provider) throw notFound("SAML SSO provider");
  if (!samlResponseB64) throw badRequest("Missing SAMLResponse payload.");
  if (!provider.samlCertPem?.trim()) {
    throw unauthorized("SAML identity provider X.509 certificate is not configured.");
  }

  let xml: string;
  try {
    const cleaned = samlResponseB64.replace(/\s+/g, "");
    xml = new TextDecoder().decode(fromB64(cleaned));
  } catch {
    throw badRequest("Malformed SAMLResponse encoding.");
  }

  const base = deps.config.appUrl.replace(/\/+$/, "");
  const verified = await verifySamlResponse({
    xml,
    certPem: provider.samlCertPem,
    expectedIssuer: provider.samlEntityId,
    acceptedAudiences: [`${base}/api/sso/metadata/${orgSlug}`, `${base}/api/sso/saml/${orgSlug}`],
    acceptedRecipients: [`${base}/api/sso/saml/${orgSlug}/acs`, `${base}/api/sso/saml/${orgId}/acs`],
    nowMs: deps.now().getTime(),
  });

  let next = "/app/my-work";
  if (relayState) {
    const st = await verifySsoState<{ pid: string; next?: string }>(deps.config.appSecret, relayState);
    if (st && st.next) next = safeNextPath(st.next);
  }

  const session = await resolveOrProvisionSsoMember(deps, provider, verified.email, verified.name, ip);
  return {
    headers: session.headers,
    orgId: session.orgId,
    redirectTo: next,
  };
}
