/** Logica condivisa tra API gestore e admin: checklist di attivazione, fasce di chiamata. */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { FOOTBALL_TYPES, type CallWindowsInput } from "@cecampo/shared";
import { db, schema } from "../db/client";
import { httpError } from "./util";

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
  const blocking: ActivationCode[] = [];
  const warnings: ActivationChecklist["warnings"] = [];

  if (!s.name.trim() || !s.street || !s.city || !s.postalCode) blocking.push("address");
  if (s.lat == null || s.lng == null) warnings.push("coordinates");

  const fs = await db.select().from(fields).where(and(eq(fields.structureId, structureId), eq(fields.status, "active")));
  if (!fs.some((f) => (FOOTBALL_TYPES as readonly number[]).includes(f.footballType) && f.price90Cents >= 0)) blocking.push("fields");

  const managers = await managerUserIds(structureId);
  let phoneOk = false;
  let channelOk = false;
  if (managers.length) {
    const us = await db.select().from(users).where(inArray(users.id, managers));
    phoneOk = us.some((u) => u.phoneVerifiedAt && u.phoneE164);
    const links = await db.select().from(channelLinks).where(and(inArray(channelLinks.userId, managers), eq(channelLinks.status, "active")));
    channelOk = links.some((l) => (l.provider === "email" ? us.find((u) => u.id === l.userId)?.emailVerifiedAt : true));
  }
  // D2 bis: il telefono verificato e' il canale principale predefinito; un canale esterno e' facoltativo.
  if (!phoneOk) blocking.push("phone");
  if (!channelOk && !phoneOk) blocking.push("preferred_channel");

  const [win] = await db.select({ id: callWindows.id }).from(callWindows).where(and(eq(callWindows.structureId, structureId), eq(callWindows.enabled, true))).limit(1);
  if (!win) blocking.push("call_windows");
  if (s.cancellationFreeWindowMinutes == null) blocking.push("cancellation_window");

  return { canActivate: blocking.length === 0, blocking, warnings };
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

