import { api, ApiError } from "./api";
import { authClient, unwrap } from "./auth-client";

export interface Auth0AuthMethodView {
  id: string;
  type: string;
  name?: string;
  confirmed?: boolean;
  createdAt?: string;
  lastUsedAt?: string;
}

export interface Auth0MfaState {
  managed: boolean;
  linked: boolean;
  managementConfigured: boolean;
  enrolled: boolean;
  passkeyEnrolled: boolean;
  methods: Auth0AuthMethodView[];
  sessionMfaVerified: boolean;
  stepUpFresh: boolean;
}

/** Method types the provider uses for passkeys and security keys (listed under Passkeys, not under two-step). */
const PROVIDER_PASSKEY_TYPES = new Set(["passkey", "webauthn-roaming", "webauthn-platform", "webauthn", "fido", "fido2"]);
export function isProviderPasskey(m: Pick<Auth0AuthMethodView, "type">): boolean {
  const t = m.type.toLowerCase();
  return PROVIDER_PASSKEY_TYPES.has(t) || t.includes("webauthn") || t.includes("passkey") || t.includes("fido");
}

/**
 * The provider's plain two-step check (no enrolment ticket): its sign in asks for the second step and comes back to
 * Account and security with ?stepup=mfa, or ?error=stepup when it didn't finish. Only ever started by a press.
 */
export async function startAuth0StepUp() {
  await unwrap(authClient.signIn.social({
    provider: "auth0",
    callbackURL: "/app/settings/account?stepup=mfa",
    errorCallbackURL: "/app/settings/account?error=stepup",
  }));
}

export async function startAuth0MfaEnrollOrStepUp() {
  try {
    const res = await api.post<{ ok: boolean; ticketUrl: string | null; fallbackStepUpUrl: string }>("/account/auth0-mfa/enroll", {});
    if (res.ticketUrl) {
      window.location.assign(res.ticketUrl);
      return;
    }
  } catch (e) {
    // Adding a method needs a recent sign in: the caller shows that step (components/fresh-sign-in.tsx) instead.
    if (e instanceof ApiError && e.code === "reauth_required") throw e;
    // Fall back cleanly to Auth0 PAPE step-up flow if ticket API isn't available or user isn't linked yet.
  }
  await startAuth0StepUp();
}
