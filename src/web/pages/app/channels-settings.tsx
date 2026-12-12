/**
 * C1 (chat channels, phase 1): Settings, Channels. The workspace switch, the WhatsApp connect tile (Meta Embedded
 * Signup: the Facebook SDK loads only when someone taps Connect), the test channel on local builds, the connected
 * channels with Disconnect, and today's inbound usage. With no Meta app on the server it is one calm "Coming soon" card.
 * Server: /api/channels/* (contract in src/shared/channels.ts).
 */
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { NotFound } from "@/web/pages/not-found"; // QUAL1
import { useConfig } from "@/web/lib/queries";
import { toast } from "sonner";
import { IconCheckCircle, IconClock, IconLock, IconPlug, IconWarning } from "@/web/components/ui/icon";
import { api, errorMessage } from "@/web/lib/api";
import { cn } from "@/web/lib/cn";
import { num, timeAgo } from "@/web/lib/format";
import { Badge, Card, Skeleton, Switch } from "@/web/components/ui/misc";
import { Button } from "@/web/components/ui/button";
import { ConfirmDialog } from "@/web/components/ui/confirm";
import { QrCode } from "@/web/components/qr";
import { PROVIDER_LABEL, type ChannelSummary, type ChannelsStatus } from "@/shared/channels";
import { ProviderTile, channelsStatusKey, useChannelsStatus } from "./channels-ui";
import { connectErrorCopy, parseSignupMessage } from "@/web/lib/chat-channels";
import { LoadFailure } from "@/web/components/load-error-t1g";

/* ---------- Meta Embedded Signup (v4) ---------- */

interface FbLoginResponse { authResponse?: { code?: string } | null; status?: string }
interface FbSdk {
  init(o: { appId: string; autoLogAppEvents?: boolean; xfbml?: boolean; version: string }): void;
  login(cb: (r: FbLoginResponse) => void, o: Record<string, unknown>): void;
}
declare global { interface Window { FB?: FbSdk; fbAsyncInit?: () => void } }

const SDK_URL = "https://connect.facebook.net/en_US/sdk.js";
let sdkPromise: Promise<FbSdk> | null = null;

/** Loads the Facebook JS SDK once, on demand (never on page load). */
export function loadFacebookSdk(appId: string, version: string, timeoutMs = 15_000): Promise<FbSdk> {
  if (window.FB) { window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version }); return Promise.resolve(window.FB); }
  if (sdkPromise) return sdkPromise;
  sdkPromise = new Promise<FbSdk>((resolve, reject) => {
    const timer = window.setTimeout(() => { sdkPromise = null; reject(new Error("sdk_timeout")); }, timeoutMs);
    window.fbAsyncInit = () => {
      window.clearTimeout(timer);
      window.FB!.init({ appId, autoLogAppEvents: true, xfbml: false, version });
      resolve(window.FB!);
    };
    const s = document.createElement("script");
    s.src = SDK_URL; s.async = true; s.defer = true; s.crossOrigin = "anonymous";
    s.onerror = () => { window.clearTimeout(timer); sdkPromise = null; s.remove(); reject(new Error("sdk_failed")); };
    document.body.appendChild(s);
  });
  return sdkPromise;
}

function useEmbeddedSignup(status: ChannelsStatus | undefined, onConnected: (c: ChannelSummary) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<{ code?: string; ids?: { phoneNumberId: string; wabaId: string; coexistence: boolean }; done?: boolean } | null>(null);

  const finish = async () => {
    const p = pending.current;
    if (!p || p.done || !p.code || !p.ids) return;
    p.done = true;
    try {
      const r = await api.post<{ channel: ChannelSummary }>("/channels/connect", { provider: "whatsapp", code: p.code, wabaId: p.ids.wabaId, phoneNumberId: p.ids.phoneNumberId, coexistence: p.ids.coexistence });
      onConnected(r.channel);
    } catch (e) { setError(errorMessage(e, connectErrorCopy("server"))); }
    finally { setBusy(false); pending.current = null; }
  };

  useEffect(() => {
    const on = (e: MessageEvent) => {
      const ev = parseSignupMessage(e.origin, e.data);
      if (!ev || !pending.current) return;
      if (ev.kind === "finish") { pending.current.ids = { phoneNumberId: ev.phoneNumberId, wabaId: ev.wabaId, coexistence: ev.coexistence }; void finish(); }
      else if (ev.kind === "cancel") { setError(connectErrorCopy("cancelled")); setBusy(false); pending.current = null; }
      else { setError(ev.message ? connectErrorCopy("meta_error", ev.message) : connectErrorCopy("no_number")); setBusy(false); pending.current = null; }
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  });

  const start = async () => {
    const es = status?.embeddedSignup;
    if (!es) return;
    setError(null); setBusy(true);
    pending.current = {};
    let FB: FbSdk;
    try { FB = await loadFacebookSdk(es.appId, es.graphVersion); }
    catch (e) { setError(connectErrorCopy((e as Error).message)); setBusy(false); pending.current = null; return; }
    // Embedded Signup v4: FB.login with the configuration id and a code (not a token) back. The products come from the
    // Facebook Login for Business configuration, so extras is { setup: {} } as in Meta's v4 sample. The code lives
    // about 30 s, so it goes to the server the moment the window message with the number has also arrived.
    FB.login((r) => {
      const code = r.authResponse?.code;
      if (!pending.current) return;
      if (!code) { setError(connectErrorCopy(r.status === "unknown" || !r.authResponse ? "cancelled" : "no_code")); setBusy(false); pending.current = null; return; }
      pending.current.code = code;
      if (pending.current.ids) void finish();
      // The window message usually lands first; give it a moment, then say plainly what is missing.
      else window.setTimeout(() => { if (pending.current && !pending.current.ids && !pending.current.done) { setError(connectErrorCopy("no_number")); setBusy(false); pending.current = null; } }, 8_000);
    }, { config_id: es.configId, response_type: "code", override_default_response_type: true, extras: { setup: {} } });
  };
  return { start, busy, error, clearError: () => setError(null) };
}

/* ---------- The page ---------- */

/** R59: with the server switch off (CHAT_CHANNELS) the pane does not exist. QUAL1 (audit row 29): it says so (the not found page), never General in its place. */
export function ChannelsSettings() {
  const config = useConfig();
  if (config.isPending) return <div className="space-y-4" data-testid="channels-settings"><Skeleton className="h-28 rounded-xl" /></div>;
  if (!config.data?.chatChannels) return <div className="fixed inset-0 z-[80] overflow-y-auto bg-bg" data-testid="channels-not-found"><NotFound embedded /></div>;
  return <ChannelsSettingsPane />;
}

function ChannelsSettingsPane() {
  const qc = useQueryClient();
  const status = useChannelsStatus();
  const s = status.data;
  const setStatus = (next: ChannelsStatus) => qc.setQueryData(channelsStatusKey, next);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["channels"] }); };
  const connected = (c: ChannelSummary) => { toast.success(`${PROVIDER_LABEL[c.provider]} connected: ${c.name}`); refresh(); };
  const signup = useEmbeddedSignup(s, connected);

  const agentToggle = useMutation({
    mutationFn: (agentAutoSend: boolean) => api.put<ChannelsStatus>("/channels/settings", { agentAutoSend }),
    onSuccess: (next) => { setStatus(next); refresh(); toast.success(next.agentAutoSend ? "Agents can send chat replies on their own" : "Agent replies now wait for a person to send them"); },
    onError: (e) => toast.error(errorMessage(e, "Couldn't change the setting. Try again.")),
  });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => api.put<ChannelsStatus>("/channels/settings", { enabled }),
    onSuccess: (next) => { setStatus(next); refresh(); toast.success(next.enabled ? "Chat channels are on" : "Chat channels are off"); },
    onError: (e) => toast.error(errorMessage(e, "Couldn't change the switch. Try again.")),
  });
  const mock = useMutation({
    mutationFn: () => api.post<{ channel: ChannelSummary }>("/channels/connect-mock", { name: "Test channel" }),
    onSuccess: (r) => connected(r.channel),
    onError: (e) => toast.error(errorMessage(e, "Couldn't connect the test channel. Try again.")),
  });

  if (status.isPending) return <div className="space-y-4" data-testid="channels-settings"><Skeleton className="h-28 rounded-xl" /><Skeleton className="h-40 rounded-xl" /></div>;
  if (status.error || !s) return <Card className="p-6" data-testid="channels-settings"><LoadFailure error={status.error} onRetry={() => status.refetch()} /></Card>;

  if (!s.available) {
    return (
      <div data-testid="channels-settings">
        <Card className="overflow-hidden" data-testid="channels-coming-soon">
          <div className="flex flex-col items-center px-6 py-12 text-center">
            <div className="mb-4 flex -space-x-2" aria-hidden>
              <span className="rounded-[11px] ring-2 ring-surface"><ProviderTile provider="whatsapp" size="lg" /></span>
              <span className="rounded-[11px] ring-2 ring-surface"><ProviderTile provider="messenger" size="lg" /></span>
              <span className="rounded-[11px] ring-2 ring-surface"><ProviderTile provider="instagram" size="lg" /></span>
            </div>
            <Badge tone="brand"><IconClock className="h-3 w-3" aria-hidden />Coming soon</Badge>
            <h2 className="mt-3 text-[17px] font-semibold tracking-tight">Chat channels</h2>
            <p className="mt-1.5 max-w-md text-sm leading-relaxed text-muted">WhatsApp, Messenger and Instagram messages will land in your shared inbox. We are finishing setup with Meta.</p>
          </div>
        </Card>
      </div>
    );
  }

  const active = s.channels.filter((c) => c.status !== "disconnected");
  const past = s.channels.filter((c) => c.status === "disconnected");
  const hasWhatsapp = active.some((c) => c.provider === "whatsapp");
  return (
    <div className="space-y-5" data-testid="channels-settings">
      {(s.bridgeAvailable ?? s.available) && <LinkedDeviceBridgeCard status={s} channels={active} onChange={refresh} />}
      <Card>
        <div className="flex items-start gap-4 p-5 md:p-6">
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] font-semibold" id="channels-switch-label">Chat in the shared inbox</h2>
            <p className="mt-1 text-sm leading-relaxed text-muted">Customer chats show next to mail. Your team can assign them, leave notes and make tasks, the same way as email.</p>
            {!s.canManage && <p className="mt-2 inline-flex items-center gap-1.5 text-[13px] text-subtle"><IconLock className="h-3.5 w-3.5" aria-hidden />Only owners and admins can change this.</p>}
          </div>
          <div className="pt-0.5" data-testid="channels-switch">
            <Switch checked={s.enabled} onChange={(v) => toggle.mutate(v)} label="Chat channels in the shared inbox" disabled={!s.canManage || toggle.isPending} />
          </div>
        </div>
        {s.canManage && s.enabled && (
          <div className={cn("flex items-center gap-2 border-t border-line px-5 py-3 text-[13px] md:px-6", s.usage.level === "over" ? "text-bad" : s.usage.level === "near" ? "text-warn" : "text-muted")} data-testid="channels-usage" data-level={s.usage.level}>
            {s.usage.level !== "ok" && <IconWarning className="h-4 w-4 shrink-0" aria-hidden />}
            <span>
              Today: {num(s.usage.today)} of {num(s.usage.softCap)} incoming chat messages.
              {s.usage.level === "near" && " You are close to today's limit."}
              {s.usage.level === "over" && " Over today's limit. New messages are still saved, but photos and files are not copied until tomorrow. Write to us if this keeps happening."}
            </span>
          </div>
        )}
        {s.enabled && (
          <div className="flex items-start gap-4 border-t border-line p-5 md:px-6" data-testid="agent-autosend">
            <div className="min-w-0 flex-1">
              <h3 className="text-[14px] font-medium">Agents may send chat replies without review</h3>
              <p className="mt-1 text-[13px] leading-relaxed text-muted">Off: a reply written by an AI agent waits in the chat as a draft, and anyone on the team sends it with one tap.</p>
            </div>
            <div className="pt-0.5">
              <Switch checked={s.agentAutoSend} onChange={(v) => agentToggle.mutate(v)} label="Agents may send chat replies without review" disabled={!s.canManage || agentToggle.isPending} />
            </div>
          </div>
        )}
      </Card>

      {s.enabled && (
        <section aria-labelledby="channels-add">
          <h2 id="channels-add" className="mb-2 px-1 text-[12.5px] font-medium uppercase tracking-[0.04em] text-subtle">Channels</h2>
          <Card className="divide-y divide-line">
            <div className="flex flex-wrap items-center gap-3 p-4 md:px-5" data-testid="tile-whatsapp">
              <ProviderTile provider="whatsapp" />
              <div className="min-w-0 flex-1">
                <p className="text-[15px] font-medium">WhatsApp</p>
                <p className="text-[13px] text-muted">
                  {s.embeddedSignup
                    ? "A WhatsApp Business number. You sign in with Facebook and pick the number."
                    : s.bridgeManaged
                      ? "Managed linked-device WhatsApp sync is ready above via QR scan or 8-digit code."
                      : !s.canManage
                        ? "A WhatsApp Business number connected by your workspace admin."
                        : "A WhatsApp Business number. Use your bridge above or configure Meta Cloud credentials."}
                </p>
              </div>
              {hasWhatsapp && (
                <Link to="/app/inbox?channel=whatsapp" className="inline-flex h-8 shrink-0 items-center rounded-lg border border-line bg-surface px-3 text-[13px] font-medium hover:bg-hover">
                  Open WhatsApp Inbox
                </Link>
              )}
              {s.canManage && s.embeddedSignup && (
                <Button onClick={() => void signup.start()} loading={signup.busy} variant={hasWhatsapp ? "outline" : "primary"} size="sm" className="max-sm:w-full">
                  <IconPlug className="h-4 w-4" aria-hidden />{hasWhatsapp ? "Connect another number" : "Connect WhatsApp"}
                </Button>
              )}
              {signup.error && <p role="alert" className="basis-full rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad" data-testid="connect-error">{signup.error}</p>}
            </div>
            {s.mock && s.canManage && (
              <div className="flex flex-wrap items-center gap-3 p-4 md:px-5" data-testid="tile-mock">
                <ProviderTile provider="mock" />
                <div className="min-w-0 flex-1">
                  <p className="text-[15px] font-medium">Test channel</p>
                  <p className="text-[13px] text-muted">Only on this test server. Lets you try chats without a real number.</p>
                </div>
                <Button variant="outline" size="sm" onClick={() => mock.mutate()} loading={mock.isPending} className="max-sm:w-full">Connect test channel</Button>
              </div>
            )}
            {(["messenger", "instagram"] as const).map((p) => (
              <div key={p} className="flex items-center gap-3 p-4 md:px-5" data-testid={`tile-${p}`}>
                <span className="opacity-60"><ProviderTile provider={p} /></span>
                <div className="min-w-0 flex-1">
                  <p className="text-[15px] font-medium text-fg/80">{PROVIDER_LABEL[p]}</p>
                  <p className="text-[13px] text-muted">{p === "messenger" ? "Messages to your Facebook Page." : "Direct messages to your Instagram business account."}</p>
                </div>
                <Badge>Coming soon</Badge>
              </div>
            ))}
          </Card>
        </section>
      )}

      {active.length > 0 && <ChannelList title="Connected & pairing" channels={active} canManage={s.canManage} onChange={refresh} />}
      {past.length > 0 && <ChannelList title="Disconnected" channels={past} canManage={false} onChange={refresh} />}
    </div>
  );
}

interface BridgeQrResponse {
  channelId: string;
  leaseEpoch: number;
  healthStatus: string;
  qrToken: string | null;
  qrData: string | null;
  pairingCode: string | null;
  handle: string | null;
}

function LinkedDeviceBridgeCard({ status, channels, onChange }: { status: ChannelsStatus; channels: ChannelSummary[]; onChange: () => void }) {
  const [bridgeUrl, setBridgeUrl] = useState("");
  const [phoneInput, setPhoneInput] = useState("");
  const [pairMode, setPairMode] = useState<"qr" | "phone">("qr");
  const [qrToken, setQrToken] = useState<string | null>(null);
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [secretHint, setSecretHint] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const connectedNotifiedRef = useRef<string | null>(null);
  const linked = channels.find((c) => c.bridgeMode === "linked_device");
  const isPaired = linked?.healthStatus === "connected" || linked?.healthStatus === "ok";

  const qrPoll = useQuery({
    queryKey: ["channels", "bridge", linked?.id ?? "", "qr"],
    queryFn: () => api.get<BridgeQrResponse>(`/channels/bridge/${encodeURIComponent(linked!.id)}/qr`),
    enabled: !!linked && !status.bridgeMock,
    refetchInterval: isPaired ? 30_000 : 3000,
    retry: false,
  });

  useEffect(() => {
    if (linked && qrPoll.data?.healthStatus === "connected" && connectedNotifiedRef.current !== linked.id) {
      connectedNotifiedRef.current = linked.id;
      setQrToken(null);
      setPairingCode(null);
      toast.success("WhatsApp linked and synced.");
      onChange();
    } else if (linked && isPaired && qrPoll.data && qrPoll.data.healthStatus !== "connected" && qrPoll.data.healthStatus !== "ok") {
      connectedNotifiedRef.current = null;
      onChange();
    }
  }, [linked, isPaired, qrPoll.data, onChange]);

  const connect = useMutation({
    mutationFn: (opts: { mock?: boolean; phoneNumber?: string }) =>
      api.post<{ channel: ChannelSummary; qrToken: string; qrData?: string | null; pairingCode?: string | null; bridgeSecret?: string }>(
        "/channels/bridge/connect",
        {
          ...(opts.mock ? { mock: true } : {}),
          ...(!opts.mock && bridgeUrl.trim() ? { bridgeUrl: bridgeUrl.trim() } : {}),
          ...(opts.phoneNumber?.trim() ? { phoneNumber: opts.phoneNumber.trim() } : {}),
        },
      ),
    onSuccess: (r) => {
      setQrToken(r.qrData || r.qrToken);
      if (r.pairingCode) setPairingCode(r.pairingCode);
      setSecretHint(r.bridgeSecret ?? null);
      toast.success("WhatsApp pairing session ready. Link your phone below.");
      onChange();
    },
    onError: (e) => toast.error(errorMessage(e, "Couldn't initialize WhatsApp pairing.")),
  });

  const getCode = useMutation({
    mutationFn: (opts: { channelId: string; phoneNumber: string }) =>
      api.post<{ pairingCode: string }>(`/channels/bridge/${encodeURIComponent(opts.channelId)}/pairing-code`, {
        phoneNumber: opts.phoneNumber,
      }),
    onSuccess: (r) => {
      setPairingCode(r.pairingCode);
      toast.success("8-digit pairing code ready.");
    },
    onError: (e) => toast.error(errorMessage(e, "Couldn't generate pairing code.")),
  });

  const pairMock = useMutation({
    mutationFn: (channelId: string) => api.post("/channels/bridge/mock/pair", { channelId }),
    onSuccess: () => {
      setQrToken(null);
      setPairingCode(null);
      toast.success("Mock WhatsApp phone linked.");
      onChange();
    },
    onError: (e) => toast.error(errorMessage(e, "Couldn't pair mock phone.")),
  });

  const rotateLease = useMutation({
    mutationFn: (channelId: string) => api.post<{ leaseEpoch: number }>(`/channels/bridge/${encodeURIComponent(channelId)}/rotate-lease`, {}),
    onSuccess: (r) => {
      toast.success(`Bridge lease rotated to epoch ${r.leaseEpoch}. Re-pair your device.`);
      onChange();
    },
    onError: (e) => toast.error(errorMessage(e, "Couldn't rotate bridge lease.")),
  });

  const liveQr = qrPoll.data?.qrData || (qrToken && !qrToken.startsWith("qr_") && !qrToken.startsWith("multies-bridge://") ? qrToken : null);
  const activeQr = liveQr || (status.bridgeMock ? (qrPoll.data?.qrToken || qrToken) : null);
  const activeCode = pairingCode || qrPoll.data?.pairingCode || null;
  const showSetup = status.canManage && (!linked || !isPaired);

  const copyCode = async () => {
    if (!activeCode || !navigator.clipboard) return;
    await navigator.clipboard.writeText(activeCode);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <section aria-labelledby="wa-bridge-heading" data-testid="wa-bridge-panel">
      <h2 id="wa-bridge-heading" className="mb-2 px-1 text-[12.5px] font-medium uppercase tracking-[0.04em] text-subtle">
        WhatsApp Setup (Personal or Business)
      </h2>
      <Card className="space-y-4 p-4 md:px-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-[15px] font-medium">WhatsApp Linked Device</p>
              {status.bridgeManaged ? <Badge tone="brand">Managed Sync</Badge> : null}
            </div>
            <p className="text-[13px] text-muted">
              {isPaired && linked
                ? `Paired${linked.handle ? ` as ${linked.handle}` : ""}. Recent chats and live 1:1 or group messages sync straight into your Shared Inbox.`
                : "Link any WhatsApp or WhatsApp Business number in seconds by scanning a QR code or entering an 8-digit phone code."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {linked && (
              <span data-testid="wa-bridge-health">
                <Badge tone={isPaired ? "ok" : "warn"}>
                  {isPaired ? "Paired" : linked.healthStatus === "logged_out" ? "Session logged out" : linked.healthStatus === "reconnecting" ? "Reconnecting..." : linked.healthStatus === "reconnect_required" ? "Reconnect needed" : "Waiting for scan"}
                </Badge>
              </span>
            )}
            {isPaired && (
              <Link to="/app/inbox?channel=whatsapp" className="inline-flex h-8 items-center rounded-lg bg-brand px-3 text-[13px] font-medium text-brand-fg hover:opacity-90">
                Open WhatsApp Inbox
              </Link>
            )}
          </div>
        </div>

        {showSetup && (
          <div className="space-y-3">
            <div className="inline-flex gap-1 rounded-lg bg-fill p-1">
              <button
                type="button"
                onClick={() => setPairMode("qr")}
                className={cn("rounded-md px-3 py-1.5 text-xs font-medium transition-colors", pairMode === "qr" ? "bg-surface text-fg shadow-card" : "text-muted hover:text-fg")}
              >
                Scan QR Code
              </button>
              <button
                type="button"
                onClick={() => setPairMode("phone")}
                className={cn("rounded-md px-3 py-1.5 text-xs font-medium transition-colors", pairMode === "phone" ? "bg-surface text-fg shadow-card" : "text-muted hover:text-fg")}
              >
                8-Digit Phone Code
              </button>
            </div>

            {!linked && !status.bridgeManaged && (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="url"
                  value={bridgeUrl}
                  onChange={(e) => setBridgeUrl(e.target.value)}
                  placeholder="https://your-bridge-host.example.com"
                  className="min-w-[220px] flex-1 rounded-lg border border-line bg-canvas px-3 py-1.5 text-sm"
                  aria-label="Self-hosted WhatsApp bridge URL"
                />
                {pairMode === "qr" && (
                  <Button size="sm" variant="primary" disabled={!bridgeUrl.trim()} loading={connect.isPending} onClick={() => connect.mutate({})}>
                    Connect self-hosted bridge
                  </Button>
                )}
                {status.bridgeMock && (
                  <Button size="sm" variant="outline" loading={connect.isPending} onClick={() => connect.mutate({ mock: true })} data-testid="wa-bridge-connect-mock">
                    Connect mock linked device
                  </Button>
                )}
              </div>
            )}

            {!linked && status.bridgeManaged && pairMode === "qr" && (
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="primary" loading={connect.isPending} onClick={() => connect.mutate({})} data-testid="wa-bridge-connect-managed">
                  Connect WhatsApp (QR Code)
                </Button>
                {status.bridgeMock && (
                  <Button size="sm" variant="outline" loading={connect.isPending} onClick={() => connect.mutate({ mock: true })} data-testid="wa-bridge-connect-mock">
                    Connect mock linked device
                  </Button>
                )}
              </div>
            )}

            {pairMode === "phone" && (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="tel"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  placeholder="+61 412 345 678"
                  className="min-w-[200px] flex-1 rounded-lg border border-line bg-canvas px-3 py-1.5 text-sm"
                  aria-label="WhatsApp phone number"
                />
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!phoneInput.trim() || (!linked && !status.bridgeManaged && !status.bridgeMock && !bridgeUrl.trim())}
                  loading={connect.isPending || getCode.isPending}
                  onClick={() => {
                    if (linked) getCode.mutate({ channelId: linked.id, phoneNumber: phoneInput.trim() });
                    else connect.mutate({ phoneNumber: phoneInput.trim(), ...( !status.bridgeManaged && !bridgeUrl.trim() && status.bridgeMock ? { mock: true } : {} ) });
                  }}
                >
                  Get 8-digit code
                </Button>
              </div>
            )}
          </div>
        )}

        {linked && !isPaired && pairMode === "qr" && (
          <div className="flex flex-wrap items-center gap-4 rounded-xl border border-line bg-canvas p-4" data-testid="wa-bridge-qr">
            {activeQr ? (
              <div className="rounded-xl border border-line bg-white p-2.5 shadow-card">
                <QrCode value={activeQr} size={176} label="WhatsApp linked-device QR code" />
              </div>
            ) : (
              <div className="grid h-[196px] w-[196px] place-items-center rounded-xl border border-line bg-fill text-center text-xs text-muted p-4">
                {qrPoll.isFetching ? "Preparing live WhatsApp QR code..." : "Tap Refresh QR to load a fresh code."}
              </div>
            )}
            <div className="min-w-[200px] flex-1 space-y-1.5 text-xs text-muted">
              <p className="text-sm font-semibold text-fg">Scan with WhatsApp</p>
              <p>1. Open WhatsApp on your phone.</p>
              <p>2. Go to Settings &gt; Linked Devices &gt; Link a Device.</p>
              <p>3. Point your camera at this QR code. Status and recent chats sync automatically.</p>
              <div className="pt-1 flex items-center gap-2">
                <Button size="sm" variant="outline" loading={qrPoll.isFetching} onClick={() => void qrPoll.refetch()}>
                  Refresh QR
                </Button>
                {secretHint && <span className="text-subtle">Session ready.</span>}
              </div>
            </div>
          </div>
        )}

        {activeCode && pairMode === "phone" && (!linked || !isPaired) && (
          <div className="rounded-xl border border-line bg-canvas p-4" data-testid="wa-bridge-pairing-code">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs font-medium text-muted">Enter this 8-character code in WhatsApp</p>
                <p className="mt-1 font-mono text-2xl font-bold tracking-[0.18em] text-fg">{activeCode}</p>
              </div>
              <Button size="sm" variant="outline" onClick={() => void copyCode()}>
                {copied ? "Copied" : "Copy code"}
              </Button>
            </div>
            <p className="mt-2 text-xs text-muted">
              WhatsApp &gt; Linked Devices &gt; Link a Device &gt; Link with phone number instead.
            </p>
          </div>
        )}

        {status.canManage && linked && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            {status.bridgeMock && !isPaired ? (
              <Button size="sm" variant="primary" loading={pairMock.isPending} onClick={() => pairMock.mutate(linked.id)} data-testid="wa-bridge-pair-mock">
                Complete mock QR pair
              </Button>
            ) : <span />}
            <details className="text-xs text-muted">
              <summary className="cursor-pointer select-none hover:text-fg">Advanced controls</summary>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span>Epoch {linked.leaseEpoch ?? 1}</span>
                <Button size="sm" variant="outline" loading={rotateLease.isPending} onClick={() => rotateLease.mutate(linked.id)} data-testid="wa-bridge-rotate-lease">
                  Rotate lease epoch
                </Button>
              </div>
            </details>
          </div>
        )}
      </Card>
    </section>
  );
}

function ChannelList({ title, channels, canManage, onChange }: { title: string; channels: ChannelSummary[]; canManage: boolean; onChange: () => void }) {
  const [confirm, setConfirm] = useState<ChannelSummary | null>(null);
  const off = useMutation({
    mutationFn: (id: string) => api.post<{ channel: ChannelSummary }>(`/channels/${encodeURIComponent(id)}/disconnect`, {}),
    onSuccess: (r) => { toast.success(`${r.channel.name} disconnected. Its chats stay in the inbox.`); setConfirm(null); onChange(); },
    onError: (e) => toast.error(errorMessage(e, "Couldn't disconnect. Try again.")),
  });
  return (
    <section aria-label={`${title} channels`}>
      <h2 className="mb-2 px-1 text-[12.5px] font-medium uppercase tracking-[0.04em] text-subtle">{title}</h2>
      <Card className="divide-y divide-line">
        {channels.map((c) => {
          const linkedPending = c.bridgeMode === "linked_device" && c.healthStatus !== "connected" && c.healthStatus !== "ok";
          return (
          <div key={c.id} className="flex flex-wrap items-center gap-3 p-4 md:px-5" data-testid="channel-row">
            <ProviderTile provider={c.provider} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[15px] font-medium">{c.name}</p>
              <p className="truncate text-[13px] text-muted">
                {PROVIDER_LABEL[c.provider]}
                {c.bridgeMode === "linked_device" ? " · Linked device" : " · Coexistence"}
                {c.handle && c.handle !== c.name ? ` · ${c.handle}` : ""}
                {" · "}
                {c.status === "disconnected" && c.disconnectedAt ? `disconnected ${timeAgo(c.disconnectedAt)}` : `added ${timeAgo(c.connectedAt)}`}
                {c.lastSyncAt ? ` · synced ${timeAgo(c.lastSyncAt)}` : ""}
              </p>
              {c.status === "error" && c.lastError && <p className="mt-1 text-[13px] text-bad" data-testid="channel-error">{c.lastError}</p>}
              {c.status === "active" && c.provider === "whatsapp" && c.bridgeMode !== "linked_device" && Date.now() - Date.parse(c.connectedAt) < 14 * 86_400_000 && (
                <p className="mt-1 text-[13px] text-muted" data-testid="channel-payment-hint">Add a payment method in WhatsApp Manager so customers keep getting your replies. Meta bills your business directly.</p>
              )}
            </div>
            {c.status === "active" && !linkedPending && <Badge tone="ok"><IconCheckCircle className="h-3 w-3" aria-hidden />Connected</Badge>}
            {c.status === "active" && linkedPending && <Badge tone="warn"><IconClock className="h-3 w-3" aria-hidden />{c.healthStatus === "logged_out" || c.healthStatus === "reconnect_required" ? "Reconnect needed" : "Waiting for scan"}</Badge>}
            {c.status === "error" && <Badge tone="bad"><IconWarning className="h-3 w-3" aria-hidden />Needs attention</Badge>}
            {c.status === "disconnected" && <Badge>Disconnected</Badge>}
            {canManage && c.status !== "disconnected" && <Button variant="ghost" size="sm" onClick={() => setConfirm(c)} aria-label={`Disconnect ${c.name}`}>Disconnect</Button>}
          </div>
          );
        })}
      </Card>
      <ConfirmDialog open={!!confirm} onClose={() => setConfirm(null)} onConfirm={() => confirm && off.mutate(confirm.id)} busy={off.isPending}
        title={`Disconnect ${confirm?.name ?? "this channel"}?`} confirmLabel="Disconnect"
        description="New messages to this number stop coming in. Every chat and note so far stays in the shared inbox, and you can connect it again later." />
    </section>
  );
}
