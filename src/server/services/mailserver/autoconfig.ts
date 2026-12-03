/**
 * MPLAT-112 Phase 1: Mail client autodiscovery and configuration helpers.
 * - Thunderbird / Mozilla ISPDB autoconfig XML (/.well-known/autoconfig/mail/config-v1.1.xml)
 * - Microsoft Outlook / Apple Mail POX Autodiscover XML (/autodiscover/autodiscover.xml)
 * - Signed-in Apple .mobileconfig IMAP/SMTP profile generator (never embeds passwords)
 */
import { sha256Hex } from "../../lib/crypto";

export interface MailClientEndpoints {
  clientHost: string;
  imapPort: number;
  smtpPort: number;
  smtpSecurity: "ssl" | "starttls";
}

export function escXml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/**
 * Extracts <EMailAddress> from an Outlook/Apple Mail POX Autodiscover XML request body
 * using a strict non-backtracking pattern without an XML parser (zero XXE surface).
 */
export function extractAutodiscoverEmail(xml: string): string | null {
  if (!xml || xml.length > 32_768) return null;
  const m = /<EMailAddress>\s*([^<\s@]{1,64}@[^<\s@]{1,190})\s*<\/EMailAddress>/i.exec(xml);
  return m ? m[1] : null;
}

export function buildThunderbirdAutoconfigXml(cfg: MailClientEndpoints & { domain: string }): string {
  const domain = escXml(cfg.domain);
  const host = escXml(cfg.clientHost);
  const smtpSocket = cfg.smtpSecurity === "ssl" ? "SSL" : "STARTTLS";
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<clientConfig version="1.1">',
    `  <emailProvider id="${domain}">`,
    `    <domain>${domain}</domain>`,
    "    <displayName>Multies Mail</displayName>",
    "    <displayShortName>Multies</displayShortName>",
    '    <incomingServer type="imap">',
    `      <hostname>${host}</hostname>`,
    `      <port>${cfg.imapPort}</port>`,
    "      <socketType>SSL</socketType>",
    "      <username>%EMAILADDRESS%</username>",
    "      <authentication>password-cleartext</authentication>",
    "    </incomingServer>",
    '    <outgoingServer type="smtp">',
    `      <hostname>${host}</hostname>`,
    `      <port>${cfg.smtpPort}</port>`,
    `      <socketType>${smtpSocket}</socketType>`,
    "      <username>%EMAILADDRESS%</username>",
    "      <authentication>password-cleartext</authentication>",
    "    </outgoingServer>",
    "  </emailProvider>",
    "</clientConfig>",
    "",
  ].join("\n");
}

export function buildOutlookAutodiscoverXml(cfg: MailClientEndpoints & { email?: string | null }): string {
  const host = escXml(cfg.clientHost);
  const email = cfg.email ? escXml(cfg.email) : "";
  const smtpSsl = cfg.smtpSecurity === "ssl" ? "on" : "off";
  const smtpEnc = cfg.smtpSecurity === "ssl" ? "SSL" : "TLS";
  const loginTag = email ? `\n        <LoginName>${email}</LoginName>` : "";
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<Autodiscover xmlns="http://schemas.microsoft.com/exchange/autodiscover/responseschema/2006">',
    '  <Response xmlns="http://schemas.microsoft.com/exchange/autodiscover/outlook/responseschema/2006a">',
    "    <Account>",
    "      <AccountType>email</AccountType>",
    "      <Action>settings</Action>",
    "      <Protocol>",
    "        <Type>IMAP</Type>",
    `        <Server>${host}</Server>`,
    `        <Port>${cfg.imapPort}</Port>`,
    `        <SSL>on</SSL>${loginTag}`,
    "        <SPA>off</SPA>",
    "        <AuthRequired>on</AuthRequired>",
    "      </Protocol>",
    "      <Protocol>",
    "        <Type>SMTP</Type>",
    `        <Server>${host}</Server>`,
    `        <Port>${cfg.smtpPort}</Port>`,
    `        <SSL>${smtpSsl}</SSL>`,
    `        <Encryption>${smtpEnc}</Encryption>${loginTag}`,
    "        <SPA>off</SPA>",
    "        <AuthRequired>on</AuthRequired>",
    "        <UsePOPAuth>on</UsePOPAuth>",
    "      </Protocol>",
    "    </Account>",
    "  </Response>",
    "</Autodiscover>",
    "",
  ].join("\n");
}

/**
 * Generates an unsigned Apple configuration profile (.mobileconfig) for Apple Mail (iOS/macOS).
 * Password keys are intentionally omitted so the device prompts the user for their app password.
 */
export async function buildAppleMailMobileConfig(
  cfg: MailClientEndpoints & { appUrl: string; email: string; displayName: string; mailboxId: string },
): Promise<string> {
  const u = new URL(cfg.appUrl);
  const ident = u.hostname.split(".").reverse().join(".");
  const makeUuid = async (seed: string) => {
    const h = await sha256Hex(`${seed}:${cfg.mailboxId}:${cfg.email}`);
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`.toUpperCase();
  };
  const s = (v: string) => `<string>${escXml(v)}</string>`;
  const accountId = await makeUuid("mail-account");
  const topId = await makeUuid("mail-profile");
  const display = cfg.displayName.trim() || cfg.email;
  const smtpSsl = cfg.smtpSecurity === "ssl";

  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0"><dict>' +
    "<key>PayloadContent</key><array><dict>" +
    "<key>EmailAccountDescription</key>" + s(`Multies (${cfg.email})`) +
    "<key>EmailAccountName</key>" + s(display) +
    "<key>EmailAccountType</key><string>EmailTypeIMAP</string>" +
    "<key>EmailAddress</key>" + s(cfg.email) +
    "<key>IncomingMailServerAuthentication</key><string>EmailAuthPassword</string>" +
    "<key>IncomingMailServerHostName</key>" + s(cfg.clientHost) +
    `<key>IncomingMailServerPortNumber</key><integer>${cfg.imapPort}</integer>` +
    "<key>IncomingMailServerUseSSL</key><true/>" +
    "<key>IncomingMailServerUsername</key>" + s(cfg.email) +
    "<key>OutgoingMailServerAuthentication</key><string>EmailAuthPassword</string>" +
    "<key>OutgoingMailServerHostName</key>" + s(cfg.clientHost) +
    `<key>OutgoingMailServerPortNumber</key><integer>${cfg.smtpPort}</integer>` +
    `<key>OutgoingMailServerUseSSL</key>${smtpSsl ? "<true/>" : "<false/>"}` +
    "<key>OutgoingMailServerUsername</key>" + s(cfg.email) +
    "<key>OutgoingPasswordSameAsIncomingPassword</key><true/>" +
    "<key>PayloadDescription</key>" + s(`Configures ${cfg.email} for Apple Mail. Enter an app password during install.`) +
    "<key>PayloadDisplayName</key>" + s(`Multies Mail (${cfg.email})`) +
    "<key>PayloadIdentifier</key>" + s(`${ident}.mail.${accountId}`) +
    "<key>PayloadType</key><string>com.apple.mail.managed</string>" +
    "<key>PayloadUUID</key>" + s(accountId) +
    "<key>PayloadVersion</key><integer>1</integer>" +
    "</dict></array>" +
    "<key>PayloadDescription</key>" + s("Adds your Multies email account (IMAP & SMTP). Apple Mail asks for your app password during install.") +
    "<key>PayloadDisplayName</key>" + s(`Multies Mail (${cfg.email})`) +
    "<key>PayloadIdentifier</key>" + s(`${ident}.mailprofile.${topId}`) +
    "<key>PayloadRemovalDisallowed</key><false/>" +
    "<key>PayloadType</key><string>Configuration</string>" +
    "<key>PayloadUUID</key>" + s(topId) +
    "<key>PayloadVersion</key><integer>1</integer>" +
    "</dict></plist>\n"
  );
}

export function mailAppDnsRecords(cfg: MailClientEndpoints & { domain: string }) {
  return [
    { type: "SRV", host: `_imaps._tcp.${cfg.domain}`, value: `0 1 ${cfg.imapPort} ${cfg.clientHost}` },
    { type: "SRV", host: `_submissions._tcp.${cfg.domain}`, value: `0 1 ${cfg.smtpPort} ${cfg.clientHost}` },
    { type: "CNAME", host: `autoconfig.${cfg.domain}`, value: cfg.clientHost },
    { type: "CNAME", host: `autodiscover.${cfg.domain}`, value: cfg.clientHost },
  ];
}
