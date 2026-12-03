import type { Deps } from "../../context";
import { domains } from "../../db/schema";
import { expectedRecords } from "./checks";

type DomainRow = typeof domains.$inferSelect;

export interface DetectedDnsProvider {
  id: string;
  name: string;
  dashboardUrl: string;
}

export interface DomainConnectSetupInfo {
  detected: boolean;
  providerName: string | null;
  providerId: string | null;
  templateSupported: boolean;
  applyUrl: string | null;
}

export interface DomainDnsSetupInfo {
  domain: string;
  nameservers: string[];
  provider: DetectedDnsProvider | null;
  domainConnect: DomainConnectSetupInfo;
}

const DOMAIN_CONNECT_PROVIDER_ID = "multies.si";
const DOMAIN_CONNECT_SERVICE_ID = "mail";

interface ProviderRule {
  id: string;
  name: string;
  suffixes: readonly string[];
  dashboardUrl: (domain: string) => string;
}

const PROVIDER_RULES: readonly ProviderRule[] = [
  { id: "cloudflare", name: "Cloudflare", suffixes: [".ns.cloudflare.com", ".cloudflare.net"], dashboardUrl: (d) => `https://dash.cloudflare.com/?search=${encodeURIComponent(d)}` },
  { id: "godaddy", name: "GoDaddy", suffixes: [".domaincontrol.com"], dashboardUrl: (d) => `https://dcc.godaddy.com/control/${encodeURIComponent(d)}/dns` },
  { id: "namecheap", name: "Namecheap", suffixes: [".registrar-servers.com", ".namecheaphosting.com"], dashboardUrl: (d) => `https://ap.www.namecheap.com/domains/domaincontrolpanel/${encodeURIComponent(d)}/advancedns` },
  { id: "route53", name: "AWS Route 53", suffixes: [".awsdns-0", ".awsdns-1", ".awsdns-2", ".awsdns-3", ".awsdns-4", ".awsdns-5", ".awsdns-6", ".awsdns-7", ".awsdns-8", ".awsdns-9"], dashboardUrl: () => "https://console.aws.amazon.com/route53/v2/hostedzones" },
  { id: "squarespace", name: "Squarespace", suffixes: [".squarespacedns.com", ".googledomains.com"], dashboardUrl: () => "https://account.squarespace.com/domains" },
  { id: "ionos", name: "IONOS", suffixes: [".ui-dns.com", ".ui-dns.org", ".ui-dns.de", ".ui-dns.biz"], dashboardUrl: () => "https://my.ionos.com/domains" },
  { id: "porkbun", name: "Porkbun", suffixes: [".porkbun.com"], dashboardUrl: () => "https://porkbun.com/account/domainsSpeedy" },
  { id: "digitalocean", name: "DigitalOcean", suffixes: [".digitalocean.com"], dashboardUrl: () => "https://cloud.digitalocean.com/networking/domains" },
  { id: "vercel", name: "Vercel", suffixes: [".vercel-dns.com"], dashboardUrl: () => "https://vercel.com/dashboard/domains" },
  { id: "netlify", name: "Netlify / NS1", suffixes: [".nsone.net"], dashboardUrl: () => "https://app.netlify.com/" },
  { id: "hover", name: "Hover", suffixes: [".hover.com"], dashboardUrl: () => "https://www.hover.com/control_panel/domains" },
  { id: "dreamhost", name: "DreamHost", suffixes: [".dreamhost.com"], dashboardUrl: () => "https://panel.dreamhost.com/?tree=domain.manage" },
  { id: "hostinger", name: "Hostinger", suffixes: [".dns-parking.com", ".hostinger.com"], dashboardUrl: () => "https://hpanel.hostinger.com/domains" },
  { id: "crazydomains", name: "Crazy Domains", suffixes: [".crazydomains.com"], dashboardUrl: () => "https://www.crazydomains.com.au/my-account/domains/" },
  { id: "synergy", name: "VentraIP / Synergy", suffixes: [".synergywholesale.com", ".ventraip.net.au"], dashboardUrl: () => "https://vip.ventraip.com.au/" },
];

export function detectDnsProvider(domain: string, nameservers: readonly string[]): DetectedDnsProvider | null {
  const cleanNs = nameservers.map((n) => n.trim().replace(/\.$/, "").toLowerCase()).filter(Boolean);
  for (const ns of cleanNs) {
    for (const rule of PROVIDER_RULES) {
      if (rule.suffixes.some((s) => ns.includes(s))) {
        return { id: rule.id, name: rule.name, dashboardUrl: rule.dashboardUrl(domain) };
      }
    }
  }
  return null;
}

/** Strict public hostname check to prevent SSRF via untrusted _domainconnect TXT records or settings JSON. */
export function isSafePublicHost(host: string): boolean {
  const h = host.trim().replace(/\.$/, "").toLowerCase();
  if (!h || h.length > 253 || !h.includes(".")) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(":") || h.includes("[") || h.includes("]")) return false;
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".arpa")) {
    return false;
  }
  const labels = h.split(".");
  return labels.every((l) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l));
}

export function isSafeHttpsUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password && isSafePublicHost(u.hostname);
  } catch {
    return false;
  }
}

interface DcSettings {
  providerId?: string;
  providerName?: string;
  urlSyncUX?: string;
  urlAPI?: string;
}

function templateVarsForDomain(d: DomainRow, deps: Deps): Record<string, string> {
  const recs = expectedRecords(d, deps.config);
  const verifyRec = recs.find((r) => r.id === "ownership");
  const mxRec = recs.find((r) => r.id === "mx");
  const dkimRec = recs.find((r) => r.id === "dkim");
  const mxHost = mxRec?.values?.[0]?.value ?? mxRec?.value ?? "";
  const spfInclude = deps.config.mail.spfIncludes[0] ?? "";
  const dmarcRua = deps.config.mail.dmarcRua ?? `dmarc@${d.name}`;
  return {
    VERIFY_TOKEN: verifyRec?.value ?? "",
    DKIM_SELECTOR: d.dkimSelector,
    DKIM_VALUE: dkimRec?.value ?? `v=DKIM1; k=rsa; p=${d.dkimPublicKey}`,
    MX_HOST: mxHost,
    SPF_INCLUDE: spfInclude,
    DMARC_RUA: dmarcRua,
  };
}

export async function inspectDomainDnsSetup(deps: Deps, d: DomainRow): Promise<DomainDnsSetupInfo> {
  const [nameserversRes, dcTxtRes] = await Promise.allSettled([
    deps.dns.ns ? deps.dns.ns(d.name) : Promise.resolve([]),
    deps.dns.txt(`_domainconnect.${d.name}`),
  ]);
  const nameservers = nameserversRes.status === "fulfilled" ? nameserversRes.value : [];
  const dcTxt = dcTxtRes.status === "fulfilled" ? dcTxtRes.value : [];
  const provider = detectDnsProvider(d.name, nameservers);

  const emptyDc: DomainConnectSetupInfo = {
    detected: false,
    providerName: null,
    providerId: null,
    templateSupported: false,
    applyUrl: null,
  };

  const dcHost = dcTxt.map((t) => t.trim().replace(/\.$/, "")).find(isSafePublicHost);
  if (!dcHost) {
    return { domain: d.name, nameservers, provider, domainConnect: emptyDc };
  }

  let settings: DcSettings | null = null;
  try {
    const res = await deps.fetch(`https://${dcHost}/v2/${encodeURIComponent(d.name)}/settings`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) settings = (await res.json()) as DcSettings;
  } catch {
    settings = null;
  }

  if (!settings || !settings.urlSyncUX || !isSafeHttpsUrl(settings.urlSyncUX)) {
    return { domain: d.name, nameservers, provider, domainConnect: emptyDc };
  }

  const syncBase = settings.urlSyncUX.replace(/\/+$/, "");
  const apiBase = settings.urlAPI && isSafeHttpsUrl(settings.urlAPI) ? settings.urlAPI.replace(/\/+$/, "") : `https://${dcHost}`;
  let templateSupported: boolean;
  try {
    const tplRes = await deps.fetch(
      `${apiBase}/v2/domainTemplates/providers/${encodeURIComponent(DOMAIN_CONNECT_PROVIDER_ID)}/services/${encodeURIComponent(DOMAIN_CONNECT_SERVICE_ID)}`,
      { headers: { accept: "application/json" }, signal: AbortSignal.timeout(4000) },
    );
    templateSupported = tplRes.ok;
  } catch {
    templateSupported = false;
  }

  let applyUrl: string | null = null;
  if (templateSupported) {
    const params = new URLSearchParams({
      domain: d.name,
      redirect_uri: `${deps.config.appUrl.replace(/\/+$/, "")}/app/domains/${d.id}?dc=done`,
      ...templateVarsForDomain(d, deps),
    });
    applyUrl = `${syncBase}/v2/domainTemplates/providers/${encodeURIComponent(DOMAIN_CONNECT_PROVIDER_ID)}/services/${encodeURIComponent(DOMAIN_CONNECT_SERVICE_ID)}/apply?${params.toString()}`;
  }

  return {
    domain: d.name,
    nameservers,
    provider,
    domainConnect: {
      detected: true,
      providerName: typeof settings.providerName === "string" && settings.providerName.trim() ? settings.providerName.trim() : provider?.name ?? null,
      providerId: typeof settings.providerId === "string" && settings.providerId.trim() ? settings.providerId.trim() : null,
      templateSupported,
      applyUrl,
    },
  };
}
