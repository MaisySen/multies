import { and, eq, isNull } from "drizzle-orm";
import type { Deps } from "../../context";
import { contacts, jobs, members } from "../../db/schema";
import { featureOn } from "../console/flags";
import { registerJob } from "../jobs";
import { notify } from "../suite/notify";

type Reminder = { contactId: string; userId: string; due: number };
const jobId = (id: string, due: number) => `job_followup_${id}_${due}`;

// Repeat saves for the same contact and instant update a single pending alert.
// Check the current record at delivery so clears and reschedules take effect.
export async function scheduleContactReminder(
  deps: Deps, orgId: string, contactId: string, userId: string | null | undefined, date: Date | null,
) {
  if (!date || !userId) return;
  const now = deps.now();
  if (date <= now) return;
  const due = date.getTime();
  const payload = JSON.stringify({ contactId, userId, due } satisfies Reminder);
  await deps.db.insert(jobs).values({
    id: jobId(contactId, due), type: "crm.follow_up", orgId, payload, status: "pending",
    runAt: date, createdAt: now, updatedAt: now,
  }).onConflictDoUpdate({
    target: jobs.id, set: { payload, updatedAt: now },
    setWhere: and(eq(jobs.orgId, orgId), eq(jobs.status, "pending")),
  });
}

export function registerContactReminderJob() {
  registerJob("crm.follow_up", async (deps, raw, job) => {
    const { orgId } = job;
    if (!orgId || !featureOn(deps, "crmLeadsV2", orgId)) return;
    const { contactId, userId, due } = raw as Reminder;
    const load = (id: string) => deps.db.select({
      id: contacts.id, canonical: contacts.canonicalContactId, due: contacts.followUpAt,
    }).from(contacts).where(and(eq(contacts.orgId, orgId), eq(contacts.id, id), isNull(contacts.deletedAt))).get();
    let row = await load(contactId);
    if (!row || row.due?.getTime() !== due) return;
    if (row.canonical && row.canonical !== row.id) {
      // A merge can carry the reminder onto the surviving contact. Its own
      // reminder takes precedence, and unresolved duplicate IDs never open.
      row = await load(row.canonical);
      if (!row || row.due?.getTime() !== due || (row.canonical && row.canonical !== row.id)) return;
      const own = await deps.db.select({ id: jobs.id }).from(jobs)
        .where(and(eq(jobs.id, jobId(row.id, due)), eq(jobs.orgId, orgId))).get();
      if (own) return;
    }
    const member = await deps.db.select({ id: members.userId }).from(members)
      .where(and(eq(members.organizationId, orgId), eq(members.userId, userId))).get();
    if (!member) return;
    await notify(deps, orgId, userId, {
      type: "lead.follow_up_due", entityType: "contact", entityId: row.id,
      title: "A contact follow-up is due",
    });
  });
}
