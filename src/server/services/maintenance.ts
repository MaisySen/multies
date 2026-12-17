import { enforceGracePeriods } from "./billing/dunning";
import { isD1LimitError } from "../lib/d1-limit";
import { expireApprovals, pruneAgentEvents } from "./agents";
import { pruneImports } from "./import";
import { pruneDeliveries, retryDueDeliveries } from "./developer/webhooks";
import { and, eq, gt, gte, inArray, isNull, lte, ne, or, sql, type SQLWrapper } from "drizzle-orm";
import type { Deps } from "../context";
import type { DB } from "../db";
import { appSettings } from "../db/schema";
import { migrationDriver, pendingMigrations } from "../db";
import { lt } from "drizzle-orm";
import { agentTriggers, automations, dataMoves, flowDigestItems, flowRuns, flowWatches, jobs, mailboxAccessLog, mailConnections, mailSchedules, organizations, sendApprovals, sessions, socialPosts, verifications, webhookDeliveries, workSyncConnections } from "../db/schema";
import { purgeDemoWorkspaces } from "./demo";
import { recheckStaleDomains, releaseStaleDomainClaims } from "./domains";
import { checkWriteBudget, optionalWritesPaused } from "./write-budget";
import { randomToken } from "../lib/crypto";
import { pruneRateLimits } from "../lib/rate-limit";
import { pruneIdempotencyKeys } from "../lib/idempotency";
import { pruneWebhookReceipts } from "../lib/webhook-receipts";
import { pruneLockouts } from "./lockout";
import { inIds } from "../lib/sql-chunks";
import { pruneJobs, runDueJobs } from "./jobs";
import { crossCheck, recordUptimeCheck } from "./status";
import "./mail/deliver-job";
import "./system-mail";
import "./suite/push";
import "./suite/notify-centre-r97"; // R97: notify.mail job
import "./billing/referral-job";
import { featureOn, featurePassOn } from "./console/flags"; // OPS1 feature flags

/**
 * Periodic housekeeping: drain the job queue, record the uptime self check, re-check
 * DNS, expire sessions, purge old sandboxes, apply billing grace periods and prune
 * short-lived tables. Each step is isolated so one failure cannot stop the others.
 */
export async function runMaintenance(deps: Deps, opts: { rotate?: boolean; probe?: boolean } = {}) {
  // OPS1 feature flags: the passes below follow the platform wide value (a global kill switch stops background work
  // too). The cron entry points (entry/worker.ts scheduled, entry/node.ts tick) load the overrides before this runs.
  // R50 (CPU limit): the 15 minute cron pass cost the Worker 50 to 60 ms of CPU, about 27 statements each time. With
  // rotate (the cron sets it) housekeeping that can wait an hour runs in one of the four passes of each hour, a
  // different group each quarter, so a pass carries about 10 fewer statements. Work people wait on (jobs, mail,
  // imports, reminders, triggers, webhook retries, approvals) still runs every pass. Without rotate everything runs.
  const slot = opts.rotate ? Math.floor(deps.now().getUTCMinutes() / 15) : -1;
  // R51 (CPU): most passes find nothing to do. With probe (the cron sets it, through rotate) one statement asks which
  // of the steps below have anything waiting, and a step with nothing waiting is skipped (about 10 statements to 1 on
  // an idle pass). If the probe itself fails, every step runs as before.
  const has = (opts.probe ?? opts.rotate) ? await probeWaiting(deps) : ALL_WAITING;
  const inSlot = (k: number) => slot < 0 || slot === k;
  const step = async <T>(name: string, fn: () => Promise<T>): Promise<T | undefined> => {
    try { return await fn(); } catch (err) {
      // A busy or briefly unavailable database is not a bug: the step runs again on the next pass.
      if (isTransientDbError(err) || isD1LimitError(err)) { deps.log?.warn("maintenance.step_skipped", { step: name, error: err }); return undefined; }
      deps.log?.error("maintenance.step_failed", { step: name, error: err }); deps.reportError?.(err, { maintenance: name }); return undefined;
    }
  };
  // The demo seed makes hundreds of queries, enough with the other steps to pass the Workers
  // limit on calls per invocation, so it runs in its own request (POST /api/account/demo/seed).
  // Each run takes at most 20 jobs and about 10 seconds of them; the rest wait five minutes.
  // R41: imports left behind (page closed for 10 minutes): at most 5 a pass get their one "paused" email. One indexed
  // read when none. R42: it runs before the jobs step, so the email it queues goes out in this same pass (staging's
  // cron is hourly, so after the jobs step the email waited a whole extra hour).
  // R43: kept imports (the upload waits in KV) carry on here when their page has closed: at most 2 runs a pass, each a
  // few steps as the person who started it. Runs before the jobs step, so a "finished" email goes out in this pass.
  if (has.moves) await step("data_move_continue", async () => (await import("./data-move/continue")).continueKeptMoves(deps));
  if (has.moves) await step("data_move_nudge", async () => (await import("./data-move/service")).nudgeLeftBehindMoves(deps));
  const jobsRun = !has.jobs ? { ran: 0, failed: 0, dead: 0 } : await step("jobs", () => runDueJobs(deps, 20, { excludeTypes: ["demo.seed_suite"], budgetMs: 10_000 }));
  // R91: dashboards plus (DASHBOARDS_PLUS only): due data source refreshes, alerts and report mails, each bounded per pass.
  if (featureOn(deps, "dashboardsPlus")) await step("dashboards_plus", async () => (await import("./suite/dash-r91-cron")).runDashboardsPlus(deps));
  // The remaining steps touch different tables and don't depend on each other, so they run
  // together: one after another they were a chain of round trips (Sentry MYMAIL-API-4).
  const [uptime, crossChecks, legacy, dunning, approvalsExpired, reminders, , writes] = await Promise.all([
    step("uptime", () => recordUptimeCheck(deps)),
    inSlot(2) ? step("cross_check", () => crossCheck(deps)) : Promise.resolve(undefined),
    step("legacy", () => legacyMaintenance(deps, inSlot(0), has.webhooks)),
    inSlot(2) ? step("dunning", () => enforceGracePeriods(deps)) : Promise.resolve(undefined),
    has.approvals ? step("approvals", () => expireApprovals(deps)) : Promise.resolve(0),
    !has.dueSoon ? Promise.resolve(undefined) : step("due_reminders", async () => (await import("./suite/automations")).runDueReminders(deps)),
    // R24.4: due_passed rules (reads only when there are none; pauses at a warn or shed write budget).
    !has.duePassed ? Promise.resolve(undefined) : step("due_passed", async () => (await import("./suite/automations-r24")).runDuePassed(deps)),
    // Reads the account's D1 writes today from analytics (no database write) and alerts past 60%.
    step("write_budget", () => checkWriteBudget(deps)),
  ]);
  // PRIV1b (P60): connections still waiting for their emailed code after a day go (one indexed read when none).
  if (inSlot(3) && deps.config.mailConnect.enabled) await step("connect_pending", async () => (await import("./connect")).pruneUnverifiedConnections(deps));
  // Connected mailboxes: each due one is handed to its own invocation (services/connect/sync.ts).
  const mailSync = !has.mailSync ? { dispatched: 0 } : await step("mail_sync", async () => (await import("./connect/sync")).runDueMailSyncs(deps));
  // Round 20: scheduled sends, snoozes and reminders that are due. Reads first; an idle pass writes nothing.
  const mailSchedules = !has.mailSchedules ? undefined : await step("mail_schedules", async () => (await import("./mail/schedules")).runMailSchedules(deps));
  // R28 (DF-3 slice 3): schedule triggers that are due queue agent runs. One read on a partial index; idle writes nothing.
  const agentTriggersRun = !has.agentTriggers ? undefined : await step("agent_triggers", async () => (await import("./suite/agent-triggers")).runDueTriggers(deps));
  // R80C: social posts that are due go out (Composio or Direct Social); old post images go once an hour.
  const hasSocialPlatform = !!deps.config.integrations.composio || !!deps.config.direct.threads || deps.config.socialTestNetwork === true;
  const socialRun = !has.social || !hasSocialPlatform ? undefined : await step("social_posts", async () => (await import("./integrations/social")).runDueSocialPosts(deps));
  if (inSlot(1) && hasSocialPlatform) await step("social_media_prune", async () => (await import("./integrations/social")).pruneSocialMedia(deps));
  // R90: flows. Waits that are over carry on, a few due page and feed watches are checked, due digests go out. Idle: three reads in the probe, nothing here.
  if (featurePassOn(deps, "flows") && (has.flowRuns || has.flowWatches || has.flowDigests)) await step("flows", async () => {
    const fl = await import("./suite/flows");
    if (has.flowRuns) await fl.resumeDueRuns(deps);
    if (has.flowWatches) await (await import("./suite/flow-watch")).runDueWatches(deps);
    if (has.flowDigests) await fl.sendDueDigests(deps);
  });
  // R117: evergreen posts fill free slots in the next two days, once an hour (one bounded read when there are none).
  if (inSlot(1) && hasSocialPlatform && featurePassOn(deps, "socialP2")) await step("social_evergreen", async () => (await import("./integrations/social-p2")).runEvergreen(deps));
  // R118: the Social inbox and results, for workspaces that use them (a bounded read when none is due).
  if (inSlot(2) && featureOn(deps, "socialP2b")) await step("social_inbox", async () => (await import("./integrations/social-p2b")).runSocialP2bPass(deps));
  // Forms & CRM v3 (0213): due partial-form completion reminders and scheduled WABA broadcast campaigns (1 indexed read each when idle).
  if (inSlot(2)) {
    await step("form_partial_reminders", async () => (await import("./forms/notifications")).processDuePartialFormReminders(deps));
    await step("crm_whatsapp_campaigns", async () => (await import("./crm/campaigns")).processDueWhatsappCampaigns(deps));
  }
  // Work Sync: scheduled ClickUp/Notion syncs for workspaces that configure an interval.
  if (has.workSync) await step("work_sync", async () => (await import("./work-sync")).runDueWorkSyncs(deps));
  // R35 (Apple 1.2): mails the operator about open reports at most once per 15 minutes. One read when none are open.
  if (inSlot(3)) await step("ugc_reports_mail", async () => (await import("./suite/reports-r35")).mailOperator(deps));
  // Independent deletes on different tables, sent together rather than one after another.
  // R48 (MB-235): write out this isolate's per workspace write tallies, and drop daily counters older than a week.
  await step("workspace_budget", async () => {
    const wb = await import("./workspace-budget");
    await wb.flushAllWorkspaces(deps);
    if (deps.now().getUTCHours() === 1 && deps.now().getUTCMinutes() < 15) await wb.pruneWorkspaceCounters(deps);
  });
  // OPS1 Trends: the platform metrics rollup. One index probe when yesterday is already stored, so in practice it writes
  // once a day (the first slot 0 pass after midnight UTC) and skips itself while optional writes are paused.
  if (inSlot(0)) await step("platform_metrics", async () => (await import("./console/metrics")).rollPlatformMetrics(deps, deps.now()));
  // OPS1 Billing: comped plans past their end date end (each audited billing.comp_expired). Once a day, in the slot 0
  // pass of the midnight UTC hour (every pass without rotate), next to the metrics rollup: one read of the comped
  // workspaces (comp_until has no index, so not every hour); skipped while optional writes are paused.
  if (inSlot(0) && (slot < 0 || deps.now().getUTCHours() === 0)) await step("comp_expiry", async () => {
    if (await optionalWritesPaused(deps)) { deps.log?.warn("billing.comp_expiry_skipped", { reason: "writes_paused" }); return undefined; }
    return (await import("./console/billing-ops")).expireComps(deps);
  });
  if (inSlot(1)) await step("prune", async () => {
    await Promise.all([
      pruneRateLimits(deps.db, deps.now().getTime()), pruneIdempotencyKeys(deps.db, deps.now()), pruneLockouts(deps.db, deps.now()),
      pruneJobs(deps), pruneAgentEvents(deps), pruneImports(deps),
      import("./suite/flows").then((m) => m.pruneFlowRuns(deps)),
      import("./mailserver").then((m) => m.sweepForeignAppPasswords(deps)), // PRIV1b (P42): app passwords on personal mailboxes their owner didn't make
      import("./suite/calls").then((m) => m.sweepAbandonedCalls(deps)),
      pruneMailboxOpens(deps),
      import("./mnet-sharing").then((m) => m.pruneMnetSessions(deps)), // Mnet: who used a device, kept 90 days
      pruneWebhookReceipts(deps.db, deps.now()), // Round 2: replay receipts older than about 10 minutes
    ]);
  });
  // Tools P1: keep the document engine's free host awake (no D1), and prune old usage rows once an hour.
  if (deps.config.tools.enabled) await step("tools", async () => {
    const t = await import("./tools/maintenance");
    await t.toolsMaintenance(deps, inSlot(1));
  });
  return { ...legacy, socialPosts: socialRun, jobs: jobsRun, mailSync, mailSchedules, agentTriggers: agentTriggersRun, uptime, crossChecks, dunning, approvalsExpired, reminders, writes: writes ? { level: writes.level, rowsWritten: writes.rowsWritten } : undefined };
}

/** PRIV1b (P32): "opened" rows of the mailbox access log are kept 400 days. Share changes stay. At most 500 rows a pass. */
const OPENS_KEPT_MS = 400 * 86_400_000;
/** PRIV1b (ML2): app_settings key holding the time (ms) before which every old open is already pruned. */
export const OPENS_PRUNED_KEY = "mailbox_opens_pruned_before";
/** PRIV1b (ML2): with nothing pruned, the mark only moves once it trails the cutoff by this much. */
const OPENS_MARK_STEP_MS = 86_400_000;
export async function pruneMailboxOpens(deps: Deps, limit = 500) {
  const l = mailboxAccessLog;
  const cutoff = deps.now().getTime() - OPENS_KEPT_MS;
  // PRIV1b (ML2): share rows are kept forever, so each pass starts where the last one stopped instead of re-reading
  // every old share row. Opens are logged at the time they happen, so nothing new lands behind the mark.
  const from = Number((await deps.db.select({ v: appSettings.value }).from(appSettings).where(eq(appSettings.key, OPENS_PRUNED_KEY)).get())?.v ?? 0) || 0;
  if (from >= cutoff) return 0;
  // org_id IN (organizations) lets each workspace's range use mailbox_access_log_org_idx (org_id, created_at): no table scan.
  const orgs = deps.db.select({ id: organizations.id }).from(organizations);
  const old = await deps.db.select({ id: l.id }).from(l).where(and(inArray(l.orgId, orgs), // D1: a subquery, no bound list
    gte(l.createdAt, new Date(from)), lt(l.createdAt, new Date(cutoff)), inArray(l.action, ["opened_mailbox", "opened_thread"]))).orderBy(l.createdAt).limit(limit);
  // PRIV1b (SP6): the ids travel as one bound list (inIds), in a form the no-unbounded-IN guard sees.
  const gone = old.length ? await deps.db.delete(l).where(inIds(l.id, old.map((r) => r.id))).returning({ at: l.createdAt }) : [];
  // A full pass reached the cutoff; a cut one stops at its newest row (kept inclusive, so ties are not skipped).
  const to = gone.length < limit ? cutoff : Math.max(...gone.map((g) => g.at.getTime()));
  // PRIV1b (ML2): an idle pass writes nothing. The mark moves when rows were deleted, or once it is a day behind the
  // cutoff, so a pass re-reads at most a day of old share rows and an idle cron writes at most once a day.
  if (to > from && (gone.length > 0 || to - from >= OPENS_MARK_STEP_MS)) await deps.db.insert(appSettings).values({ key: OPENS_PRUNED_KEY, value: String(to) }).onConflictDoUpdate({ target: appSettings.key, set: { value: String(to) } });
  return gone.length;
}

type Waiting = { moves: boolean; jobs: boolean; webhooks: boolean; approvals: boolean; dueSoon: boolean; duePassed: boolean; mailSync: boolean; mailSchedules: boolean; agentTriggers: boolean; social: boolean; flowRuns: boolean; flowWatches: boolean; flowDigests: boolean; workSync: boolean };
const ALL_WAITING: Waiting = { moves: true, jobs: true, webhooks: true, approvals: true, dueSoon: true, duePassed: true, mailSync: true, mailSchedules: true, agentTriggers: true, social: true, flowRuns: true, flowWatches: true, flowDigests: true, workSync: true };

/**
 * R51 (CPU): one statement that answers, for each step of the maintenance pass that can be idle, whether it has
 * anything waiting. Each part is the same condition (or a wider one) as the first read of that step, so a step is
 * only skipped when its own read would have found nothing. Any error: run everything.
 */
export async function probeWaiting(deps: Deps): Promise<Waiting> {
  const now = deps.now();
  const db = deps.db;
  // A query builder inside sql`` renders in its own parentheses, so exists takes it as written.
  const ex = (q: SQLWrapper) => sql`exists ${q}`;
  const one = { one: sql`1` };
  // The data move steps read runs idle for 2 (kept) or 10 (left behind) minutes; the shorter wait covers both.
  const movesBefore = new Date(now.getTime() - 2 * 60_000);
  const returnedBefore = new Date(now.getTime() - 14 * 86_400_000);
  const rule = (trigger: string) => db.select(one).from(automations).innerJoin(organizations, eq(organizations.id, automations.orgId))
    .where(and(sql`${automations.trigger} = ${trigger}`, eq(automations.enabled, true), isNull(automations.deletedAt), eq(organizations.isDemo, false))).limit(1);
  const parts: Record<keyof Waiting, SQLWrapper> = {
    moves: db.select(one).from(dataMoves).where(and(inArray(dataMoves.status, ["running", "stopped"]), lt(dataMoves.lastStepAt, movesBefore), eq(dataMoves.kind, "import"))).limit(1),
    jobs: db.select(one).from(jobs).where(and(or(and(eq(jobs.status, "pending"), lte(jobs.runAt, now)), and(eq(jobs.status, "running"), lt(jobs.lockedUntil, now))), ne(jobs.type, "demo.seed_suite"))).limit(1),
    webhooks: db.select(one).from(webhookDeliveries).where(and(eq(webhookDeliveries.status, "pending"), lte(webhookDeliveries.nextAttemptAt, now))).limit(1),
    approvals: db.select(one).from(sendApprovals).where(and(eq(sendApprovals.status, "pending"), lt(sendApprovals.expiresAt, now))).limit(1),
    dueSoon: rule("due_soon"),
    duePassed: rule("due_passed"),
    mailSync: db.select(one).from(mailConnections).where(and(sql`${mailConnections.status} in ('active', 'error', 'syncing')`, sql`coalesce(${mailConnections.nextSyncAt}, 0) <= ${now.getTime()}`)).limit(1),
    mailSchedules: db.select(one).from(mailSchedules).where(or(and(eq(mailSchedules.status, "pending"), lte(mailSchedules.dueAt, now)), and(eq(mailSchedules.status, "returned"), lte(mailSchedules.dueAt, returnedBefore)))).limit(1),
    agentTriggers: db.select(one).from(agentTriggers).where(and(eq(agentTriggers.enabled, true), eq(agentTriggers.kind, "schedule"), lte(agentTriggers.nextRunAt, now))).limit(1),
    // R80C: social posts that are due, or stuck mid send for 15 minutes.
    social: db.select(one).from(socialPosts).where(or(and(eq(socialPosts.status, "scheduled"), lte(socialPosts.runAt, now)), and(eq(socialPosts.status, "sending"), lt(socialPosts.updatedAt, new Date(now.getTime() - 15 * 60_000))))).limit(1),
    // R90: flow runs whose wait is over, page and feed watches that are due, digests that are due.
    flowRuns: db.select(one).from(flowRuns).where(and(eq(flowRuns.status, "waiting"), lte(flowRuns.resumeAt, now))).limit(1),
    flowWatches: db.select(one).from(flowWatches).where(lte(flowWatches.nextCheckAt, now)).limit(1),
    flowDigests: db.select(one).from(flowDigestItems).where(and(isNull(flowDigestItems.sentAt), lte(flowDigestItems.sendAt, now))).limit(1),
    workSync: db.select(one).from(workSyncConnections).where(and(eq(workSyncConnections.status, "active"), gt(workSyncConnections.syncIntervalMinutes, 0))).limit(1),
  };
  const keys = Object.keys(parts) as (keyof Waiting)[];
  try {
    const cols = sql.join(keys.map((k) => sql`${ex(parts[k])} as ${sql.identifier(k)}`), sql`, `);
    const rows = (await db.all(sql`select ${cols}`)) as Record<string, unknown>[];
    const row = rows[0];
    if (!row) return ALL_WAITING;
    const out = {} as Waiting;
    for (const k of keys) out[k] = Number(row[k]) !== 0;
    if (!featureOn(deps, "mailConnect")) out.mailSync = false; // OPS1: the platform wide flag
    if (!deps.config.integrations.composio && !deps.config.direct.threads && deps.config.socialTestNetwork !== true) out.social = false;
    return out;
  } catch (err) {
    deps.log?.warn("maintenance.probe_failed", { error: err });
    return ALL_WAITING;
  }
}

/**
 * Errors from the database that say "try again later" rather than "this query is wrong": SQLite busy
 * or locked (several local servers or test runs sharing one file), D1 overloaded or reset, and a
 * table a preview database has not migrated yet. Drizzle wraps the driver's error as `cause`.
 */
export function isTransientDbError(err: unknown): boolean {
  for (let e: unknown = err, depth = 0; e && depth < 4; e = (e as { cause?: unknown }).cause, depth++) {
    const text = `${(e as { code?: string }).code ?? ""} ${(e as Error).message ?? ""}`;
    if (/SQLITE_BUSY|SQLITE_LOCKED|database is locked|no such table|D1_ERROR.*(overloaded|reset|timed out|Network connection lost|internal error)|storage caused object to be reset/i.test(text)) return true;
  }
  return false;
}

const migratedClients = new WeakSet<object>();
/** Set once this isolate has seen a fully migrated database; the binding object can differ per invocation. */
let migratedInIsolate = false;

/**
 * Runs maintenance only once the database has every migration this release ships.
 * Right after a deploy the new code can serve requests before its migrations are applied
 * (the hosted preview applies them through a hook after upload), and maintenance would then
 * query tables that don't exist yet. Sentry MYMAIL-API-7 and MYMAIL-API-8 were exactly that:
 * `agent_events` and `send_approvals` queried seconds before migration 0013 ran. Once the
 * database is fully migrated the answer is cached, so the check costs one query per isolate.
 */
export async function runMaintenanceIfMigrated(deps: Deps, opts: { rotate?: boolean } = {}) {
  const client = (deps.db as unknown as { $client: object }).$client;
  if (!migratedInIsolate && !migratedClients.has(client)) {
    const pending = await pendingMigrations(migrationDriver(client));
    if (pending.length) {
      deps.log?.warn("maintenance.skipped", { reason: "migrations_pending", pending });
      return { skipped: "migrations_pending" as const, pending };
    }
    migratedClients.add(client);
    migratedInIsolate = true;
  }
  return runMaintenance(deps, opts);
}

async function legacyMaintenance(deps: Deps, housekeeping = true, webhooks = true) {
  const skip = Promise.resolve(undefined);
  const [rechecked, , , purged, webhooksRetried] = await Promise.all([
    // Round 2: claims never verified, 14 days old, with nothing on them, are released (one bounded read when none).
    housekeeping ? recheckStaleDomains(deps).then(async (r) => { await releaseStaleDomainClaims(deps).catch((err) => deps.reportError?.(err, { maintenance: "domain_claims" })); return r; }) : Promise.resolve([]),
    housekeeping ? deps.db.delete(sessions).where(lt(sessions.expiresAt, deps.now())) : skip,
    housekeeping ? deps.db.delete(verifications).where(lt(verifications.expiresAt, deps.now())) : skip,
    housekeeping && deps.config.demoEnabled ? purgeDemoWorkspaces(deps) : Promise.resolve(0),
    webhooks ? retryDueDeliveries(deps) : Promise.resolve(0),
    housekeeping ? pruneDeliveries(deps) : skip,
  ]);
  return { rechecked: rechecked.length, purged, webhooksRetried };
}

/**
 * Returns a platform secret persisted in the database, creating it once.
 * Only for hosted previews without a secret store; real deployments set APP_SECRET.
 */
export async function getOrCreateStoredSecret(db: DB, key = "generated_app_secret"): Promise<string> {
  await db.run(sql`INSERT OR IGNORE INTO ${appSettings} (key, value) VALUES (${key}, ${randomToken(48)})`);
  const row = (await db.all(sql`SELECT value FROM ${appSettings} WHERE key = ${key}`)) as { value: string }[];
  return row[0].value;
}
