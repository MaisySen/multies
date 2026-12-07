/**
 * DES1: Passkeys in Account and security (PASSKEY_DES1). Add one with Face ID, a fingerprint, the device PIN or a
 * security key; see when each was added and last used; rename; remove (needs a sign in from the last 15 minutes).
 * Forgetting a device is safe: the normal sign in always works, and there is no other way around it.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, ApiError } from "@/web/lib/api";
import { Button } from "@/web/components/ui/button";
import { IconKey } from "@/web/components/ui/icon";
import { Skeleton } from "@/web/components/ui/misc";
import { requireText, useDialogs } from "@/web/components/ui/confirm";
import { LoadErrorInline } from "@/web/components/load-error-t1g";
import { timeAgo } from "@/web/lib/format";
import { addPasskey, passkeyMessage, passkeysSupported, wasCancelled } from "@/web/lib/passkeys-des1";
import { qk, useMe } from "@/web/lib/queries";
import { Section } from "./settings";
import { startAuth0MfaEnrollOrStepUp, type Auth0MfaState } from "@/web/lib/auth0-mfa";

interface Passkey { id: string; name: string; createdAt: string; lastUsedAt: string | null; device: string }
const KEY = ["passkeys-des1"] as const;
const AUTH0_PASSKEY_TYPES = new Set(["passkey", "webauthn-roaming", "webauthn-platform", "webauthn", "fido", "fido2"]);

export function PasskeysSection() {
  const qc = useQueryClient();
  const me = useMe();
  const auth0Only = !!me.data?.mfa?.auth0Managed && !me.data?.mfa?.localPasswordEnabled;
  const auth0Mfa = useQuery({
    queryKey: ["auth0-mfa"],
    enabled: auth0Only,
    queryFn: () => api.get<Auth0MfaState>("/account/auth0-mfa"),
  });
  const list = useQuery({
    queryKey: KEY,
    enabled: !auth0Only,
    queryFn: async () => (await api.get<{ passkeys: Passkey[] }>("/passkeys")).passkeys,
  });
  const [adding, setAdding] = useState(false);
  const { confirm, prompt, dialogs } = useDialogs();
  const supported = passkeysSupported();
  const refresh = () => qc.invalidateQueries({ queryKey: KEY });

  const removeAuth0Passkey = useMutation({
    mutationFn: (id: string) => api.del(`/account/auth0-mfa/${encodeURIComponent(id)}`),
    onSuccess: () => {
      toast.success("Passkey removed");
      void qc.invalidateQueries({ queryKey: ["auth0-mfa"] });
      void qc.invalidateQueries({ queryKey: qk.me });
    },
    onError: (e: unknown) => {
      if (e instanceof ApiError && e.code === "step_up_required") {
        toast.info("Confirming two-step sign-in before removing that passkey...");
        void startAuth0MfaEnrollOrStepUp();
        return;
      }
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
    onError: (e) => toast.error(e instanceof ApiError && e.code === "reauth_required" ? "For your safety, sign out and sign in again, then remove it." : passkeyMessage(e, "Could not remove it. Try again.")),
  });

  if (auth0Only) {
    const auth0Passkeys = (auth0Mfa.data?.methods ?? []).filter(
      (m) => m.confirmed !== false && AUTH0_PASSKEY_TYPES.has(m.type.toLowerCase()),
    );
    return (
      <Section title="Passkeys" description="Passkeys are managed in your sign-in provider security settings so they count across sign-ins.">
        {dialogs}
        {auth0Mfa.isPending ? <Skeleton className="h-14 max-w-md" /> : auth0Mfa.isError ? <LoadErrorInline onRetry={auth0Mfa.refetch} /> : (
          <div className="max-w-md space-y-3" data-testid="auth0-passkeys-section">
            {auth0Passkeys.length > 0 ? (
              <div className="divide-y divide-line rounded-lg border border-line bg-surface">
                {auth0Passkeys.map((p) => (
                  <div key={p.id} className="flex items-center gap-3 px-3 py-2.5">
                    <IconKey className="h-4 w-4 shrink-0 text-muted" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-fg">{p.name || "Passkey"}</div>
                      <div className="text-xs text-muted">
                        {p.lastUsedAt ? `Used ${timeAgo(p.lastUsedAt)}` : p.createdAt ? `Added ${timeAgo(p.createdAt)}` : p.type}
                      </div>
                    </div>
                    {auth0Mfa.data?.managementConfigured && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-bad hover:text-bad"
                        aria-label={`Remove ${p.name || "passkey"}`}
                        loading={removeAuth0Passkey.isPending && removeAuth0Passkey.variables === p.id}
                        disabled={removeAuth0Passkey.isPending}
                        onClick={async () => {
                          const label = p.name || "this passkey";
                          if (await confirm({
                            title: `Remove ${label}?`,
                            description: "You will not be able to sign in with it any more. You can still sign in the normal way.",
                            confirmLabel: "Remove",
                          })) {
                            removeAuth0Passkey.mutate(p.id);
                          }
                        }}
                      >
                        Remove
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted">No passkeys are enrolled yet on your sign-in account.</p>
            )}
            <Button size="sm" onClick={() => void startAuth0MfaEnrollOrStepUp()}>
              <IconKey className="h-4 w-4" aria-hidden />Manage passkeys in sign-in security
            </Button>
          </div>
        )}
      </Section>
    );
  }

  const add = async () => {
    setAdding(true);
    try {
      await addPasskey();
      toast.success("Passkey added. Next time, sign in with Face ID, your fingerprint or your device PIN.");
      await refresh();
    } catch (err) {
      if (!wasCancelled(err)) toast.error(passkeyMessage(err, "That passkey could not be added. Try again."));
    } finally { setAdding(false); }
  };

  return (
    <Section id="passkeys" title="Passkeys" description="Sign in with Face ID, your fingerprint, your device PIN or a security key. No password to type, and nothing anyone can phish.">
      <div data-testid="passkeys-des1">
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
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{p.name}</p>
                  <p className="text-xs text-muted">{p.device} · added {timeAgo(p.createdAt)} · {p.lastUsedAt ? `last used ${timeAgo(p.lastUsedAt)}` : "not used yet"}</p>
                </div>
                <div className="flex shrink-0 gap-1">
                  <Button variant="ghost" size="sm" aria-label={`Rename ${p.name}`} onClick={async () => {
                    const name = await prompt({ title: "Rename passkey", label: "Name", initial: p.name, validate: requireText("a name") });
                    if (name) rename.mutate({ id: p.id, name });
                  }}>Rename</Button>
                  <Button variant="ghost" size="sm" className="text-bad hover:text-bad" aria-label={`Remove ${p.name}`} onClick={async () => {
                    if (await confirm({ title: `Remove ${p.name}?`, description: "You will not be able to sign in with it any more. You can always sign in the normal way.", confirmLabel: "Remove" })) remove.mutate(p.id);
                  }}>Remove</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-4 flex flex-wrap items-center gap-3">
          {supported ? (
            <Button onClick={() => void add()} loading={adding} data-testid="passkey-add"><IconKey className="h-4 w-4" aria-hidden />Add a passkey</Button>
          ) : (
            <p className="text-sm text-muted">This browser cannot make passkeys. Try a recent Safari, Chrome, Edge or Firefox.</p>
          )}
        </div>
      </div>
      {dialogs}
    </Section>
  );
}
