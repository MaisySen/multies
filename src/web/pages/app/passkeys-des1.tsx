/**
 * DES1: Passkeys in Account and security (PASSKEY_DES1). Add one with Face ID, a fingerprint, the device PIN or a
 * security key; see when each was added and last used; rename; remove (needs a sign in from the last 15 minutes).
 * Forgetting a device is safe: the normal sign in always works, and there is no other way around it.
 * Login fix part 1: the same list where people sign in through the identity provider only (as production runs).
 * Passkeys that provider holds for the account are listed under it (and only here), each with its own Remove.
 * - Adding one needs a sign in from the last 15 minutes: shown as a calm "sign in again first" step that comes back
 *   to #passkeys, known up front when this session is already older (components/fresh-sign-in.tsx).
 * - Opened by the phone in a browser signed in as someone else (?account=kept): the section names that account and
 *   offers Add a passkey only once the person chooses to continue as it.
 * - The section is #passkeys on every kind of site, and the page scrolls to it when the address says so.
 */
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, ApiError } from "@/web/lib/api";
import { Button } from "@/web/components/ui/button";
import { IconKey, IconUserCog } from "@/web/components/ui/icon";
import { Skeleton } from "@/web/components/ui/misc";
import { requireText, useDialogs } from "@/web/components/ui/confirm";
import { LoadErrorInline } from "@/web/components/load-error-t1g";
import { timeAgo } from "@/web/lib/format";
import { addPasskey, passkeyMessage, passkeysSupported, wasCancelled } from "@/web/lib/passkeys-des1";
import { qk, useMe } from "@/web/lib/queries";
import { Section } from "./settings";
import { isProviderPasskey, type Auth0AuthMethodView, type Auth0MfaState } from "@/web/lib/auth0-mfa";
import { accountWasKept, signOutToUseAnotherAccount, withoutAccountKept } from "@/web/lib/account-kept";
import { providerOnlySite, useSessionIsOld } from "@/web/lib/fresh-sign-in";
import { FreshSignInStep } from "@/web/components/fresh-sign-in";
import { ProviderStepUpNotice } from "@/web/components/provider-step-up";
import { useResetOnRestore } from "@/web/lib/page-show";

interface Passkey { id: string; name: string; createdAt: string; lastUsedAt: string | null; device: string }
const KEY = ["passkeys-des1"] as const;
const RETURN_HERE = "/app/settings/account#passkeys";

export function PasskeysSection() {
  const qc = useQueryClient();
  const me = useMe();
  const loc = useLocation();
  const navigate = useNavigate();
  // Provider passkeys are listed here wherever the two-step section shows the provider (security.tsx).
  const providerShown = !!me.data?.mfa?.auth0Managed && (!me.data?.mfa?.localPasswordEnabled || me.data?.session?.loginMethod === "auth0");
  const auth0Mfa = useQuery({
    queryKey: ["auth0-mfa"],
    enabled: providerShown,
    queryFn: () => api.get<Auth0MfaState>("/account/auth0-mfa"),
  });
  const list = useQuery({
    queryKey: KEY,
    queryFn: async () => (await api.get<{ passkeys: Passkey[] }>("/passkeys")).passkeys,
  });
  const [adding, setAdding] = useState(false);
  const [needsSignIn, setNeedsSignIn] = useState<"add" | "remove" | null>(null);
  const [stepUpFor, setStepUpFor] = useState<string | null>(null);
  const [kept, setKept] = useState(() => typeof window !== "undefined" && accountWasKept(window.location.search));
  const [switching, setSwitching] = useState(false);
  const [switchFailed, setSwitchFailed] = useState(false);
  useResetOnRestore(() => { setSwitching(false); setAdding(false); }); // back from the sign in with Back: no spinner left
  // Signing out to use another account comes back here still marked, so the page names whichever account is signed
  // in then, until the person confirms it. On provider-only sites the provider's own sign in asks (prompt=login).
  const switchAccount = async () => {
    setSwitching(true);
    setSwitchFailed(false);
    try { await signOutToUseAnotherAccount({ keepMark: true, viaProvider: providerOnlySite(me.data) }); }
    catch { setSwitchFailed(true); setSwitching(false); }
  };
  const { confirm, prompt, dialogs } = useDialogs();
  const supported = passkeysSupported();
  const sessionOld = useSessionIsOld(supported);
  const freshStep = needsSignIn !== null || sessionOld === true;
  // A passkey can be what lifts (or brings back) the two-step wall, so /me is read again with the list.
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: KEY }), qc.invalidateQueries({ queryKey: qk.me })]);

  // The phone opens /app/settings/account#passkeys: once this section (and its list) has drawn, bring it into view.
  const scrolledFor = useRef<string | null>(null);
  useEffect(() => {
    const settled = !list.isPending && !(providerShown && auth0Mfa.isPending);
    if (loc.hash !== "#passkeys" || !settled || scrolledFor.current === loc.key) return;
    scrolledFor.current = loc.key;
    requestAnimationFrame(() => document.getElementById("passkeys")?.scrollIntoView({ block: "start" }));
  }, [loc.hash, loc.key, list.isPending, providerShown, auth0Mfa.isPending]);

  const removeAuth0Passkey = useMutation({
    mutationFn: (id: string) => api.del(`/account/auth0-mfa/${encodeURIComponent(id)}`),
    onSuccess: () => {
      setStepUpFor(null);
      toast.success("Passkey removed");
      void qc.invalidateQueries({ queryKey: ["auth0-mfa"] });
      void qc.invalidateQueries({ queryKey: qk.me });
    },
    onError: (e: unknown, id) => {
      // The provider wants its own two-step first: offered as a button, never a redirect by itself.
      if (e instanceof ApiError && e.code === "step_up_required") { setStepUpFor(id); return; }
      toast.error(e instanceof Error ? e.message : "Could not remove that passkey");
    },
  });

  const rename = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => api.patch(`/passkeys/${id}`, { name }),
    onSuccess: () => { toast.success("Passkey renamed"); void refresh(); },
    onError: (e) => toast.error(passkeyMessage(e, "Could not rename it. Try again.")),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/passkeys/${id}`),
    onSuccess: () => { toast.success("Passkey removed"); void refresh(); },
    onError: (e) => {
      if (e instanceof ApiError && e.code === "reauth_required") { setNeedsSignIn("remove"); return; }
      toast.error(passkeyMessage(e, "Could not remove it. Try again."));
    },
  });

  const add = async () => {
    setAdding(true);
    try {
      await addPasskey();
      toast.success("Passkey added. Next time, sign in with Face ID, your fingerprint or your device PIN.");
      await refresh();
    } catch (err) {
      if (err instanceof ApiError && err.code === "reauth_required") setNeedsSignIn("add");
      else if (!wasCancelled(err)) toast.error(passkeyMessage(err, "That passkey could not be added. Try again."));
    } finally { setAdding(false); }
  };

  const continueHere = () => {
    setKept(false);
    navigate(withoutAccountKept(loc), { replace: true });
  };

  /** The confirm for removing a Multies passkey: the last one says what that means, in words true for any workspace. */
  const removeWords = (count: number) => {
    if (count > 1) return "You will not be able to sign in with it any more. You can always sign in the normal way.";
    if (me.data?.mfa?.passkeyOnly) return "This is your last passkey, and this workspace accepts only a passkey as its second step. After removing it you'll need to add one again before you can get back in.";
    return "This is your last passkey. If your workspace asks for a second step when you sign in, you'll need to add a passkey or another second step again to get back in.";
  };

  const email = me.data?.user.email ?? "";
  return (
    <Section id="passkeys" title="Passkeys" description="Sign in with Face ID, your fingerprint, your device PIN or a security key. No password to type, and nothing anyone can phish.">
      <div data-testid="passkeys-des1">
        {kept && email && (
          <div role="status" className="mb-4 space-y-3 rounded-xl border border-warn/25 bg-warn-soft p-4 text-sm" data-testid="passkeys-account-kept">
            <div className="flex items-start gap-2.5">
              <IconUserCog className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden />
              <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                This browser is signed in as <span className="font-medium">{email}</span>, so a passkey you add here goes to that account. If you meant another account, sign out first.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" loading={switching} onClick={() => void switchAccount()}>Sign out and use another account</Button>
              <Button size="sm" variant="ghost" className="max-w-full !whitespace-normal text-left" onClick={continueHere}>Continue as {email}</Button>
            </div>
            {switchFailed && <p role="alert" className="text-[13px] text-bad">Couldn't start signing in. You're still signed in as {email}. Try again.</p>}
          </div>
        )}
        {list.isPending ? (
          <div className="space-y-2" role="status" aria-busy="true" aria-label="Loading passkeys"><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /></div>
        ) : list.isError ? (
          <LoadErrorInline onRetry={() => void list.refetch()} />
        ) : list.data.length === 0 ? (
          <div className="flex flex-col items-start gap-3 rounded-xl bg-fill/50 p-4 sm:flex-row sm:items-center" data-testid="passkeys-empty">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-brand-soft text-brand-hover" aria-hidden><IconKey className="h-5 w-5" /></span>
            <p className="min-w-0 flex-1 text-sm text-muted">No passkeys yet. Add one on this device and you can sign in with a glance or a touch.</p>
          </div>
        ) : (
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line" aria-label="Your passkeys">
            {list.data.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-3 px-4 py-3" data-testid="passkey-row">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-fill text-muted" aria-hidden><IconKey className="h-4 w-4" /></span>
                <div className="min-w-[12rem] flex-1">
                  <p className="truncate text-sm font-medium">{p.name}</p>
                  <p className="text-xs text-muted">{p.device} · added {timeAgo(p.createdAt)} · {p.lastUsedAt ? `last used ${timeAgo(p.lastUsedAt)}` : "not used yet"}</p>
                </div>
                <div className="flex shrink-0 gap-1 max-sm:-my-1 max-sm:pl-9">
                  <Button variant="ghost" size="sm" aria-label={`Rename ${p.name}`} onClick={async () => {
                    const name = await prompt({ title: "Rename passkey", label: "Name", initial: p.name, validate: requireText("a name") });
                    if (name) rename.mutate({ id: p.id, name });
                  }}>Rename</Button>
                  <Button variant="ghost" size="sm" className="text-bad hover:text-bad" aria-label={`Remove ${p.name}`} onClick={async () => {
                    if (await confirm({ title: `Remove ${p.name}?`, description: removeWords(list.data.length), confirmLabel: "Remove" })) remove.mutate(p.id);
                  }}>Remove</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {!kept && (
          <div className="mt-4 flex flex-wrap items-center gap-3">
            {!supported ? (
              <p className="text-sm text-muted">This browser cannot make passkeys. Try a recent Safari, Chrome, Edge or Firefox.</p>
            ) : freshStep ? (
              <FreshSignInStep returnTo={RETURN_HERE} purpose={needsSignIn === "remove" ? "remove" : "add"} className="w-full" />
            ) : (
              <Button onClick={() => void add()} loading={adding} data-testid="passkey-add"><IconKey className="h-4 w-4" aria-hidden />Add a passkey</Button>
            )}
          </div>
        )}
      </div>
      {providerShown && <ProviderPasskeys state={auth0Mfa} stepUpFor={stepUpFor} removing={removeAuth0Passkey.isPending ? removeAuth0Passkey.variables ?? null : null}
        onRemove={async (p) => {
          const label = p.name || "this passkey";
          if (await confirm({ title: `Remove ${label}?`, description: "You will not be able to sign in with it any more. You can still sign in the normal way.", confirmLabel: "Remove" })) removeAuth0Passkey.mutate(p.id);
        }} />}
      {dialogs}
    </Section>
  );
}

/**
 * Passkeys the identity provider holds for this account (listed only when there are some). Kept apart from the
 * Multies list above, with the provider's own Remove (which may ask for its two-step check first, as a button).
 */
function ProviderPasskeys({ state, removing, stepUpFor, onRemove }: { state: UseQueryResult<Auth0MfaState>; removing: string | null; stepUpFor: string | null; onRemove: (p: Auth0AuthMethodView) => void }) {
  if (state.isPending) return null;
  if (state.isError) {
    return (
      <p className="mt-5 text-sm text-muted" data-testid="provider-passkeys-error">
        Couldn't check for passkeys saved with your sign-in provider.{" "}
        <button type="button" className="font-medium text-fg underline underline-offset-2 hover:opacity-80" onClick={() => void state.refetch()}>Try again</button>
      </p>
    );
  }
  const passkeys = (state.data.methods ?? []).filter((m) => m.confirmed !== false && isProviderPasskey(m));
  if (passkeys.length === 0) return null;
  const waiting = passkeys.find((p) => p.id === stepUpFor);
  return (
    <div className="mt-6" data-testid="provider-passkeys">
      <h3 className="text-sm font-medium">Saved with your sign-in provider</h3>
      <p className="mt-0.5 text-xs text-muted">These work when you sign in through your sign-in provider.</p>
      <ul className="mt-3 divide-y divide-line overflow-hidden rounded-xl border border-line" aria-label="Passkeys saved with your sign-in provider">
        {passkeys.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-3 px-4 py-3" data-testid="provider-passkey-row">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-fill text-muted" aria-hidden><IconKey className="h-4 w-4" /></span>
            <div className="min-w-[12rem] flex-1">
              <p className="truncate text-sm font-medium">{p.name || "Passkey"}</p>
              <p className="text-xs text-muted">{p.lastUsedAt ? `Last used ${timeAgo(p.lastUsedAt)}` : p.createdAt ? `Added ${timeAgo(p.createdAt)}` : "Not used yet"}</p>
            </div>
            {state.data.managementConfigured && (
              <Button variant="ghost" size="sm" className="text-bad hover:text-bad max-sm:-my-1 max-sm:ml-9" aria-label={`Remove ${p.name || "passkey"} from your sign-in provider`}
                loading={removing === p.id} disabled={removing !== null} onClick={() => onRemove(p)}>Remove</Button>
            )}
          </li>
        ))}
      </ul>
      {waiting && <ProviderStepUpNotice what={waiting.name || "this passkey"} className="mt-3" />}
    </div>
  );
}
