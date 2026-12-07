import { useState, type FormEvent } from "react";
import { useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { IconKey, IconPlus, IconShieldCheck, IconTrash } from "@/web/components/ui/icon";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { shortDate, timeAgo } from "@/web/lib/format";
import { qk, useMe } from "@/web/lib/queries";
import { Badge, Card, CopyButton, EmptyState, Skeleton, Switch } from "@/web/components/ui/misc";
import { Button } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";
import { ConfirmButton } from "@/web/components/ui/confirm";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { LoadFailure } from "@/web/components/load-error-t1g";
import { UpgradeGate } from "@/web/components/upgrade-gate";
import { cn } from "@/web/lib/cn";
import {
  SSO_VENDOR_PRESETS,
  type ScimMappingView,
  type ScimTokenView,
  type SsoProtocol,
  type SsoProviderView,
  type SsoVendor,
} from "@/shared/admin-compliance";
import { hasWorkspacePermission, type WorkspaceRole } from "@/shared/roles";

type TabId = "sso" | "scim";

export function SsoScimPage() {
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const role = (me.data?.organization?.role ?? "member") as WorkspaceRole;
  const canManage = hasWorkspacePermission(role, "security.sso.manage");

  if (me.isPending) {
    return <Card className="p-6"><Skeleton className="h-6 w-48" /><Skeleton className="mt-4 h-24 w-full" /></Card>;
  }
  if (!canManage) {
    return (
      <Card className="p-6">
        <EmptyState
          icon={<IconShieldCheck />}
          title="Owner or security admin access required"
          body="Only the workspace owner or a security admin can configure Enterprise SSO and SCIM 2.0 provisioning."
        />
      </Card>
    );
  }

  const raw = params.get("tab") as TabId | null;
  const tab: TabId = raw === "scim" ? "scim" : "sso";

  return (
    <div className="space-y-5" data-testid="sso-scim-page">
      <div>
        <h2 className="text-base font-semibold text-fg">Enterprise SSO and SCIM 2.0</h2>
        <p className="text-sm text-muted">
          Connect Microsoft Entra ID, Google Workspace, Okta, or custom SAML 2.0 / OIDC identity providers and automate user and group provisioning via SCIM 2.0.
        </p>
      </div>

      <div role="tablist" aria-label="SSO and SCIM sections" className="flex w-full overflow-x-auto rounded-lg bg-fill p-0.5 sm:w-fit">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "sso"}
          onClick={() => setParams({}, { replace: true })}
          data-testid="sso-tab"
          className={cn("min-h-9 rounded-md px-3 py-1.5 text-[13px]", tab === "sso" ? "bg-surface font-medium text-fg shadow-card" : "text-muted hover:text-fg")}
        >
          Single sign-on (SSO)
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "scim"}
          onClick={() => setParams({ tab: "scim" }, { replace: true })}
          data-testid="scim-tab"
          className={cn("min-h-9 rounded-md px-3 py-1.5 text-[13px]", tab === "scim" ? "bg-surface font-medium text-fg shadow-card" : "text-muted hover:text-fg")}
        >
          SCIM 2.0 provisioning
        </button>
      </div>

      {tab === "sso" ? (
        <UpgradeGate feature="sso">
          <SsoProvidersPanel requireSso={!!me.data?.organization?.requireSso} orgId={me.data?.organization?.id ?? ""} />
        </UpgradeGate>
      ) : (
        <UpgradeGate feature="scim">
          <ScimProvisioningPanel />
        </UpgradeGate>
      )}
    </div>
  );
}

function SsoProvidersPanel({ requireSso, orgId }: { requireSso: boolean; orgId: string }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["org", "sso-providers"],
    queryFn: () => api.get<{ providers: SsoProviderView[] }>("/org/sso/providers"),
  });

  const [open, setOpen] = useState(false);
  const [vendor, setVendor] = useState<SsoVendor>("microsoft");
  const [protocol, setProtocol] = useState<SsoProtocol>("oidc");
  const [name, setName] = useState("Microsoft Entra ID");
  const [domainsText, setDomainsText] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [authorizationUrl, setAuthorizationUrl] = useState(SSO_VENDOR_PRESETS.microsoft.authorizationUrl);
  const [tokenUrl, setTokenUrl] = useState(SSO_VENDOR_PRESETS.microsoft.tokenUrl);
  const [userinfoUrl, setUserinfoUrl] = useState(SSO_VENDOR_PRESETS.microsoft.userinfoUrl);
  const [samlSsoUrl, setSamlSsoUrl] = useState("");
  const [samlEntityId, setSamlEntityId] = useState("");
  const [samlCertPem, setSamlCertPem] = useState("");
  const [jitProvisioning, setJitProvisioning] = useState(true);

  const chooseVendor = (v: SsoVendor) => {
    setVendor(v);
    const preset = SSO_VENDOR_PRESETS[v];
    setProtocol(preset.protocol);
    setName(preset.label);
    setAuthorizationUrl(preset.authorizationUrl);
    setTokenUrl(preset.tokenUrl);
    setUserinfoUrl(preset.userinfoUrl);
  };

  const create = useMutation({
    mutationFn: () =>
      api.post("/org/sso/providers", {
        vendor,
        protocol,
        name,
        enabled: true,
        domains: domainsText.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean),
        clientId: protocol === "oidc" ? clientId.trim() : null,
        clientSecret: protocol === "oidc" ? clientSecret.trim() || null : null,
        authorizationUrl: protocol === "oidc" ? authorizationUrl.trim() : null,
        tokenUrl: protocol === "oidc" ? tokenUrl.trim() : null,
        userinfoUrl: protocol === "oidc" ? userinfoUrl.trim() || null : null,
        samlSsoUrl: protocol === "saml" ? samlSsoUrl.trim() : null,
        samlEntityId: protocol === "saml" ? samlEntityId.trim() || null : null,
        samlCertPem: protocol === "saml" ? samlCertPem.trim() || null : null,
        jitProvisioning,
      }),
    onSuccess: () => {
      setOpen(false);
      setClientSecret("");
      toast.success("SSO connection saved");
      void qc.invalidateQueries({ queryKey: ["org", "sso-providers"] });
    },
    onError: showError,
  });

  const toggleEnabled = useMutation({
    mutationFn: (p: SsoProviderView) => api.patch(`/org/sso/providers/${encodeURIComponent(p.id)}`, { enabled: !p.enabled }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["org", "sso-providers"] }),
    onError: showError,
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/org/sso/providers/${encodeURIComponent(id)}`),
    onSuccess: () => { toast.success("SSO provider removed"); void qc.invalidateQueries({ queryKey: ["org", "sso-providers"] }); },
    onError: showError,
  });

  const toggleRequire = useMutation({
    mutationFn: (next: boolean) => api.put("/org/sso", { required: next }),
    onSuccess: (_r, next) => { qc.invalidateQueries({ queryKey: qk.me }); toast.success(next ? "SSO enforced for workspace members" : "SSO is now optional"); },
    onError: showError,
  });

  const origin = typeof window !== "undefined" ? window.location.origin : "https://multies.si";

  return (
    <div className="space-y-5">
      <Card className="flex flex-wrap items-center justify-between gap-3 p-5">
        <div>
          <h3 className="text-sm font-semibold">Require SSO for workspace sign-in</h3>
          <p className="mt-0.5 text-xs text-muted">When turned on, all members sign in via an enabled SSO provider. The workspace owner stays exempt as break-glass.</p>
        </div>
        <Button size="sm" variant={requireSso ? "secondary" : "primary"} loading={toggleRequire.isPending} onClick={() => toggleRequire.mutate(!requireSso)}>
          {requireSso ? "Disable enforcement" : "Require SSO"}
        </Button>
      </Card>

      <Card className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold">Identity providers</h3>
            <p className="text-xs text-muted">SAML SP Metadata: <code className="text-[11px]">{origin}/api/sso/metadata/{orgId}</code></p>
          </div>
          <Button size="sm" onClick={() => setOpen(true)} data-testid="add-sso-provider-btn">
            <IconPlus className="h-4 w-4" />
            Add SSO connection
          </Button>
        </div>

        {q.isPending ? (
          <Skeleton className="mt-4 h-20 w-full" />
        ) : q.isError ? (
          <LoadFailure error={q.error} onRetry={() => void q.refetch()} block />
        ) : !q.data.providers.length ? (
          <div className="mt-4">
            <p className="text-xs text-muted">No SSO connections configured yet. Start with a preset:</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {(["microsoft", "google", "okta", "custom"] as SsoVendor[]).map((v) => (
                <Button key={v} size="sm" variant="secondary" onClick={() => { chooseVendor(v); setOpen(true); }}>
                  {SSO_VENDOR_PRESETS[v].label}
                </Button>
              ))}
            </div>
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            {q.data.providers.map((p) => (
              <div key={p.id} className="rounded-lg border border-line p-3.5 text-xs space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-fg">{p.name}</span>
                    <Badge>{p.protocol.toUpperCase()}</Badge>
                    <Badge tone={p.enabled ? "ok" : "neutral"}>{p.enabled ? "Enabled" : "Paused"}</Badge>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button size="sm" variant="secondary" disabled={toggleEnabled.isPending} loading={toggleEnabled.isPending && toggleEnabled.variables?.id === p.id} onClick={() => toggleEnabled.mutate(p)}>{p.enabled ? "Disable" : "Enable"}</Button>
                    <ConfirmButton
                      size="sm"
                      variant="secondary"
                      title={`Delete ${p.name}?`}
                      armedLabel="Delete?"
                      onConfirm={() => remove.mutate(p.id)}
                    >
                      <IconTrash className="h-3.5 w-3.5" />
                    </ConfirmButton>
                  </div>
                </div>
                <div className="text-muted">Domains: {p.domains.length ? p.domains.join(", ") : "Any workspace member"} · JIT: {p.jitProvisioning ? "On" : "Off"}</div>
                <div className="flex flex-wrap items-center gap-2 rounded bg-fill px-2.5 py-1.5 font-mono text-[11px]">
                  <span className="truncate">{p.protocol === "oidc" ? p.oidcCallbackUrl : p.samlAcsUrl}</span>
                  <CopyButton value={p.protocol === "oidc" ? p.oidcCallbackUrl : p.samlAcsUrl} label={p.protocol === "oidc" ? "Copy callback" : "Copy ACS URL"} />
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Configure Enterprise SSO"
        description="Bind company email domains so employees sign in cleanly through your identity provider."
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button loading={create.isPending} disabled={!name.trim()} onClick={() => create.mutate()}>Save SSO provider</Button>
          </>
        }
      >
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <div className="flex flex-wrap gap-1.5">
            {(["microsoft", "google", "okta", "custom"] as SsoVendor[]).map((v) => (
              <button key={v} type="button" onClick={() => chooseVendor(v)} className={cn("rounded-md border px-2.5 py-1 text-xs", vendor === v ? "border-brand bg-brand-soft font-medium text-fg" : "border-line text-muted")}>
                {SSO_VENDOR_PRESETS[v].label}
              </button>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Connection name">{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} required />}</Field>
            <Field label="Protocol">
              {(p) => (
                <Select {...p} value={protocol} onChange={(e) => setProtocol(e.target.value as SsoProtocol)}>
                  <option value="oidc">OIDC (OAuth 2.0)</option>
                  <option value="saml">SAML 2.0</option>
                </Select>
              )}
            </Field>
          </div>
          <Field label="Email domains (comma separated)">{(p) => <Input {...p} value={domainsText} onChange={(e) => setDomainsText(e.target.value)} placeholder="acme.com, acme.io" />}</Field>

          {protocol === "oidc" ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Client ID">{(p) => <Input {...p} value={clientId} onChange={(e) => setClientId(e.target.value)} required />}</Field>
                <Field label="Client secret">{(p) => <Input {...p} type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} />}</Field>
              </div>
              <Field label="Authorization URL">{(p) => <Input {...p} value={authorizationUrl} onChange={(e) => setAuthorizationUrl(e.target.value)} required />}</Field>
              <Field label="Token URL">{(p) => <Input {...p} value={tokenUrl} onChange={(e) => setTokenUrl(e.target.value)} required />}</Field>
              <Field label="Userinfo URL">{(p) => <Input {...p} value={userinfoUrl} onChange={(e) => setUserinfoUrl(e.target.value)} />}</Field>
            </>
          ) : (
            <>
              <Field label="IdP SSO URL (HTTP-Redirect / POST)">{(p) => <Input {...p} value={samlSsoUrl} onChange={(e) => setSamlSsoUrl(e.target.value)} placeholder="https://idp.company.com/sso/saml" required />}</Field>
              <Field label="IdP Entity ID (optional)">{(p) => <Input {...p} value={samlEntityId} onChange={(e) => setSamlEntityId(e.target.value)} />}</Field>
              <Field label="IdP X.509 certificate PEM">{(p) => <Textarea {...p} rows={3} value={samlCertPem} onChange={(e) => setSamlCertPem(e.target.value)} placeholder="-----BEGIN CERTIFICATE-----" />}</Field>
            </>
          )}

          <Switch checked={jitProvisioning} onChange={setJitProvisioning} label="Just-in-time user provisioning on first SSO login" showLabel />
        </form>
      </Dialog>
    </div>
  );
}

function ScimProvisioningPanel() {
  const qc = useQueryClient();
  const [tokenName, setTokenName] = useState("Okta SCIM Directory");
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);

  const tokensQ = useQuery({
    queryKey: ["org", "scim-tokens"],
    queryFn: () => api.get<{ tokens: ScimTokenView[] }>("/org/scim/tokens"),
  });
  const mappingsQ = useQuery({
    queryKey: ["org", "scim-mappings"],
    queryFn: () => api.get<{ mappings: ScimMappingView[] }>("/org/scim/mappings"),
  });

  const createToken = useMutation({
    mutationFn: (e: FormEvent) => {
      e.preventDefault();
      return api.post<{ token: ScimTokenView; secret: string }>("/org/scim/tokens", { name: tokenName.trim() });
    },
    onSuccess: (res) => {
      setCreatedSecret(res.secret);
      toast.success("SCIM bearer token created");
      void qc.invalidateQueries({ queryKey: ["org", "scim-tokens"] });
    },
    onError: showError,
  });

  const revoke = useMutation({
    mutationFn: (id: string) => api.del(`/org/scim/tokens/${encodeURIComponent(id)}`),
    onSuccess: () => { toast.success("SCIM token revoked"); void qc.invalidateQueries({ queryKey: ["org", "scim-tokens"] }); },
    onError: showError,
  });

  const scimEndpoint = typeof window !== "undefined" ? `${window.location.origin}/api/scim/v2` : "https://multies.si/api/scim/v2";

  return (
    <div className="space-y-5">
      <Card className="p-5 space-y-3">
        <div className="flex items-center gap-2">
          <IconKey className="h-4 w-4 text-brand-hover" />
          <h3 className="text-sm font-semibold">SCIM 2.0 Base URL</h3>
        </div>
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-fill px-3 py-2 font-mono text-xs">
          <span className="flex-1 truncate">{scimEndpoint}</span>
          <CopyButton value={scimEndpoint} label="Copy endpoint" />
        </div>
        <form className="flex flex-wrap items-end gap-2 pt-2" onSubmit={(e) => createToken.mutate(e)}>
          <Field label="New SCIM token label" className="min-w-[14rem] flex-1">
            {(p) => <Input {...p} value={tokenName} onChange={(e) => setTokenName(e.target.value)} required />}
          </Field>
          <Button type="submit" loading={createToken.isPending} disabled={!tokenName.trim()}>Generate bearer token</Button>
        </form>
        {createdSecret && (
          <div className="rounded-lg border border-ok/30 bg-ok-soft p-3 text-xs">
            <div className="font-medium text-fg">Copy this SCIM bearer token now. It is never shown again:</div>
            <div className="mt-1.5 flex items-center gap-2 font-mono">
              <span className="truncate">{createdSecret}</span>
              <CopyButton value={createdSecret} label="Copy secret" />
            </div>
          </div>
        )}
      </Card>

      <Card className="p-5">
        <h3 className="text-sm font-semibold">Bearer tokens</h3>
        {tokensQ.isPending ? (
          <Skeleton className="mt-3 h-16 w-full" />
        ) : tokensQ.isError ? (
          <LoadFailure error={tokensQ.error} onRetry={() => void tokensQ.refetch()} block />
        ) : !tokensQ.data.tokens.length ? (
          <p className="mt-2 text-xs text-muted">No SCIM tokens generated yet.</p>
        ) : (
          <div className="mt-3 divide-y divide-line text-xs">
            {tokensQ.data.tokens.map((t) => (
              <div key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div>
                  <div className="font-medium text-fg">
                    {t.name} <code className="text-muted">{t.tokenPrefix}...</code> {t.revokedAt ? <Badge tone="bad">Revoked</Badge> : <Badge tone="ok">Active</Badge>}
                  </div>
                  <div className="text-subtle">
                    Created {shortDate(t.createdAt)}{t.lastUsedAt ? ` · Last used ${timeAgo(t.lastUsedAt)}` : ""}
                  </div>
                </div>
                {!t.revokedAt && (
                  <Button size="sm" variant="secondary" disabled={revoke.isPending} onClick={() => revoke.mutate(t.id)}>Revoke</Button>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card className="p-5">
        <h3 className="text-sm font-semibold">Synced SCIM identities and groups</h3>
        {mappingsQ.isPending ? (
          <Skeleton className="mt-3 h-16 w-full" />
        ) : mappingsQ.isError ? (
          <LoadFailure error={mappingsQ.error} onRetry={() => void mappingsQ.refetch()} block />
        ) : !mappingsQ.data.mappings.length ? (
          <p className="mt-2 text-xs text-muted">No users or groups synced via SCIM yet.</p>
        ) : (
          <div className="mt-3 divide-y divide-line text-xs">
            {mappingsQ.data.mappings.map((m) => (
              <div key={`${m.resourceType}:${m.externalId}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div>
                  <Badge>{m.resourceType}</Badge> <span className="font-mono text-fg">{m.externalId}</span> {"->"} <span className="font-mono text-muted">{m.internalId}</span>
                </div>
                <Badge tone={m.active ? "ok" : "warn"}>{m.active ? "Active" : "Suspended"}</Badge>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
