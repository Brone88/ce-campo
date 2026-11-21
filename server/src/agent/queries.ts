/** Letture usate da prompt, strumenti e comandi (nessuna scrittura). */
import { and, asc, desc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db, schema } from "../db/client";
import { retryOfferFor } from "../domain/retry-search";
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

/* ───────────────────────── Risoluzione della prenotazione a cui ci si riferisce (S4) ───────────────────────── */

/** Oltre queste ore l'ultimo avviso non dice più a quale prenotazione ci si riferisce. */
export const LAST_NOTICE_TTL_MS = 48 * 3600_000;
/** Con più prenotazioni in arrivo il gestore ha un avviso «recente» solo entro questo tempo. */
export const RECENT_NOTICE_MS = 30 * 60_000;

/** Come si è risolta la prenotazione: il codice scritto, l'ultimo avviso della chat, l'unica candidata. */
export type ResolvedBy = "code" | "last_notice" | "single";
export type Resolved<T> = { status: "ok"; booking: T; resolvedBy: ResolvedBy } | { status: "not_found" } | { status: "no_upcoming_bookings" } | { status: "which_booking"; candidates: T[] };

interface RefSubject {
  user: { id: string; role: "player" | "gestore"; structureIds: string[] };
  conv: { scope: { lastNotice?: { bookingId?: string; at: string } } };
  now?: Date;
}

export interface BookingRefOpts {
  /** Quale prenotazione e' ancora pertinente per lo strumento (default: attiva, non finita). Vale per l'ultimo avviso e per le candidate. */
  relevant?: (b: { status: string; startAt: Date; endAt: Date; cancelReason?: string | null }) => boolean;
  /** `retry`: le candidate sono le prenotazioni annullate dalla struttura che si possono ancora riproporre (giocatore). */
  candidates?: "active" | "retry";
}

const activeBooking = (now: Date) => (b: { status: string; endAt: Date }) => (b.status === "BOOKED" || b.status === "CONFLICT_REPORTED") && b.endAt > now;

async function resolveRef<T extends { id: string; status: string; startAt: Date; endAt: Date; cancelReason?: string | null }>(
  t: RefSubject,
  ref: string | undefined,
  io: { byRef(ref: string): Promise<T | undefined>; byId(id: string): Promise<T | undefined>; candidates(now: Date): Promise<T[]> },
  opts: BookingRefOpts,
  /** Il gestore con più prenotazioni in arrivo preferisce chiedere, salvo un avviso recente (meno di 30 minuti). */
  preferAsking = false,
): Promise<Resolved<T>> {
  const now = t.now ?? new Date();
  // 1. il codice esplicito
  if (ref && ref.trim()) {
    const found = await io.byRef(ref.trim());
    return found ? { status: "ok", booking: found, resolvedBy: "code" } : { status: "not_found" };
  }
  const relevant = opts.relevant ?? activeBooking(now);
  let candidates: T[] | undefined;
  const candidatesOf = async () => (candidates ??= (await io.candidates(now)).filter(relevant));
  // 2. la prenotazione dell'ultimo avviso della chat (meno di 48 ore, ancora pertinente)
  const ln = t.conv.scope.lastNotice;
  const age = ln ? now.getTime() - Date.parse(ln.at) : Infinity;
  if (ln?.bookingId && age < LAST_NOTICE_TTL_MS) {
    const b = await io.byId(ln.bookingId);
    if (b && relevant(b) && !(preferAsking && age >= RECENT_NOTICE_MS && (await candidatesOf()).length > 1)) return { status: "ok", booking: b, resolvedBy: "last_notice" };
  }
  // 3. l'unica candidata, 4. altrimenti quali
  const rest = await candidatesOf();
  if (rest.length === 0) return { status: "no_upcoming_bookings" };
  if (rest.length === 1) return { status: "ok", booking: rest[0]!, resolvedBy: "single" };
  return { status: "which_booking", candidates: rest };
}

/** Prenotazioni del giocatore annullate dalla struttura, non ancora iniziate (candidate per «cerca un altro campo»). */
async function retryCandidates(userId: string, now: Date): Promise<BookingRowView[]> {
  return db
    .select(bookingSelect)
    .from(bookings)
    .innerJoin(fields, eq(fields.id, bookings.fieldId))
    .innerJoin(structures, eq(structures.id, bookings.structureId))
    .where(and(eq(bookings.userId, userId), eq(bookings.status, "CANCELLED"), eq(bookings.cancelReason, "structure"), gt(bookings.startAt, now)))
    .orderBy(asc(bookings.startAt))
    .limit(5);
}

/** Prenotazione del giocatore: codice, ultimo avviso della chat, unica candidata, oppure `which_booking`. */
export function resolvePlayerBooking(t: RefSubject, ref?: string, opts: BookingRefOpts = {}): Promise<Resolved<BookingRowView>> {
  return resolveRef<BookingRowView>(
    t,
    ref,
    {
      byRef: (r) => playerBooking(t.user.id, r),
      byId: (id) => playerBooking(t.user.id, id),
      candidates: (now) => (opts.candidates === "retry" ? retryCandidates(t.user.id, now) : upcomingPlayerBookings(t.user.id, now)),
    },
    opts,
  );
}

/** Prenotazione del gestore: codice, ultimo avviso della chat, unica prenotazione dei prossimi 7 giorni, oppure `which_booking`. */
export function resolveGestoreBooking(t: RefSubject, ref?: string, opts: BookingRefOpts = {}): Promise<Resolved<GestoreBookingRow>> {
  const ids = t.user.structureIds;
  const one = async (found: { id: string } | undefined) => (found ? (await upcomingFromIds([found.id]))[0] : undefined);
  return resolveRef<GestoreBookingRow>(
    t,
    ref,
    {
      byRef: async (r) => one(await structureBooking(ids, r)),
      byId: async (id) => one(await structureBooking(ids, id)),
      candidates: (now) => upcomingStructureBookings(ids, now, new Date(now.getTime() + 7 * 24 * 3600_000)),
    },
    opts,
    true,
  );
}

/** Per ruolo: l'unico punto d'ingresso degli strumenti che agiscono su una prenotazione (codice → ultimo avviso → unica candidata → quale). */
export function resolveBookingRef(t: RefSubject, ref?: string, opts: BookingRefOpts = {}): Promise<Resolved<BookingRowView | GestoreBookingRow>> {
  return t.user.role === "gestore" ? resolveGestoreBooking(t, ref, opts) : resolvePlayerBooking(t, ref, opts);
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

/* ───────────────────────── Contesto del prompt (S4) ───────────────────────── */

const noteCounts = async (bookingIds: string[]): Promise<Map<string, number>> => {
  if (bookingIds.length === 0) return new Map();
  const rows = await db
    .select({ bookingId: schema.notices.bookingId, n: sql<number>`count(*)`.mapWith(Number) })
    .from(schema.notices)
    .where(and(inArray(schema.notices.bookingId, bookingIds), isNull(schema.notices.removedAt)))
    .groupBy(schema.notices.bookingId);
  return new Map(rows.map((r) => [r.bookingId!, r.n]));
};

export interface PlayerBookingContext {
  code: string;
  structureName: string;
  fieldName: string;
  startAt: Date;
  endAt: Date;
  status: string;
  notes: number;
  /** Il giocatore puo ancora chiedere «cerca un altro campo» (annullata dalla struttura). */
  retryOffer: boolean;
  /** Spostamento chiesto e in attesa (S6/S7: oggi sempre assente). */
  pendingMove: null;
}

/** Prenotazioni attive o appena iniziate del giocatore (fine entro 2 ore fa), piu le annullate dalla struttura con l'offerta ancora aperta: max 5. */
export async function playerBookingsContext(userId: string, now: Date, limit = 5): Promise<PlayerBookingContext[]> {
  const rows = await db
    .select({ b: bookings, fieldName: fields.name, structureName: structures.name })
    .from(bookings)
    .innerJoin(fields, eq(fields.id, bookings.fieldId))
    .innerJoin(structures, eq(structures.id, bookings.structureId))
    .where(
      and(
        eq(bookings.userId, userId),
        gt(bookings.endAt, new Date(now.getTime() - 2 * 3600_000)),
        or(inArray(bookings.status, ["BOOKED", "CONFLICT_REPORTED"]), and(eq(bookings.status, "CANCELLED"), eq(bookings.cancelReason, "structure"), gt(bookings.startAt, now))),
      ),
    )
    .orderBy(asc(bookings.startAt))
    .limit(limit);
  const counts = await noteCounts(rows.map((r) => r.b.id));
  const out: PlayerBookingContext[] = [];
  for (const r of rows) {
    out.push({
      code: r.b.code,
      structureName: r.structureName,
      fieldName: r.fieldName,
      startAt: r.b.startAt,
      endAt: r.b.endAt,
      status: r.b.status,
      notes: counts.get(r.b.id) ?? 0,
      retryOffer: r.b.status === "CANCELLED" ? (await retryOfferFor(r.b)).length > 0 : false,
      pendingMove: null,
    });
  }
  return out;
}

export interface GestoreBookingContext extends GestoreBookingRow {
  notes: number;
}

/** Prenotazioni dei prossimi 7 giorni delle strutture del gestore (max 15) con il numero di avvisi inviati. */
export async function gestoreBookingsContext(structureIds: string[], now: Date, limit = 15): Promise<GestoreBookingContext[]> {
  const rows = await upcomingStructureBookings(structureIds, now, new Date(now.getTime() + 7 * 24 * 3600_000), limit);
  const counts = await noteCounts(rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, notes: counts.get(r.id) ?? 0 }));
}

/** Dati minimi di una prenotazione, per descrivere l'ultimo avviso (nessuna verifica di proprieta': lo ha gia la chat che lo ha ricevuto). */
export async function bookingBriefById(id: string) {
  const [r] = await db
    .select({ code: bookings.code, status: bookings.status, startAt: bookings.startAt, endAt: bookings.endAt, fieldName: fields.name, structureName: structures.name, playerName: users.name, cancelReason: bookings.cancelReason })
    .from(bookings)
    .innerJoin(fields, eq(fields.id, bookings.fieldId))
    .innerJoin(structures, eq(structures.id, bookings.structureId))
    .leftJoin(users, eq(users.id, bookings.userId))
    .where(eq(bookings.id, id));
  return r;
}

/**
 * C'è ancora qualcosa in programma per questa persona (pulizia di fine partita, S5): una qualunque sua ricerca o prenotazione, in
 * qualsiasi stato, che deve ancora iniziare (anche annullata con l'offerta di un altro campo, o una ricerca senza disponibilità:
 * ognuna si pulisce al proprio orario e l'ultima a finire svuota la cronologia). Gestore: una prenotazione futura nelle sue strutture
 * o una verifica in attesa. (Le richieste di spostamento, S6, si aggiungono qui.)
 */
export async function hasLiveItems(userId: string, role: "player" | "gestore", now: Date): Promise<boolean> {
  if (role === "player") {
    const [s] = await db.select({ id: schema.searches.id }).from(schema.searches).where(and(eq(schema.searches.userId, userId), gt(schema.searches.startAt, now))).limit(1);
    if (s) return true;
    const [b] = await db.select({ id: bookings.id }).from(bookings).where(and(eq(bookings.userId, userId), gt(bookings.startAt, now))).limit(1);
    return !!b;
  }
  const user = await loadAgentUser(userId, "gestore");
  const ids = user?.structureIds ?? [];
  if (ids.length === 0) return false;
  const [b] = await db.select({ id: bookings.id }).from(bookings).where(and(inArray(bookings.structureId, ids), gt(bookings.startAt, now))).limit(1);
  if (b) return true;
  const [c] = await db
    .select({ id: availabilityChecks.id })
    .from(availabilityChecks)
    .where(and(inArray(availabilityChecks.structureId, ids), eq(availabilityChecks.status, "CHECKING")))
    .limit(1);
  return !!c;
}
