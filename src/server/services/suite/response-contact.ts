import { and, eq, isNull, sql } from "drizzle-orm";
import { contacts, formSubmissions, leadEvents } from "../../db/schema";

// A task can be the primary result even when a lead action captured the respondent.
// The workspace/source/event key is unique. Never guess a match from answer text.
export const submissionEvent = and(
  eq(leadEvents.orgId, formSubmissions.orgId),
  eq(leadEvents.source, "multies_form"),
  eq(leadEvents.externalEventId, sql`'form:' || ${formSubmissions.id}`),
);

export const submissionContact = and(
  eq(contacts.orgId, formSubmissions.orgId),
  eq(contacts.id, sql`coalesce(${leadEvents.canonicalContactId},
    case when ${formSubmissions.entityType} = 'contact' then ${formSubmissions.entityId} end)`),
  isNull(contacts.deletedAt),
);
