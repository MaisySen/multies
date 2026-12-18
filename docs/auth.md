# Authentication

Multies has two kinds of callers, and each has one way in:

- **People** sign in through the identity provider (Auth0, OIDC). Its Universal Login is the one
  sign in and sign up page on the web and in the mobile app.
- **Agents and scripts** use personal API keys and MCP tokens. They never use the identity provider.

Better Auth owns the Multies session for people in both cases. Decision record: [ADR 0007](adr/0007-auth0-identity-provider.md).

## Code map

Everything lives in `src/server/auth/`:

| File | What it does |
| --- | --- |
| `options.ts` | Better Auth options: database, session, rate limits, hooks (lockout, audit log of security events), plugins |
| `config.ts` | `authMode()`: is the identity provider on, is the password form on, is mobile exchange on |
| `providers.ts` | The identity provider as an OIDC client (PKCE, discovery, ID token checks), direct social providers for self host, the provider logout URL |
| `session.ts` | Cookie attributes, session lifetime, login method, the in-memory rate limit store |
| `linking.ts` | Linking a provider sign in to an existing account by verified email |
| `tokens.ts` | ID token verification against the provider's JWKS (lazy loaded, cached per isolate) |
| `mobile.ts` | `POST /api/auth/mobile/exchange` and `GET /api/auth/logout/idp` |
| `guards.ts` | `requireAuth`, `requireAdmin`, `requirePlatformAdmin` used by every route that acts for a person |

API keys and MCP tokens: `src/server/services/developer/api-keys.ts`, checked in `routes/v1.ts` and `routes/mcp*.ts`.

## Web sign in

```mermaid
sequenceDiagram
  participant B as Browser
  participant M as Multies (Worker)
  participant I as Identity provider
  B->>M: POST /api/auth/sign-in/social {provider: auth0}
  M-->>B: authorize URL (state, nonce, code_challenge S256), state cookie
  B->>I: GET /authorize?... (Universal Login: password, code, passkey, social, MFA)
  I-->>B: 302 /api/auth/callback/auth0?code&state
  B->>M: GET /api/auth/callback/auth0
  M->>I: POST /oauth/token (code, code_verifier, client secret)
  I-->>M: id_token
  M->>M: verify signature (JWKS), iss, aud, exp, nonce; link or create user
  M-->>B: 302 /app + HttpOnly session cookie
```

- The callback path is `/api/auth/callback/auth0` on every host.
- "Create account" sends `screen_hint=signup`, so the provider opens its sign up screen.
- Sign out ends the Multies session (`POST /api/auth/sign-out`), then the browser goes to
  `/api/auth/logout/idp`, which redirects to the provider's `/v2/logout` with `returnTo=<APP_URL>/login`.

## Mobile sign in

```mermaid
sequenceDiagram
  participant A as App
  participant I as Identity provider
  participant M as Multies
  A->>I: system browser /authorize (Native client, PKCE S256, state, nonce)
  I-->>A: mymail://auth/callback?code&state
  A->>I: POST /oauth/token (code, code_verifier, no secret)
  I-->>A: id_token
  A->>M: POST /api/auth/mobile/exchange {idToken, nonce}
  M->>M: verify against JWKS: iss, aud (native or web client), exp, nonce, email_verified
  M-->>A: Multies session cookie (kept in SecureStore)
```

The app keeps only the Multies session cookie, in the device's secure storage. Provider tokens are
dropped after the exchange.

## Existing accounts

On first sign in through the provider, Multies looks for an account with the same email:

- The provider must say the email is verified. No provider is trusted by name. The tenant's
  post login Action also refuses password accounts until they confirm their email.
- If the existing account's own email was confirmed, the provider account is linked and the person
  lands in the same workspace.
- If it was never confirmed, the provider has just proved who owns the address: the account is linked,
  marked verified, and its password and other sessions are removed, so whoever registered that address
  without owning it loses access.

## The password form (`AUTH_LOCAL_PASSWORD`)

| Deployment | Default | Password form, reset, verification |
| --- | --- | --- |
| Identity provider configured (cloud) | off | Handled by Universal Login |
| No identity provider (self host, Node, Stalwart) | on | The app's own forms and emails |

`AUTH_LOCAL_PASSWORD=on` keeps both side by side; `off` without an identity provider is ignored so a
deployment can never lock itself out. Local passwords are hashed with PBKDF2-SHA256 at 100,000
iterations, the most Cloudflare Workers allows in its WebCrypto; the stored format records the
parameters so they can be raised. That is acceptable because cloud accounts use the provider's
password storage once the form is off.

## Sessions, cookies and limits

- Session cookie: HttpOnly, Secure in production, SameSite=Lax, prefix `mymail`. 30 day lifetime,
  rolled forward once a day, revocable from Account and security. Sensitive changes need a sign in
  from the last 15 minutes.
- Auth rate limits are counted in memory per Worker isolate, with no database write per request. The
  account lockout and the provider's own brute force protection hold across isolates.
- Client addresses (rate limits, the audit log, Better Auth's limits and session IP) follow one rule
  (`clientIp` in src/server/middleware.ts). On Workers: `CF-Connecting-IP` only. On Node (self host):
  `CF-Connecting-IP`, `X-Real-IP` or `X-Forwarded-For` only with `TRUST_PROXY=true` (behind your own proxy),
  otherwise the connection's own address, so a client can't name its address.
- Workspaces can require single sign on; owners keep password access as the break glass account.

## Two-step sign in

The identity provider proves who someone is. Multies decides whether they also need a second step, after
sign in (`guards.ts`, `admin-mfa.ts`):

- **The workspace decides.** Its Security policy (`mfaScope`: off, admins or everyone, with grace days, and
  "passkeys only", `requirePasskey`) applies on every deployment. Setting any of these needs the plan feature
  `enforced_mfa`, which is Enterprise (`src/shared/plan-features.ts`).
- **The deployment can add a rule.** `ADMIN_MFA_REQUIRED=on` (or `true`, `1`) asks every workspace owner and
  admin for two-step. The 7 day grace runs from `ADMIN_MFA_ROLLOUT_AT` (default 2026-11-30) or from when they
  joined, whichever is later. Unset, empty or any other value means off. `wrangler.toml` sets neither.
- **What counts:** a Multies passkey, Multies' own two-step (`users.two_factor_enabled`), or an authenticator
  or passkey the identity provider reports, either in this sign in's `amr` (web callback and phone exchange
  alike) or in the enrolment hint saved for the person (`auth0_mfa_enrolled:<userId>`, `auth0-mfa.ts`). From
  the provider's list of methods only a real second factor counts: an authenticator app, push, phone or text
  message, or a security key or passkey. A password, an email or confirmed email, or a recovery code on its own
  does not; an unknown type does not count and is logged by its type name only. This is on purpose for the
  provider's email factor too: a code emailed by the provider is not taken as proof that a second factor is set up.
  A sign in whose token says `mfa` does count, whichever factor was used, so it saves "set up" until the next
  lookup, and that saved "set up" counts for all of that person's sessions, not only the one that signed in. Someone
  whose only provider factor is email may therefore pass in every session until the next lookup, then have to sign
  in again with the code in their other sessions once it corrects the saved hint. A
  "passkeys only" workspace accepts a passkey only, and `GET /api/account/me` then says `mfa.passkeyOnly`, so
  the apps offer nothing else. The phone's App Lock never counts, because the server can't check it.
- **While it is not met** after the grace period, the API answers 403 `mfa_required`, except Account,
  `/api/passkeys`, `/api/auth` and `/api/two-factor`, which are the way out, and the two removals signing
  out makes: `DELETE /api/push/devices/:token` and `DELETE /api/push/web` (each removes only the caller's own).
- **The provider's hint.** It is saved after a sign in with a second factor, or after a successful Auth0
  Management API check (when the API is configured): a guard check under a rule that applies, or a visit to
  Account and security (`GET /api/account/auth0-mfa`). It is trusted for 5 minutes. For someone the wall blocks,
  a "not set up" is trusted for 20 seconds, and starting a setup (`POST /api/account/auth0-mfa/enroll`) marks it
  for a fresh look, so finishing the setup at the provider is seen within seconds. One lookup per person runs at a
  time: parallel requests on one server share it, and across servers the window is first claimed in the database
  with a conditional update, so the provider is asked once per window whatever it answers (a failed lookup keeps
  the claim, and the next window asks again); the other requests use the saved hint meanwhile. A claim, a failure or
  a fresh look write only the hint's timestamps, so they never overwrite what a sign in or a lookup saved. A lookup's
  answer (the hint, and the method list with it) is saved as of when the lookup started, and only if no lookup that
  started later saved one meanwhile, so a slower, older answer never overwrites a newer one; a lookup's answer can
  still turn a sign in's "set up" back to "not set up" when the provider had none at the time it was asked. So a
  lookup that started before a two-step sign in can briefly mark the person's other sessions as not set up: the
  session that did the two-step keeps working, and the others are checked again within about 20 seconds. Nothing is saved for
  an account that no longer exists, and deleting an account removes the hint, the saved method list and every
  session's proof (`forgetAuth0Data`). With
  the Management API configured, a hint saved under the earlier rule (which counted a password) is looked up again
  at the next check and counts for nothing until a lookup saves it again, neither for the wall nor in Workspace
  Security, even while the provider can't answer. The ways through stay open: a sign in with the provider's code,
  or signing in again and adding a passkey. An authenticator the provider has that Multies has never seen does not
  count until one of these happens.

**Multies passkeys work alongside the identity provider.** `/api/passkeys` works on deployments that sign in
only through Auth0 (it used to refuse there with `idp_managed_passkeys`). The passkey belongs to Multies
(rpId is the `APP_URL` host), and signing in with it opens a Multies session without Auth0.

- Adding any passkey, the first one included, needs a sign in from the last 15 minutes. It is checked when the
  challenge is taken and again when the passkey is saved; otherwise the answer is 403 `reauth_required`. A
  passkey outlives the session that added it, so an old or stolen session must not be able to add one. A blocked
  person signs out, signs in again (web or phone), then adds it. Removing a passkey needs the same.
- Setting up an authenticator at the provider (`POST /api/account/auth0-mfa/enroll`) needs the same recent sign in.
  Starting a setup and removing a method each call Auth0, so together they are limited per person to
  `AUTH0_MFA_CHANGES_PER_10MIN` (default 10) in 10 minutes, counted in the database; past it the answer is the
  normal 429 `rate_limited` with `retry-after` and `details.retryAfterSeconds`.
- Every passkey added or removed is emailed to the account's address, if it is confirmed (account security
  mail): what kind of passkey (synced, a security key, or kept on one device; never the name whoever added it
  chose), the time, the IP address it came from (or that it couldn't be seen), and a link to Account and security.
- Operator accounts keep the console's stricter rule (`two_factor_required`, docs/runbooks/operator-console.md).

**Someone's account is compromised.** Blocking them in Auth0, or resetting their Auth0 password, does not stop a
Multies passkey: it signs in without Auth0. Ban the account in the operator console (a banned account's passkey
is refused), or sign them out everywhere and remove their passkeys with `removePasskeys: true` on
`POST /api/console/users/:id/sessions/revoke-all`. That needs the operator's recent sign in (as ban and delete
do), is audited in the console and in the person's workspace activity log (`passkeys.removed_by_operator`), and
emails the person. The console page doesn't offer it yet. See docs/runbooks/incident-response.md.

"Sign in again" means a new Multies session. A normal sign in sends no `prompt` or `max_age`, so the provider may
let someone through on its own remembered sign in without asking for the password. The 15 minute rule stops a
stolen or old Multies session, not someone using a browser where the person is still signed in to the provider.

## Agents: API keys and MCP tokens

- Created per workspace in Developer settings, with a scope (read, write or admin) and optionally bound
  to one agent. The full key is shown once; only its hash is stored.
- Sent as `Authorization: Bearer <key>` to `/api/v1` and the MCP endpoint. A key never opens a browser
  session and a browser session never authorises `/api/v1`.

## Configuration

| Variable | Meaning |
| --- | --- |
| `AUTH0_DOMAIN` | Tenant domain. Live and staging use `multies.au.auth0.com` (later `login.multies.si`) |
| `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET` | The Regular Web Application "Multies" (secret: `wrangler secret put`) |
| `AUTH0_NATIVE_CLIENT_ID` | The Native application "Multies Mobile"; turns on `/api/auth/mobile/exchange` |
| `AUTH0_SOCIAL_CONNECTIONS` | Round 25: `google-oauth2,windowslive` shows "Continue with Google" and "Continue with Microsoft" on sign in and sign up (each starts the provider with that connection). Unset: no buttons. See docs/runbooks/social-login.md |
| `AUTH_LOCAL_PASSWORD` | `on` or `off`, see above |
| `TRUST_PROXY` | `true` to believe forwarded client addresses |
| `PASSWORD_BREACH_CHECK` | Breach check for local passwords (only while the password form is on) |
| `ADMIN_MFA_REQUIRED`, `ADMIN_MFA_ROLLOUT_AT` | Two-step for every owner and admin, off unless `on`; see "Two-step sign in" |
| `AUTH0_MFA_CHANGES_PER_10MIN` | Two-step setups started and methods removed at the provider, per person per 10 minutes (default 10) |

The mobile app reads `EXPO_PUBLIC_IDP_DOMAIN` and `EXPO_PUBLIC_IDP_CLIENT_ID`, with the tenant's values
as defaults. Credentials are listed by name in CREDENTIALS (owner email v7), sections "Auth0" and
"Auth0 round 11".

## The previous tenant (dev-s8n2ciq6co7gzsec, US, Free plan)

Live and staging now use `multies.au.auth0.com` (AU). This section describes the previous US tenant. The AU
tenant's MFA policy and post login Actions have not been checked against it.

- Applications: "Multies" (Regular Web), "Multies Mobile" (Native, PKCE, rotating refresh tokens),
  "Multies Management (Tab)" (machine to machine, configuration only).
- Callbacks `/api/auth/callback/auth0`, logout URLs (origin and `/login`) and web origins for
  multies.si, app.multies.si, www.multies.si, both workers.dev hosts, preview.multies.si,
  localhost:5173 and localhost:8792. Mobile: `mymail://auth/callback`.
- Connections: Username-Password (minimum 12 characters with upper, lower and digit, no repeated or
  sequential characters, password history 5, dictionary and personal data checks, brute force
  protection), passkeys on the database connection, passwordless email codes, Google, Apple and GitHub
  on the provider's development keys. Microsoft is created but switched off until it has real keys.
- Attack protection: breached password detection (block and notify), brute force protection,
  suspicious IP throttling, bot detection.
- MFA factors available: authenticator app (OTP), email, security keys, recovery codes. The post login
  Action "Multies login policy" asks for a second factor from anyone who has enrolled one.
- Universal Login: new experience, identifier first, Multies name and A3 logo, accent #0071E3, dark text
  #1D1D1F on #F5F5F7, custom titles "Sign in to Multies" and "Create your Multies account".

## Owner steps

1. **Production social keys.** The provider's development keys show its own consent screens and are
   rate limited. Create OAuth apps in your own Google Cloud, Apple Developer and Microsoft Entra
   accounts, with the callback `https://<tenant domain>/login/callback`, and paste the keys into the
   Google, Apple and Microsoft connections (then switch Microsoft on for both applications).
2. **Custom login domain.** `login.multies.si` needs a verified card on the Auth0 account, even on Free.
   After adding it, add a CNAME in the multies.si zone and set `AUTH0_DOMAIN=login.multies.si`.
3. **Email from Auth0.** Auth0's built in email is for testing. Add an email provider in the tenant
   (Resend works over SMTP) so codes and verification mail come from no-reply@multies.si.
4. **After the trial.** Breached password detection and bot detection are trial features on Free. When
   the trial ends they switch off by themselves; brute force protection, passkeys, MFA and the rest stay.
5. **Turnstile** stays available for the password form on self host (an owner step for its keys).

## Tests

- Unit and integration (`tests/auth-idp.test.ts`): the password flag, the linking rule, ID token checks
  against a mocked JWKS, the authorize redirect with PKCE, state and nonce, the callback with a mocked
  token endpoint, a forged state, linking and takeover, the mobile exchange.
- E2E (`e2e/auth-idp.spec.ts`): a local server with the provider faked in process
  (`e2e/support/idp-server.ts`); the login button goes to the authorize URL and the callback lands
  signed in. Local only.
- Mobile (`__tests__/idp.test.ts`): PKCE values, state checks, the code exchange.
