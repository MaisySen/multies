import { createAuthEndpoint, APIError } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { handleOAuthUserInfo } from "better-auth/oauth2";
import type { BetterAuthPlugin } from "better-auth";
import { z } from "zod";
import type { Deps } from "../context";
import { IDP_ID, displayName, idpLogoutUrl } from "./providers";
import { IdTokenError, verifyIdToken } from "./tokens";
import { idpIssuer } from "./config";
import { amrHasMfa, recordAuth0SessionMfa } from "./auth0-mfa";

/**
 * Two endpoints Multies adds to Better Auth, served under /api/auth:
 *
 * POST /api/auth/mobile/exchange: the mobile app signs in at the identity provider itself
 * (Authorization Code with PKCE through the system browser, as a public native client) and
 * sends the ID token here. The server verifies it against the provider's JWKS (signature,
 * issuer, audience = the native or web client id, expiry, nonce), requires a verified email,
 * links or creates the account exactly like the web callback does, and answers with a normal
 * Multies session cookie. Provider tokens never become Multies credentials.
 *
 * GET /api/auth/logout/idp: ends the provider's own session after the app session is gone,
 * through its /v2/logout endpoint with returnTo set to this deployment's sign in page.
 *
 * demoSession (server only, never routed over HTTP): makes the throwaway demo person and a
 * normal session cookie for them. The demo used to go through email and password sign up,
 * which is off in production, so "Try live demo" failed there (R39 security hotfix).
 */
export function multiesAuthPlugin(deps: Deps) {
  return {
    id: "multies-auth",
    endpoints: {
      mobileExchange: createAuthEndpoint("/mobile/exchange", {
        method: "POST",
        body: z.object({ idToken: z.string().min(20).max(8192), nonce: z.string().min(8).max(200).optional() }),
      }, async (ctx) => {
        const idp = deps.config.auth.auth0;
        if (!idp) throw new APIError("NOT_FOUND", { message: "Sign in with this method is not set up here." });
        const audience = [idp.nativeClientId, idp.clientId].filter((x): x is string => !!x);
        let claims;
        try {
          // Older app builds still sign in on the previous tenant: its tokens are checked against that tenant's keys and clients.
          const legacy = idp.legacy && unverifiedIssuer(ctx.body.idToken) === idpIssuer(idp.legacy.domain) ? idp.legacy : null;
          claims = legacy
            ? await verifyIdToken(ctx.body.idToken, { domain: legacy.domain, audience: legacy.audience, nonce: ctx.body.nonce })
            : await verifyIdToken(ctx.body.idToken, { domain: idp.domain, audience, nonce: ctx.body.nonce });
        } catch (err) {
          if (err instanceof IdTokenError) {
            deps.log?.warn("auth.mobile_exchange_refused", { reason: err.reason });
            throw new APIError("UNAUTHORIZED", { code: "INVALID_ID_TOKEN", message: err.message });
          }
          throw err;
        }
        if (!claims.emailVerified) {
          throw new APIError("FORBIDDEN", { code: "EMAIL_NOT_VERIFIED", message: "Please confirm your email first, then sign in again." });
        }
        const result = await handleOAuthUserInfo(ctx, {
          userInfo: { id: claims.sub, email: claims.email, emailVerified: true, name: displayName(claims as unknown as Record<string, unknown>), image: claims.picture },
          account: { providerId: IDP_ID, accountId: claims.sub, idToken: ctx.body.idToken },
        });
        if (result.error || !result.data) {
          throw new APIError("UNAUTHORIZED", { code: "SIGN_IN_FAILED", message: "We could not sign you in with that account. Please try again." });
        }
        if (amrHasMfa(claims.amr)) {
          await recordAuth0SessionMfa(deps, result.data.user.id, result.data.session.id, claims.amr, claims.authTime).catch(() => undefined);
        }
        await setSessionCookie(ctx, { session: result.data.session, user: result.data.user });
        return ctx.json({ ok: true, user: { id: result.data.user.id, email: result.data.user.email, name: result.data.user.name } });
      }),
      demoSession: createAuthEndpoint("/multies/demo-session", {
        method: "POST",
        body: z.object({ name: z.string().min(1).max(100), email: z.string().email().max(254) }),
        // SERVER_ONLY keeps it out of the HTTP router: only createDemoWorkspace can call it, in process.
        metadata: { SERVER_ONLY: true },
      }, async (ctx) => {
        // Essential write: the demo person and their session (the demo can't open without them).
        // Made unverified so the welcome email hook skips this fake address; createDemoWorkspace marks it verified.
        const user = await ctx.context.internalAdapter.createUser({ name: ctx.body.name, email: ctx.body.email.toLowerCase(), emailVerified: false }, { method: "admin" });
        const session = await ctx.context.internalAdapter.createSession(user.id, false);
        if (!session) throw new APIError("INTERNAL_SERVER_ERROR", { message: "We couldn't open the demo just now. Try again in a minute." });
        await setSessionCookie(ctx, { session, user });
        return ctx.json({ user: { id: user.id, email: user.email } });
      }),
      // MH1 (server only, never routed over HTTP): a normal web session for a person whose one time app to web
      // code was just redeemed (auth/mobile-web-link.ts checks the code, the person and the workspace first).
      mobileWebSession: createAuthEndpoint("/multies/mobile-web-session", {
        method: "POST",
        body: z.object({ userId: z.string().min(1).max(100) }),
        metadata: { SERVER_ONLY: true },
      }, async (ctx) => {
        const user = await ctx.context.internalAdapter.findUserById(ctx.body.userId);
        if (!user) throw new APIError("UNAUTHORIZED", { message: "Sign in to continue." });
        const session = await ctx.context.internalAdapter.createSession(user.id, false);
        if (!session) throw new APIError("INTERNAL_SERVER_ERROR", { message: "We couldn't sign you in just now. Try again in a minute." });
        await setSessionCookie(ctx, { session, user });
        return ctx.json({ sessionId: session.id });
      }),
      idpLogout: createAuthEndpoint("/logout/idp", { method: "GET" }, async (ctx) => {
        const url = idpLogoutUrl(deps.config) ?? `${deps.config.appUrl.replace(/\/$/, "")}/login`;
        throw ctx.redirect(url);
      }),
    },
  } satisfies BetterAuthPlugin;
}

/** The token's issuer before verification, only to choose which tenant verifies it. Never trusted on its own. */
export function unverifiedIssuer(token: string): string | null {
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=")));
    return typeof json.iss === "string" ? json.iss : null;
  } catch {
    return null;
  }
}
