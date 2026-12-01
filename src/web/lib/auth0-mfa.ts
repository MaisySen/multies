import { api } from "./api";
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

export async function startAuth0MfaEnrollOrStepUp() {
  try {
    const res = await api.post<{ ok: boolean; ticketUrl: string | null; fallbackStepUpUrl: string }>("/account/auth0-mfa/enroll", {});
    if (res.ticketUrl) {
      window.location.assign(res.ticketUrl);
      return;
    }
  } catch {
    // Fall back cleanly to Auth0 PAPE step-up flow if ticket API isn't available or user isn't linked yet.
  }
  await unwrap(authClient.signIn.social({
    provider: "auth0",
    callbackURL: "/app/settings/account?stepup=mfa",
    errorCallbackURL: "/app/settings/account?error=stepup",
  }));
}
