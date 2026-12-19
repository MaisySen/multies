import { sql } from "drizzle-orm";
import { contacts, leadEvents } from "../../db/schema";

/** Canonical contacts, including contacts that predate CRM lead intake. */
export function canonicalContactSql() {
  return sql`(${contacts.canonicalContactId} is null or ${contacts.canonicalContactId} = ${contacts.id})
    and coalesce(${contacts.leadState}, '') <> 'DEDUPED_MERGED'`;
}

/**
 * Positive evidence only: ordinary contact ingestion also receives the default
 * ASSIGNED/new fields. Keep explicitly staged legacy leads and existing contacts
 * that became canonical through lead intake dedupe, without rewriting old rows.
 */
export function leadMembershipSql(orgId: string) {
  return sql`(${canonicalContactSql()} and (
    coalesce(trim(${contacts.leadSource}), '') <> ''
    or coalesce(trim(${contacts.leadStatus}), '') not in ('', 'new')
    or ${contacts.id} in (
      select ${leadEvents.canonicalContactId} from ${leadEvents}
      where ${leadEvents.orgId} = ${orgId}
        and ${leadEvents.canonicalContactId} is not null
        and ${leadEvents.status} in ('deduped_new', 'assigned', 'deduped_merged')
    )
  ))`;
}

/** Pipeline classification only. Actual response metrics use firstResponseAt. */
export function contactedLeadSql() {
  return sql`(
    ${contacts.firstResponseAt} is not null
    or upper(trim(coalesce(${contacts.leadState}, ''))) in ('CONTACTED', 'ENGAGED')
    or lower(trim(coalesce(${contacts.leadStatus}, ''))) = 'contacted'
  )`;
}
