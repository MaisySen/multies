import { genericOAuth, auth0 } from "better-auth/plugins/generic-oauth";
import type { AppConfig } from "../config";
import type { Deps } from "../context";
import { captureFirstOperatorBrowserProof } from "./first-operator-browser-proof";
import type { FirstOperatorIdentity } from "./first-operator-identity";
import { providerEmailVerified } from "./social-connections";
import { captureOperatorIdpMfaProof, usesOperatorIdpMfa } from "./operator-idp-mfa";
import { captureAuth0MfaProof } from "./auth0-mfa";

/** The provider id; it is also the last segment of the callback path /api/auth/callback/auth0. */
export const IDP_ID = "auth0";

/** Keeps a real display name; falls back to the nickname or the local part of the email. */
export function displayName(p: Record<string, unknown>): string {
  if (typeof p.name === "string" && p.name.trim() && !p.name.includes("@")) return p.name.trim();
  if (typeof p.nickname === "string" && p.nickname.trim()) return p.nickname.trim();
  return String(p.email ?? "").split("@")[0] || "Member";
}

/**
 * The identity provider as an OIDC client. Discovery gives the endpoints, the issuer and the
 * JWKS; Better Auth then sends state, a PKCE S256 challenge and a nonce on every authorize
 * request, and checks the ID token signature, issuer, audience (our client id), expiry and
 * nonce on the callback before any session exists.
 */
export function idpProviderConfig(config: Pick<AppConfig, "auth">) {
  const idp = config.auth.auth0;
  if (!idp) return null;
  return {
    ...auth0({ domain: idp.domain, clientId: idp.clientId, clientSecret: idp.clientSecret, pkce: true, scopes: ["openid", "profile", "email"] }),
    providerId: IDP_ID,
    // Logout at the provider goes through /api/auth/logout/idp (its /v2/logout with returnTo),
    // so sign out stays a plain JSON call for the web and mobile clients.
    disableProviderLogout: true,
    // Round 25: Google and Microsoft sign ins come through here too; only a verified email may link (social-connections.ts).
    mapProfileToUser: (p: Record<string, unknown>) => ({ name: displayName(p), emailVerified: providerEmailVerified(p) }),
  };
}

export function idpPlugins(deps: Pick<Deps, "config" | "db" | "now">, activeApproval?: () => FirstOperatorIdentity | undefined) {
  const c = idpProviderConfig(deps.config);
  if (!c) return [];
  const captureMfa = usesOperatorIdpMfa(deps);
  // The provider's two-step claim (amr) is saved for every web sign in, not only where the console uses the provider's
  // two-step: the workspace wall and Account and security read it (auth0-mfa.ts). The subject is profile.sub either
  // way, as Better Auth's own OIDC default, so accounts resolve exactly as before.
  return [
    genericOAuth({
      config: [{
        ...c,
        // Keep Better Auth's normal account resolution and verified authorization-code exchange.
        accountSubject: async ({ tokens, profile }) => {
          const sub = typeof profile.sub === "string" ? profile.sub : "";
          await captureAuth0MfaProof(deps, tokens.idToken, sub);
          if (captureMfa) await captureOperatorIdpMfaProof(deps, tokens.idToken, sub);
          const approval = activeApproval?.();
          if (approval) await captureFirstOperatorBrowserProof(approval, tokens.idToken, sub, () => deps.now().getTime()).catch(() => undefined);
          return sub;
        },
      }],
    }),
  ];
}

/** Direct social sign in for deployments without the identity provider (self host). */
export function socialProviders(config: Pick<AppConfig, "auth">) {
  const s = config.auth.social;
  return {
    ...(s.google ? { google: { clientId: s.google.clientId, clientSecret: s.google.clientSecret } } : {}),
    ...(s.github ? { github: { clientId: s.github.clientId, clientSecret: s.github.clientSecret } } : {}),
  };
}

/** Builds the provider logout URL: its /v2/logout endpoint, back to our sign in page. */
export function idpLogoutUrl(config: Pick<AppConfig, "auth" | "appUrl">): string | null {
  const idp = config.auth.auth0;
  if (!idp) return null;
  const u = new URL(`https://${idp.domain}/v2/logout`);
  u.searchParams.set("client_id", idp.clientId);
  u.searchParams.set("returnTo", `${config.appUrl.replace(/\/$/, "")}/login`);
  return u.toString();
}
