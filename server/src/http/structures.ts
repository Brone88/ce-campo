/** Logica condivisa tra API gestore e admin: checklist di attivazione, fasce di chiamata. */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { FOOTBALL_TYPES, type CallWindowsInput } from "@cecampo/shared";
import { db, schema } from "../db/client";
import { httpError } from "./util";
import { startStructureTrialIfSetup } from "../domain/plans";

const { structures, fields, callWindows, channelLinks, users, structureMembers, eventsAudit } = schema;

export type StructureRow = typeof structures.$inferSelect;

export async function loadStructure(id: string): Promise<StructureRow> {
  const [s] = await db.select().from(structures).where(eq(structures.id, id));
  if (!s) throw httpError(404, "not_found");
  return s;
}

/** Gestori della struttura: manager, poi membri. */
export async function managerUserIds(structureId: string): Promise<string[]> {
  const [s] = await db.select({ m: structures.managerUserId }).from(structures).where(eq(structures.id, structureId));
  const members = await db.select({ u: structureMembers.userId }).from(structureMembers).where(eq(structureMembers.structureId, structureId));
  return [...new Set([s?.m, ...members.map((m) => m.u)].filter((x): x is string => Boolean(x)))];
}

export type ActivationCode =
  | "address"
  | "fields"
  | "preferred_channel"
  | "phone"
  | "call_windows"
  | "cancellation_window";

export interface ActivationChecklist {
  /** Tutti i requisiti bloccanti soddisfatti (docs/06 §5.3). */
  canActivate: boolean;
  blocking: ActivationCode[];
  warnings: Array<"coordinates">;
}

/** Requisiti di attivazione (docs/06 §5.3). L'admin non puo' forzarli. */
export async function activationChecklist(structureId: string): Promise<ActivationChecklist> {
  const s = await loadStructure(structureId);
  return (await activationChecklists([s])).get(s.id)!;
}

/** Oltre questa soglia gli `IN (...)` si spezzano: node-postgres accetta al piu' 65535 parametri per query. */
const IN_CHUNK = 10_000;
async function chunked<T>(ids: string[], run: (part: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += IN_CHUNK) out.push(...(await run(ids.slice(i, i + IN_CHUNK))));
  return out;
}

/**
 * Checklist di attivazione di piu' strutture con un numero fisso di query, qualunque sia il loro numero
 * (l'elenco admin la calcola per tutte le bozze e sospese a ogni richiesta).
 */
export async function activationChecklists(rows: StructureRow[]): Promise<Map<string, ActivationChecklist>> {
  const result = new Map<string, ActivationChecklist>();
  if (rows.length === 0) return result;
  const ids = rows.map((s) => s.id);

  const fs = await chunked(ids, (part) =>
    db.select({ structureId: fields.structureId, footballType: fields.footballType, price90Cents: fields.price90Cents }).from(fields).where(and(inArray(fields.structureId, part), eq(fields.status, "active"))),
  );
  const members = await chunked(ids, (part) =>
    db.select({ structureId: structureMembers.structureId, userId: structureMembers.userId }).from(structureMembers).where(inArray(structureMembers.structureId, part)),
  );
  const windows = await chunked(ids, (part) =>
    db.selectDistinct({ structureId: callWindows.structureId }).from(callWindows).where(and(inArray(callWindows.structureId, part), eq(callWindows.enabled, true))),
  );

  // Gestori per struttura: manager, poi membri (come managerUserIds).
  const managersOf = new Map<string, string[]>(rows.map((s) => [s.id, s.managerUserId ? [s.managerUserId] : []]));
  for (const m of members) {
    const list = managersOf.get(m.structureId)!;
    if (!list.includes(m.userId)) list.push(m.userId);
  }
  const userIds = [...new Set([...managersOf.values()].flat())];
  const us = await chunked(userIds, (part) =>
    db.select({ id: users.id, phoneE164: users.phoneE164, phoneVerifiedAt: users.phoneVerifiedAt, emailVerifiedAt: users.emailVerifiedAt }).from(users).where(inArray(users.id, part)),
  );
  const links = await chunked(userIds, (part) =>
    db.select({ userId: channelLinks.userId, provider: channelLinks.provider }).from(channelLinks).where(and(inArray(channelLinks.userId, part), eq(channelLinks.status, "active"))),
  );
  const userById = new Map(us.map((u) => [u.id, u]));
  const phoneUsers = new Set(us.filter((u) => u.phoneVerifiedAt && u.phoneE164).map((u) => u.id));
  const channelUsers = new Set(links.filter((l) => (l.provider === "email" ? userById.get(l.userId)?.emailVerifiedAt : true)).map((l) => l.userId));
  const withFields = new Set(fs.filter((f) => (FOOTBALL_TYPES as readonly number[]).includes(f.footballType) && f.price90Cents >= 0).map((f) => f.structureId));
  const withWindows = new Set(windows.map((w) => w.structureId));

  for (const s of rows) {
    const blocking: ActivationCode[] = [];
    const warnings: ActivationChecklist["warnings"] = [];
    if (!s.name.trim() || !s.street || !s.city || !s.postalCode) blocking.push("address");
    if (s.lat == null || s.lng == null) warnings.push("coordinates");
    if (!withFields.has(s.id)) blocking.push("fields");
    const managers = managersOf.get(s.id)!;
    // D2 bis: il telefono verificato e' il canale principale predefinito; un canale esterno e' facoltativo.
    const phoneOk = managers.some((u) => phoneUsers.has(u));
    const channelOk = managers.some((u) => channelUsers.has(u));
    if (!phoneOk) blocking.push("phone");
    if (!channelOk && !phoneOk) blocking.push("preferred_channel");
    if (!withWindows.has(s.id)) blocking.push("call_windows");
    if (s.cancellationFreeWindowMinutes == null) blocking.push("cancellation_window");
    result.set(s.id, { canActivate: blocking.length === 0, blocking, warnings });
  }
  return result;
}

/**
 * Attiva le bozze del gestore (managerUserId) che soddisfano la checklist, come la transizione admin
 * draft -> active (versione +1, audit `structure.status`). Restituisce gli id attivati.
 */
export async function activateReadyDrafts(userId: string): Promise<string[]> {
  const drafts = await db.select({ id: structures.id }).from(structures).where(and(eq(structures.managerUserId, userId), eq(structures.status, "draft")));
  const activated: string[] = [];
  for (const { id } of drafts) {
    if (!(await activationChecklist(id)).canActivate) continue;
    const done = await db.transaction(async (tx) => {
      const [u] = await tx
        .update(structures)
        .set({ status: "active", updatedAt: new Date(), version: sql`${structures.version} + 1` })
        .where(and(eq(structures.id, id), eq(structures.status, "draft")))
        .returning({ id: structures.id });
      if (!u) return false;
      await startStructureTrialIfSetup(tx, id);
      await tx.insert(eventsAudit).values({
        type: "structure.status",
        actorUserId: userId,
        actorRole: "gestore",
        entityType: "structure",
        entityId: id,
        payload: { structureId: id, changes: { status: ["draft", "active"] }, transition: ["draft", "active"], via: "otp" },
      });
      return true;
    });
    if (done) activated.push(id);
  }
  return activated;
}

/* ───────────── Fasce di chiamata ───────────── */

/** `internal`: include la nota interna delle eccezioni, riservata all'admin (mai al gestore). */
export async function readCallWindows(structureId: string, internal = false) {
  const rows = await db.select().from(callWindows).where(eq(callWindows.structureId, structureId)).orderBy(asc(callWindows.dayOfWeek), asc(callWindows.startMinute));
  return {
    timezone: "Europe/Rome",
    windows: rows.filter((r) => r.exceptionDate == null && r.dayOfWeek != null).map((r) => ({ id: r.id, dayOfWeek: r.dayOfWeek!, startMinute: r.startMinute, endMinute: r.endMinute })),
    exceptions: rows.filter((r) => r.exceptionDate != null).map((r) => ({ id: r.id, date: r.exceptionDate!, startMinute: r.startMinute, endMinute: r.endMinute, enabled: r.enabled, ...(internal ? { note: r.note } : {}) })),
  };
}

/** Sostituisce le fasce. Al massimo due fasce per giorno, fine > inizio e nessuna sovrapposizione (docs/06 §6.4). */
export async function writeCallWindows(structureId: string, input: CallWindowsInput, internal = false) {
  const groups = new Map<string, Array<{ s: number; e: number }>>();
  const add = (key: string, s: number, e: number) => {
    if (!(e > s)) throw httpError(422, "invalid_call_windows", { message: "end_before_start" });
    groups.set(key, [...(groups.get(key) ?? []), { s, e }]);
  };
  for (const w of input.windows) add(`d${w.dayOfWeek}`, w.startMinute, w.endMinute);
  for (const x of input.exceptions) if (x.enabled) add(`x${x.date}`, x.startMinute, x.endMinute);
  for (const [key, list] of groups) {
    if (key.startsWith("d") && list.length > 2) throw httpError(422, "invalid_call_windows", { message: "too_many_windows" });
    list.sort((a, b) => a.s - b.s);
    for (let i = 1; i < list.length; i++) if (list[i]!.s < list[i - 1]!.e) throw httpError(422, "invalid_call_windows", { message: "overlap" });
  }
  await db.transaction(async (tx) => {
    // una nota non inviata (il gestore non la vede) si conserva per data; l'admin la invia sempre, anche vuota
    const prev = await tx.select({ date: callWindows.exceptionDate, note: callWindows.note }).from(callWindows).where(eq(callWindows.structureId, structureId));
    const kept = new Map(prev.filter((p) => p.date != null).map((p) => [p.date!, p.note]));
    await tx.delete(callWindows).where(eq(callWindows.structureId, structureId));
    const rows = [
      ...input.windows.map((w) => ({ structureId, dayOfWeek: w.dayOfWeek, startMinute: w.startMinute, endMinute: w.endMinute, enabled: true })),
      ...input.exceptions.map((x) => ({ structureId, exceptionDate: x.date, startMinute: x.startMinute, endMinute: x.endMinute, enabled: x.enabled, note: !internal || x.note === undefined ? (kept.get(x.date) ?? null) : x.note?.trim() || null })),
    ];
    if (rows.length) await tx.insert(callWindows).values(rows);
  });
  return readCallWindows(structureId, internal);
}

