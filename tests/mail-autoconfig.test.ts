import { describe, expect, it } from "vitest";
import { makeTestApp, Client } from "./helpers";
import { verifiedDomain } from "./priv1a-world";
import { fakeStalwart } from "./fake-stalwart";
import { extractAutodiscoverEmail, mailAppDnsRecords } from "@/server/services/mailserver/autoconfig";

describe("mail apps autoconfig, autodiscover, and mobileconfig", () => {
  it("returns 404 for public discovery routes and 409 for mobileconfig when Stalwart is not configured", async () => {
    const ctx = await makeTestApp();
    const anon = new Client(ctx.app);
    expect((await anon.get("/.well-known/autoconfig/mail/config-v1.1.xml")).status).toBe(404);
    expect((await anon.get("/autodiscover/autodiscover.xml")).status).toBe(404);

    const c = new Client(ctx.app);
    await c.signup();
    const domainId = await verifiedDomain(ctx, c, "acme.io");
    const mb = (await c.post("/api/mailboxes", { domainId, localPart: "ada", displayName: "Ada" })).body.mailbox.id;
    expect((await anon.get(`/api/mail-access/mailboxes/${mb}/profile.mobileconfig`)).status).toBe(401);
    expect((await c.get(`/api/mail-access/mailboxes/${mb}/profile.mobileconfig`)).status).toBe(409);
  });

  it("serves Thunderbird autoconfig, Outlook autodiscover XML, and Apple Mail .mobileconfig when enabled", async () => {
    const server = fakeStalwart();
    const ctx = await makeTestApp({ ...server.env, MAIL_CLIENT_HOST: "mail.acme-hosting.net" }, { fetch: server.fetch });

    // 1. Thunderbird autoconfig
    const tb = await ctx.app.request("/.well-known/autoconfig/mail/config-v1.1.xml?emailaddress=ada%40acme.io");
    expect(tb.status).toBe(200);
    expect(tb.headers.get("content-type")).toContain("application/xml");
    const tbXml = await tb.text();
    expect(tbXml).toContain('<emailProvider id="acme.io">');
    expect(tbXml).toContain("<hostname>mail.acme-hosting.net</hostname>");
    expect(tbXml).toContain("<port>993</port>");
    expect(tbXml).toContain("<port>465</port>");

    // 2. Outlook / Apple Mail POX Autodiscover (case-insensitive path + text/xml POST)
    const poxReq = '<?xml version="1.0" encoding="utf-8"?><Autodiscover><Request><EMailAddress>ada@acme.io</EMailAddress></Request></Autodiscover>';
    const ad = await ctx.app.request("/Autodiscover/Autodiscover.xml", {
      method: "POST",
      headers: { "content-type": "text/xml; charset=utf-8" },
      body: poxReq,
    });
    expect(ad.status).toBe(200);
    const adXml = await ad.text();
    expect(adXml).toContain("<Type>IMAP</Type>");
    expect(adXml).toContain("<Type>SMTP</Type>");
    expect(adXml).toContain("<Server>mail.acme-hosting.net</Server>");
    expect(adXml).toContain("<LoginName>ada@acme.io</LoginName>");

    // 3. Authenticated Apple Mail .mobileconfig profile (enforces mailbox access, omits password)
    const c = new Client(ctx.app);
    await c.signup();
    const domainId = await verifiedDomain(ctx, c, "acme.io");
    const mailboxId = (await c.post("/api/mailboxes", { domainId, localPart: "ada", displayName: "Ada" })).body.mailbox.id;

    const profRes = await ctx.app.request(`/api/mail-access/mailboxes/${mailboxId}/profile.mobileconfig`, {
      headers: c.cookie ? { cookie: c.cookie, host: "localhost" } : { host: "localhost" },
    });
    expect(profRes.status).toBe(200);
    expect(profRes.headers.get("content-type")).toBe("application/x-apple-aspen-config");
    expect(profRes.headers.get("content-disposition")).toContain("multies-mail-ada.mobileconfig");
    const plist = await profRes.text();
    expect(plist).toContain("<string>com.apple.mail.managed</string>");
    expect(plist).toContain("<string>EmailTypeIMAP</string>");
    expect(plist).toContain("<string>mail.acme-hosting.net</string>");
    expect(plist).not.toContain("IncomingMailServerPassword");

    // Cross-user isolation
    const stranger = new Client(ctx.app);
    await stranger.signup();
    expect((await stranger.get(`/api/mail-access/mailboxes/${mailboxId}/profile.mobileconfig`)).status).toBe(404);
  });

  it("extracts bounded autodiscover emails and generates DNS discovery records", () => {
    expect(extractAutodiscoverEmail("<Request><EMailAddress>team@multies.si</EMailAddress></Request>")).toBe("team@multies.si");
    expect(extractAutodiscoverEmail("<Request><EMailAddress><bad></EMailAddress></Request>")).toBeNull();
    expect(extractAutodiscoverEmail("x".repeat(40_000))).toBeNull();

    const recs = mailAppDnsRecords({ domain: "acme.io", clientHost: "mail.multies.si", imapPort: 993, smtpPort: 465, smtpSecurity: "ssl" });
    expect(recs).toEqual([
      { type: "SRV", host: "_imaps._tcp.acme.io", value: "0 1 993 mail.multies.si" },
      { type: "SRV", host: "_submissions._tcp.acme.io", value: "0 1 465 mail.multies.si" },
      { type: "CNAME", host: "autoconfig.acme.io", value: "mail.multies.si" },
      { type: "CNAME", host: "autodiscover.acme.io", value: "mail.multies.si" },
    ]);
  });
});
