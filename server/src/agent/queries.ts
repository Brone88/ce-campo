/** Letture usate da prompt, strumenti e comandi (nessuna scrittura). */
import { and, asc, desc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, schema } from "../db/client";
import { forPlayer, pendingMoveRequestsOf, type MoveRequestView } from "../domain/change-requests";
import { activeStructureNotices } from "../domain/notes";
import { retryOfferFor } from "../domain/retry-search";
import type { AgentUser } from "./turn";

const { users, structures, structureMembers, fields, playerPrefs, bookings, availabilityChecks, externalEvents, changeRequests } = schema;
const toField = alias(schema.fields, "to_field");

export async function loadAgentUser(userId: string, role: "player" | "gestore"): Promise<AgentUser | null> {
  const [u] = await db.select({ id: users.id, name: users.name, firstName: users.firstName, role: users.role }).from(users).where(eq(users.id, userId));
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
  return { id: u.id, role: effective, name: u.name, firstName: u.firstName, structureIds };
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

/** Strutture del gestore (id e nome), in ordine di nome. */
export async function gestoreStructures(structureIds: string[]): Promise<Array<{ id: string; name: string }>> {
  if (structureIds.length === 0) return [];
  return db.select({ id: structures.id, name: structures.name }).from(structures).where(inArray(structures.id, structureIds)).orderBy(asc(structures.name));
}

export interface GestoreNoticeContext {
  id: string;
  text: string;
  structureId: string;
  structureName: string;
  fieldId: string | null;
  fieldName: string | null;
  createdAt: string;
}

/** Avvisi attivi delle strutture del gestore (struttura e campo), dal piu' recente. */
export async function gestoreNoticesContext(structureIds: string[]): Promise<GestoreNoticeContext[]> {
  const [byStructure, names] = await Promise.all([activeStructureNotices(structureIds), gestoreStructures(structureIds)]);
  return names.flatMap((s) => (byStructure.get(s.id) ?? []).map((n) => ({ ...n, structureId: s.id, structureName: s.name })).reverse());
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
  structureId: string;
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
  structureId: bookings.structureId,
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
  // Solo orari non ancora iniziati: una verifica iniziata non si puo' piu' risolvere (answer.ts la rifiuta) e non entra nel portale.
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
    .where(and(inArray(availabilityChecks.structureId, structureIds), eq(availabilityChecks.status, "CHECKING"), gt(availabilityChecks.startAt, new Date())))
    // Ordine stabile: a parità di orario, per struttura e formato (le card non cambiano posto tra una richiesta e l'altra).
    .orderBy(asc(availabilityChecks.startAt), asc(structures.name), asc(availabilityChecks.footballType), asc(availabilityChecks.id))
    .limit(20);
  return rows.map((r) => ({ ...r, fieldName: `${r.structureName} · calcio a ${r.footballType}` }));
}

export async function activeExternalEvents(structureIds: string[], from: Date, to: Date, limit = 40) {
  if (structureIds.length === 0) return [];
  return db
    .select({
      id: externalEvents.id,
      structureId: externalEvents.structureId,
      source: externalEvents.source,
      fieldId: externalEvents.fieldId,
      fieldName: fields.name,
      startAt: externalEvents.startAt,
      endAt: externalEvents.endAt,
      kind: externalEvents.kind,
      note: externalEvents.note,
      seriesId: externalEvents.seriesId,
    })
    .from(externalEvents)
    .innerJoin(fields, eq(fields.id, externalEvents.fieldId))
    .where(
      and(
        inArray(externalEvents.structureId, structureIds),
        isNull(externalEvents.releasedAt),
        // il blocco di una richiesta di spostamento non e' un evento del gestore: si libera solo rispondendo alla richiesta
        sql`coalesce(${externalEvents.source}, '') <> 'move_hold'`,
        gt(externalEvents.endAt, from),
        or(gt(externalEvents.startAt, from), gt(externalEvents.endAt, from)),
      ),
    )
    .orderBy(asc(externalEvents.startAt))
    .limit(limit)
    .then((rows) => rows.filter((r) => r.startAt < to));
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

export async function upcomingFromIds(ids: string[]): Promise<GestoreBookingRow[]> {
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
  /** Spostamento chiesto e in attesa (nuovo orario e chi lo ha chiesto), altrimenti null. */
  pendingMove: Pick<MoveRequestView, "requestedBy" | "toStartAt" | "toEndAt"> | null;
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
  const moves = await pendingMoveRequestsOf(rows.map((r) => r.b.id));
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
      // l'esito dell'orario attuale e' una decisione interna della struttura: mai al giocatore
      pendingMove: forPlayer(moves.get(r.b.id) ?? null),
    });
  }
  return out;
}

export interface GestoreBookingContext extends GestoreBookingRow {
  notes: number;
  /** Il giocatore chiede di spostare la partita (in attesa della risposta del gestore). */
  pendingMove?: Pick<MoveRequestView, "requestedBy" | "toStartAt" | "toEndAt"> | null;
}

/** Prenotazioni dei prossimi 7 giorni delle strutture del gestore (max 15) con il numero di avvisi inviati. */
export async function gestoreBookingsContext(structureIds: string[], now: Date, limit = 15): Promise<GestoreBookingContext[]> {
  const rows = await upcomingStructureBookings(structureIds, now, new Date(now.getTime() + 7 * 24 * 3600_000), limit);
  const counts = await noteCounts(rows.map((r) => r.id));
  const moves = await pendingMoveRequestsOf(rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, notes: counts.get(r.id) ?? 0, pendingMove: moves.get(r.id) ?? null }));
}

/** Prenotazioni delle strutture con una richiesta di spostamento del giocatore in attesa di risposta (id prenotazione -> richiesta). */
export async function pendingMoveRequestsForStructures(structureIds: string[]): Promise<Map<string, { id: string; bookingId: string }>> {
  if (structureIds.length === 0) return new Map();
  const rows = await db
    .select({ id: changeRequests.id, bookingId: changeRequests.bookingId })
    .from(changeRequests)
    .where(and(inArray(changeRequests.structureId, structureIds), eq(changeRequests.status, "pending"), eq(changeRequests.requestedBy, "player")));
  return new Map(rows.map((r) => [r.bookingId, r]));
}

/** Prenotazioni del giocatore con una richiesta di spostamento della struttura in attesa della sua risposta (id prenotazione -> richiesta). */
export async function pendingMoveRequestsForPlayer(userId: string): Promise<Map<string, { id: string; bookingId: string }>> {
  const rows = await db
    .select({ id: changeRequests.id, bookingId: changeRequests.bookingId })
    .from(changeRequests)
    .innerJoin(bookings, eq(bookings.id, changeRequests.bookingId))
    .where(and(eq(bookings.userId, userId), eq(changeRequests.status, "pending"), eq(changeRequests.requestedBy, "gestore")));
  return new Map(rows.map((r) => [r.bookingId, r]));
}

/** Per la richiesta del gestore: il campo della prenotazione, il giocatore e i campi dove si puo' spostare (attivi, stessa struttura e formato). */
export async function moveTargetsOf(bookingId: string) {
  const [b] = await db.select({ fieldId: bookings.fieldId, structureId: bookings.structureId, userId: bookings.userId, priceCents: bookings.priceCents, startAt: bookings.startAt }).from(bookings).where(eq(bookings.id, bookingId));
  if (!b) return undefined;
  const [from] = await db.select({ footballType: fields.footballType, name: fields.name }).from(fields).where(eq(fields.id, b.fieldId));
  const targets = from
    ? await db
        .select({ id: fields.id, name: fields.name, price90Cents: fields.price90Cents })
        .from(fields)
        .where(and(eq(fields.structureId, b.structureId), eq(fields.footballType, from.footballType), eq(fields.status, "active")))
        .orderBy(asc(fields.name))
    : [];
  return { ...b, fromFieldName: from?.name ?? "", targets };
}

export interface GestoreMoveContext {
  requestedBy: "player" | "gestore";
  code: string;
  structureName: string;
  fieldName: string;
  startAt: Date;
  endAt: Date;
  toFieldId: string;
  fromFieldId: string;
  toFieldName: string;
  toStartAt: Date;
  toEndAt: Date;
  toPriceCents: number;
  priceCents: number;
  playerName: string | null;
  note: string | null;
  /** Solo lo spostamento proposto dal gestore: che cosa diventa l'orario attuale se il giocatore accetta (mai verso il giocatore). */
  oldSlot?: "busy" | "closed" | "open" | null;
  /** Solo lo spostamento proposto dal gestore: se il giocatore rifiuta la prenotazione si annulla (Trello #111). */
  onDecline?: "keep" | "cancel";
}

/** Richieste di spostamento del giocatore in attesa di risposta delle strutture del gestore (max 8, le piu' vicine), anche oltre i 7 giorni. */
export async function gestoreMoveRequestsContext(structureIds: string[], limit = 8): Promise<GestoreMoveContext[]> {
  if (structureIds.length === 0) return [];
  const rows = await db
    .select({ r: changeRequests, b: bookings, fieldName: fields.name, toFieldName: toField.name, structureName: structures.name, playerName: users.name })
    .from(changeRequests)
    .innerJoin(bookings, eq(bookings.id, changeRequests.bookingId))
    .innerJoin(fields, eq(fields.id, bookings.fieldId))
    .innerJoin(toField, eq(toField.id, changeRequests.toFieldId))
    .innerJoin(structures, eq(structures.id, changeRequests.structureId))
    .leftJoin(users, eq(users.id, bookings.userId))
    .where(and(inArray(changeRequests.structureId, structureIds), eq(changeRequests.status, "pending")))
    .orderBy(asc(bookings.startAt))
    .limit(limit);
  return rows.map((x) => ({
    requestedBy: x.r.requestedBy,
    toFieldId: x.r.toFieldId,
    toFieldName: x.toFieldName,
    code: x.b.code,
    structureName: x.structureName,
    fieldName: x.fieldName,
    startAt: x.b.startAt,
    endAt: x.b.endAt,
    fromFieldId: x.r.fromFieldId,
    toStartAt: x.r.toStartAt,
    toEndAt: x.r.toEndAt,
    toPriceCents: x.r.toPriceCents,
    priceCents: x.b.priceCents,
    playerName: x.playerName,
    note: x.r.note,
    oldSlot: x.r.requestedBy === "gestore" ? x.r.oldSlotOutcome : null,
    onDecline: x.r.requestedBy === "gestore" ? x.r.onDecline : "keep",
  }));
}

/** Messaggi di giocatori nel contesto del gestore: richieste di spostamento con un testo (ultime 48 ore o in attesa) e se ce n'è una in attesa. */
export async function playerMoveNotes(structureIds: string[], now: Date): Promise<{ written: boolean; waiting: boolean }> {
  if (structureIds.length === 0) return { written: false, waiting: false };
  const rows = await db
    .select({ note: changeRequests.note, status: changeRequests.status })
    .from(changeRequests)
    .where(
      and(
        inArray(changeRequests.structureId, structureIds),
        eq(changeRequests.requestedBy, "player"),
        or(eq(changeRequests.status, "pending"), gt(changeRequests.createdAt, new Date(now.getTime() - LAST_NOTICE_TTL_MS))),
      ),
    );
  return { written: rows.some((r) => !!r.note?.trim()), waiting: rows.some((r) => r.status === "pending") };
}

/** La richiesta e' ancora in attesa (non risposta, non ritirata, non scaduta). */
export async function moveRequestStillPending(requestId: string): Promise<boolean> {
  const [r] = await db.select({ status: changeRequests.status }).from(changeRequests).where(eq(changeRequests.id, requestId)).limit(1);
  return r?.status === "pending";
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
 * o una verifica in attesa; per entrambi anche una richiesta di spostamento in attesa.
 */
export async function hasLiveItems(userId: string, role: "player" | "gestore", now: Date): Promise<boolean> {
  if (role === "player") {
    // a search that produced a booking is not an item of its own: the booking is (its start time can move earlier, the search's does not)
    const [s] = await db
      .select({ id: schema.searches.id })
      .from(schema.searches)
      .where(and(eq(schema.searches.userId, userId), gt(schema.searches.startAt, now), sql`not exists (select 1 from bookings b where b.search_id = ${schema.searches.id})`))
      .limit(1);
    if (s) return true;
    const [b] = await db.select({ id: bookings.id }).from(bookings).where(and(eq(bookings.userId, userId), gt(bookings.startAt, now))).limit(1);
    if (b) return true;
    const [m] = await db
      .select({ id: changeRequests.id })
      .from(changeRequests)
      .innerJoin(bookings, eq(bookings.id, changeRequests.bookingId))
      .where(and(eq(bookings.userId, userId), eq(changeRequests.status, "pending")))
      .limit(1);
    return !!m;
  }
  const user = await loadAgentUser(userId, "gestore");
  const ids = user?.structureIds ?? [];
  if (ids.length === 0) return false;
  const [b] = await db.select({ id: bookings.id }).from(bookings).where(and(inArray(bookings.structureId, ids), gt(bookings.startAt, now))).limit(1);
  if (b) return true;
  const [m] = await db.select({ id: changeRequests.id }).from(changeRequests).where(and(inArray(changeRequests.structureId, ids), eq(changeRequests.status, "pending"))).limit(1);
  if (m) return true;
  const [c] = await db
    .select({ id: availabilityChecks.id })
    .from(availabilityChecks)
    .where(and(inArray(availabilityChecks.structureId, ids), eq(availabilityChecks.status, "CHECKING")))
    .limit(1);
  return !!c;
}
