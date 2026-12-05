import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeTestApp, Client } from "./helpers";
import { StaticResolver } from "@/server/services/dns/resolver";
import { detectDnsProvider, isSafeHttpsUrl, isSafePublicHost } from "@/server/services/dns/domain-connect";

describe("Domain Connect & NS provider auto-detection", () => {
  it("detects major DNS providers from NS hostnames and returns direct dashboard URLs", () => {
    expect(detectDnsProvider("acme.com", ["ns1.digitalocean.com", "ns2.digitalocean.com"])).toEqual({
      id: "digitalocean",
      name: "DigitalOcean",
      dashboardUrl: "https://cloud.digitalocean.com/networking/domains",
    });
    expect(detectDnsProvider("acme.com", ["dns1.registrar-servers.com"])?.id).toBe("namecheap");
    expect(detectDnsProvider("acme.com", ["ns-123.awsdns-15.com"])?.id).toBe("route53");
    expect(detectDnsProvider("acme.com", ["eva.ns.cloudflare.com"])?.dashboardUrl).toContain("acme.com");
    expect(detectDnsProvider("acme.com", ["ns1.example-custom.net"])).toBeNull();
  });

  it("blocks private, localhost, and IP literals against SSRF", () => {
    expect(isSafePublicHost("domainconnect.cloudflare.com")).toBe(true);
    expect(isSafePublicHost("localhost")).toBe(false);
    expect(isSafePublicHost("127.0.0.1")).toBe(false);
    expect(isSafePublicHost("169.254.169.254")).toBe(false);
    expect(isSafePublicHost("metadata.google.internal")).toBe(false);
    expect(isSafeHttpsUrl("https://dash.cloudflare.com/domainconnect")).toBe(true);
    expect(isSafeHttpsUrl("http://dash.cloudflare.com/domainconnect")).toBe(false);
    expect(isSafeHttpsUrl("https://127.0.0.1/callback")).toBe(false);
  });

  it("discovers Domain Connect template support, builds applyUrl, and falls back gracefully on 404 or SSRF hosts", async () => {
    const resolver = new StaticResolver({
      ns: {
        "auto.example": ["vera.ns.cloudflare.com"],
        "nc.example": ["dns1.registrar-servers.com"],
        "evil.example": ["ns1.custom.invalid"],
      },
      txt: {
        "_domainconnect.auto.example": ["api.domainconnect.cloudflare.com"],
        "_domainconnect.nc.example": ["dc.sandbox.example"],
        "_domainconnect.evil.example": ["127.0.0.1"],
      },
    });
    const fetchMock = async (input: string | URL | Request) => {
      const u = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (u.startsWith("https://cloudflare-dns.com/dns-query")) {
        return new Response(JSON.stringify({ Answer: [{ type: 1, data: "93.184.216.34" }] }), {
          status: 200,
          headers: { "content-type": "application/dns-json" },
        });
      }
      if (u.startsWith("https://api.domainconnect.cloudflare.com/v2/auto.example/settings")) {
        return new Response(JSON.stringify({
          providerId: "cloudflare.com",
          providerName: "Cloudflare",
          urlSyncUX: "https://dash.cloudflare.com/domainconnect",
          urlAPI: "https://api.domainconnect.cloudflare.com",
        }), { status: 200 });
      }
      if (u.startsWith("https://api.domainconnect.cloudflare.com/v2/domainTemplates/providers/multies.si/services/mail")) {
        return new Response(JSON.stringify({ providerId: "multies.si", serviceId: "mail" }), { status: 200 });
      }
      if (u.startsWith("https://dc.sandbox.example/v2/nc.example/settings")) {
        return new Response(JSON.stringify({
          providerName: "Sandbox",
          urlSyncUX: "https://dc.sandbox.example/ux",
        }), { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    };

    const ctx = await makeTestApp({}, { fetch: fetchMock as typeof fetch });
    // Replace the StaticResolver records cleanly via Object.assign on the test app's dns
    Object.assign((ctx.dns as StaticResolver).records, resolver.records);

    const c1 = new Client(ctx.app);
    await c1.signup();
    const c2 = new Client(ctx.app);
    await c2.signup();
    const c3 = new Client(ctx.app);
    await c3.signup();
    const stranger = new Client(ctx.app);
    await stranger.signup();

    const dAuto = (await c1.post("/api/domains", { name: "auto.example" })).body.domain.id as string;
    const dNc = (await c2.post("/api/domains", { name: "nc.example" })).body.domain.id as string;
    const dEvil = (await c3.post("/api/domains", { name: "evil.example" })).body.domain.id as string;

    // Auth & isolation
    expect((await new Client(ctx.app).get(`/api/domains/${dAuto}/dns-setup`)).status).toBe(401);
    expect((await stranger.get(`/api/domains/${dAuto}/dns-setup`)).status).toBe(404);

    // Full Domain Connect applyUrl when template is supported
    const rAuto = await c1.get(`/api/domains/${dAuto}/dns-setup`);
    expect(rAuto.status).toBe(200);
    expect(rAuto.body.setup.provider.id).toBe("cloudflare");
    expect(rAuto.body.setup.domainConnect.detected).toBe(true);
    expect(rAuto.body.setup.domainConnect.templateSupported).toBe(true);
    expect(rAuto.body.setup.domainConnect.applyUrl).toContain("https://dash.cloudflare.com/domainconnect/v2/domainTemplates/providers/multies.si/services/mail/apply?");
    expect(rAuto.body.setup.domainConnect.applyUrl).toContain("domain=auto.example");
    expect(rAuto.body.setup.domainConnect.applyUrl).toContain(`%2Fapp%2Fdomains%2F${dAuto}%3Fdc%3Ddone`);
    expect(rAuto.body.setup.domainConnect.applyUrl).toContain("verifyToken=");
    expect(rAuto.body.setup.domainConnect.applyUrl).toContain("dkimSelector=");
    expect(rAuto.body.setup.domainConnect.applyUrl).toContain("dkimKey=");

    // Provider NS dashboard fallback when template returns 404
    const rNc = await c2.get(`/api/domains/${dNc}/dns-setup`);
    expect(rNc.status).toBe(200);
    expect(rNc.body.setup.provider.id).toBe("namecheap");
    expect(rNc.body.setup.domainConnect.templateSupported).toBe(false);
    expect(rNc.body.setup.domainConnect.applyUrl).toBeNull();

    // Unsafe _domainconnect TXT record ignored
    const rEvil = await c3.get(`/api/domains/${dEvil}/dns-setup`);
    expect(rEvil.status).toBe(200);
    expect(rEvil.body.setup.domainConnect.detected).toBe(false);
    expect(rEvil.body.setup.domainConnect.applyUrl).toBeNull();
  });

  it("includes a valid Domain Connect service template JSON for Domain-Connect/Templates", () => {
    const raw = readFileSync(join(process.cwd(), "docs", "domain-connect", "multies.si.mail.json"), "utf8");
    const tpl = JSON.parse(raw) as { providerId: string; serviceId: string; records: { type: string; host: string }[] };
    expect(tpl.providerId).toBe("multies.si");
    expect(tpl.serviceId).toBe("mail");
    expect(tpl.records.map((r) => `${r.type}:${r.host}`)).toEqual([
      "TXT:_multies",
      "MX:@",
      "SPFM:@",
      "TXT:%dkimSelector%._domainkey",
      "TXT:_dmarc",
    ]);
  });
});
