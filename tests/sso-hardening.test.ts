import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import { organizations } from "@/server/db/schema";
import { c14nExclusive, parseXmlStrict, resetSamlReplayCacheForTests } from "@/server/lib/saml-xmldsig";
import { SignJWT, exportJWK, generateKeyPair } from "jose";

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

async function createSelfSignedIdp() {
  const kp = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", kp.publicKey));
  const oidSha256Rsa = derSeq([new Uint8Array([0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]), new Uint8Array([0x05, 0x00])]);
  const cn = derSeq([derTlv(0x31, derSeq([new Uint8Array([0x06, 0x03, 0x55, 0x04, 0x03]), derTlv(0x0c, new TextEncoder().encode("SAML IdP"))]))]);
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

async function buildSignedSaml(opts: {
  privateKey: CryptoKey;
  certB64: string;
  issuer: string;
  recipient: string;
  audience: string;
  email: string;
  id?: string;
  notOnOrAfter?: string;
  extraAssertion?: string;
}) {
  const id = opts.id ?? `_a_${Math.random().toString(36).slice(2, 10)}`;
  const now = Date.now();
  const nb = new Date(now - 60_000).toISOString();
  const noa = opts.notOnOrAfter ?? new Date(now + 5 * 60_000).toISOString();
  const bodyBeforeSig = `<saml:Issuer>${opts.issuer}</saml:Issuer>`;
  const bodyAfterSig = `<saml:Subject><saml:NameID>${opts.email}</saml:NameID><saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData NotOnOrAfter="${noa}" Recipient="${opts.recipient}"/></saml:SubjectConfirmation></saml:Subject><saml:Conditions NotBefore="${nb}" NotOnOrAfter="${noa}"><saml:AudienceRestriction><saml:Audience>${opts.audience}</saml:Audience></saml:AudienceRestriction></saml:Conditions>`;
  const unsignedAssertion = `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${id}" IssueInstant="${nb}" Version="2.0">${bodyBeforeSig}${bodyAfterSig}</saml:Assertion>`;
  const targetCanon = c14nExclusive(parseXmlStrict(unsignedAssertion));
  const digestB64 = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(targetCanon))).toString("base64");
  const signedInfoXml = `<ds:SignedInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:CanonicalizationMethod Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"/><ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/><ds:Reference URI="#${id}"><ds:Transforms><ds:Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"/><ds:Transform Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"/></ds:Transforms><ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/><ds:DigestValue>${digestB64}</ds:DigestValue></ds:Reference></ds:SignedInfo>`;
  const siCanon = c14nExclusive(parseXmlStrict(signedInfoXml));
  const sigB64 = Buffer.from(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", opts.privateKey, new TextEncoder().encode(siCanon))).toString("base64");
  const sigXml = `<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#">${signedInfoXml}<ds:SignatureValue>${sigB64}</ds:SignatureValue><ds:KeyInfo><ds:X509Data><ds:X509Certificate>${opts.certB64}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></ds:Signature>`;
  const xml = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_resp_${id}" Version="2.0" IssueInstant="${nb}"><saml:Issuer>${opts.issuer}</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status><saml:Assertion ID="${id}" IssueInstant="${nb}" Version="2.0">${bodyBeforeSig}${sigXml}${bodyAfterSig}</saml:Assertion>${opts.extraAssertion ?? ""}</samlp:Response>`;
  return { xml, b64: Buffer.from(xml).toString("base64") };
}

describe("SSO XMLDSig, OIDC JWKS, domain pinning, and SSRF hardening", () => {
  it("enforces SAML XMLDSig, expiry, audience/recipient, issuer, and assertion replay protection", async () => {
    resetSamlReplayCacheForTests();
    const ctx = await makeTestApp({ PEOPLE_R126: "on" });
    const owner = new Client(ctx.app);
    await owner.signup("owner@samlcorp.com", "Owner", "SamlCorp");
    await owner.post("/api/org/plan", { plan: "enterprise" });
    const me = await owner.get("/api/account/me");
    const orgRow = await ctx.db.select({ slug: organizations.slug }).from(organizations).where(eq(organizations.id, me.body.organization.id)).get();
    const orgSlug = orgRow!.slug;

    const idp = await createSelfSignedIdp();
    const otherIdp = await createSelfSignedIdp();

    // Private/HTTP URLs rejected
    const httpRes = await owner.post("/api/org/sso/providers", {
      vendor: "custom",
      protocol: "saml",
      name: "Bad URL SAML",
      samlSsoUrl: "http://169.254.169.254/latest",
      samlCertPem: idp.certPem,
    });
    expect(httpRes.status).toBe(400);

    const issuer = "https://idp.samlcorp.com/metadata";
    const baseUrl = ctx.deps.config.appUrl.replace(/\/+$/, "");
    const recipient = `${baseUrl}/api/sso/saml/${orgSlug}/acs`;
    const audience = `${baseUrl}/api/sso/metadata/${orgSlug}`;

    const saml = await owner.post("/api/org/sso/providers", {
      vendor: "custom",
      protocol: "saml",
      name: "Strict SAML",
      enabled: true,
      domains: ["samlcorp.com"],
      samlSsoUrl: "https://idp.samlcorp.com/sso",
      samlEntityId: issuer,
      samlCertPem: idp.certPem,
      jitProvisioning: true,
    });
    expect(saml.status).toBe(201);

    const postAcs = (b64: string) =>
      ctx.app.request(`/api/sso/saml/${orgSlug}/acs`, {
        method: "POST",
        headers: { host: "localhost", "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ SAMLResponse: b64 }).toString(),
      });

    // 1. Wrong signing key rejected
    const wrongKey = await buildSignedSaml({ privateKey: otherIdp.privateKey, certB64: idp.certB64, issuer, recipient, audience, email: "bob@samlcorp.com" });
    expect((await postAcs(wrongKey.b64)).status).toBe(401);

    // 2. Tampered email after signing rejected (digest mismatch)
    const signed = await buildSignedSaml({ privateKey: idp.privateKey, certB64: idp.certB64, issuer, recipient, audience, email: "bob@samlcorp.com", id: "_replay_id_1" });
    const tamperedB64 = Buffer.from(signed.xml.replace("bob@samlcorp.com", "evil@samlcorp.com")).toString("base64");
    expect((await postAcs(tamperedB64)).status).toBe(401);

    // 3. Multiple assertions / XML wrapping rejected
    const wrapped = await buildSignedSaml({
      privateKey: idp.privateKey,
      certB64: idp.certB64,
      issuer,
      recipient,
      audience,
      email: "bob@samlcorp.com",
      extraAssertion: `<saml:Assertion ID="_evil"><saml:Subject><saml:NameID>evil@samlcorp.com</saml:NameID></saml:Subject></saml:Assertion>`,
    });
    expect((await postAcs(wrapped.b64)).status).toBe(401);

    // 4. Wrong recipient or audience rejected
    const badRecipient = await buildSignedSaml({ privateKey: idp.privateKey, certB64: idp.certB64, issuer, recipient: "https://evil.com/acs", audience, email: "bob@samlcorp.com" });
    expect((await postAcs(badRecipient.b64)).status).toBe(401);
    const badAudience = await buildSignedSaml({ privateKey: idp.privateKey, certB64: idp.certB64, issuer, recipient, audience: "https://evil.com/sp", email: "bob@samlcorp.com" });
    expect((await postAcs(badAudience.b64)).status).toBe(401);

    // 5. Expired NotOnOrAfter rejected
    const expired = await buildSignedSaml({
      privateKey: idp.privateKey,
      certB64: idp.certB64,
      issuer,
      recipient,
      audience,
      email: "bob@samlcorp.com",
      notOnOrAfter: new Date(Date.now() - 20 * 60_000).toISOString(),
    });
    expect((await postAcs(expired.b64)).status).toBe(401);

    // 6. Disallowed email domain rejected
    const wrongDomain = await buildSignedSaml({ privateKey: idp.privateKey, certB64: idp.certB64, issuer, recipient, audience, email: "bob@intruder.io" });
    expect((await postAcs(wrongDomain.b64)).status).toBe(403);

    // 7. Valid assertion accepted once, replay rejected on second POST
    expect((await postAcs(signed.b64)).status).toBe(302);
    expect((await postAcs(signed.b64)).status).toBe(401);
  });

  it("rejects empty domain lists, missing OIDC state cookies, and unverified id_tokens while validating JWKS-signed id_tokens", async () => {
    const oidcKeys = await generateKeyPair("RS256");
    const jwk = await exportJWK(oidcKeys.publicKey);
    jwk.kid = "k1";
    jwk.alg = "RS256";
    jwk.use = "sig";

    let sendForgedToken = true;
    const issuer = "https://idp.oidccorp.com";
    const clientId = "cid-123";

    const fakeFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://cloudflare-dns.com/dns-query")) {
        return new Response(JSON.stringify({ Answer: [{ type: 1, data: "93.184.216.34" }] }), { status: 200, headers: { "content-type": "application/dns-json" } });
      }
      if (url === `${issuer}/.well-known/openid-configuration`) {
        return new Response(JSON.stringify({ issuer, jwks_uri: `${issuer}/.well-known/jwks.json` }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === `${issuer}/.well-known/jwks.json`) {
        return new Response(JSON.stringify({ keys: [jwk] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === `${issuer}/token`) {
        if (sendForgedToken) {
          const fakeJwt = `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ email: "forged@oidccorp.com" })).toString("base64url")}.`;
          return new Response(JSON.stringify({ id_token: fakeJwt }), { status: 200, headers: { "content-type": "application/json" } });
        }
        const validJwt = await new SignJWT({ email: "verified@oidccorp.com", email_verified: true, name: "Verified OIDC" })
          .setProtectedHeader({ alg: "RS256", kid: "k1" })
          .setIssuer(issuer)
          .setAudience(clientId)
          .setIssuedAt()
          .setExpirationTime("5m")
          .sign(oidcKeys.privateKey);
        return new Response(JSON.stringify({ id_token: validJwt }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("not found", { status: 404 });
    };

    const ctx = await makeTestApp({ PEOPLE_R126: "on" }, { fetch: fakeFetch });
    const owner = new Client(ctx.app);
    await owner.signup("owner@oidccorp.com", "Owner", "OidcCorp");
    await owner.post("/api/org/plan", { plan: "enterprise" });

    // Create provider with empty domains first -> login must be refused with 403
    const pEmpty = await owner.post("/api/org/sso/providers", {
      vendor: "custom",
      protocol: "oidc",
      name: "No Domain OIDC",
      enabled: true,
      domains: [],
      issuerUrl: issuer,
      authorizationUrl: `${issuer}/authorize`,
      tokenUrl: `${issuer}/token`,
      clientId,
      jitProvisioning: true,
    });
    expect(pEmpty.status).toBe(201);

    const startRes = await ctx.app.request(`/api/sso/start/${pEmpty.body.provider.id}`, { headers: { host: "localhost" } });
    const state = new URL(startRes.headers.get("location")!).searchParams.get("state")!;
    const stateCookie = startRes.headers.get("set-cookie")?.split(";")[0] ?? "";

    // Missing cookie -> 400
    const noCookie = await ctx.app.request(`/api/sso/oidc/${pEmpty.body.provider.id}/callback?code=c1&state=${encodeURIComponent(state)}`, {
      headers: { host: "localhost" },
    });
    expect(noCookie.status).toBe(400);

    // Forged unsigned id_token -> 401
    const forgedRes = await ctx.app.request(`/api/sso/oidc/${pEmpty.body.provider.id}/callback?code=c1&state=${encodeURIComponent(state)}`, {
      headers: { host: "localhost", cookie: stateCookie },
    });
    expect(forgedRes.status).toBe(401);

    // Real signed id_token with empty domains -> 403
    sendForgedToken = false;
    const noDomRes = await ctx.app.request(`/api/sso/oidc/${pEmpty.body.provider.id}/callback?code=c1&state=${encodeURIComponent(state)}`, {
      headers: { host: "localhost", cookie: stateCookie },
    });
    expect(noDomRes.status).toBe(403);

    // Attach verified domain -> succeeds with 302
    await owner.patch(`/api/org/sso/providers/${pEmpty.body.provider.id}`, { domains: ["oidccorp.com"] });
    const okRes = await ctx.app.request(`/api/sso/oidc/${pEmpty.body.provider.id}/callback?code=c1&state=${encodeURIComponent(state)}`, {
      headers: { host: "localhost", cookie: stateCookie },
    });
    expect(okRes.status).toBe(302);
  });
});
