/**
 * Contacts and companies built from mail, and a simple deals pipeline.
 * Every correspondent outside the workspace becomes a contact the first time mail
 * goes either way; work domains become companies. Free mail domains never do.
 */
import { and, asc, desc, eq, isNotNull, isNull, not, or, sql } from "drizzle-orm";
import type { Deps } from "../../context";
import { aliases, appSettings, attachments, changes, companies, contacts, crmEntries, deals, domains, mailboxes, members, messages, tasks } from "../../db/schema";
import { HttpError, notFound } from "../../lib/errors";
import { actorOf, assertWritable, createdBy, iso, scopeOf, parseDate, recordWrite, sortableId, timeline, type SuiteActor } from "./common";
import { addressNeedle, containsLower, inChunks, inIds } from "../../lib/sql-chunks";
import { containsAny } from "../../lib/like-search";
import { canonicalContactSql, leadMembershipSql } from "../crm/lead-membership";
import { parseAddressList } from "../mail/address-list"; // Wave 3 (M4)
import { cleanSnippet } from "../mail/mime";
import { withheldRow, withheldSql, withoutSecrets } from "../agents/platform-mail"; // Round 2 (PR 23)

const FREE_MAIL = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "hotmail.com.au", "live.com", "live.com.au", "msn.com", "yahoo.com", "yahoo.com.au", "ymail.com",
  "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "pm.me", "gmx.com", "zoho.com", "fastmail.com", "bigpond.com", "bigpond.net.au",
  "optusnet.com.au", "iinet.net.au", "tpg.com.au", "westnet.com.au", "internode.on.net", "dodo.com.au", "outlook.com.au", "mail.com", "hey.com",
]);
/** Common infrastructure, transactional-mail, and disposable domains that should not auto-create CRM company rows. */
export const GENERIC_VENDOR_DOMAINS = new Set([
  "stripe.com", "github.com", "gitlab.com", "cloudflare.com", "vercel.com", "netlify.com",
  "aws.amazon.com", "amazonaws.com", "google.com", "microsoft.com", "apple.com",
  "sendgrid.net", "mailgun.org", "postmarkapp.com", "mandrillapp.com", "amazonses.com", "sparkpostmail.com",
  "mailinator.com", "guerrillamail.com", "tempmail.com", "yopmail.com", "10minutemail.com",
]);
export const ROBOT = /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer[-_.]?daemon|postmaster|bounces?|notif(y|ications?)?|alerts?|receipts?|calendar|dmarc([-_.]?reports?)?|reports?|digest|updates|newsletters?|news|automated|auto[-_.]?(reply|responder|generated|confirm)|marketing|promo(tions)?|campaigns?|system|daemon|prvs=|srs[01]=)([+._-].*)?@|[-_.]no[-_.]?reply@/i;

const AUTOMATED_DOMAIN = /(^|\.)(amazonses\.com|sendgrid\.net|mailgun\.org|postmarkapp\.com|mandrillapp\.com|mcsv\.net|rsgsv\.net|sparkpostmail\.com)$|^(bounces?|noreply|no-reply)\./i;
const HEX_VERP_LOCAL = /^(reply|comment|thread|msg|case|ticket)\+[a-f0-9_-]{12,}$/i;

/** True when an address belongs to an automated sender, VERP bounce address, or bulk ESP domain. */
export function isAutomatedAddress(email: string): boolean {
  const clean = email.trim().toLowerCase();
  const at = clean.lastIndexOf("@");
  if (at <= 0 || at === clean.length - 1) return false;
  const local = clean.slice(0, at);
  const domain = clean.slice(at + 1);
  return ROBOT.test(clean) || HEX_VERP_LOCAL.test(local) || AUTOMATED_DOMAIN.test(domain);
}

export const isFreeMail = (domain: string) => FREE_MAIL.has(domain.toLowerCase());
export const isGenericVendorDomain = (domain: string) => GENERIC_VENDOR_DOMAINS.has(domain.toLowerCase());

/** "harbourcoffee.com.au" to "Harbourcoffee". */
export function companyNameFromDomain(domain: string) {
  const label = domain.toLowerCase().split(".")[0] ?? domain;
  return label.split(/[-_]/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ") || domain;
}

/** Addresses on the workspace's own domains are teammates and agents, not contacts. */
export async function ownDomains(deps: Deps, orgId: string) {
  const rows = await deps.db.select({ name: domains.name }).from(domains).where(eq(domains.orgId, orgId));
  return new Set(rows.map((r) => r.name.toLowerCase()));
}

export async function isOwnAddress(deps: Deps, orgId: string, address: string, own?: Set<string>) {
  const domain = address.split("@")[1]?.toLowerCase() ?? "";
  if ((own ?? (await ownDomains(deps, orgId))).has(domain)) return true;
  const [mb, al] = await Promise.all([
    deps.db.select({ id: mailboxes.id }).from(mailboxes).where(and(eq(mailboxes.orgId, orgId), eq(mailboxes.address, address))).get(),
    deps.db.select({ id: aliases.id }).from(aliases).where(and(eq(aliases.orgId, orgId), eq(aliases.address, address))).get(),
  ]);
  return !!mb || !!al;
}

export async function ensureCompany(deps: Deps, a: SuiteActor, domain: string, opts: { name?: string; upgradeGuessedName?: boolean } = {}) {
  const d = domain.trim().toLowerCase();
  if (!d || isFreeMail(d) || isGenericVendorDomain(d)) return null;
  const preferredName = opts.name?.trim();
  const existing = await deps.db.select({ id: companies.id, name: companies.name, deletedAt: companies.deletedAt })
    .from(companies).where(and(eq(companies.orgId, a.orgId), eq(companies.domain, d))).get();
  if (existing) {
    const now = deps.now();
    if (existing.deletedAt) {
      await deps.db.update(companies).set({
        deletedAt: null,
        ...(preferredName ? { name: preferredName } : {}),
        updatedAt: now,
      }).where(eq(companies.id, existing.id));
    } else if (opts.upgradeGuessedName && preferredName && existing.name === companyNameFromDomain(d)) {
      await deps.db.update(companies).set({ name: preferredName, updatedAt: now }).where(eq(companies.id, existing.id));
    }
    return existing.id;
  }
  const now = deps.now();
  const id = sortableId("cmp", now.getTime());
  const name = preferredName || companyNameFromDomain(d);
  const inserted = await deps.db.insert(companies).values({ id, orgId: a.orgId, name, domain: d, ...createdBy(a), createdAt: now, updatedAt: now }).onConflictDoNothing().returning({ id: companies.id });
  if (!inserted.length) return (await deps.db.select({ id: companies.id }).from(companies).where(and(eq(companies.orgId, a.orgId), eq(companies.domain, d))).get())?.id ?? null;
  await recordWrite(deps, a, { entityType: "company", entityId: id, op: "create", verb: preferredName ? "created" : "created_from_email", data: { domain: d, name } });
  return id;
}

const system = (orgId: string): SuiteActor => ({ orgId, userId: "", email: "system", name: "Multies", system: true });

export async function inboundCompanySeedingEnabled(deps: Deps, orgId: string): Promise<boolean> {
  const row = await deps.db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, `crm_inbound_company_seed:${orgId}`)).get();
  return row?.value === "1";
}

/**
 * Called whenever mail is stored: each outside correspondent gets (or updates) a contact.
 * Outbound mail seeds company records by default; inbound cold mail skips auto-company creation
 * unless the workspace opts in (`crm_inbound_company_seed:<orgId>` = "1"). Never throws into mail delivery.
 */
export async function upsertFromMail(
  deps: Deps,
  orgId: string,
  people: { address: string; name?: string }[],
  at: Date,
  opts: { direction?: "inbound" | "outbound" } = {},
) {
  const out: string[] = [];
  try {
    const own = await ownDomains(deps, orgId);
    const seedCompany = opts.direction === "outbound" || !opts.direction ? true : await inboundCompanySeedingEnabled(deps, orgId);
    const seen = new Set<string>();
    for (const p of people) {
      const email = p.address?.trim().toLowerCase();
      if (!email || !email.includes("@") || seen.has(email) || isAutomatedAddress(email)) continue;
      seen.add(email);
      if (await isOwnAddress(deps, orgId, email, own)) continue;
      const name = (p.name ?? "").replace(/^["']|["']$/g, "").trim();
      const existing = await deps.db.select().from(contacts).where(and(eq(contacts.orgId, orgId), eq(contacts.email, email))).get();
      if (existing) {
        await deps.db.update(contacts).set({
          messageCount: sql`${contacts.messageCount} + 1`,
          lastContactAt: !existing.lastContactAt || existing.lastContactAt < at ? at : existing.lastContactAt,
          firstContactAt: !existing.firstContactAt || existing.firstContactAt > at ? at : existing.firstContactAt,
          ...(name && !existing.name ? { name } : {}),
          updatedAt: deps.now(),
        }).where(eq(contacts.id, existing.id));
        out.push(existing.id);
        continue;
      }
      const a = system(orgId);
      const companyId = seedCompany ? await ensureCompany(deps, a, email.split("@")[1] ?? "") : null;
      const now = deps.now();
      const id = sortableId("con", now.getTime());
      const ins = await deps.db.insert(contacts).values({ id, orgId, companyId, name, email, source: "mail", messageCount: 1, firstContactAt: at, lastContactAt: at, ...createdBy(a), createdAt: now, updatedAt: now })
        .onConflictDoNothing().returning({ id: contacts.id });
      if (!ins.length) continue;
      out.push(id);
      await recordWrite(deps, a, { entityType: "contact", entityId: id, op: "create", verb: "created_from_email", data: { email }, event: "contact.created", eventData: { id, email, name, companyId } });
    }
  } catch (err) {
    deps.reportError?.(err, { where: "contacts.upsertFromMail" });
  }
  return out;
}

/** Builds contacts from mail the workspace already has (runs once per workspace, in pages). */
/** Workspaces whose first backfill is known done, per database, so the contacts list skips the check. */
const backfilled = new WeakMap<object, Set<string>>();
const seen = (deps: Deps) => { let s = backfilled.get(deps.db); if (!s) backfilled.set(deps.db, (s = new Set())); return s; };

export async function backfillContacts(deps: Deps, orgId: string, opts: { force?: boolean; max?: number } = {}) {
  const key = `contacts_backfill:${orgId}`;
  if (!opts.force) {
    if (seen(deps).has(orgId)) return { skipped: true, created: 0 };
    const done = await deps.db.select().from(appSettings).where(eq(appSettings.key, key)).get();
    if (done) { seen(deps).add(orgId); return { skipped: true, created: 0 }; }
  }
  const rows = await deps.db.select({ folder: messages.folder, fromAddress: messages.fromAddress, fromName: messages.fromName, to: messages.to, cc: messages.cc, date: messages.date })
    .from(messages).where(and(eq(messages.orgId, orgId), sql`${messages.folder} not in ('drafts','spam','trash')`,
      // PRIV1a (MB-366): personal mailboxes never fill the workspace's contacts.
      sql`${messages.mailboxId} not in (select id from mailboxes where org_id = ${orgId} and personal = 1)`)).orderBy(desc(messages.date)).limit(opts.max ?? 2000);
  const own = await ownDomains(deps, orgId);
  const agg = new Map<string, { name: string; count: number; first: Date; last: Date }>();
  const add = (address: string, name: string | undefined, at: Date) => {
    const email = address?.trim().toLowerCase();
    if (!email || !email.includes("@") || isAutomatedAddress(email) || own.has(email.split("@")[1] ?? "")) return;
    const cur = agg.get(email);
    if (cur) { cur.count++; if (at < cur.first) cur.first = at; if (at > cur.last) cur.last = at; if (!cur.name && name) cur.name = name; }
    else agg.set(email, { name: name ?? "", count: 1, first: at, last: at });
  };
  for (const r of rows) {
    if (r.folder === "sent") for (const x of [...parseAddressList(r.to), ...parseAddressList(r.cc)]) add(x.address, x.name, r.date); // Wave 3 (M4)
    else add(r.fromAddress, r.fromName, r.date);
  }
  let created = 0;
  const a = system(orgId);
  const existing = new Map((await deps.db.select({ id: contacts.id, email: contacts.email, name: contacts.name }).from(contacts).where(eq(contacts.orgId, orgId))).map((r) => [r.email, r]));
  for (const [email, v] of agg) {
    const had = existing.get(email);
    if (had) {
      if (!had.name && v.name) await deps.db.update(contacts).set({ name: v.name, updatedAt: deps.now() }).where(eq(contacts.id, had.id));
      continue;
    }
    if (await isOwnAddress(deps, orgId, email, own)) continue;
    const companyId = await ensureCompany(deps, a, email.split("@")[1] ?? "");
    const now = deps.now();
    const id = sortableId("con", now.getTime());
    await deps.db.insert(contacts).values({ id, orgId, companyId, name: v.name, email, source: "mail", messageCount: v.count, firstContactAt: v.first, lastContactAt: v.last, ...createdBy(a), createdAt: now, updatedAt: now }).onConflictDoNothing();
    await recordWrite(deps, a, { entityType: "contact", entityId: id, op: "create", verb: "created_from_email", data: { email } });
    created++;
  }
  await deps.db.insert(appSettings).values({ key, value: deps.now().toISOString() }).onConflictDoUpdate({ target: appSettings.key, set: { value: deps.now().toISOString() } });
  seen(deps).add(orgId);
  return { skipped: false, created };
}

type ContactRow = typeof contacts.$inferSelect;
type CompanyRow = typeof companies.$inferSelect;

export function presentContact(c: ContactRow, company?: Pick<CompanyRow, "id" | "name" | "domain"> | null) {
  return {
    id: c.id, name: c.name, displayName: c.displayName ?? null, email: c.email, phone: c.phone, title: c.title, notes: c.notes, source: c.source,
    company: company ? { id: company.id, name: company.name, domain: company.domain } : null, companyId: c.companyId,
    ownerUserId: c.ownerUserId ?? null,
    phoneE164: c.phoneE164 ?? null,
    whatsappId: c.whatsappId ?? null,
    leadState: c.leadState ?? "DEDUPED_NEW",
    leadStatus: c.leadStatus ?? "new",
    canonicalContactId: c.canonicalContactId ?? null,
    leadSource: c.leadSource ?? null,
    leadSourceRef: c.leadSourceRef ?? null,
    assignedAt: iso(c.assignedAt),
    firstResponseAt: iso(c.firstResponseAt),
    followUpAt: iso(c.followUpAt),
    lastViewedContentAt: iso(c.lastViewedContentAt),
    messageCount: c.messageCount, firstContactAt: iso(c.firstContactAt), lastContactAt: iso(c.lastContactAt),
    createdAt: c.createdAt.toISOString(), updatedAt: c.updatedAt.toISOString(), version: c.version,
  };
}
export type Contact = ReturnType<typeof presentContact>;

async function companyMap(deps: Deps, ids: (string | null)[]) {
  const list = [...new Set(ids.filter(Boolean) as string[])];
  if (!list.length) return new Map<string, CompanyRow>();
  return new Map((await deps.db.select().from(companies).where(inIds(companies.id, list))).map((c) => [c.id, c]));
}

/** R94: extra filters for saved segments. Every one is optional, so older callers read exactly as before. */
export interface ContactSegmentFilters { membership?: "lead" | "contact"; source?: "mail" | "manual" | "import" | "agent"; noCompany?: boolean; lastWithinDays?: number; lastOlderThanDays?: number; hasOpenDeal?: boolean }
export async function listContacts(deps: Deps, orgId: string, q: { q?: string; companyId?: string; limit?: number; offset?: number } & ContactSegmentFilters = {}) {
  await backfillContacts(deps, orgId);
  const conds = [
    eq(contacts.orgId, orgId),
    isNull(contacts.deletedAt),
    sql`coalesce(${contacts.leadState}, '') <> 'DEDUPED_MERGED'`,
    sql`(${contacts.canonicalContactId} is null or ${contacts.canonicalContactId} not in ('__review__', '__pending__'))`,
  ];
  if (q.companyId) conds.push(eq(contacts.companyId, q.companyId));
  if (q.source) conds.push(eq(contacts.source, q.source));
  if (q.membership) {
    const isLead = leadMembershipSql(orgId);
    conds.push(q.membership === "lead" ? isLead : not(isLead));
  }
  if (q.noCompany) conds.push(isNull(contacts.companyId));
  const day = 86_400_000;
  if (q.lastWithinDays) conds.push(sql`${contacts.lastContactAt} >= ${deps.now().getTime() - q.lastWithinDays * day}`);
  if (q.lastOlderThanDays) conds.push(sql`(${contacts.lastContactAt} is null or ${contacts.lastContactAt} < ${deps.now().getTime() - q.lastOlderThanDays * day})`);
  if (q.hasOpenDeal) conds.push(sql`exists (select 1 from ${deals} where ${deals.contactId} = ${contacts.id} and ${deals.deletedAt} is null and ${deals.stage} not in ('won','lost'))`);
  if (q.q) conds.push(containsAny([contacts.name, contacts.displayName, contacts.email, contacts.phone, contacts.phoneE164], q.q));
  const limit = Math.max(1, Math.min(q.limit !== undefined && Number.isFinite(q.limit) ? Math.trunc(q.limit) : 100, 500));
  const offset = Math.max(0, q.offset !== undefined && Number.isFinite(q.offset) ? Math.trunc(q.offset) : 0);
  // One round trip for the page with its companies, and the count beside it.
  const [rows, total] = await Promise.all([
    deps.db.select({ c: contacts, co: companies, isLead: leadMembershipSql(orgId).mapWith(Boolean) }).from(contacts).leftJoin(companies, eq(companies.id, contacts.companyId)).where(and(...conds))
      .orderBy(sql`${contacts.lastContactAt} desc nulls last`, asc(contacts.email)).limit(limit).offset(offset),
    deps.db.select({ n: sql<number>`count(*)` }).from(contacts).where(and(...conds)).get(),
  ]);
  return { contacts: rows.map((r) => ({ ...presentContact(r.c, r.co), isLead: r.isLead })), total: Number(total?.n ?? rows.length) };
}

export async function contactsByIds(deps: Deps, orgId: string, ids: string[]) {
  if (!ids.length) return [];
  const rows = await deps.db.select().from(contacts).where(and(eq(contacts.orgId, orgId), inIds(contacts.id, ids), isNull(contacts.deletedAt)));
  const cm = await companyMap(deps, rows.map((r) => r.companyId));
  return rows.map((r) => presentContact(r, r.companyId ? cm.get(r.companyId) : null));
}

export async function contactIdFor(deps: Deps, orgId: string, address: string) {
  const r = await deps.db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.orgId, orgId), eq(contacts.email, address.toLowerCase()), isNull(contacts.deletedAt))).get();
  return r?.id ?? null;
}

async function contactRow(deps: Deps, orgId: string, idOrEmail: string) {
  const c = await deps.db.select().from(contacts).where(and(eq(contacts.orgId, orgId), isNull(contacts.deletedAt), idOrEmail.includes("@") ? eq(contacts.email, idOrEmail.toLowerCase()) : eq(contacts.id, idOrEmail))).get();
  if (!c) throw notFound("Contact");
  return c;
}

/** Threads with this person, newest first, within the mailboxes the viewer can open. */
async function threadsWith(deps: Deps, orgId: string, email: string, scope: string[] | null, limit = 50) {
  const needle = addressNeedle(email);
  const rows = await deps.db.select({ threadId: messages.threadId, subject: messages.subject, date: messages.date, folder: messages.folder, mailboxId: messages.mailboxId, snippet: messages.snippet, id: messages.id, authResults: messages.authResults, fromAddress: messages.fromAddress })
    .from(messages).where(and(eq(messages.orgId, orgId), sql`${messages.folder} not in ('drafts','trash')`,
      or(eq(sql`lower(${messages.fromAddress})`, email), containsLower(messages.to, needle), containsLower(messages.cc, needle)),
      scope ? inIds(messages.mailboxId, scope) : undefined))
    .orderBy(desc(messages.date)).limit(400);
  const byThread = new Map<string, { threadId: string; subject: string; lastAt: Date; firstAt: Date; count: number; lastDirection: "inbound" | "outbound"; snippet: string; messageId: string; mailboxId: string }>();
  for (const r of rows) {
    const t = byThread.get(r.threadId);
    if (t) { t.count++; if (r.date < t.firstAt) t.firstAt = r.date; continue; }
    // Round 2 (PR 23): Multies' own mail (an invite, a reset) shows its preview without links or codes, here and in MCP
    // contact_timeline, as every other read path does.
    const cleaned = cleanSnippet(r.snippet);
    const snippet = withheldRow(r, deps.config.systemFrom.address) ? withoutSecrets(cleaned).trim() : cleaned;
    byThread.set(r.threadId, { threadId: r.threadId, subject: r.subject, lastAt: r.date, firstAt: r.date, count: 1, lastDirection: r.folder === "sent" ? "outbound" : "inbound", snippet, messageId: r.id, mailboxId: r.mailboxId });
  }
  return [...byThread.values()].slice(0, limit).map((t) => ({ ...t, lastAt: t.lastAt.toISOString(), firstAt: t.firstAt.toISOString() }));
}

export async function contactDetail(deps: Deps, actor: SuiteActor, idOrEmail: string) {
  const c = await contactRow(deps, actor.orgId, idOrEmail);
  const scope = await scopeOf(deps, actor);
  const { linked, listTasks } = await import("./tasks");
  const [company, threads, linkedTaskIds, contactDeals, history, qualification] = await Promise.all([
    c.companyId ? deps.db.select().from(companies).where(eq(companies.id, c.companyId)).get() : Promise.resolve(undefined),
    c.email ? threadsWith(deps, actor.orgId, c.email, scope) : Promise.resolve([]),
    linked(deps, actor.orgId, "contact", c.id, "task"),
    deps.db.select().from(deals).where(and(eq(deals.orgId, actor.orgId), eq(deals.contactId, c.id), isNull(deals.deletedAt))),
    timeline(deps, actor.orgId, "contact", c.id, 50),
    deps.db.select({ isLead: leadMembershipSql(actor.orgId).mapWith(Boolean) }).from(contacts)
      .where(and(eq(contacts.orgId, actor.orgId), eq(contacts.id, c.id))).get(),
  ]);
  const threadIds = threads.map((t) => t.threadId);
  const fromThreads = threadIds.length ? await deps.db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.orgId, actor.orgId), inIds(tasks.threadId, threadIds.slice(0, 200)), isNull(tasks.deletedAt))) : [];
  const taskIds = [...new Set([...linkedTaskIds, ...fromThreads.map((t) => t.id)])];
  const all = taskIds.length ? (await listTasks(deps, actor, { includeSubtasks: true, limit: 1000 })).filter((t) => taskIds.includes(t.id)) : [];
  // One merged timeline: threads, tasks and deals, newest first.
  const items = [
    ...threads.map((t) => ({ kind: "thread" as const, at: t.lastAt, thread: t })),
    ...all.map((t) => ({ kind: "task" as const, at: t.createdAt, task: t })),
    ...contactDeals.map((d) => ({ kind: "deal" as const, at: d.updatedAt.toISOString(), deal: presentDeal(d) })),
  ].sort((x, y) => (x.at < y.at ? 1 : -1));
  return { contact: { ...presentContact(c, company ?? null), isLead: qualification?.isLead ?? false }, threads, tasks: all, deals: contactDeals.map(presentDeal), timeline: items, activity: history };
}

/** The most recent attachments on mail to/from this contact, inside the caller’s existing mailbox scope. */
export async function contactFiles(deps: Deps, actor: SuiteActor, id: string) {
  const contact = await contactRow(deps, actor.orgId, id);
  if (!contact.email) return [];
  const scope = await scopeOf(deps, actor);
  if (scope?.length === 0) return [];
  const mail = contact.email.toLowerCase();
  const needle = addressNeedle(mail);
  const files = await deps.db.select({
    id: attachments.id, filename: attachments.filename, sizeBytes: attachments.sizeBytes,
    date: messages.date, messageId: messages.id,
    available: sql<boolean>`(${attachments.contentB64} is not null or ${attachments.storageKey} is not null)`.mapWith(Boolean),
  }).from(attachments).innerJoin(messages, eq(messages.id, attachments.messageId)).where(and(
    eq(messages.orgId, actor.orgId),
    sql`${messages.folder} not in ('drafts','trash')`,
    or(eq(sql`lower(${messages.fromAddress})`, mail), containsLower(messages.to, needle), containsLower(messages.cc, needle)),
    scope ? inIds(messages.mailboxId, scope) : undefined,
    not(withheldSql(deps.config.systemFrom.address)),
  )).orderBy(desc(messages.date), desc(attachments.id)).limit(25);
  return files.map((f) => ({ ...f, date: f.date.toISOString() }));
}

/** Qualify this record in place without triggering intake, dedupe, assignment or outreach. */
export async function promoteContactToLead(deps: Deps, actor: SuiteActor, id: string) {
  assertWritable(actor);
  if (actor.role === "guest") throw new HttpError(403, "forbidden", "Guests cannot qualify contacts.");
  const liveContact = and(eq(contacts.orgId, actor.orgId), eq(contacts.id, id), isNull(contacts.deletedAt), canonicalContactSql());
  const changed = await deps.db.update(contacts).set({
    leadSource: "manual",
    version: sql`${contacts.version} + 1`,
    updatedAt: deps.now(),
  }).where(and(liveContact, not(leadMembershipSql(actor.orgId))))
    .returning({ id: contacts.id, version: contacts.version });
  if (changed.length) {
    await recordWrite(deps, actor, {
      entityType: "contact", entityId: id, op: "update", version: changed[0].version,
      verb: "qualified_as_lead", data: { isLead: true },
    });
  } else {
    const existing = await deps.db.select({ id: contacts.id }).from(contacts).where(liveContact).get();
    if (!existing) throw notFound("Contact");
  }
  return { contactId: id, isLead: true as const };
}

async function assertOrgMember(deps: Deps, orgId: string, userId: string) {
  const m = await deps.db.select({ id: members.id }).from(members)
    .where(and(eq(members.organizationId, orgId), eq(members.userId, userId))).get();
  if (!m) throw new HttpError(422, "validation_failed", "That person is not in this workspace.");
}

export async function createContact(deps: Deps, actor: SuiteActor, input: { email: string; name?: string; displayName?: string | null; phone?: string; title?: string; notes?: string; companyId?: string | null; ownerUserId?: string | null }) {
  assertWritable(actor);
  const email = input.email.trim().toLowerCase();
  const exists = await deps.db.select({ id: contacts.id, deletedAt: contacts.deletedAt }).from(contacts).where(and(eq(contacts.orgId, actor.orgId), eq(contacts.email, email))).get();
  if (exists && !exists.deletedAt) throw new HttpError(409, "contact_exists", "There's already a contact with that email.");
  if (input.ownerUserId) await assertOrgMember(deps, actor.orgId, input.ownerUserId);
  const companyId = input.companyId !== undefined ? input.companyId : await ensureCompany(deps, actor, email.split("@")[1] ?? "");
  const now = deps.now();
  const id = exists?.id ?? sortableId("con", now.getTime());
  const displayName = input.displayName?.trim() || null;
  const values = { orgId: actor.orgId, companyId, ownerUserId: input.ownerUserId ?? null, name: input.name?.trim() ?? "", displayName, email, phone: input.phone ?? null, title: input.title ?? null, notes: input.notes ?? "", source: actor.agentId ? "agent" as const : "manual" as const, ...createdBy(actor), updatedAt: now, deletedAt: null };
  if (exists) await deps.db.update(contacts).set(values).where(eq(contacts.id, id));
  else await deps.db.insert(contacts).values({ id, ...values, createdAt: now });
  await recordWrite(deps, actor, { entityType: "contact", entityId: id, op: "create", verb: "created", data: { email }, event: "contact.created", eventData: { id, email, name: values.name, displayName, companyId } });
  return (await contactsByIds(deps, actor.orgId, [id]))[0];
}

export async function updateContact(deps: Deps, actor: SuiteActor, idOrEmail: string, patch: { name?: string; displayName?: string | null; phone?: string | null; title?: string | null; notes?: string; companyId?: string | null; ownerUserId?: string | null }) {
  assertWritable(actor);
  const c = await contactRow(deps, actor.orgId, idOrEmail);
  if (patch.companyId) { const co = await deps.db.select({ id: companies.id }).from(companies).where(and(eq(companies.id, patch.companyId), eq(companies.orgId, actor.orgId))).get(); if (!co) throw notFound("Company"); }
  if (patch.ownerUserId) await assertOrgMember(deps, actor.orgId, patch.ownerUserId);
  const normalizedPatch = {
    ...patch,
    ...(patch.displayName !== undefined ? { displayName: patch.displayName?.trim() || null } : {}),
  };
  await deps.db.update(contacts).set({ ...normalizedPatch, updatedAt: deps.now(), version: c.version + 1 }).where(eq(contacts.id, c.id));
  await recordWrite(deps, actor, { entityType: "contact", entityId: c.id, op: "update", version: c.version + 1, verb: "updated", data: { fields: Object.keys(patch) }, event: "contact.updated", eventData: { id: c.id, fields: Object.keys(patch) } });
  return (await contactsByIds(deps, actor.orgId, [c.id]))[0];
}

/** For agents: create the contact, or update it when the email is already known. */
export async function upsertContact(deps: Deps, actor: SuiteActor, input: { email: string; name?: string; displayName?: string | null; phone?: string; title?: string; notes?: string; companyId?: string | null; ownerUserId?: string | null }) {
  const id = await contactIdFor(deps, actor.orgId, input.email);
  if (!id) return createContact(deps, actor, input);
  const { email: _e, ...patch } = input;
  void _e;
  return updateContact(deps, actor, id, patch);
}

export async function deleteContact(deps: Deps, actor: SuiteActor, id: string) {
  assertWritable(actor);
  const c = await contactRow(deps, actor.orgId, id);
  const now = deps.now();
  const [removed] = await deps.db.update(contacts).set({ deletedAt: now, updatedAt: now, version: sql`${contacts.version} + 1` })
    .where(and(eq(contacts.id, c.id), eq(contacts.orgId, actor.orgId), isNull(contacts.deletedAt))).returning({ version: contacts.version });
  if (!removed) throw notFound("Contact");
  await recordWrite(deps, actor, { entityType: "contact", entityId: c.id, op: "delete", verb: "deleted", version: removed.version, data: { email: c.email } });
  return { ok: true, version: removed.version };
}

export async function listCompanies(deps: Deps, orgId: string, q: { q?: string } = {}) {
  await backfillContacts(deps, orgId);
  const rows = await deps.db.select({ c: companies, n: sql<number>`(select count(*) from contacts where contacts.company_id = ${companies.id} and contacts.deleted_at is null)`, last: sql<number | null>`(select max(last_contact_at) from contacts where contacts.company_id = ${companies.id})` })
    .from(companies).where(and(eq(companies.orgId, orgId), isNull(companies.deletedAt), q.q ? containsAny([companies.name, companies.domain], q.q) : undefined))
    .orderBy(sql`3 desc nulls last`).limit(500);
  return rows.map((r) => ({ id: r.c.id, name: r.c.name, domain: r.c.domain, notes: r.c.notes, contactCount: Number(r.n), lastContactAt: r.last ? new Date(Number(r.last)).toISOString() : null }));
}

export async function getCompany(deps: Deps, orgId: string, id: string) {
  const c = await deps.db.select().from(companies).where(and(eq(companies.id, id), eq(companies.orgId, orgId), isNull(companies.deletedAt))).get();
  if (!c) throw notFound("Company");
  const people = await listContacts(deps, orgId, { companyId: id, limit: 200 });
  const ds = await deps.db.select().from(deals).where(and(eq(deals.orgId, orgId), eq(deals.companyId, id), isNull(deals.deletedAt)));
  return { company: { id: c.id, name: c.name, domain: c.domain, notes: c.notes }, contacts: people.contacts, deals: ds.map(presentDeal) };
}

export async function updateCompany(deps: Deps, actor: SuiteActor, id: string, patch: { name?: string; notes?: string }) {
  assertWritable(actor);
  const c = await deps.db.select().from(companies).where(and(eq(companies.id, id), eq(companies.orgId, actor.orgId))).get();
  if (!c) throw notFound("Company");
  await deps.db.update(companies).set({ ...patch, updatedAt: deps.now(), version: c.version + 1 }).where(eq(companies.id, id));
  await recordWrite(deps, actor, { entityType: "company", entityId: id, op: "update", verb: "updated", data: { fields: Object.keys(patch) } });
  return getCompany(deps, actor.orgId, id);
}

/** Atomically merges duplicateId into primaryId: coalesces blank fields, reparents deals & CRM entries, soft-deletes duplicate. */
export async function mergeContacts(deps: Deps, actor: SuiteActor, input: { primaryId: string; duplicateId: string }) {
  assertWritable(actor);
  if (!input.primaryId || !input.duplicateId || input.primaryId === input.duplicateId) {
    throw new HttpError(422, "validation_failed", "Pick two different contacts to merge.");
  }
  const primary = await contactRow(deps, actor.orgId, input.primaryId);
  const duplicate = await contactRow(deps, actor.orgId, input.duplicateId);
  // Ordinary directory merging does not move lead activity or assignment history.
  const qualified = await deps.db.select({ id: contacts.id }).from(contacts).where(and(
    eq(contacts.orgId, actor.orgId), eq(contacts.id, duplicate.id), leadMembershipSql(actor.orgId),
  )).get();
  if (qualified) throw new HttpError(409, "lead_merge_required", "Use lead dedupe to merge a lead and keep its history.");
  const now = deps.now();

  const mergedNotes = [primary.notes.trim(), duplicate.notes.trim()].filter(Boolean).join("\n\n");
  await deps.db.update(contacts).set({
    name: primary.name || duplicate.name,
    displayName: primary.displayName || duplicate.displayName || null,
    phone: primary.phone || duplicate.phone,
    title: primary.title || duplicate.title,
    companyId: primary.companyId || duplicate.companyId,
    notes: mergedNotes,
    messageCount: primary.messageCount + duplicate.messageCount,
    firstContactAt: primary.firstContactAt && duplicate.firstContactAt
      ? (primary.firstContactAt < duplicate.firstContactAt ? primary.firstContactAt : duplicate.firstContactAt)
      : (primary.firstContactAt ?? duplicate.firstContactAt),
    lastContactAt: primary.lastContactAt && duplicate.lastContactAt
      ? (primary.lastContactAt > duplicate.lastContactAt ? primary.lastContactAt : duplicate.lastContactAt)
      : (primary.lastContactAt ?? duplicate.lastContactAt),
    updatedAt: now,
    version: primary.version + 1,
  }).where(and(eq(contacts.id, primary.id), eq(contacts.orgId, actor.orgId)));

  await deps.db.update(deals).set({ contactId: primary.id, updatedAt: now }).where(and(eq(deals.orgId, actor.orgId), eq(deals.contactId, duplicate.id)));
  await deps.db.update(crmEntries).set({ entityId: primary.id, updatedAt: now })
    .where(and(eq(crmEntries.orgId, actor.orgId), eq(crmEntries.entityType, "contact"), eq(crmEntries.entityId, duplicate.id)));
  await deps.db.update(contacts).set({ deletedAt: now, updatedAt: now, version: duplicate.version + 1 })
    .where(and(eq(contacts.id, duplicate.id), eq(contacts.orgId, actor.orgId)));

  await recordWrite(deps, actor, { entityType: "contact", entityId: primary.id, op: "update", version: primary.version + 1, verb: "merged", data: { mergedFrom: duplicate.id } });
  return { merged: true, primary: (await contactsByIds(deps, actor.orgId, [primary.id]))[0], removedId: duplicate.id };
}

/** Atomically merges duplicateId company into primaryId: reparents contacts, deals, and CRM entries, soft-deletes duplicate. */
export async function mergeCompanies(deps: Deps, actor: SuiteActor, input: { primaryId: string; duplicateId: string }) {
  assertWritable(actor);
  if (!input.primaryId || !input.duplicateId || input.primaryId === input.duplicateId) {
    throw new HttpError(422, "validation_failed", "Pick two different companies to merge.");
  }
  const primary = await deps.db.select().from(companies).where(and(eq(companies.id, input.primaryId), eq(companies.orgId, actor.orgId), isNull(companies.deletedAt))).get();
  const duplicate = await deps.db.select().from(companies).where(and(eq(companies.id, input.duplicateId), eq(companies.orgId, actor.orgId), isNull(companies.deletedAt))).get();
  if (!primary || !duplicate) throw notFound("Company");
  const now = deps.now();

  const mergedNotes = [primary.notes.trim(), duplicate.notes.trim()].filter(Boolean).join("\n\n");
  await deps.db.update(companies).set({
    name: primary.name || duplicate.name,
    domain: primary.domain || duplicate.domain,
    notes: mergedNotes,
    updatedAt: now,
    version: primary.version + 1,
  }).where(and(eq(companies.id, primary.id), eq(companies.orgId, actor.orgId)));

  await deps.db.update(contacts).set({ companyId: primary.id, updatedAt: now }).where(and(eq(contacts.orgId, actor.orgId), eq(contacts.companyId, duplicate.id)));
  await deps.db.update(deals).set({ companyId: primary.id, updatedAt: now }).where(and(eq(deals.orgId, actor.orgId), eq(deals.companyId, duplicate.id)));
  await deps.db.update(crmEntries).set({ entityId: primary.id, updatedAt: now })
    .where(and(eq(crmEntries.orgId, actor.orgId), eq(crmEntries.entityType, "company"), eq(crmEntries.entityId, duplicate.id)));
  await deps.db.update(companies).set({ deletedAt: now, updatedAt: now, version: duplicate.version + 1 })
    .where(and(eq(companies.id, duplicate.id), eq(companies.orgId, actor.orgId)));

  await recordWrite(deps, actor, { entityType: "company", entityId: primary.id, op: "update", version: primary.version + 1, verb: "merged", data: { mergedFrom: duplicate.id } });
  return { merged: true, primary: (await getCompany(deps, actor.orgId, primary.id)).company, removedId: duplicate.id };
}

// ---------------------------------------------------------------- deals

export const DEAL_STAGES = [
  { id: "lead", name: "Lead" },
  { id: "qualified", name: "Qualified" },
  { id: "proposal", name: "Proposal sent" },
  { id: "won", name: "Won" },
  { id: "lost", name: "Lost" },
] as const;
export type DealStage = (typeof DEAL_STAGES)[number]["id"];
/** R94: the win chance a deal gets from its stage unless someone sets its own. */
export const DEAL_PROBABILITY: Record<DealStage, number> = { lead: 10, qualified: 30, proposal: 60, won: 100, lost: 0 };
/** R94: the chance used for the forecast. Won and lost are always 100 and 0; open stages use the deal's own value when set. */
export function dealProbability(stage: DealStage, own: number | null | undefined) {
  if (stage === "won" || stage === "lost") return DEAL_PROBABILITY[stage];
  return own === null || own === undefined ? DEAL_PROBABILITY[stage] : Math.max(0, Math.min(100, Math.round(own)));
}

type DealRow = typeof deals.$inferSelect;
function presentDeal(d: DealRow) {
  return { id: d.id, title: d.title, stage: d.stage, value: d.valueCents / 100, valueCents: d.valueCents, currency: "AUD", contactId: d.contactId, companyId: d.companyId, ownerUserId: d.ownerUserId, expectedClose: iso(d.expectedCloseAt), position: d.position, createdAt: d.createdAt.toISOString(), updatedAt: d.updatedAt.toISOString(), version: d.version, probability: dealProbability(d.stage, d.probability), probabilitySet: d.probability !== null && d.probability !== undefined, closeReason: d.closeReason ?? null, closedAt: iso(d.closedAt) };
}
export type Deal = ReturnType<typeof presentDeal>;

export async function listDeals(deps: Deps, orgId: string) {
  const rows = await deps.db.select().from(deals).where(and(eq(deals.orgId, orgId), isNull(deals.deletedAt))).orderBy(asc(deals.position));
  const people = await contactsByIds(deps, orgId, [...new Set(rows.map((r) => r.contactId).filter(Boolean) as string[])]);
  const cm = await companyMap(deps, rows.map((r) => r.companyId));
  return {
    stages: DEAL_STAGES.map((s) => ({ ...s, total: rows.filter((r) => r.stage === s.id).reduce((n, r) => n + r.valueCents, 0) / 100 })),
    deals: rows.map((r) => ({ ...presentDeal(r), contact: people.find((p) => p.id === r.contactId) ?? null, company: r.companyId && cm.get(r.companyId) ? { id: r.companyId, name: cm.get(r.companyId)!.name } : null })),
  };
}

async function dealRow(deps: Deps, orgId: string, id: string) {
  const d = await deps.db.select().from(deals).where(and(eq(deals.id, id), eq(deals.orgId, orgId), isNull(deals.deletedAt))).get();
  if (!d) throw notFound("Deal");
  return d;
}

export async function createDeal(deps: Deps, actor: SuiteActor, input: { title: string; stage?: DealStage; value?: number; contactId?: string | null; companyId?: string | null; expectedClose?: string | null; probability?: number | null; closeReason?: string | null }, opts: { id?: string; retry?: boolean } = {}) {
  assertWritable(actor);
  if (opts.id && opts.retry && await deps.db.select({ id: deals.id }).from(deals).where(and(eq(deals.id, opts.id), eq(deals.orgId, actor.orgId))).get()) return presentDeal(await dealRow(deps, actor.orgId, opts.id)); // R52 (MB-239): a retry under the same Idempotency-Key returns what the first attempt made
  let companyId = input.companyId ?? null;
  if (input.contactId) { const c = await contactRow(deps, actor.orgId, input.contactId); companyId = companyId ?? c.companyId; }
  const now = deps.now();
  const id = opts.id ?? sortableId("del", now.getTime()); // R51 (MB-239)
  const max = await deps.db.select({ p: sql<number>`coalesce(max(${deals.position}), 0)` }).from(deals).where(and(eq(deals.orgId, actor.orgId), eq(deals.stage, input.stage ?? "lead"))).get();
  const closing = input.stage === "won" || input.stage === "lost";
  await deps.db.insert(deals).values({ id, orgId: actor.orgId, title: input.title.trim(), probability: input.probability ?? null, closeReason: closing ? input.closeReason?.trim() || null : null, closedAt: closing ? now : null, stage: input.stage ?? "lead", valueCents: Math.round((input.value ?? 0) * 100), contactId: input.contactId ?? null, companyId, ownerUserId: actor.userId || null, expectedCloseAt: parseDate(input.expectedClose), position: Number(max?.p ?? 0) + 1024, ...createdBy(actor), createdAt: now, updatedAt: now });
  const deal = presentDeal(await dealRow(deps, actor.orgId, id));
  await recordWrite(deps, actor, { entityType: "deal", entityId: id, op: "create", verb: "created", data: { title: deal.title }, event: "deal.created", eventData: { deal } });
  if (deal.contactId) await recordWrite(deps, actor, { entityType: "contact", entityId: deal.contactId, op: "update", verb: "deal_created", data: { dealId: id, title: deal.title } });
  return deal;
}

/** R94: moving into Won or Lost stamps the close date (and keeps a reason when given); moving out clears both. */
export function dealCloseFields(d: { stage: DealStage; closedAt: Date | null }, patch: { stage?: DealStage; closeReason?: string | null }, now: Date) {
  const closed = (s: DealStage) => s === "won" || s === "lost";
  const next = patch.stage ?? d.stage;
  if (!closed(next)) return patch.stage !== undefined && closed(d.stage) ? { closedAt: null, closeReason: null } : {};
  const out: { closedAt?: Date; closeReason?: string | null } = {};
  if (patch.stage !== undefined && patch.stage !== d.stage) out.closedAt = now;
  else if (!d.closedAt) out.closedAt = now;
  if (patch.closeReason !== undefined) out.closeReason = patch.closeReason?.trim() || null;
  else if (patch.stage !== undefined && patch.stage !== d.stage) out.closeReason = null;
  return out;
}

export async function updateDeal(deps: Deps, actor: SuiteActor, id: string, patch: { title?: string; stage?: DealStage; value?: number; contactId?: string | null; companyId?: string | null; expectedClose?: string | null; position?: number; probability?: number | null; closeReason?: string | null }) {
  assertWritable(actor);
  const d = await dealRow(deps, actor.orgId, id);
  await deps.db.update(deals).set({
    ...(patch.title !== undefined ? { title: patch.title.trim() } : {}),
    ...(patch.stage !== undefined ? { stage: patch.stage } : {}),
    ...(patch.value !== undefined ? { valueCents: Math.round(patch.value * 100) } : {}),
    ...(patch.contactId !== undefined ? { contactId: patch.contactId } : {}),
    ...(patch.companyId !== undefined ? { companyId: patch.companyId } : {}),
    ...(patch.expectedClose !== undefined ? { expectedCloseAt: parseDate(patch.expectedClose) } : {}),
    ...(patch.position !== undefined ? { position: patch.position } : {}),
    ...(patch.probability !== undefined ? { probability: patch.probability === null ? null : Math.max(0, Math.min(100, Math.round(patch.probability))) } : {}),
    ...dealCloseFields(d, patch, deps.now()),
    updatedAt: deps.now(), version: d.version + 1,
  }).where(eq(deals.id, id));
  const deal = presentDeal(await dealRow(deps, actor.orgId, id));
  await recordWrite(deps, actor, { entityType: "deal", entityId: id, op: "update", version: deal.version, verb: patch.stage && patch.stage !== d.stage ? "moved" : "updated", data: patch.stage ? { from: d.stage, to: patch.stage } : { fields: Object.keys(patch) }, event: "deal.updated", eventData: { deal } });
  return deal;
}

export async function deleteDeal(deps: Deps, actor: SuiteActor, id: string) {
  assertWritable(actor);
  await dealRow(deps, actor.orgId, id);
  const now = deps.now();
  const [removed] = await deps.db.update(deals).set({ deletedAt: now, updatedAt: now, version: sql`${deals.version} + 1` })
    .where(and(eq(deals.id, id), eq(deals.orgId, actor.orgId), isNull(deals.deletedAt))).returning({ version: deals.version });
  if (!removed) throw notFound("Deal");
  await recordWrite(deps, actor, { entityType: "deal", entityId: id, op: "delete", verb: "deleted", version: removed.version });
  return { ok: true, version: removed.version };
}

export async function restoreRemovedCrmRecord(deps: Deps, actor: SuiteActor, type: "contact" | "deal", id: string, version: number) {
  assertWritable(actor);
  const now = deps.now();
  const who = actorOf(actor);
  if (!who.id || actor.role === "guest") throw notFound("Recently removed record");
  // Only restore the caller's exact explicit removal. A merge, automated cleanup,
  // another removal, or later edits must not be undone by a stale button.
  const removal = await deps.db.select({ id: changes.entityId, at: changes.createdAt }).from(changes).where(and(
    eq(changes.orgId, actor.orgId), eq(changes.entityType, type), eq(changes.entityId, id),
    eq(changes.op, "delete"), eq(changes.verb, "deleted"), eq(changes.version, version),
    eq(changes.actorType, who.type), eq(changes.actorId, who.id),
  )).orderBy(desc(changes.seq)).get();
  if (!removal || now.getTime() - removal.at.getTime() > 15 * 60_000) throw notFound("Recently removed record");
  try {
    const table = type === "contact" ? contacts : deals;
    const [restored] = await deps.db.update(table).set({ deletedAt: null, updatedAt: now, version: version + 1 })
      .where(and(eq(table.orgId, actor.orgId), eq(table.id, id), eq(table.version, version), isNotNull(table.deletedAt)))
      .returning({ id: table.id });
    if (!restored) throw notFound("Recently removed record");
  } catch (e) {
    if (e instanceof Error && /unique constraint/i.test(e.message)) {
      throw new HttpError(409, "restore_conflict", "An active contact already uses this email address or phone number.");
    }
    throw e;
  }
  await recordWrite(deps, actor, { entityType: type, entityId: id, op: "update", verb: "restored", version: version + 1 });
  return { ok: true };
}

async function findAutomatedMailContacts(deps: Deps, orgId: string) {
  const [rows, dealRows] = await Promise.all([
    deps.db
      .select({ id: contacts.id, name: contacts.name, email: contacts.email, notes: contacts.notes })
      .from(contacts)
      .where(and(eq(contacts.orgId, orgId), eq(contacts.source, "mail"), isNull(contacts.deletedAt), not(leadMembershipSql(orgId)))),
    deps.db
      .select({ contactId: deals.contactId })
      .from(deals)
      .where(and(eq(deals.orgId, orgId), isNull(deals.deletedAt))),
  ]);
  const linked = new Set(dealRows.map((d) => d.contactId).filter((x): x is string => !!x));
  return rows.filter((r) => !!r.email && isAutomatedAddress(r.email) && !r.notes.trim() && !linked.has(r.id));
}

export async function previewAutomatedContacts(deps: Deps, actor: SuiteActor) {
  const hits = await findAutomatedMailContacts(deps, actor.orgId);
  return {
    count: hits.length,
    contacts: hits.slice(0, 50).map((r) => ({ id: r.id, name: r.name, email: r.email })),
  };
}

export async function cleanupAutomatedContacts(deps: Deps, actor: SuiteActor) {
  assertWritable(actor);
  const hits = await findAutomatedMailContacts(deps, actor.orgId);
  if (!hits.length) return { removed: 0 };
  const now = deps.now();
  const ids = hits.map((r) => r.id);
  await inChunks(ids, (chunk) =>
    deps.db.update(contacts).set({ deletedAt: now, updatedAt: now }).where(and(eq(contacts.orgId, actor.orgId), inIds(contacts.id, chunk), not(leadMembershipSql(actor.orgId)))),
  );
  await recordWrite(deps, actor, {
    entityType: "contact",
    entityId: ids[0]!,
    op: "delete",
    verb: "cleaned",
    data: { removed: ids.length, automated: true },
  });
  return { removed: ids.length };
}
