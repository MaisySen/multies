import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconCheckCircle, IconDownload, IconKey, IconLaptop, IconLogOut, IconMailWarning, IconShieldCheck, IconSmartphone } from "@/web/components/ui/icon";
import { toast } from "sonner";
import { showError } from "@/web/lib/show-error";
import { ApiError, api } from "@/web/lib/api";
import { authClient, unwrap } from "@/web/lib/auth-client";
import { describeUserAgent } from "@/shared/user-agent";
import { qk, useConfig, useMe } from "@/web/lib/queries";
import { Badge, CopyButton, Skeleton } from "@/web/components/ui/misc";
import { Button, ButtonLink } from "@/web/components/ui/button";
import { useDialogs } from "@/web/components/ui/confirm";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input } from "@/web/components/ui/input";
import { QrCode } from "@/web/components/qr";
import { timeAgo } from "@/web/lib/format";
import { AccountSection, Section } from "./settings";
import { BlockedPeople } from "./work/report-sheet-r35"; // R35
import { LoadErrorInline } from "@/web/components/load-error-t1g";
import { PasskeysSection } from "./passkeys-des1"; // DES1
import { isProviderPasskey, startAuth0MfaEnrollOrStepUp, startAuth0StepUp, type Auth0AuthMethodView, type Auth0MfaState } from "@/web/lib/auth0-mfa";
import { ProviderStepUpNotice } from "@/web/components/provider-step-up"; // login fix: step up offered as a button
import { FreshSignInStep } from "@/web/components/fresh-sign-in"; // login fix: adding a method needs a recent sign in
import { TwoStepReturn } from "@/web/components/two-step-return"; // login fix: back from the provider's setup
import { forgetTwoStepReturn } from "@/web/lib/two-step-return";

/** Privacy rights (APP 12, GDPR Articles 15 and 20): a copy of everything held about you. */
function YourDataSection() {
  return (
    <Section title="Your data" description="Download a copy of what Multies holds about you: profile, sign-in methods, devices, workspaces and your activity, as JSON. To delete your account, use Delete account above.">
      <div className="flex flex-wrap items-center gap-3">
        <a href="/api/account/export" download className="inline-flex h-8 max-sm:h-11 items-center gap-1.5 rounded-md border border-line px-3 text-sm font-medium hover:bg-hover">
          <IconDownload className="h-4 w-4" aria-hidden />Download my data
        </a>
        <a href="/privacy" className="inline-flex items-center text-sm text-muted hover:text-fg hover:underline max-sm:min-h-11">Privacy policy</a>
      </div>
    </Section>
  );
}

/** Security state comes from the session: verified email, 2FA, login method, and password presence. */
const useSecurity = () => {
  const me = useMe();
  return {
    isPending: me.isPending,
    refetch: me.refetch,
    data: me.data
      ? {
          emailVerified: me.data.user.emailVerified,
          twoFactor: { enabled: me.data.user.twoFactor },
          loginMethod: me.data.session?.loginMethod,
          hasLocalPassword: me.data.hasPassword === true,
        }
      : undefined,
  };
};

export function AccountSettings() {
  const config = useConfig(); // DES1: passkeys only while PASSKEY_DES1 is on
  const blocked = !!useMe().data?.mfa?.blocked; // MPLAT-23: chat blocks can't be read past the two-step wall
  return (
    <div className="space-y-6">
      <TwoStepReturn />
      <ProfileSection />
      <AccountSection />
      <TwoFactorSection />
      {config.data?.passkeyDes1 && <PasskeysSection />}
      <DevicesSection />
      {config.data?.mnetDeviceBridge && <Section title="Mnet device approvals" description="Review or revoke access to your Mnet device list. Start a new approval from Mnet on the computer you want to connect.">
        <ButtonLink variant="secondary" to="/mnet/devices"><IconLaptop className="h-4 w-4" aria-hidden />Manage Mnet approvals</ButtonLink>
      </Section>}
      <YourDataSection />
      {/* R35 (Apple 1.2): Privacy, the people you blocked in chat, with Unblock. MPLAT-23: shown once past the two-step wall. */}
      {!blocked && <Section title="Blocked people" description="People you block can't message you, and you won't see their messages in any workspace. They aren't told.">
        <BlockedPeople />
      </Section>}
    </div>
  );
}

function ProfileSection() {
  const me = useMe();
  const sec = useSecurity();
  const config = useConfig();
  const qc = useQueryClient();
  const [name, setName] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => unwrap(authClient.updateUser({ name: name ?? undefined })),
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.me }); setName(null); toast.success("Name updated"); },
    onError: (e) => showError(e),
  });
  const resend = useMutation({
    mutationFn: () => unwrap(authClient.sendVerificationEmail({ email: me.data!.user.email, callbackURL: "/email-verified" })),
    onSuccess: () => {
      if (config.data?.outboundEnabled !== false) toast.success("Check your inbox", { description: `We sent a link to ${me.data?.user.email}.` });
      else toast("Email delivery isn't connected yet", { description: "Verification emails go out once an email provider is configured." });
    },
    onError: (e) => showError(e),
  });
  const value = name ?? me.data?.user.name ?? "";
  return (
    <Section title="Profile" description="How you appear to your team.">
      <form className="max-w-md space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label="Name">{(p) => <Input {...p} value={value} onChange={(e) => setName(e.target.value)} autoComplete="name" />}</Field>
        <div className="space-y-1.5">
          <div className="text-[13px] font-medium text-fg/90">Email</div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm">{me.data?.user.email}</span>
            {sec.isPending ? <Skeleton className="h-5 w-16" /> : sec.data?.emailVerified
              ? <Badge tone="ok"><IconCheckCircle className="h-3 w-3" />Verified</Badge>
              : <Badge tone="warn"><IconMailWarning className="h-3 w-3" />Not verified</Badge>}
          </div>
          {sec.data && !sec.data.emailVerified && (
            <p className="text-xs text-subtle">
              {config.data?.outboundEnabled === false ? "Verification emails go out once email delivery is connected. " : "Didn't get the email? "}
              <button type="button" className="font-medium text-brand-hover hover:underline disabled:opacity-50" disabled={resend.isPending} onClick={() => resend.mutate()}>Send a new link</button>
            </p>
          )}
        </div>
        {name !== null && name !== me.data?.user.name && <Button type="submit" variant="secondary" loading={save.isPending} disabled={!value.trim()}>Save name</Button>}
      </form>
    </Section>
  );
}

function RecoveryCodes({ codes }: { codes: string[] }) {
  const text = codes.join("\n");
  const download = () => {
    const url = URL.createObjectURL(new Blob([`Multies backup codes\nEach code works once.\n\n${text}\n`], { type: "text/plain" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: "multies-backup-codes.txt" });
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div>
      <ul className="grid grid-cols-2 gap-2 rounded-lg border border-line bg-surface p-4 font-mono text-sm" data-testid="recovery-codes">
        {codes.map((c) => <li key={c} className="tabular-nums">{c}</li>)}
      </ul>
      <div className="mt-3 flex gap-2">
        <CopyButton value={text} label="Copy all" />
        <button type="button" onClick={download} className="inline-flex h-7 items-center gap-1.5 rounded-md border border-line bg-elevated px-2 text-xs text-muted hover:border-line-strong hover:text-fg"><IconDownload className="h-3.5 w-3.5" />Download</button>
      </div>
      <p className="mt-3 text-xs text-subtle">Keep these somewhere safe, like a password manager. Each one signs you in once if you lose your phone. They won't be shown again.</p>
    </div>
  );
}

const AUTH0_MFA_KEY = ["auth0-mfa"] as const;

function auth0MethodLabel(m: Auth0AuthMethodView): string {
  const t = m.type.toLowerCase();
  if (m.name) return m.name;
  if (t.includes("webauthn") || t.includes("passkey") || t.includes("fido")) return "Passkey or security key";
  if (t === "totp") return "Authenticator app";
  if (t === "recovery-code") return "Recovery codes";
  if (t === "sms" || t === "phone") return "SMS code";
  if (t === "email") return "Email code";
  return m.type;
}

function TwoFactorSection() {
  const sec = useSecurity();
  const me = useMe();
  const config = useConfig();
  const qc = useQueryClient();
  const auth0Only = !!me.data?.mfa?.auth0Managed && !me.data?.mfa?.localPasswordEnabled;
  const isAuth0 = sec.data?.loginMethod === "auth0" || auth0Only;
  const auth0Mfa = useQuery({
    queryKey: AUTH0_MFA_KEY,
    enabled: !sec.isPending && isAuth0,
    queryFn: () => api.get<Auth0MfaState>("/account/auth0-mfa"),
  });
  const [setup, setSetup] = useState<{ uri: string; secret: string; backupCodes: string[] } | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [pwFor, setPwFor] = useState<"enable" | "disable" | "regenerate" | null>(null);
  const [password, setPassword] = useState("");
  const [busyAuth0, setBusyAuth0] = useState(false);
  const [stepUpFor, setStepUpFor] = useState<string | null>(null); // a method the provider wants its two-step for first
  const [needsSignIn, setNeedsSignIn] = useState(false); // adding a method needs a sign in from the last 15 minutes
  const { confirm, dialogs } = useDialogs();

  // Started here, not from the two-step wall: the wall's remembered page (if any) is not offered when they come back.
  const startStepUp = async () => {
    forgetTwoStepReturn();
    setBusyAuth0(true);
    try {
      await startAuth0StepUp();
    } catch (e) {
      showError(e as Error);
      setBusyAuth0(false);
    }
  };

  const startEnroll = async () => {
    forgetTwoStepReturn();
    setBusyAuth0(true);
    try {
      await startAuth0MfaEnrollOrStepUp();
    } catch (e) {
      if (e instanceof ApiError && e.code === "reauth_required") setNeedsSignIn(true);
      else showError(e as Error);
      setBusyAuth0(false);
    }
  };

  const removeAuth0Method = useMutation({
    mutationFn: (methodId: string) => api.del<{ ok: boolean }>(`/account/auth0-mfa/${encodeURIComponent(methodId)}`),
    onSuccess: () => {
      setStepUpFor(null);
      toast.success("Authentication method removed");
      void qc.invalidateQueries({ queryKey: AUTH0_MFA_KEY });
      void qc.invalidateQueries({ queryKey: qk.me });
    },
    onError: (e: unknown, methodId) => {
      // The provider wants its own two-step first: offered as a button (ProviderStepUpNotice), never a redirect by itself.
      if (e instanceof ApiError && e.code === "step_up_required") { setStepUpFor(methodId); return; }
      showError(e as Error);
    },
  });

  const done = () => { setPwFor(null); setPassword(""); qc.invalidateQueries({ queryKey: qk.me }); };
  const withPassword = useMutation({
    mutationFn: async () => {
      if (pwFor === "enable") {
        const r = await unwrap(authClient.twoFactor.enable({ password }));
        if (r.method !== "totp") throw new ApiError(500, "unexpected", "Two-factor setup returned an unexpected response.");
        setSetup({ uri: r.totpURI, secret: new URL(r.totpURI).searchParams.get("secret") ?? "", backupCodes: r.backupCodes });
        setCode("");
      } else if (pwFor === "disable") {
        await unwrap(authClient.twoFactor.disable({ password }));
        toast.success("Two-factor authentication is off");
      } else {
        setCodes((await unwrap(authClient.twoFactor.generateBackupCodes({ password }))).backupCodes);
      }
    },
    onSuccess: done,
  });
  const verify = useMutation({
    mutationFn: () => unwrap(authClient.twoFactor.verifyTotp({ code: code.replace(/\s/g, "") })),
    onSuccess: () => { setCodes(setup!.backupCodes); setSetup(null); qc.invalidateQueries({ queryKey: qk.me }); },
  });
  // Back from signing in again for this section (#two-step): bring it into view once the provider's answer is in.
  const loc = useLocation();
  const scrolledFor = useRef<string | null>(null);
  useEffect(() => {
    if (loc.hash !== "#two-step" || sec.isPending || (isAuth0 && auth0Mfa.isPending) || scrolledFor.current === loc.key) return;
    scrolledFor.current = loc.key;
    requestAnimationFrame(() => document.getElementById("two-step")?.scrollIntoView({ block: "start" }));
  }, [loc.hash, loc.key, sec.isPending, isAuth0, auth0Mfa.isPending]);
  const tf = sec.data?.twoFactor;
  const hasLocalPassword = sec.data?.hasLocalPassword === true;
  const a0 = auth0Mfa.data;
  // Passkeys the provider holds are listed once, under Passkeys (passkeys-des1.tsx), when that section is on.
  const a0Methods = (a0?.methods ?? []).filter((m) => m.confirmed !== false && !(config.data?.passkeyDes1 && isProviderPasskey(m)));
  const waiting = a0Methods.find((m) => m.id === stepUpFor);
  return (
    <Section id="two-step" title="Two-factor authentication" description={isAuth0 ? "Your sign-in provider manages two-step for this session." : "Manage two-step for Multies password sign-ins."}>
      {dialogs}
      {!sec.isPending && isAuth0 && (
        <div className="mb-3 max-w-md space-y-3 rounded-lg border border-line bg-surface p-3" data-testid="auth0-two-step-status">
          <div className="flex items-start gap-3">
            <IconShieldCheck className={`mt-0.5 h-5 w-5 ${a0?.enrolled || a0?.sessionMfaVerified ? "text-ok" : "text-muted"}`} aria-hidden="true" />
            <div className="min-w-0 flex-1 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-fg">Sign-in provider</span>
                {a0 && (
                  <Badge tone={a0.enrolled || a0.sessionMfaVerified ? "ok" : "neutral"}>
                    {a0.enrolled || a0.sessionMfaVerified ? "Two-step on" : a0.managementConfigured ? "No two-step method enrolled" : "Enrollment not available"}
                  </Badge>
                )}
              </div>
              <p className="mt-0.5 text-muted">
                {a0?.enrolled || a0?.sessionMfaVerified
                  ? "Your sign-in provider protects your account with two-step verification."
                  : a0 && !a0.managementConfigured
                    ? "Your provider manages two-step. Multies cannot verify enrollment status for this account."
                    : config.data?.passkeyDes1
                    ? "Set up an authenticator app with your sign-in provider, or add a passkey under Passkeys below."
                    : "Set up an authenticator app with your sign-in provider to protect your account."}
              </p>
            </div>
          </div>
          {a0Methods.length > 0 && (
            <div className="divide-y divide-line rounded-md border border-line bg-bg/50">
              {a0Methods.map((m) => (
                <div key={m.id} className="flex items-center gap-2 px-2.5 py-2 text-xs">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-fg">{auth0MethodLabel(m)}</div>
                    <div className="text-muted">
                      {m.lastUsedAt ? `Used ${timeAgo(m.lastUsedAt)}` : m.createdAt ? `Added ${timeAgo(m.createdAt)}` : m.type}
                    </div>
                  </div>
                  {a0?.managementConfigured && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-bad hover:text-bad"
                      aria-label={`Remove ${auth0MethodLabel(m)}`}
                      loading={removeAuth0Method.isPending && removeAuth0Method.variables === m.id}
                      disabled={removeAuth0Method.isPending}
                      onClick={async () => {
                        const label = auth0MethodLabel(m);
                        if (await confirm({
                          title: `Remove ${label}?`,
                          description: "You will no longer be able to use this method for two-step verification.",
                          confirmLabel: "Remove",
                        })) {
                          removeAuth0Method.mutate(m.id);
                        }
                      }}
                    >
                      Remove
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
          {waiting && <ProviderStepUpNotice what={auth0MethodLabel(waiting).toLowerCase() === "authenticator app" ? "your authenticator app" : auth0MethodLabel(waiting)} />}
          {needsSignIn && <FreshSignInStep returnTo="/app/settings/account#two-step" testId="two-step-fresh-sign-in" />}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" loading={busyAuth0} onClick={startEnroll}>
              <IconShieldCheck className="h-4 w-4" aria-hidden />
              {a0?.enrolled ? "Add two-step method" : "Set up two-step"}
            </Button>
            <Button size="sm" variant="secondary" loading={busyAuth0} onClick={startStepUp}>
              Verify two-step now
            </Button>
          </div>
        </div>
      )}
      {sec.isPending ? <Skeleton className="h-16 max-w-md" /> : sec.data ? auth0Only ? null : hasLocalPassword ? tf?.enabled ? (
        <div className="max-w-md space-y-4">
          <div className="flex items-start gap-3 rounded-lg border border-ok/20 bg-ok-soft p-3">
            <IconShieldCheck className="mt-0.5 h-5 w-5 text-ok" />
            <div className="text-sm"><div className="font-medium text-fg">Multies two-step is on</div>
              <div className="text-muted">Multies password sign-ins ask for a code from your authenticator app.</div></div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setPwFor("regenerate")}><IconKey className="h-4 w-4" />New backup codes</Button>
            <Button variant="ghost" onClick={() => setPwFor("disable")}>Turn off</Button>
          </div>
        </div>
      ) : (
        <div className="max-w-md">
          <p className="text-sm text-muted">Multies two-step is off. This does not change any protection managed by your sign-in provider.</p>
          <Button className="mt-4" onClick={() => setPwFor("enable")}><IconShieldCheck className="h-4 w-4" />Set up two-factor</Button>
        </div>
      ) : !isAuth0 && (
        <p className="text-sm text-muted">You do not have a Multies password. Any separate two-step protection is managed by your sign-in provider.</p>
      ) : (
        <LoadErrorInline onRetry={sec.refetch} />
      )}

      <Dialog open={!!setup} onClose={() => setSetup(null)} title="Set up two-factor authentication" description="Scan the code with your authenticator app, then enter the 6-digit code it shows."
        footer={<><Button variant="secondary" onClick={() => setSetup(null)}>Cancel</Button><Button loading={verify.isPending} disabled={code.replace(/\s/g, "").length !== 6} onClick={() => verify.mutate()}>Turn on</Button></>}>
        {setup && (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); verify.mutate(); }}>
            <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
              <QrCode value={setup.uri} label="QR code for your authenticator app" />
              <div className="min-w-0 text-sm">
                <p className="text-muted">Can't scan? Enter this key instead:</p>
                <code className="mt-1.5 block break-all rounded-md border border-line bg-surface px-2 py-1.5 font-mono text-xs" data-testid="totp-secret">{setup.secret.match(/.{1,4}/g)?.join(" ")}</code>
                <CopyButton value={setup.secret} label="Copy key" className="mt-2" />
              </div>
            </div>
            <Field label="6-digit code" error={verify.error ? (verify.error instanceof ApiError ? verify.error.message : "Something went wrong. Please try again.") : undefined}>
              {(p) => <Input {...p} inputMode="numeric" autoComplete="one-time-code" maxLength={7} value={code} onChange={(e) => setCode(e.target.value)} placeholder="123 456" className="font-mono tracking-widest" autoFocus />}
            </Field>
          </form>
        )}
      </Dialog>

      <Dialog open={!!codes} onClose={() => setCodes(null)} title="Save your backup codes" footer={<Button onClick={() => setCodes(null)}>I've saved them</Button>}>
        {codes && <RecoveryCodes codes={codes} />}
      </Dialog>

      <Dialog open={!!pwFor} onClose={() => setPwFor(null)}
        title={pwFor === "disable" ? "Turn off two-factor?" : pwFor === "enable" ? "Set up two-factor" : "Generate new backup codes?"}
        description={pwFor === "disable" ? "Your account will be protected by your password only." : pwFor === "enable" ? "Confirm your password to start." : "Your old backup codes stop working."}
        footer={<><Button variant="secondary" onClick={() => setPwFor(null)}>Cancel</Button><Button variant={pwFor === "disable" ? "danger" : "primary"} loading={withPassword.isPending} disabled={!password} onClick={() => withPassword.mutate()}>{pwFor === "disable" ? "Turn off" : "Continue"}</Button></>}>
        <form onSubmit={(e) => { e.preventDefault(); if (password) withPassword.mutate(); }}>
          <Field label="Your password" error={withPassword.error ? (withPassword.error instanceof ApiError ? withPassword.error.message : "Something went wrong. Please try again.") : undefined}>
            {(p) => <Input {...p} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />}
          </Field>
        </form>
      </Dialog>
    </Section>
  );
}

/** POL2 (HQ MB-345): from /api/account/sessions; no session token ever reaches the page. */
interface SessionRow { id: string; current: boolean; ipAddress?: string | null; userAgent?: string | null; createdAt: string | Date; updatedAt: string | Date }

function DevicesSection() {
  const qc = useQueryClient();
  const { confirm, dialogs } = useDialogs();
  const sessions = useQuery({ queryKey: ["sessions"], queryFn: async () => (await api.get<{ sessions: SessionRow[] }>("/account/sessions")).sessions });
  const revoke = useMutation({
    mutationFn: (id: string) => api.post(`/account/sessions/${encodeURIComponent(id)}/revoke`, {}),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["sessions"] }); toast.success("Signed out that device"); },
    onError: (e) => showError(e),
  });
  const revokeAll = useMutation({
    mutationFn: () => unwrap(authClient.revokeOtherSessions()),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["sessions"] }); toast.success("Signed out everywhere else"); },
    onError: (e) => showError(e),
  });
  const [expanded, setExpanded] = useState(false);
  const rows = (sessions.data ?? [])
    .map((s) => ({ ...s, device: describeUserAgent(s.userAgent) }))
    .sort((a, b) => Number(b.current) - Number(a.current) || new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  const others = rows.filter((s) => !s.current).length;
  return (
    <Section title="Devices" description="Where you're signed in. Sessions end after 30 days without activity.">
      {dialogs}
      {sessions.isPending ? <Skeleton className="h-24" /> : sessions.isError ? (
        // R73 (MB-272): a failed read said nothing at all before; now it says so and offers a retry.
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line px-3.5 py-3 text-sm" data-testid="devices-error">
          <LoadErrorInline className="flex-1" onRetry={() => sessions.refetch()} />
        </div>
      ) : (
        <>
          <ul id="signed-in-devices" className="divide-y divide-line border-y border-line" aria-label="Signed-in devices">
            {(expanded ? rows : rows.slice(0, 5)).map((s, index) => (
              <li key={s.id} className="flex items-center gap-3 px-3.5 py-3">
                <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-line bg-elevated text-muted">{s.device.mobile ? <IconSmartphone className="h-4 w-4" /> : <IconLaptop className="h-4 w-4" />}</div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-sm font-medium">{s.device.browser} on {s.device.os}{s.current && <Badge tone="ok">This device</Badge>}</div>
                  <div id={`device-details-${index}`} className="break-words text-xs text-muted">{s.ipAddress || "Unknown IP"} · signed in {timeAgo(String(s.createdAt))} · active {timeAgo(String(s.updatedAt))}</div>
                </div>
                {!s.current && <Button size="sm" variant="ghost" loading={revoke.isPending && revoke.variables === s.id} onClick={() => revoke.mutate(s.id)} aria-label={`Sign out ${s.device.browser} on ${s.device.os}, session ${index + 1} of ${rows.length}`} aria-describedby={`device-details-${index}`}><IconLogOut className="h-3.5 w-3.5" />Sign out</Button>}
              </li>
            ))}
          </ul>
          {rows.length > 5 && (
            <div className="mt-3">
              <Button size="sm" variant="secondary" aria-controls="signed-in-devices" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                {expanded ? "Show fewer sessions" : `Show all ${rows.length} sessions`}
              </Button>
            </div>
          )}
          {others > 0 && (
            <Button
              className="mt-3"
              variant="secondary"
              size="sm"
              loading={revokeAll.isPending}
              disabled={revokeAll.isPending}
              onClick={async () => {
                if (await confirm({
                  title: "Sign out all other devices?",
                  description: `This will end ${others === 1 ? "1 other session" : `${others} other sessions`}. Those devices will need to sign in again.`,
                  confirmLabel: "Sign out others",
                })) {
                  revokeAll.mutate();
                }
              }}
            >
              Sign out all other devices
            </Button>
          )}
        </>
      )}
    </Section>
  );
}
