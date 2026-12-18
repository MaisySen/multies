/**
 * 3-tier composed AI memory rollups (daily, weekly, profile).
 * Strict privacy fence: workspace rollups ONLY index public channels, non-private CRM notes,
 * workspace-scoped active memories, and workspace tasks/docs, never DMs, private channels,
 * private CRM notes, or personal memories. Personal rollups are strictly keyed to one userId.
 */
import { sql } from "drizzle-orm";
import type { Deps } from "../../context";
import { newId } from "../../lib/crypto";
import { scrubSensitiveEgress } from "../../lib/ai-egress-scrub";
import { cleanText } from "@/shared/teamai-td8";
import type { SuiteActor } from "../suite/common";

export type MemoryRollupTier = "daily" | "weekly" | "profile";
export type MemoryRollupScope = "workspace" | "personal";

export interface MemoryRollupEntry {
  id: string;
  orgId: string;
  scope: MemoryRollupScope;
  userId: string;
  tier: MemoryRollupTier;
  periodKey: string;
  summary: string;
  sourceCount: number;
  sourceIds: string[];
  updatedAt: string;
}

const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function isoWeekKey(ms: number): string {
  const d = new Date(ms);
  const utc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((utc.getTime() - yearStart.getTime()) / 86_400_000) + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

async function safeAll<T>(run: () => PromiseLike<T[]> | T[]): Promise<T[]> {
  try {
    return await run();
  } catch {
    return [];
  }
}

function summarizeLines(lines: { id: string; label: string; text: string }[], maxChars = 1_400): { summary: string; sourceIds: string[] } {
  const out: string[] = [];
  const sourceIds: string[] = [];
  let used = 0;
  for (const line of lines) {
    const cleaned = scrubSensitiveEgress(cleanText(`${line.label}: ${line.text}`, 220, true));
    if (!cleaned) continue;
    const bullet = `- ${cleaned}`;
    if (used + bullet.length + 1 > maxChars) break;
    out.push(bullet);
    sourceIds.push(line.id);
    used += bullet.length + 1;
  }
  return { summary: out.join("\n"), sourceIds };
}

async function upsertRollup(
  deps: Deps,
  args: { orgId: string; scope: MemoryRollupScope; userId: string; tier: MemoryRollupTier; periodKey: string; summary: string; sourceIds: string[]; now: number },
): Promise<void> {
  const uid = args.scope === "workspace" ? "" : args.userId;
  if (!args.summary.trim()) {
    await deps.db.run(sql`delete from ai_memory_rollups where org_id = ${args.orgId} and scope = ${args.scope} and user_id = ${uid} and tier = ${args.tier} and period_key = ${args.periodKey}`);
    return;
  }
  const existing = await deps.db.all<{ id: string }>(
    sql`select id from ai_memory_rollups where org_id = ${args.orgId} and scope = ${args.scope} and user_id = ${uid} and tier = ${args.tier} and period_key = ${args.periodKey} limit 1`,
  );
  const idsJson = JSON.stringify(args.sourceIds.slice(0, 40));
  if (existing[0]?.id) {
    await deps.db.run(
      sql`update ai_memory_rollups set summary = ${args.summary}, source_count = ${args.sourceIds.length}, source_ids_json = ${idsJson}, updated_at = ${args.now} where id = ${existing[0].id}`,
    );
    return;
  }
  await deps.db.run(
    sql`insert into ai_memory_rollups (id, org_id, scope, user_id, tier, period_key, summary, source_count, source_ids_json, created_at, updated_at)
      values (${newId("mrl")}, ${args.orgId}, ${args.scope}, ${uid}, ${args.tier}, ${args.periodKey}, ${args.summary}, ${args.sourceIds.length}, ${idsJson}, ${args.now}, ${args.now})`,
  );
}

/**
 * Builds deterministic daily, weekly, and profile rollups for the workspace and optionally one user.
 * Workspace tier strictly excludes private channels, DMs, private CRM notes, and personal memory.
 */
export async function buildMemoryRollups(deps: Deps, actor: Pick<SuiteActor, "orgId" | "userId">): Promise<{ updated: number }> {
  const now = deps.now().getTime();
  const dayKey = isoDate(now);
  const weekKey = isoWeekKey(now);
  const daySince = now - 86_400_000;
  const weekSince = now - 7 * 86_400_000;
  let updated = 0;

  // Workspace daily signals: ONLY public channels + open recent tasks/docs updates + non-private CRM notes.
  const [wsChat, wsTasks, wsDocs, wsCrm, wsMemories] = await Promise.all([
    safeAll(() => deps.db.all<{ id: string; channel_name: string; body: string }>(
      sql`select cm.id, c.name as channel_name, cm.body as body
        from chat_messages cm
        join chat_channels c on c.id = cm.channel_id
        where cm.org_id = ${actor.orgId}
          and c.org_id = ${actor.orgId}
          and c.kind = 'channel'
          and coalesce(c.is_private, 0) = 0
          and cm.deleted_at is null
          and cm.created_at >= ${daySince}
        order by cm.created_at desc limit 15`,
    )),
    safeAll(() => deps.db.all<{ id: string; title: string; status: string }>(
      sql`select id, title, status from tasks where org_id = ${actor.orgId} and deleted_at is null and updated_at >= ${daySince} order by updated_at desc limit 15`,
    )),
    safeAll(() => deps.db.all<{ id: string; title: string }>(
      sql`select id, title from docs where org_id = ${actor.orgId} and deleted_at is null and updated_at >= ${weekSince} order by updated_at desc limit 10`,
    )),
    safeAll(() => deps.db.all<{ id: string; kind: string; body: string }>(
      sql`select id, kind, body from crm_entries where org_id = ${actor.orgId} and coalesce(private, 0) = 0 and created_at >= ${weekSince} order by created_at desc limit 10`,
    )),
    safeAll(() => deps.db.all<{ id: string; text: string }>(
      sql`select id, text from teamai_memory where org_id = ${actor.orgId} and coalesce(scope, 'workspace') = 'workspace' and status = 'active' and (expires_at is null or expires_at > ${now}) order by created_at asc limit 25`,
    )),
  ]);

  const dailyLines = [
    ...wsTasks.map((t) => ({ id: t.id, label: `Task (${t.status})`, text: t.title })),
    ...wsChat.map((m) => ({ id: m.id, label: `#${m.channel_name}`, text: m.body })),
  ];
  const dailyBuilt = summarizeLines(dailyLines);
  await upsertRollup(deps, { orgId: actor.orgId, scope: "workspace", userId: "", tier: "daily", periodKey: dayKey, summary: dailyBuilt.summary, sourceIds: dailyBuilt.sourceIds, now });
  if (dailyBuilt.summary) updated++;

  const weeklyLines = [
    ...wsDocs.map((d) => ({ id: d.id, label: "Doc", text: d.title })),
    ...wsCrm.map((c) => ({ id: c.id, label: `CRM ${c.kind}`, text: c.body })),
    ...dailyLines.slice(0, 8),
  ];
  const weeklyBuilt = summarizeLines(weeklyLines);
  await upsertRollup(deps, { orgId: actor.orgId, scope: "workspace", userId: "", tier: "weekly", periodKey: weekKey, summary: weeklyBuilt.summary, sourceIds: weeklyBuilt.sourceIds, now });
  if (weeklyBuilt.summary) updated++;

  const profileBuilt = summarizeLines(wsMemories.map((m) => ({ id: m.id, label: "Workspace rule", text: m.text })));
  await upsertRollup(deps, { orgId: actor.orgId, scope: "workspace", userId: "", tier: "profile", periodKey: "current", summary: profileBuilt.summary, sourceIds: profileBuilt.sourceIds, now });
  if (profileBuilt.summary) updated++;

  // Personal tier for signed-in user: personal memories + user-authored recent tasks & private CRM notes.
  if (actor.userId) {
    const [myMemories, myCrm] = await Promise.all([
      safeAll(() => deps.db.all<{ id: string; text: string }>(
        sql`select id, text from teamai_memory where org_id = ${actor.orgId} and scope = 'personal' and owner_user_id = ${actor.userId} and (expires_at is null or expires_at > ${now}) order by created_at asc limit 20`,
      )),
      safeAll(() => deps.db.all<{ id: string; kind: string; body: string }>(
        sql`select id, kind, body from crm_entries where org_id = ${actor.orgId} and private = 1 and created_by_id = ${actor.userId} and created_at >= ${weekSince} order by created_at desc limit 10`,
      )),
    ]);
    const pProfile = summarizeLines(myMemories.map((m) => ({ id: m.id, label: "Preference", text: m.text })));
    await upsertRollup(deps, { orgId: actor.orgId, scope: "personal", userId: actor.userId, tier: "profile", periodKey: "current", summary: pProfile.summary, sourceIds: pProfile.sourceIds, now });
    if (pProfile.summary) updated++;
    const pWeekly = summarizeLines(myCrm.map((c) => ({ id: c.id, label: `Private ${c.kind}`, text: c.body })));
    await upsertRollup(deps, { orgId: actor.orgId, scope: "personal", userId: actor.userId, tier: "weekly", periodKey: weekKey, summary: pWeekly.summary, sourceIds: pWeekly.sourceIds, now });
    if (pWeekly.summary) updated++;
  }

  return { updated };
}

export async function listMemoryRollups(deps: Deps, actor: Pick<SuiteActor, "orgId" | "userId">): Promise<MemoryRollupEntry[]> {
  const uid = actor.userId ?? "";
  const rows = await safeAll(() => deps.db.all<{
    id: string;
    org_id: string;
    scope: string;
    user_id: string;
    tier: string;
    period_key: string;
    summary: string;
    source_count: number;
    source_ids_json: string;
    updated_at: number;
  }>(
    sql`select id, org_id, scope, user_id, tier, period_key, summary, source_count, source_ids_json, updated_at
      from ai_memory_rollups
      where org_id = ${actor.orgId}
        and (scope = 'workspace' or (${uid} <> '' and scope = 'personal' and user_id = ${uid}))
      order by case tier when 'profile' then 0 when 'weekly' then 1 else 2 end, period_key desc, updated_at desc
      limit 18`,
  ));
  // A cached profile may contain an edited or expired note. Regenerate profile
  // text from active rows at read time, including during concurrent refreshes.
  const profiles = rows.some((r) => r.tier === "profile")
    ? await deps.db.all<{ id: string; scope: string; text: string }>(sql`select id, coalesce(scope, 'workspace') as scope, text
        from teamai_memory where org_id = ${actor.orgId} and (expires_at is null or expires_at > ${deps.now().getTime()})
        and ((coalesce(scope, 'workspace') = 'workspace' and status = 'active')
          or (scope = 'personal' and owner_user_id = ${uid} and ${uid} <> ''))
        order by created_at desc limit 80`) : [];
  return rows.map((r) => {
    if (r.tier === "profile") {
      const live = summarizeLines(profiles.filter((p) => p.scope === r.scope)
        .map((p) => ({ id: p.id, label: p.scope === "personal" ? "Preference" : "Workspace rule", text: p.text })));
      r.summary = live.summary;
      r.source_count = live.sourceIds.length;
      r.source_ids_json = JSON.stringify(live.sourceIds);
    }
    let sourceIds: string[];
    try { sourceIds = JSON.parse(r.source_ids_json) as string[]; } catch { sourceIds = []; }
    return {
      id: r.id,
      orgId: r.org_id,
      scope: (r.scope === "personal" ? "personal" : "workspace") as MemoryRollupScope,
      userId: r.user_id,
      tier: (r.tier === "profile" || r.tier === "weekly" ? r.tier : "daily") as MemoryRollupTier,
      periodKey: r.period_key,
      summary: r.summary,
      sourceCount: Number(r.source_count ?? 0),
      sourceIds,
      updatedAt: new Date(Number(r.updated_at)).toISOString(),
    };
  }).filter((row) => !!row.summary);
}

/** Composes budgeted 3-tier memory context (profile -> weekly -> daily) plus explicit memory notes. */
export async function composeMemoryContext(
  deps: Deps,
  orgId: string,
  userId?: string | null,
  maxChars = 6_000,
): Promise<string[]> {
  const now = deps.now().getTime();
  const uid = userId ?? "";
  const [rollups, manual] = await Promise.all([
    safeAll(() => deps.db.all<{ tier: string; scope: string; period_key: string; summary: string }>(
      sql`select tier, scope, period_key, summary from ai_memory_rollups
        where org_id = ${orgId} and tier <> 'profile'
          and ((scope = 'workspace' and user_id = '') or (${uid} <> '' and scope = 'personal' and user_id = ${uid}))
        order by case tier when 'profile' then 0 when 'weekly' then 1 else 2 end, updated_at desc
        limit 6`,
    )),
    safeAll(() => deps.db.all<{ text: string }>(
      sql`select text from teamai_memory where org_id = ${orgId}
        and ((coalesce(scope, 'workspace') = 'workspace' and status = 'active') or (${uid} <> '' and scope = 'personal' and owner_user_id = ${uid}))
        and (expires_at is null or expires_at > ${now})
        order by created_at asc limit 40`,
    )),
  ]);

  const out: string[] = [];
  const seen = new Set<string>();
  let used = 0;
  const push = (text: string) => {
    const clean = scrubSensitiveEgress(text.trim());
    if (!clean || seen.has(clean) || used + clean.length > maxChars) return;
    seen.add(clean);
    out.push(clean);
    used += clean.length;
  };
  for (const m of manual) push(m.text);
  for (const r of rollups) {
    push(`[${r.scope} ${r.tier} ${r.period_key}]\n${r.summary}`);
  }
  return out;
}

/** Bounded cron pass building workspace-level daily/weekly/profile memory rollups across active orgs. */
export async function runMemoryRollupPass(deps: Deps): Promise<{ orgs: number; updated: number }> {
  const orgs = await safeAll(() => deps.db.all<{ id: string }>(
    sql`select id from organizations where suspended_at is null order by created_at asc limit 15`,
  ));
  let updated = 0;
  for (const o of orgs) {
    const res = await buildMemoryRollups(deps, { orgId: o.id, userId: "" });
    updated += res.updated;
  }
  return { orgs: orgs.length, updated };
}
