import { idpIssuer } from "./config";

/**
 * Verifies an ID token from the identity provider against its published keys (JWKS):
 * RS256 signature, issuer, audience, expiry (60 s clock tolerance) and, when given, nonce.
 * jose is loaded on first use and each JWKS is cached per domain for the life of the
 * isolate, so a cold request that never signs in pays nothing for it.
 */
type RemoteJwks = ReturnType<typeof import("jose").createRemoteJWKSet>;
const jwksCache = new Map<string, RemoteJwks>();

export interface IdTokenClaims {
  sub: string;
  email: string;
  emailVerified: boolean;
  name?: string;
  nickname?: string;
  picture?: string;
  amr?: string[];
  authTime?: number;
}

export class IdTokenError extends Error {
  constructor(public reason: string, message = "That sign in could not be verified. Please try again.") { super(message); }
}

/** For tests: inject a key set (a local JWKS) instead of fetching the provider's. */
export function setJwksForTests(domain: string, jwks: RemoteJwks | null) {
  if (jwks) jwksCache.set(domain, jwks); else jwksCache.delete(domain);
}

async function jwksFor(domain: string): Promise<RemoteJwks> {
  let ks = jwksCache.get(domain);
  if (!ks) {
    const { createRemoteJWKSet } = await import("jose");
    ks = createRemoteJWKSet(new URL(`${idpIssuer(domain)}.well-known/jwks.json`), { cooldownDuration: 30_000, cacheMaxAge: 10 * 60_000, timeoutDuration: 5_000 });
    jwksCache.set(domain, ks);
  }
  return ks;
}

export async function verifyIdToken(token: string, opts: { domain: string; audience: string | string[]; nonce?: string }): Promise<IdTokenClaims> {
  if (!token || token.split(".").length !== 3) throw new IdTokenError("malformed");
  const { jwtVerify } = await import("jose");
  let payload: Record<string, unknown>;
  try {
    ({ payload } = await jwtVerify(token, await jwksFor(opts.domain), {
      issuer: idpIssuer(opts.domain),
      audience: opts.audience,
      algorithms: ["RS256"],
      clockTolerance: 60,
      requiredClaims: ["sub", "exp", "iat"],
    }));
  } catch (err) {
    const code = (err as { code?: string }).code ?? "invalid";
    throw new IdTokenError(code === "ERR_JWT_EXPIRED" ? "expired" : code === "ERR_JWT_CLAIM_VALIDATION_FAILED" ? "claims" : "signature");
  }
  if (opts.nonce !== undefined && payload.nonce !== opts.nonce) throw new IdTokenError("nonce");
  if (typeof payload.email !== "string" || !payload.email.includes("@")) throw new IdTokenError("no_email", "Your account has no email address. Add one and try again.");
  return {
    sub: String(payload.sub),
    email: payload.email.toLowerCase(),
    emailVerified: payload.email_verified === true,
    name: typeof payload.name === "string" ? payload.name : undefined,
    nickname: typeof payload.nickname === "string" ? payload.nickname : undefined,
    picture: typeof payload.picture === "string" ? payload.picture : undefined,
    amr: Array.isArray(payload.amr) ? payload.amr.filter((v): v is string => typeof v === "string") : undefined,
    authTime: typeof payload.auth_time === "number" ? payload.auth_time : undefined,
  };
}

/**
 * OPS1 live security parity: verifies an Auth0 ID token produced during interactive native MFA step-up
 * (amr includes "mfa", recent auth_time bounded by startedAt, exact nonce/subject/audience/issuer, RS256).
 */
export async function verifyOperatorIdpMfaToken(
  token: string,
  opts: { domain: string; audience: string; nonce: string; subject: string; startedAt: number; now: Date },
): Promise<string | null> {
  if (token.length > 16_384 || !Number.isSafeInteger(opts.startedAt)) return null;
  const nowSec = Math.floor(opts.now.getTime() / 1000);
  if (opts.startedAt < nowSec - 600 || opts.startedAt > nowSec) return null;
  try {
    const { jwtVerify } = await import("jose");
    const { payload } = await jwtVerify(token, await jwksFor(opts.domain), {
      issuer: idpIssuer(opts.domain),
      audience: opts.audience,
      subject: opts.subject,
      algorithms: ["RS256"],
      requiredClaims: ["sub", "exp", "iat", "nonce", "amr", "auth_time"],
      maxTokenAge: "180s",
      currentDate: opts.now,
      clockTolerance: 5,
    });
    const singleAud = payload.aud === opts.audience || (Array.isArray(payload.aud) && payload.aud.length === 1 && payload.aud[0] === opts.audience);
    const authTime = payload.auth_time;
    const hasMfaAmr = Array.isArray(payload.amr) && payload.amr.every((v) => typeof v === "string") && payload.amr.includes("mfa");
    if (
      !hasMfaAmr || !singleAud || (payload.azp !== undefined && payload.azp !== opts.audience) ||
      payload.nonce !== opts.nonce || payload.email_verified !== true ||
      typeof payload.email !== "string" || !payload.email.includes("@") ||
      typeof payload.iat !== "number" || typeof authTime !== "number" || !Number.isSafeInteger(authTime) ||
      authTime < opts.startedAt || authTime < nowSec - 300 || authTime > nowSec + 5 ||
      authTime > payload.iat || payload.iat > nowSec + 5
    ) {
      return null;
    }
    return payload.email.toLowerCase();
  } catch {
    return null;
  }
}
