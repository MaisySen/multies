/**
 * Privacy rights: data export (APP 12 access, GDPR Articles 15 and 20) and account
 * deletion (GDPR Article 17). Exports are machine readable: JSON for records, CSV for
 * the audit log and members, JSON Lines for mail, packed into a streamed ZIP (fflate)
 * so a large workspace never has to fit in memory.
 */
import { Zip, ZipDeflate } from "fflate";
import Papa from "papaparse";
import { and, asc, desc, eq, gt, gte, lte, ne, or, sql } from "drizzle-orm";
import type { AuthContext, Deps } from "../context";
import {
  accounts, aliases, apiKeys, appPasswords, attachments, auditLogs, domains, invitations, mailboxAccess, mailboxes,
  members, messages, organizations, sessions, suppressions, twoFactors, users, webhookEndpoints,
} from "../db/schema";
import { HttpError, forbidden } from "../lib/errors";
import { audit, auditFilterCond, redactAuditRow, type AuditFilter } from "./audit";
import { cancelForDeletion } from "./billing";
import { inIds } from "../lib/sql-chunks";
import { EXPORT_README, writeWorkData, type ZipSink } from "./data-move/export";
import { toMboxEntry } from "./data-move/formats";
import { WITHHELD_TEXT, withheldRow } from "./agents/platform-mail";
import { endPersonalMail } from "./team";
import { callerStampOf, viaLabel } from "@/shared/audit-caller";
import { parseAddressList } from "./mail/address-list"; // Wave 3 review Y8 (d)

const PAGE = 200;
const enc = new TextEncoder();
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

/** Everything Multies holds about one person, outside the mail of their workspaces. */
export async function personalData(deps: Deps, userId: string) {
  const { db } = deps;
  const u = await db.select().from(users).where(eq(users.id, userId)).get();
  if (!u) throw new HttpError(404, "not_found", "Account not found.");
  const [mnet, accs, sess, mships, tf, access, actions] = await Promise.all([
    import("./mnet-sharing").then((m) => m.mnetExport(deps, userId, null)),
    db.select({ provider: accounts.providerId, createdAt: accounts.createdAt }).from(accounts).where(eq(accounts.userId, userId)),
    db.select({ createdAt: sessions.createdAt, expiresAt: sessions.expiresAt, ipAddress: sessions.ipAddress, userAgent: sessions.userAgent }).from(sessions).where(eq(sessions.userId, userId)),
    db.select({ workspace: organizations.name, workspaceId: organizations.id, role: members.role, joinedAt: members.createdAt })
      .from(members).innerJoin(organizations, eq(organizations.id, members.organizationId)).where(eq(members.userId, userId)),
    db.select({ id: twoFactors.id }).from(twoFactors).where(eq(twoFactors.userId, userId)).get(),
    db.select({ mailbox: mailboxes.address, grantedAt: mailboxAccess.createdAt }).from(mailboxAccess).innerJoin(mailboxes, eq(mailboxes.id, mailboxAccess.mailboxId)).where(eq(mailboxAccess.userId, userId)),
    db.select({ at: auditLogs.createdAt, action: auditLogs.action, workspaceId: auditLogs.orgId, ip: auditLogs.ip }).from(auditLogs).where(eq(auditLogs.actorUserId, userId)).orderBy(asc(auditLogs.createdAt)).limit(5000),
  ]);
  return {
    exportedAt: deps.now().toISOString(),
    profile: { id: u.id, name: u.name, email: u.email, emailVerified: u.emailVerified, image: u.image, createdAt: iso(u.createdAt), lastLoginMethod: u.lastLoginMethod ?? null },
    security: { twoFactorEnabled: !!tf, signInMethods: accs.map((a) => ({ provider: a.provider, linkedAt: iso(a.createdAt) })) },
    sessions: sess.map((s) => ({ ...s, createdAt: iso(s.createdAt), expiresAt: iso(s.expiresAt) })),
    workspaces: mships.map((m) => ({ ...m, joinedAt: iso(m.joinedAt) })),
    sharedMailboxAccess: access.map((a) => ({ ...a, grantedAt: iso(a.grantedAt) })),
    mnet: { devices: mnet.own.mnet_devices, whoCanUseThem: mnet.own.mnet_grants, history: mnet.own.mnet_sessions, devicesYouOpened: mnet.visits },
    activity: actions.map((a) => ({ ...a, at: iso(a.at) })),
    notes: "Mail in your workspaces is exported by a workspace owner or admin from Settings, General, Export workspace data. Passwords and secrets are stored as hashes or encrypted and are never exported.",
  };
}

/** B7: the most audit rows one export holds in Worker memory. */
export const AUDIT_EXPORT_MAX = 50_000;

/**
 * Audit log rows for a workspace in a date range (both ends included), oldest first. AIS1: the last two columns say
 * which key or connected AI app made the change (callerKind, and via in plain words), empty for a person in the app or
 * an older entry. B7: the range is applied in SQL (audit_org_idx), and when more than `max` rows match, the newest
 * `max` are kept and `truncated` says so; it used to read the oldest 50,000 of the whole log and filter after, so the
 * newest rows (and any recent range) went missing without a word.
 */
export async function auditExport(deps: Deps, orgId: string, from?: Date, to?: Date, opts: { max?: number; filter?: Pick<AuditFilter, "prefixes" | "actor"> } = {}) {
  const max = opts.max ?? AUDIT_EXPORT_MAX;
  // The action and actor filters in SQL too (case blind there; the route keeps its exact check), so a narrow export
  // is not cut short by rows it would drop.
  const narrow = opts.filter ? auditFilterCond({ prefixes: opts.filter.prefixes, actor: opts.filter.actor }) : undefined;
  const where = and(eq(auditLogs.orgId, orgId), from ? gte(auditLogs.createdAt, from) : undefined, to ? lte(auditLogs.createdAt, to) : undefined, narrow);
  const newest = await deps.db.select().from(auditLogs).where(where).orderBy(desc(auditLogs.createdAt), desc(auditLogs.id)).limit(max + 1);
  const truncated = newest.length > max;
  const rows = newest.slice(0, max).reverse().map((r) => {
    const stamp = r.metadata?.includes("\"caller\"") ? callerStampOf(parseMeta(r.metadata)?.caller) : null;
    return redactAuditRow({ at: iso(r.createdAt), action: r.action, actor: r.actorEmail ?? "", actorUserId: r.actorUserId ?? "", targetType: r.targetType ?? "", targetId: r.targetId ?? "", ip: r.ip ?? "", metadata: r.metadata ?? "", callerKind: stamp?.kind ?? "", via: stamp ? viaLabel(stamp) : "" });
  });
  return { rows, truncated };
}
const parseMeta = (raw: string): Record<string, unknown> | null => { try { return JSON.parse(raw) as Record<string, unknown>; } catch { return null; } };

export const toCsv = (rows: Record<string, unknown>[]) => Papa.unparse(rows, { quotes: false, newline: "\r\n" });

function requireWorkspaceAdmin(auth: AuthContext) {
  if (auth.role !== "owner" && auth.role !== "admin") throw forbidden("Only workspace owners and admins can export workspace data.");
}

/**
 * Streams a ZIP of the whole workspace: settings, members, domains, mailboxes, aliases,
 * integrations (no secrets), the audit log, and every message with its attachments.
 * AIS1 (row 32): `withholdPlatformMail` (an export a workspace key or a connected app started) writes Multies' own mail
 * (invites, confirmations, resets) with its subject and sender only, as every other read path gives them.
 */
export function exportWorkspace(deps: Deps, auth: AuthContext, opts: { onDone?: (counts: Record<string, number>) => Promise<void>; withholdPlatformMail?: boolean } = {}): ReadableStream<Uint8Array> {
  requireWorkspaceAdmin(auth);
  const { db } = deps;
  const orgId = auth.orgId;
  const systemFrom = deps.config.systemFrom.address;
  const hide = (m: { authResults: string | null; fromAddress: string }) => !!opts.withholdPlatformMail && withheldRow(m, systemFrom);
  let zip: Zip;
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      zip = new Zip((err, chunk, final) => {
        if (err) { controller.error(err); return; }
        controller.enqueue(chunk);
        if (final) controller.close();
      });
      const add = (name: string, data: string) => {
        const f = new ZipDeflate(name, { level: 6 });
        zip.add(f);
        f.push(enc.encode(data), true);
      };
      try {
        const org = await db.select().from(organizations).where(eq(organizations.id, orgId)).get();
        if (!org) throw new HttpError(404, "not_found", "Workspace not found.");
        // PRIV1b (P28): the role as stored, since the export link's download rebuilds the auth as an admin.
        const owner = auth.userId ? (await db.select({ role: members.role }).from(members).where(and(eq(members.organizationId, orgId), eq(members.userId, auth.userId))).get())?.role === "owner" : false;
        const [mem, doms, boxes, als, hooks, keys, pw, inv, sup] = await Promise.all([
          db.select({ email: users.email, name: users.name, role: members.role, joinedAt: members.createdAt }).from(members).innerJoin(users, eq(users.id, members.userId)).where(eq(members.organizationId, orgId)),
          db.select().from(domains).where(eq(domains.orgId, orgId)),
          // PRIV1a (MB-366): a workspace export carries team mailboxes and the exporter's own; someone else's personal
          // mailbox (their connected Gmail, their free address) stays theirs. Its owner exports it themselves.
          // PRIV1b (P28): a workspace owner also takes the orphaned ones (no owner, or the owner left), which open only to
          // them; mailboxes merely shared with the exporter stay out.
          db.select().from(mailboxes).where(and(eq(mailboxes.orgId, orgId), or(eq(mailboxes.personal, false), eq(mailboxes.ownerUserId, auth.userId || "-"),
            owner ? sql`not exists (select 1 from members x where x.user_id = ${mailboxes.ownerUserId} and x.organization_id = ${mailboxes.orgId})` : undefined))),
          db.select().from(aliases).where(eq(aliases.orgId, orgId)),
          db.select({ url: webhookEndpoints.url, events: webhookEndpoints.events, enabled: webhookEndpoints.enabled, createdAt: webhookEndpoints.createdAt }).from(webhookEndpoints).where(eq(webhookEndpoints.orgId, orgId)),
          db.select({ name: apiKeys.name, prefix: apiKeys.prefix, scope: apiKeys.scope, createdAt: apiKeys.createdAt, lastUsedAt: apiKeys.lastUsedAt }).from(apiKeys).where(eq(apiKeys.orgId, orgId)),
          db.select({ name: appPasswords.name, mailboxId: appPasswords.mailboxId, createdAt: appPasswords.createdAt }).from(appPasswords).where(eq(appPasswords.orgId, orgId)),
          db.select({ email: invitations.email, role: invitations.role, status: invitations.status, expiresAt: invitations.expiresAt }).from(invitations).where(eq(invitations.organizationId, orgId)),
          db.select().from(suppressions).where(eq(suppressions.orgId, orgId)),
        ]);
        const { stripeCustomerId: _c, stripeSubscriptionId: _s, ...settings } = org;
        add("workspace.json", JSON.stringify({
          exportedAt: deps.now().toISOString(), exportedBy: auth.email, workspace: settings,
          domains: doms.map(({ dkimPrivateKeyEnc: _k, ...d }) => d), mailboxes: boxes, aliases: als,
          webhooks: hooks, apiKeys: keys, appPasswords: pw, invitations: inv, suppressions: sup,
          format: "Mail is in mail/<address>.jsonl, one message per line with its attachments in base64. The audit log and members are also CSV files.",
        }, null, 2));
        add("members.csv", toCsv(mem.map((m) => ({ ...m, joinedAt: iso(m.joinedAt) }))));
        // B7: the newest rows are kept when the log is longer than one export holds, with a note saying so.
        const auditLog = await auditExport(deps, orgId);
        add("audit-log.csv", toCsv(auditLog.rows));
        if (auditLog.truncated) add("audit-log-note.txt", `The audit log is longer than ${AUDIT_EXPORT_MAX.toLocaleString("en")} entries. This file holds the newest ${AUDIT_EXPORT_MAX.toLocaleString("en")}. Export older entries by date range from Settings, Audit log.\n`);
        add("README.txt", EXPORT_README);
        // R38: tasks, projects, docs, calendar, contacts and chat (JSON, CSV, Markdown, ICS, vCard).
        const sink: ZipSink = { file(name) { const f = new ZipDeflate(name, { level: 6 }); zip.add(f); return { push: (t: string) => f.push(enc.encode(t)), end: () => f.push(new Uint8Array(0), true) }; } };
        const counts = await writeWorkData(deps, orgId, sink, new Set(boxes.map((b) => b.id))); // PRIV1b (P13)
        let mailCount = 0;

        for (const box of boxes) {
          const file = new ZipDeflate(`mail/${box.address}.jsonl`, { level: 6 });
          zip.add(file);
          let cursor = "";
          for (;;) {
            const page = await db.select().from(messages)
              .where(and(eq(messages.mailboxId, box.id), cursor ? gt(messages.id, cursor) : undefined))
              .orderBy(asc(messages.id)).limit(PAGE);
            if (!page.length) break;
            const atts = await db.select().from(attachments).where(inIds(attachments.messageId, page.map((m) => m.id)));
            const lines = page.map((m) => JSON.stringify(hide(m)
              ? { ...m, ...exportAddresses(m), text: WITHHELD_TEXT, html: null, snippet: WITHHELD_TEXT.slice(0, 200), attachments: [], withheld: "platform_mail" }
              : {
                ...m, ...exportAddresses(m),
                attachments: atts.filter((a) => a.messageId === m.id).map(({ messageId: _m, ...a }) => a),
              })).join("\n") + "\n";
            file.push(enc.encode(lines));
            mailCount += page.length;
            cursor = page[page.length - 1]!.id;
            if (page.length < PAGE) break;
          }
          file.push(new Uint8Array(0), true);
          // R38: the same mailbox as mbox, which desktop mail apps import directly.
          const mbox = new ZipDeflate(`mail/${box.address}.mbox`, { level: 6 });
          zip.add(mbox);
          let c2 = "";
          for (;;) {
            const page = await db.select({ id: messages.id, fromAddress: messages.fromAddress, fromName: messages.fromName, to: messages.to, cc: messages.cc, subject: messages.subject, text: messages.text, html: messages.html, messageIdHeader: messages.messageIdHeader, inReplyTo: messages.inReplyTo, createdAt: messages.createdAt, authResults: messages.authResults })
              .from(messages).where(and(eq(messages.mailboxId, box.id), c2 ? gt(messages.id, c2) : undefined)).orderBy(asc(messages.id)).limit(PAGE);
            if (!page.length) break;
            mbox.push(enc.encode(page.map(({ authResults, ...m }) => toMboxEntry(hide({ authResults, fromAddress: m.fromAddress }) ? { ...m, text: WITHHELD_TEXT, html: null } : m)).join("")));
            c2 = page[page.length - 1]!.id;
            if (page.length < PAGE) break;
          }
          mbox.push(new Uint8Array(0), true);
        }
        counts.messages = mailCount;
        // Mnet: the workspace's rules, and the exporting person's own devices. Who can use a teammate's device, and who
        // used it, is for that teammate alone; they take it with their own data (personalData).
        for (const [name, rows] of Object.entries((await (await import("./mnet-sharing")).mnetExport(deps, auth.userId || null, orgId)).own)) {
          add(`data/${name}.json`, JSON.stringify(rows, null, 2));
          counts[name] = rows.length;
        }
        await audit(db, { orgId, actorUserId: auth.userId || null, actorEmail: auth.email || null, action: "workspace.exported", metadata: counts });
        await opts.onDone?.(counts);
        zip.end();
      } catch (err) {
        deps.reportError?.(err, { where: "exportWorkspace" });
        controller.error(err);
      }
    },
    cancel() { zip?.terminate(); },
  });
}

/**
 * Runs before Better Auth deletes a user. Workspaces where the person is the only
 * member go with them (subscription cancelled, mail included). A workspace with other
 * members needs another owner first, so nobody is left locked out of their mail.
 */
export async function beforeUserDelete(deps: Deps, userId: string) {
  const { db } = deps;
  const mine = await db.select().from(members).where(eq(members.userId, userId));
  for (const m of mine) {
    const others = await db.select({ role: members.role }).from(members)
      .where(and(eq(members.organizationId, m.organizationId), ne(members.userId, userId), eq(members.kind, "human")));
    if (others.length && m.role === "owner" && !others.some((o) => o.role === "owner")) {
      const org = await db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, m.organizationId)).get();
      throw new HttpError(409, "transfer_ownership_first", `You are the only owner of ${org?.name ?? "a workspace"} and it has other members. Make someone else an owner first, or delete the workspace.`);
    }
  }
  // What was saved about the person's provider two-step (hint, method list, session proofs) goes with them. Before
  // anything else is deleted, so a failure here leaves the account whole; swept again after the delete (auth0-mfa.ts).
  await (await import("../auth/auth0-mfa")).forgetAuth0Data(deps, [userId]);
  // Mnet: collect and notify before the cascades below delete the enrollment rows (never throws).
  await (await import("./mnet-control")).endMnetEnrollments(deps, { userId }, "account_deleted", { actorUserId: userId });
  for (const m of mine) {
    const others = await db.select({ userId: members.userId }).from(members)
      .where(and(eq(members.organizationId, m.organizationId), ne(members.userId, userId), eq(members.kind, "human")));
    if (others.length) {
      await audit(db, { orgId: m.organizationId, actorUserId: userId, action: "member.account_deleted" });
      // PRIV1b (P9): shares end both ways and the personal connections stop. App passwords on the person's own mailboxes
      // go with the maintenance sweep once the account (and so the membership) is gone.
      const u = await db.select({ email: users.email }).from(users).where(eq(users.id, userId)).get();
      await endPersonalMail(deps, m.organizationId, userId, { userId, email: u?.email ?? null });
      continue;
    }
    const org = await db.select().from(organizations).where(eq(organizations.id, m.organizationId)).get();
    if (org) await cancelForDeletion(deps, org);
    await db.delete(organizations).where(eq(organizations.id, m.organizationId));
  }
  // PRIV1b (CB2): a deleted account's live chat sockets close now; a socket was only checked when it opened.
  if (mine.length) await (await import("../realtime/publish")).closeUserSockets(deps, userId, mine.map((m) => m.organizationId));
}

/**
 * Wave 3 review Y8 (d): a message's to, cc and bcc for the export, as [{ address, name? }] (parseAddressList). A stored
 * value that isn't JSON, or has entries with no address, also goes out as it was (toRaw, ccRaw, bccRaw), so nothing is
 * lost and one old row never fails the whole export.
 */
function exportAddresses(m: { to: string; cc: string; bcc: string }) {
  const out: Record<string, unknown> = {};
  for (const k of ["to", "cc", "bcc"] as const) {
    const raw = m[k];
    const list = parseAddressList(raw);
    out[k] = list;
    let whole: boolean;
    try { const v = JSON.parse(raw || "[]"); whole = Array.isArray(v) ? v.length === list.length : list.length === 1; } catch { whole = !raw; }
    if (!whole) out[`${k}Raw`] = raw;
  }
  return out;
}
