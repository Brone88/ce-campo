/** Letture usate da prompt, strumenti e comandi (nessuna scrittura). */
import { and, asc, desc, eq, gt, inArray, isNull, lt, or } from "drizzle-orm";
import { db, schema } from "../db/client";
import type { AgentUser } from "./turn";

const { users, structures, structureMembers, fields, playerPrefs, bookings, availabilityChecks, externalEvents, delegations } = schema;

export async function loadAgentUser(userId: string, role: "player" | "gestore"): Promise<AgentUser | null> {
  const [u] = await db.select({ id: users.id, name: users.name, role: users.role }).from(users).where(eq(users.id, userId));
  if (!u) return null;
  // il ruolo autoritativo e quello nel DB: una sessione/canale non puo dichiararsi gestore
  const effective: "player" | "gestore" = u.role === "gestore" && role === "gestore" ? "gestore" : "player";
  let structureIds: string[] = [];
  if (effective === "gestore") {
    const own = await db.select({ id: structures.id }).from(structures).where(eq(structures.managerUserId, userId));
    const member = await db
      .select({ id: structureMembers.structureId })
      .from(structureMembers)
      .where(eq(structureMembers.userId, userId));
    structureIds = [...new Set([...own, ...member].map((r) => r.id))];
  }
  return { id: u.id, role: effective, name: u.name, structureIds };
}

export interface GestoreField {
  id: string;
  name: string;
  structureId: string;
  structureName: string;
  footballType: number;
  environment: string;
}

export async function gestoreFields(structureIds: string[]): Promise<GestoreField[]> {
  if (structureIds.length === 0) return [];
  const rows = await db
    .select({
      id: fields.id,
      name: fields.name,
      structureId: structures.id,
      structureName: structures.name,
      footballType: fields.footballType,
      environment: fields.environment,
    })
    .from(fields)
    .innerJoin(structures, eq(structures.id, fields.structureId))
    .where(and(inArray(fields.structureId, structureIds), eq(fields.status, "active")))
    .orderBy(asc(structures.name), asc(fields.name));
  return rows;
}

export async function playerContext(userId: string) {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  const [p] = await db.select().from(playerPrefs).where(eq(playerPrefs.userId, userId));
  return { user: u, prefs: p };
}

export interface BookingRowView {
  id: string;
  code: string;
  status: string;
  startAt: Date;
  endAt: Date;
  priceCents: number;
  fieldId: string;
  fieldName: string;
  structureName: string;
  userId: string | null;
  cancelReason: string | null;
}

const bookingSelect = {
  id: bookings.id,
  code: bookings.code,
  status: bookings.status,
  startAt: bookings.startAt,
  endAt: bookings.endAt,
  priceCents: bookings.priceCents,
  fieldId: bookings.fieldId,
  fieldName: fields.name,
  structureName: structures.name,
  userId: bookings.userId,
  cancelReason: bookings.cancelReason,
};

export async function playerBookings(userId: string, limit = 10): Promise<BookingRowView[]> {
  return db
    .select(bookingSelect)
    .from(bookings)
    .innerJoin(fields, eq(fields.id, bookings.fieldId))
    .innerJoin(structures, eq(structures.id, bookings.structureId))
    .where(eq(bookings.userId, userId))
    .orderBy(desc(bookings.startAt))
    .limit(limit);
}

/** Prenotazione del giocatore per id o codice «CC-xxxx» (solo se e sua). */
export async function playerBooking(userId: string, ref: string): Promise<BookingRowView | undefined> {
  const code = ref.replace(/^#/, "").toUpperCase();
  const isUuid = /^[0-9a-f-]{36}$/i.test(ref);
  const [row] = await db
    .select(bookingSelect)
    .from(bookings)
    .innerJoin(fields, eq(fields.id, bookings.fieldId))
    .innerJoin(structures, eq(structures.id, bookings.structureId))
    .where(and(eq(bookings.userId, userId), isUuid ? eq(bookings.id, ref) : eq(bookings.code, code)));
  return row;
}

/** Prenotazioni attive del giocatore non ancora iniziate, dalla piu' vicina (max `limit`). */
export async function upcomingPlayerBookings(userId: string, now = new Date(), limit = 5): Promise<BookingRowView[]> {
  return db
    .select(bookingSelect)
    .from(bookings)
    .innerJoin(fields, eq(fields.id, bookings.fieldId))
    .innerJoin(structures, eq(structures.id, bookings.structureId))
    .where(and(eq(bookings.userId, userId), inArray(bookings.status, ["BOOKED", "CONFLICT_REPORTED"]), gt(bookings.startAt, now)))
    .orderBy(asc(bookings.startAt))
    .limit(limit);
}

/**
 * Prenotazione a cui il giocatore si riferisce: il codice se c'e', altrimenti l'unica prenotazione attiva non ancora iniziata,
 * altrimenti `which_booking` con le candidate. (Variante giocatore di resolveGestoreBooking.)
 */
export async function resolvePlayerBooking(
  userId: string,
  ref?: string,
): Promise<{ status: "ok"; booking: BookingRowView } | { status: "not_found" } | { status: "no_upcoming_bookings" } | { status: "which_booking"; candidates: BookingRowView[] }> {
  if (ref && ref.trim()) {
    const found = await playerBooking(userId, ref.trim());
    return found ? { status: "ok", booking: found } : { status: "not_found" };
  }
  const candidates = await upcomingPlayerBookings(userId);
  if (candidates.length === 0) return { status: "no_upcoming_bookings" };
  if (candidates.length === 1) return { status: "ok", booking: candidates[0]! };
  return { status: "which_booking", candidates };
}

export async function pendingChecks(structureIds: string[]) {
  if (structureIds.length === 0) return [];
  // La verifica e' per struttura e formato: nessun campo finche' il gestore non risponde.
  const rows = await db
    .select({
      id: availabilityChecks.id,
      structureId: availabilityChecks.structureId,
      structureName: structures.name,
      footballType: availabilityChecks.footballType,
      fieldId: availabilityChecks.fieldId,
      yesAt: availabilityChecks.yesAt,
      startAt: availabilityChecks.startAt,
      endAt: availabilityChecks.endAt,
    })
    .from(availabilityChecks)
    .innerJoin(structures, eq(structures.id, availabilityChecks.structureId))
    .where(and(inArray(availabilityChecks.structureId, structureIds), eq(availabilityChecks.status, "CHECKING")))
    // Ordine stabile: a parità di orario, per struttura e formato (le card non cambiano posto tra una richiesta e l'altra).
    .orderBy(asc(availabilityChecks.startAt), asc(structures.name), asc(availabilityChecks.footballType), asc(availabilityChecks.id))
    .limit(20);
  return rows.map((r) => ({ ...r, fieldName: `${r.structureName} · calcio a ${r.footballType}` }));
}

export async function activeExternalEvents(structureIds: string[], from: Date, to: Date) {
  if (structureIds.length === 0) return [];
  return db
    .select({
      id: externalEvents.id,
      fieldId: externalEvents.fieldId,
      fieldName: fields.name,
      startAt: externalEvents.startAt,
      endAt: externalEvents.endAt,
      kind: externalEvents.kind,
      note: externalEvents.note,
    })
    .from(externalEvents)
    .innerJoin(fields, eq(fields.id, externalEvents.fieldId))
    .where(
      and(
        inArray(externalEvents.structureId, structureIds),
        isNull(externalEvents.releasedAt),
        gt(externalEvents.endAt, from),
        or(gt(externalEvents.startAt, from), gt(externalEvents.endAt, from)),
      ),
    )
    .orderBy(asc(externalEvents.startAt))
    .limit(40)
    .then((rows) => rows.filter((r) => r.startAt < to));
}

export async function activeDelegations(structureIds: string[]) {
  if (structureIds.length === 0) return [];
  return db
    .select()
    .from(delegations)
    .where(and(inArray(delegations.structureId, structureIds), eq(delegations.status, "active")))
    .orderBy(desc(delegations.createdAt))
    .limit(20);
}

/** Booking di una struttura del gestore, per id o codice. */
export async function structureBooking(structureIds: string[], ref: string) {
  if (structureIds.length === 0) return undefined;
  const isUuid = /^[0-9a-f-]{36}$/i.test(ref);
  const code = ref.replace(/^#/, "").toUpperCase();
  const [row] = await db
    .select({ id: bookings.id, code: bookings.code, fieldName: fields.name, startAt: bookings.startAt, endAt: bookings.endAt })
    .from(bookings)
    .innerJoin(fields, eq(fields.id, bookings.fieldId))
    .where(and(inArray(bookings.structureId, structureIds), isUuid ? eq(bookings.id, ref) : eq(bookings.code, code)));
  return row;
}

/** Strutture della ricerca da cui è nata la prenotazione (snapshot), per riprovare con le stesse a un altro orario. */
export async function bookingSearchStructures(bookingId: string): Promise<string[]> {
  const [row] = await db.select({ snapshot: schema.bookings.snapshot }).from(schema.bookings).where(eq(schema.bookings.id, bookingId)).limit(1);
  const snap = (row?.snapshot as { searchSnapshot?: { orderedStructures?: Array<{ structureName?: string }> } } | null)?.searchSnapshot;
  return (snap?.orderedStructures ?? []).map((x) => x.structureName).filter((n): n is string => !!n);
}

/* ───────────────────────── Prenotazioni del gestore (elenco, dettaglio, risoluzione) ───────────────────────── */

export interface GestoreBookingRow {
  id: string;
  code: string;
  status: "BOOKED" | "CONFLICT_REPORTED" | "CANCELLED";
  fieldName: string;
  structureName: string;
  startAt: Date;
  endAt: Date;
  playerName: string | null;
}

/** Prenotazioni non annullate e non finite delle strutture del gestore in [from, to), dalla piu' vicina (max `limit`). */
export async function upcomingStructureBookings(structureIds: string[], from: Date, to: Date, limit = 15): Promise<GestoreBookingRow[]> {
  if (structureIds.length === 0) return [];
  return db
    .select({
      id: bookings.id,
      code: bookings.code,
      status: bookings.status,
      fieldName: fields.name,
      structureName: structures.name,
      startAt: bookings.startAt,
      endAt: bookings.endAt,
      playerName: users.name,
    })
    .from(bookings)
    .innerJoin(fields, eq(fields.id, bookings.fieldId))
    .innerJoin(structures, eq(structures.id, bookings.structureId))
    .leftJoin(users, eq(users.id, bookings.userId))
    .where(
      and(
        inArray(bookings.structureId, structureIds),
        inArray(bookings.status, ["BOOKED", "CONFLICT_REPORTED"]),
        gt(bookings.endAt, from),
        lt(bookings.startAt, to),
      ),
    )
    .orderBy(asc(bookings.startAt))
    .limit(limit);
}

/**
 * Prenotazione a cui il gestore si riferisce: il codice se c'e', altrimenti l'unica prenotazione dei prossimi 7 giorni,
 * altrimenti `which_booking` con le candidate. (S4 la estende: ultimo avviso della chat, ecc.)
 */
export async function resolveGestoreBooking(
  structureIds: string[],
  ref?: string,
): Promise<{ status: "ok"; booking: GestoreBookingRow } | { status: "not_found" } | { status: "no_upcoming_bookings" } | { status: "which_booking"; candidates: GestoreBookingRow[] }> {
  if (ref && ref.trim()) {
    const found = await structureBooking(structureIds, ref.trim());
    if (!found) return { status: "not_found" };
    const [row] = await upcomingFromIds([found.id]);
    return row ? { status: "ok", booking: row } : { status: "not_found" };
  }
  const now = new Date();
  const candidates = await upcomingStructureBookings(structureIds, now, new Date(now.getTime() + 7 * 24 * 3600_000));
  if (candidates.length === 0) return { status: "no_upcoming_bookings" };
  if (candidates.length === 1) return { status: "ok", booking: candidates[0]! };
  return { status: "which_booking", candidates };
}

async function upcomingFromIds(ids: string[]): Promise<GestoreBookingRow[]> {
  return db
    .select({
      id: bookings.id,
      code: bookings.code,
      status: bookings.status,
      fieldName: fields.name,
      structureName: structures.name,
      startAt: bookings.startAt,
      endAt: bookings.endAt,
      playerName: users.name,
    })
    .from(bookings)
    .innerJoin(fields, eq(fields.id, bookings.fieldId))
    .innerJoin(structures, eq(structures.id, bookings.structureId))
    .leftJoin(users, eq(users.id, bookings.userId))
    .where(inArray(bookings.id, ids));
}

/** Ultimo conflitto (qualsiasi stato) di una prenotazione, per `booking_details`. */
export async function latestConflictOf(bookingId: string) {
  const [cf] = await db.select().from(schema.conflicts).where(eq(schema.conflicts.bookingId, bookingId)).orderBy(desc(schema.conflicts.reportedAt)).limit(1);
  return cf;
}
