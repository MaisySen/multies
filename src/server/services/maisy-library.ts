import { sql } from "drizzle-orm";
import type { Deps, AuthContext } from "../context";
import { HttpError } from "../lib/errors";
import { askQuestion, assertMaisyAccess, ownMessage, present, type MsgRow } from "./ask-r110";

type Version = { title: string; text: string; savedAt: number; restoredFrom?: number };
type Row = MsgRow & { versions: string; favorite: number; revision: number; updated_at: number };
const conflict = () => new HttpError(409, "library_conflict", "This entry changed. Reload the library before editing.");
const invalid = () => new HttpError(422, "invalid_entry", "Enter a title and a nonempty answer of up to 16,000 characters.");
const missing = () => new HttpError(404, "entry_unavailable", "This entry or one of its sources is unavailable.");
const changed = (r: unknown) => {
  const x = r as { meta?: { changes?: number }; changes?: number; rowsAffected?: number };
  return (x.meta?.changes ?? x.changes ?? x.rowsAffected ?? 0) > 0;
};

export async function library(deps: Deps, a: AuthContext, id?: string, cursor?: string) {
  await assertMaisyAccess(deps, a);
  // Only page on the caller's records. Never return a title or old revision before rechecking all sources.
  const rows = await deps.db.all<Row>(sql`select m.*, l.revision, l.favorite, l.updated_at, l.versions
    from ask_messages m inner join maisy_library l on m.id = l.message_id
    where m.org_id = ${a.orgId} and m.user_id = ${a.userId}
      ${id ? sql`and m.id = ${id}` : sql``}
      ${cursor ? sql`and m.id < ${cursor}` : sql``}
    order by m.id desc limit 21`);
  const page = rows.slice(0, 20);
  const visible = await present(deps, a, page);
  const items = page.flatMap((r, i) => {
    const msg = visible[i];
    if (msg.status === "restricted") return [];
    const versions = JSON.parse(r.versions) as Version[];
    return [{
      id: r.id, threadId: r.thread_id, revision: r.revision, favorite: !!r.favorite, updatedAt: r.updated_at,
      sources: msg.sources, current: versions[versions.length - 1], ...(id ? { versions } : {}),
    }];
  });
  if (id && !items.length) throw missing();
  return { items, next: rows.length > 20 ? page[page.length - 1].id : null };
}

export async function saveAnswer(deps: Deps, a: AuthContext, id: string, title?: string) {
  await assertMaisyAccess(deps, a);
  const msg = await ownMessage(deps, a, id);
  if (msg.status === "restricted") throw missing();
  if (!["answered", "partial"].includes(msg.status) || !msg.answer.trim()) throw invalid();
  const first: Version = { title: title || msg.question.slice(0, 120), text: msg.answer, savedAt: deps.now().getTime() };
  await deps.db.run(sql`insert into maisy_library(message_id, versions, updated_at)
    values(${id}, ${JSON.stringify([first])}, ${first.savedAt}) on conflict(message_id) do nothing`);
  return { id };
}

export async function editEntry(deps: Deps, a: AuthContext, id: string, data: Record<string, unknown>) {
  const entry = (await library(deps, a, id)).items[0];
  if (data.revision !== entry.revision) throw conflict();
  const versions = entry.versions!;
  const now = deps.now().getTime();
  let favorite = entry.favorite;
  if (typeof data.favorite === "boolean") {
    favorite = data.favorite;
  } else {
    if (versions.length >= 30) throw new HttpError(409, "version_limit", "This entry already has 30 versions.");
    if (typeof data.restore === "number" && Number.isInteger(data.restore)) {
      const old = versions[data.restore - 1];
      if (!old) throw invalid();
      versions.push({ ...old, savedAt: now, restoredFrom: data.restore });
    } else {
      const title = typeof data.title === "string" ? data.title.trim() : "";
      const text = typeof data.text === "string" ? data.text.trim() : "";
      if (!title || title.length > 120 || !text || text.length > 16000) throw invalid();
      versions.push({ title, text, savedAt: now });
    }
  }
  const encoded = JSON.stringify(versions);
  if (new TextEncoder().encode(encoded).length > 450000) throw new HttpError(409, "version_limit", "This entry is full.");
  const res = await deps.db.run(sql`update maisy_library set versions = ${encoded}, favorite = ${+favorite},
    revision = revision + 1, updated_at = ${now} where message_id = ${id} and revision = ${entry.revision}
    and updated_at = ${entry.updatedAt}`);
  if (!changed(res)) throw conflict();
  return { id, revision: entry.revision + 1 };
}

export async function removeEntry(deps: Deps, a: AuthContext, id: string, revision: string | undefined) {
  await assertMaisyAccess(deps, a);
  const res = await deps.db.run(sql`delete from maisy_library where message_id = ${id} and revision = ${Number(revision) || 0}
    and exists (select 1 from ask_messages where id = ${id} and org_id = ${a.orgId} and user_id = ${a.userId})`);
  if (!changed(res)) throw conflict();
  return { ok: true };
}

// A single claim covers both model cost and the saved draft, including two clients pressing Run together.
// Read by ID again through selected mode. Never forward the old answer, memory, or arbitrary tool calls.
export async function runHandoff(deps: Deps, a: AuthContext, id: string) {
  await assertMaisyAccess(deps, a);
  const original = await ownMessage(deps, a, id);
  if (original.status === "restricted") throw missing();
  if ((original.mode !== "selected" && original.mode !== "local") || !original.sources.length || original.sources.length > 6)
    throw new HttpError(422, "handoff_scope", "Choose one to six records for the handoff.");
  const claim = await deps.db.run(sql`insert into maisy_handoffs(source_id, status, started_at)
    values (${id}, 'running', ${deps.now().getTime()}) on conflict(source_id) do nothing`);
  if (!changed(claim)) {
    const [row] = await deps.db.all<{ result_id: string | null; status: string }>(sql`select status,result_id from maisy_handoffs where source_id = ${id}`);
    if (row?.status === "saved" && row.result_id) {
      await library(deps, a, row.result_id);
      return { id: row.result_id, reused: true };
    }
    throw new HttpError(409, "handoff_exists", row?.status === "running" ? "This handoff already started. Look in your library before trying a new lookup." : "Run a fresh lookup to start a new handoff.");
  }
  try {
    const records = original.sources.map(({ type, id }) => ({ type, id }));
    const { message } = await askQuestion(deps, a, {
      mode: "selected", records, memoryConsent: false,
      question: "Prepare a handoff. Compare each record and cite each one inline. Separate confirmed facts, disagreements and missing details. Then propose next steps with known owners and dates, and draft a short follow-up for review. Never invent an owner or date, send anything, or claim work was done.",
    });
    if (message.status === "limit") throw new HttpError(429, "ask_limit_reached", message.answer);
    if (message.status !== "answered" || message.sources.length !== records.length || !message.sources.every(s => s.cited))
      throw new HttpError(422, "handoff_incomplete", "The answer did not cite every record. Check chat history. Nothing was added to the library.");
    await saveAnswer(deps, a, message.id, ("Handoff · " + original.sources[0].title).slice(0, 120));
    await deps.db.run(sql`update maisy_handoffs set status = 'saved', result_id = ${message.id} where source_id = ${id}`);
    return { id: message.id, reused: false };
  } catch (err) {
    await deps.db.run(sql`update maisy_handoffs set status = 'failed' where source_id = ${id} and status = 'running'`);
    throw err;
  }
}
