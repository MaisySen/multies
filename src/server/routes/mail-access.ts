import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../context";
import { parseBody, requireAuth } from "../middleware";
import { HttpError } from "../lib/errors";
import { audit } from "../services/audit";
import {
  createAppPassword,
  getMailboxForProfile,
  listAppPasswords,
  mailAccessSettings,
  revokeAppPassword,
} from "../services/mailserver";
import {
  buildAppleMailMobileConfig,
  buildOutlookAutodiscoverXml,
  buildThunderbirdAutoconfigXml,
  extractAutodiscoverEmail,
} from "../services/mailserver/autoconfig";

const createSchema = z.object({ name: z.string().trim().min(1, "Give it a name, like the device it's for.").max(60) });

/** Mail app access: server settings, Apple Mail profile download, and app passwords per mailbox. */
export function mailAccessRoutes() {
  return new Hono<AppEnv>()
    .use("*", requireAuth)
    .get("/", (c) => c.json(mailAccessSettings(c.var.deps)))
    .get("/mailboxes/:id/app-passwords", async (c) => c.json({ appPasswords: await listAppPasswords(c.var.deps, c.var.auth, c.req.param("id")) }))
    .get("/mailboxes/:id/profile.mobileconfig", async (c) => {
      const { deps, auth } = c.var;
      const ms = deps.config.mailServer;
      if (!ms.enabled) {
        throw new HttpError(409, "mail_server_not_connected", "IMAP and SMTP app access is not available for this workspace.");
      }
      const mb = await getMailboxForProfile(deps, auth, c.req.param("id"));
      const body = await buildAppleMailMobileConfig({
        appUrl: deps.config.appUrl,
        clientHost: ms.clientHost,
        imapPort: ms.imapPort,
        smtpPort: ms.smtpPort,
        smtpSecurity: ms.smtpSecurity,
        email: mb.address,
        displayName: mb.displayName,
        mailboxId: mb.id,
      });
      const safeLocal = mb.localPart.replace(/[^A-Za-z0-9._-]/g, "_") || "mailbox";
      return new Response(body, {
        headers: {
          "content-type": "application/x-apple-aspen-config",
          "content-disposition": `attachment; filename="multies-mail-${safeLocal}.mobileconfig"`,
          "cache-control": "no-store",
        },
      });
    })
    .post("/mailboxes/:id/app-passwords", async (c) => {
      const { name } = await parseBody(c, createSchema);
      const { auth, deps } = c.var;
      const out = await createAppPassword(deps, auth, c.req.param("id"), name);
      await audit(deps.db, { orgId: auth.orgId, actorUserId: auth.userId, actorEmail: auth.email, action: "app_password.created", targetType: "mailbox", targetId: out.appPassword.mailboxId, metadata: { name, username: out.username }, ip: c.var.ip });
      return c.json(out, 201);
    })
    .delete("/app-passwords/:id", async (c) => {
      const { auth, deps } = c.var;
      const p = await revokeAppPassword(deps, auth, c.req.param("id"));
      await audit(deps.db, { orgId: auth.orgId, actorUserId: auth.userId, actorEmail: auth.email, action: "app_password.revoked", targetType: "mailbox", targetId: p.mailboxId, metadata: { name: p.name }, ip: c.var.ip });
      return c.json({ ok: true });
    });
}

/**
 * Public mail client discovery endpoints (Thunderbird autoconfig & Outlook/Apple Mail POX Autodiscover).
 * Only active when Stalwart mail-app access is enabled; otherwise answers 404.
 */
export function mailAutoconfigRoutes() {
  const xmlHeaders = { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=300" };
  return new Hono<AppEnv>()
    .get("/.well-known/autoconfig/mail/config-v1.1.xml", (c) => {
      const ms = c.var.deps.config.mailServer;
      if (!ms.enabled) return c.notFound();
      const rawEmail = c.req.query("emailaddress") ?? "";
      const emailDomain = rawEmail.includes("@") ? rawEmail.split("@")[1] : undefined;
      const domain = (emailDomain || c.req.header("x-forwarded-host") || c.req.header("host") || ms.clientHost).split(":")[0] || ms.clientHost;
      const xml = buildThunderbirdAutoconfigXml({
        domain,
        clientHost: ms.clientHost,
        imapPort: ms.imapPort,
        smtpPort: ms.smtpPort,
        smtpSecurity: ms.smtpSecurity,
      });
      return c.body(xml, 200, xmlHeaders);
    })
    .on(
      ["GET", "POST"],
      ["/autodiscover/autodiscover.xml", "/Autodiscover/Autodiscover.xml"],
      async (c) => {
        const ms = c.var.deps.config.mailServer;
        if (!ms.enabled) return c.notFound();
        const rawBody = c.req.method === "POST" ? await c.req.text().catch(() => "") : "";
        const email = extractAutodiscoverEmail(rawBody) ?? c.req.query("email") ?? null;
        const xml = buildOutlookAutodiscoverXml({
          email,
          clientHost: ms.clientHost,
          imapPort: ms.imapPort,
          smtpPort: ms.smtpPort,
          smtpSecurity: ms.smtpSecurity,
        });
        return c.body(xml, 200, { "content-type": "application/xml; charset=utf-8", "cache-control": "no-store" });
      },
    );
}
