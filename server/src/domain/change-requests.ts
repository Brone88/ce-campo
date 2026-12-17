/**
 * Richieste di spostamento della partita (Trello #79/#80, docs/01 §8). Lo spostamento e' un UPDATE in place della stessa
 * prenotazione (stesso codice, nessun secondo addebito) che avviene solo se la controparte accetta. Finche' non risponde la
 * prenotazione resta com'e' e il nuovo orario e' bloccato da una riga `external_events` (`source='move_hold'`), cosi' verifiche,
 * opzioni e deleghe lo vedono occupato. Una sola richiesta `pending` per prenotazione; scade a min(inizio attuale, inizio proposto).
 *
 * Con il flag `MOVE_REQUESTS` spento richiesta, risposta e ritiro rispondono `disabled`; scadenza (sweep) e chiusura con la prenotazione
 * restano attive, cosi' un blocco gia' creato si rilascia sempre.
 * S6a: il ramo del giocatore (stesso campo, nuova data e ora); risponde il gestore. S6b: se il gestore non risponde entro
 * `fallbackAt` parte la chiamata di ripiego (`runChangeRequestFallback` in phone.ts, riga `move.fallback_call`).
 * S7: il ramo del gestore (qualsiasi campo attivo della struttura con lo stesso formato, prezzo del campo nuovo); risponde il giocatore,
 * che se tace dopo GESTORE_CHECK_FALLBACK_MINUTES viene chiamato (riga senza `structureId`, mai il telefono della struttura).
 */
import { OPERATION_CHANNELS, type OperationChannel } from "@cecampo/shared";
import { and, asc, eq, gt, inArray, lt, lte, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, schema } from "../db/client";
import { runInOperation } from "../metering";
import { canActOnStructure } from "./access";
import { arbitrateCoveredTx, settleAfterBooking, slotLabels } from "./arbitration";
import type { Actor } from "./commands";
import { evaluateOptionTx } from "./availability";
import { resolvePreferredChannel } from "./channels";
import { SLOT_MS, domainConfig } from "./config";
import { isHalfHour } from "./time";
import { gridTimesOf, startInWindow } from "./grid";
import { markBusy, MOVE_HOLD_SOURCE, releaseInTx } from "./external";
import { enqueueNotification } from "./ports";
import { scheduler } from "./scheduler";
import { normalizeRanges, subtractRanges } from "./closure";
import { carveOpenRows, openFreedInTx, reopenOptionsInTx } from "./slot-state";
import { otherActiveBooking, overlappingEvent, type BookingRow } from "./slots";
import { ACTIVE_SEARCH } from "./slots";
import { audit, claimKey, lockField, lockFields, pgCode, queueReevaluate, runTx, type Ctx } from "./tx";

const { bookings, changeRequests, externalEvents, fields, users, notificationsOutbox, searchOptions, searches } = schema;
export type ChangeRequestRow = typeof changeRequests.$inferSelect;

export const MOVE_NOTE_MAX = 300;

/** Etichetta della riga di blocco nel calendario del gestore. */
export const moveHoldNote = (code: string) => `Spostamento in attesa · #${code.replace(/^#/, "")}`;

export type MoveOutcome = "accepted" | "declined" | "expired" | "declined_cancelled";
/** Come si chiude la proposta di spostamento della struttura senza che il giocatore abbia risposto (esito `player.move_result` con `requestedBy: "gestore"`). */
export type ProposalClosure = "withdrawn" | "unavailable" | "expired";

/* ───────────────────────── Lettura ───────────────────────── */

export interface MoveRequestView {
  id: string;
  requestedBy: "player" | "gestore";
  status: ChangeRequestRow["status"];
  toStartAt: string;
  toEndAt: string;
  toFieldId: string;
  toFieldName: string;
  toPriceCents: number;
  note: string | null;
  /** Esito del vecchio orario scelto dal gestore (Trello #103): solo per il gestore, mai per il giocatore (`forPlayer`). */
  oldSlot?: { outcome: "busy" | "closed" | "open"; note: string | null } | null;
  /** Se il giocatore rifiuta (Trello #111): `cancel` annulla la prenotazione. Visibile anche al giocatore, che va avvisato prima di rispondere. */
  onDecline?: "keep" | "cancel";
}

/** La vista per il giocatore: senza l'esito del vecchio orario, che e' una decisione interna della struttura. */
export function forPlayer<T extends { oldSlot?: unknown } | null>(v: T): T {
  if (!v) return v;
  const { oldSlot: _omit, ...rest } = v as { oldSlot?: unknown };
  return rest as T;
}

/** Richieste `pending` delle prenotazioni date, per le viste (una al massimo per prenotazione). */
export async function pendingMoveRequestsOf(bookingIds: string[]): Promise<Map<string, MoveRequestView>> {
  const out = new Map<string, MoveRequestView>();
  if (bookingIds.length === 0) return out;
  const rows = await db
    .select({ r: changeRequests, fieldName: fields.name })
    .from(changeRequests)
    .innerJoin(fields, eq(fields.id, changeRequests.toFieldId))
    .where(and(inArray(changeRequests.bookingId, bookingIds), eq(changeRequests.status, "pending")));
  for (const { r, fieldName } of rows) {
    out.set(r.bookingId, {
      id: r.id,
      requestedBy: r.requestedBy,
      status: r.status,
      toStartAt: r.toStartAt.toISOString(),
      toEndAt: r.toEndAt.toISOString(),
      toFieldId: r.toFieldId,
      toFieldName: fieldName,
      toPriceCents: r.toPriceCents,
      note: r.note,
      oldSlot: r.requestedBy === "gestore" && r.oldSlotOutcome ? { outcome: r.oldSlotOutcome, note: r.oldSlotNote } : null,
      onDecline: r.requestedBy === "gestore" ? r.onDecline : "keep",
    });
  }
  return out;
}

export async function pendingMoveRequestOf(bookingId: string): Promise<MoveRequestView | null> {
  return (await pendingMoveRequestsOf([bookingId])).get(bookingId) ?? null;
}

/** Richiesta ancora «pending» ma scaduta (lo sweep non e' passato), con la prenotazione non piu' prenotata o gia' iniziata: il dominio la chiuderebbe. */
export const moveRequestLapsed = (r: { expiresAt: Date; bookingStatus: string; bookingStartAt: Date }, now = Date.now()) =>
  r.expiresAt.getTime() <= now || r.bookingStatus !== "BOOKED" || r.bookingStartAt.getTime() <= now;

export interface PendingPlayerMoveRequest {
  id: string;
  bookingId: string;
  code: string;
  playerName: string | null;
  structureId: string;
  structureName: string;
  fieldId: string;
  fieldName: string;
  toFieldId: string;
  toFieldName: string;
  fromStartAt: Date;
  fromEndAt: Date;
  toStartAt: Date;
  toEndAt: Date;
  /** Prezzo attuale della prenotazione. */
  priceCents: number;
  toPriceCents: number;
  note: string | null;
  expiresAt: Date;
}

/**
 * Richieste di spostamento DEL GIOCATORE in attesa di risposta delle strutture date (Trello #108): `pending`, non scadute, prenotazione
 * BOOKED e non iniziata. Ordine per inizio della prenotazione; `total` conta tutte, anche oltre `limit`.
 */
export async function pendingPlayerMoveRequestsFor(structureIds: string[], limit = 100): Promise<{ moveRequests: PendingPlayerMoveRequest[]; total: number }> {
  if (structureIds.length === 0) return { moveRequests: [], total: 0 };
  const toField = alias(fields, "to_field");
  const now = new Date();
  const where = and(
    inArray(changeRequests.structureId, structureIds),
    eq(changeRequests.status, "pending"),
    eq(changeRequests.requestedBy, "player"),
    gt(changeRequests.expiresAt, now),
    eq(bookings.status, "BOOKED"),
    gt(bookings.startAt, now),
  );
  const base = () =>
    db
      .select({ r: changeRequests, b: bookings, fieldName: fields.name, toFieldName: toField.name, structureName: schema.structures.name, playerName: users.name })
      .from(changeRequests)
      .innerJoin(bookings, eq(bookings.id, changeRequests.bookingId))
      .innerJoin(fields, eq(fields.id, bookings.fieldId))
      .innerJoin(toField, eq(toField.id, changeRequests.toFieldId))
      .innerJoin(schema.structures, eq(schema.structures.id, changeRequests.structureId))
      .leftJoin(users, eq(users.id, bookings.userId));
  const rows = await base().where(where).orderBy(asc(bookings.startAt)).limit(limit);
  const [{ total } = { total: 0 }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(changeRequests)
    .innerJoin(bookings, eq(bookings.id, changeRequests.bookingId))
    .where(where);
  return {
    total,
    moveRequests: rows.map((x) => ({
      id: x.r.id,
      bookingId: x.b.id,
      code: x.b.code,
      playerName: x.playerName,
      structureId: x.r.structureId,
      structureName: x.structureName,
      fieldId: x.b.fieldId,
      fieldName: x.fieldName,
      toFieldId: x.r.toFieldId,
      toFieldName: x.toFieldName,
      fromStartAt: x.b.startAt,
      fromEndAt: x.b.endAt,
      toStartAt: x.r.toStartAt,
      toEndAt: x.r.toEndAt,
      priceCents: x.b.priceCents,
      toPriceCents: x.r.toPriceCents,
      note: x.r.note,
      expiresAt: x.r.expiresAt,
    })),
  };
}

/** La riga `pending` della prenotazione (agente, prompt). */
export async function pendingRequestRow(bookingId: string): Promise<ChangeRequestRow | undefined> {
  const [r] = await db.select().from(changeRequests).where(and(eq(changeRequests.bookingId, bookingId), eq(changeRequests.status, "pending")));
  return r;
}

/**
 * Campi su cui una prenotazione ha una richiesta `pending` e che non sono quello della prenotazione (richiesta del gestore su un altro
 * campo): chi chiude una prenotazione li blocca insieme al suo, TUTTI in una volta e in ordine (`lockFields`), prima di toccare la
 * richiesta. Si legge fuori dalla transazione; `closePendingRequestInTx` ricontrolla dentro.
 */
export async function pendingTargetFields(by: { bookingId?: string; fromFieldId?: string }): Promise<string[]> {
  const where = by.bookingId ? eq(changeRequests.bookingId, by.bookingId) : by.fromFieldId ? eq(changeRequests.fromFieldId, by.fromFieldId) : undefined;
  if (!where) return [];
  const rows = await db
    .select({ toFieldId: changeRequests.toFieldId, fromFieldId: changeRequests.fromFieldId })
    .from(changeRequests)
    .where(and(where, eq(changeRequests.status, "pending")));
  return [...new Set(rows.filter((r) => r.toFieldId !== r.fromFieldId).map((r) => r.toFieldId))];
}

/* ───────────────────────── Parti comuni ───────────────────────── */

/** `fn` dentro il `booking_commit` della prenotazione (nessun nuovo tipo di operazione: la fatturazione ricade li'). */
async function inCommitOp<T>(tx: Ctx["tx"], bookingId: string, fn: () => Promise<T>): Promise<T> {
  const [commitOp] = await tx
    .select({ id: schema.operations.id })
    .from(schema.operations)
    .where(and(eq(schema.operations.type, "booking_commit"), eq(schema.operations.bookingId, bookingId)))
    .limit(1);
  return commitOp ? runInOperation({ operationId: commitOp.id, type: "booking_commit" }, fn) : fn();
}

/** Righe d'uscita ancora in coda della richiesta (avviso alla controparte, chiamata di ripiego S6b): ritirate quando la richiesta si chiude. */
async function retireRequestOutbox(tx: Ctx["tx"], requestId: string, why: string): Promise<void> {
  await tx
    .update(notificationsOutbox)
    .set({ status: "failed", lastError: `cancelled:${why}` })
    .where(
      and(
        eq(notificationsOutbox.status, "pending"),
        inArray(notificationsOutbox.kind, ["gestore.move_request", "player.move_request", "move.fallback_call"]),
        sql`${notificationsOutbox.payload}->>'requestId' = ${requestId}`,
      ),
    );
}

/** Rilascia il blocco della richiesta (se c'e' ancora): ritorna le opzioni riaperte da rivalutare dopo il commit. */
async function releaseHold(c: Ctx, req: ChangeRequestRow, actor: Actor): Promise<string[]> {
  if (!req.holdEventId) return [];
  const [ev] = await c.tx.select().from(externalEvents).where(eq(externalEvents.id, req.holdEventId));
  if (!ev || ev.releasedAt) return [];
  const reopened = (await releaseInTx(c, ev, actor)) ?? [];
  // the legs that stayed pending under the block (no check could be opened) are evaluated again once the slot is free
  const waiting = await c.tx
    .select({ searchId: searchOptions.searchId, structureId: searchOptions.structureId })
    .from(searchOptions)
    .innerJoin(searches, eq(searches.id, searchOptions.searchId))
    .where(
      and(
        eq(searchOptions.fieldId, ev.fieldId),
        lt(searchOptions.startAt, ev.endAt),
        gt(searchOptions.endAt, ev.startAt),
        inArray(searchOptions.state, ["pending"]),
        inArray(searches.status, [...ACTIVE_SEARCH]),
      ),
    );
  for (const w of waiting) queueReevaluate(c, w.searchId, w.structureId);
  return reopened;
}

/**
 * A real external event or closure lands on the new slot of pending move requests: they cannot be accepted any more, so they close
 * as `declined` (`slot_not_free`) with the block released and the requester told. The booking handled by the caller (`skipBookingId`) is left
 * to `closePendingRequestInTx`. Field lock held by the caller.
 */
export async function declineRequestsOnSlotInTx(c: Ctx, fieldId: string, from: Date, to: Date, skipBookingId?: string, cause?: Actor): Promise<void> {
  const rows = await c.tx
    .select()
    .from(changeRequests)
    .where(and(eq(changeRequests.toFieldId, fieldId), eq(changeRequests.status, "pending"), lt(changeRequests.toStartAt, to), gt(changeRequests.toEndAt, from)))
    .for("update");
  for (const req of rows) {
    if (skipBookingId && req.bookingId === skipBookingId) continue;
    const [booking] = await c.tx.select().from(bookings).where(eq(bookings.id, req.bookingId));
    if (!booking) continue;
    // the event also covers the request's own booking: the booking gets cancelled and `closePendingRequestInTx` closes the request silently
    if (booking.fieldId === fieldId && booking.startAt < to && booking.endAt > from) continue;
    const reopened = await releaseHold(c, req, SYSTEM);
    if (!(await closeRow(c, req, { status: "declined", declineReason: "slot_not_free", actor: SYSTEM }))) continue;
    // before the outbox is retired: it tells whether the proposal reached the player (who is told even when the gestore caused it)
    await notifyPlayerProposalClosed(c, req, booking, "unavailable");
    await retireRequestOutbox(c.tx, req.id, "move_request_slot_taken");
    // the gestore of the same structure who caused it (the event) already knows: no «non più possibile» to himself
    const selfCaused = req.requestedBy === "gestore" && cause?.role === "gestore" && (await canActOnStructure(cause, req.structureId));
    if (!selfCaused) await notifyResult(c, req, booking, "unavailable");
    await audit(c.tx, { type: "booking.move.declined", entityType: "booking", entityId: booking.id, actorUserId: null, actorRole: "system", payload: { requestId: req.id, reason: "slot_not_free" } });
    reevaluateAfter(c, reopened);
    bookingEvent(c, booking);
    c.events.push({ type: "calendar.updated", structureId: req.structureId, fieldId: req.toFieldId });
  }
}

const reevaluateAfter = (c: Ctx, ids: string[]) => {
  if (ids.length === 0) return;
  c.after.push(async () => {
    for (const id of ids) await evaluateOptionTx(id);
  });
};

/** Chiude la riga `pending` con il nuovo stato (atomico: false se qualcuno l'ha gia' chiusa). */
async function closeRow(
  c: Ctx,
  req: ChangeRequestRow,
  patch: { status: Exclude<ChangeRequestRow["status"], "pending">; declineReason?: string | null; actor?: Actor },
): Promise<boolean> {
  const upd = await c.tx
    .update(changeRequests)
    .set({
      status: patch.status,
      declineReason: patch.declineReason ?? null,
      resolvedAt: new Date(),
      resolvedByUserId: patch.actor?.userId ?? null,
      resolvedChannel: patch.actor?.channel ?? null,
    })
    .where(and(eq(changeRequests.id, req.id), eq(changeRequests.status, "pending")))
    .returning({ id: changeRequests.id });
  // la richiesta lascia `pending` (accettata, rifiutata, ritirata, scaduta, chiusa): il portale chiude la dialog e aggiorna la campanella
  if (upd.length > 0) c.events.push({ type: "move.updated", structureId: req.structureId, requestId: req.id });
  return upd.length > 0;
}

/**
 * Notifica al richiedente l'esito: `player.move_result` se ha chiesto il giocatore, `gestore.move_result` se ha chiesto il gestore.
 * `unavailable` (il nuovo orario non e' piu' libero) e' un esito a parte solo per il gestore; al giocatore resta «rifiutata».
 * Il giocatore che ha ricevuto la proposta della struttura e non ha risposto e' avvisato da `notifyPlayerProposalClosed`, non da qui.
 */
async function notifyResult(c: Ctx, req: ChangeRequestRow, booking: BookingRow, outcome: MoveOutcome | "unavailable", extra: Record<string, unknown> = {}): Promise<void> {
  const label = await slotLabels(c, booking.fieldId);
  if (req.requestedBy === "gestore") {
    const [player] = booking.userId ? await c.tx.select({ name: users.name }).from(users).where(eq(users.id, booking.userId)) : [];
    await inCommitOp(c.tx, booking.id, () =>
      enqueueNotification(c.tx, {
        kind: "gestore.move_result",
        structureId: req.structureId,
        bookingId: booking.id,
        payload: {
          requestId: req.id,
          bookingId: booking.id,
          outcome,
          ...extra,
          recipientRole: "gestore",
          code: booking.code,
          structureName: label.structureName,
          fieldName: label.fieldName,
          startAt: booking.startAt.toISOString(),
          endAt: booking.endAt.toISOString(),
          playerName: player?.name ?? null,
          phoneAttempt: 1,
        },
      }),
    );
    return;
  }
  if (!booking.userId) return;
  await enqueueNotification(c.tx, {
    kind: "player.move_result",
    userId: booking.userId,
    bookingId: booking.id,
    payload: {
      requestId: req.id,
      bookingId: booking.id,
      outcome: outcome === "unavailable" ? "declined" : outcome,
      recipientRole: "player",
      code: booking.code,
      structureName: label.structureName,
      fieldName: label.fieldName,
      startAt: booking.startAt.toISOString(),
      endAt: booking.endAt.toISOString(),
    },
  });
}

/**
 * La proposta della struttura e' arrivata al giocatore: avviso inviato (o provato) o chiamata di ripiego inviata. Da leggere prima di `retireRequestOutbox`.
 * Le righe si leggono `FOR UPDATE`: se `claimDue` sta affittando la riga (tentativo contato, commit non ancora fatto) si aspetta il suo commit
 * invece di leggere `attempts = 0`. `claimDue` blocca solo righe outbox (SKIP LOCKED) e non prende campi o richieste: nessuno stallo con l'ordine campi, richiesta, outbox.
 */
async function proposalWasDelivered(tx: Ctx["tx"], requestId: string): Promise<boolean> {
  const rows = await tx
    .select({ kind: notificationsOutbox.kind, status: notificationsOutbox.status, attempts: notificationsOutbox.attempts })
    .from(notificationsOutbox)
    .where(and(inArray(notificationsOutbox.kind, ["player.move_request", "move.fallback_call"]), sql`${notificationsOutbox.payload}->>'requestId' = ${requestId}`))
    .for("update");
  return rows.some((r) => (r.kind === "player.move_request" ? r.status === "sent" || r.attempts > 0 : r.status === "sent"));
}

/**
 * La proposta di spostamento della struttura si chiude senza che il giocatore abbia risposto (ritirata, nuovo orario non piu' libero,
 * scaduta): se gli era arrivata, un `player.move_result` (`requestedBy: "gestore"`) gli dice che la prenotazione resta com'e'.
 * Da chiamare dopo `closeRow` riuscito e PRIMA di `retireRequestOutbox`, nella stessa transazione. Niente per le richieste del giocatore,
 * per una prenotazione senza giocatore, chiusa o gia' iniziata, ne' per una proposta mai consegnata.
 */
async function notifyPlayerProposalClosed(c: Ctx, req: ChangeRequestRow, booking: BookingRow | undefined, outcome: ProposalClosure, now = new Date()): Promise<void> {
  if (req.requestedBy !== "gestore" || !booking?.userId) return;
  if (booking.status !== "BOOKED" || booking.startAt.getTime() <= now.getTime()) return;
  if (!(await proposalWasDelivered(c.tx, req.id))) return;
  const label = await slotLabels(c, booking.fieldId);
  await enqueueNotification(c.tx, {
    kind: "player.move_result",
    userId: booking.userId,
    bookingId: booking.id,
    payload: {
      requestId: req.id,
      bookingId: booking.id,
      outcome,
      requestedBy: "gestore",
      recipientRole: "player",
      code: booking.code,
      structureName: label.structureName,
      fieldName: label.fieldName,
      startAt: booking.startAt.toISOString(),
      endAt: booking.endAt.toISOString(),
    },
  });
}

const bookingEvent = (c: Ctx, b: Pick<BookingRow, "id" | "structureId" | "userId">) =>
  c.events.push({ type: "booking.updated", bookingId: b.id, structureId: b.structureId, userId: b.userId });

/* ───────────────────────── requestMove ───────────────────────── */

export interface RequestMoveInput {
  bookingId: string;
  /** Nuovo inizio. Durata fissa. */
  startAt: Date;
  /** Solo il gestore: un altro campo attivo della stessa struttura con lo stesso formato (default il campo della prenotazione). Il giocatore resta sul suo campo. */
  fieldId?: string;
  note?: string | null;
  /** Solo il gestore, facoltativo: che cosa diventa il vecchio orario se il giocatore accetta (`closed` vuole una nota). Senza, il vecchio orario torna «Da verificare» (eccezione voluta a D44). */
  oldSlot?: { outcome: "busy" | "closed" | "open"; note?: string | null };
  /** Solo il gestore: se il giocatore rifiuta, `cancel` annulla la prenotazione (Trello #111); assente = `keep`. */
  onDecline?: "keep" | "cancel";
  actor: Actor;
  idempotencyKey?: string;
}

export type RequestMoveResult =
  | { status: "requested"; requestId: string }
  | {
      status:
        | "duplicate"
        | "not_found"
        | "forbidden"
        | "disabled"
        | "booking_not_active"
        | "start_in_past"
        | "start_not_aligned"
        | "outside_hours"
        | "invalid_start"
        | "same_slot"
        | "invalid_field"
        | "no_player"
        | "slot_not_free"
        | "request_pending"
        | "note_too_long"
        | "old_slot_note_required";
    };

export async function requestMove(input: RequestMoveInput): Promise<RequestMoveResult> {
  if (!domainConfig.moveRequests) return { status: "disabled" };
  const byGestore = input.actor.role === "gestore";
  if (!byGestore && (input.actor.role !== "player" || !input.actor.userId)) return { status: "forbidden" };
  const note = input.note?.trim() || null;
  if (note && Array.from(note).length > MOVE_NOTE_MAX) return { status: "note_too_long" };
  // esito del vecchio orario (solo la proposta del gestore): controllato prima della transazione, quindi prima della chiave
  const oldOutcome = byGestore ? (input.oldSlot?.outcome ?? null) : null;
  const oldNote = byGestore ? input.oldSlot?.note?.trim() || null : null;
  const onDecline: "keep" | "cancel" = byGestore && input.onDecline === "cancel" ? "cancel" : "keep";
  if (byGestore) {
    if (oldOutcome === "closed" && !oldNote) return { status: "old_slot_note_required" };
    if (oldNote && Array.from(oldNote).length > MOVE_NOTE_MAX) return { status: "note_too_long" };
  }
  const toStart = new Date(input.startAt);
  if (Number.isNaN(toStart.getTime())) return { status: "invalid_start" };
  if (toStart.getTime() <= Date.now()) return { status: "start_in_past" };
  // il nuovo inizio, proposto dal giocatore o dal gestore, e' alle :00 o alle :30 (Trello #123)
  if (!isHalfHour(toStart)) return { status: "start_not_aligned" };

  const [b] = await db.select().from(bookings).where(eq(bookings.id, input.bookingId));
  if (!b) return { status: "not_found" };
  if (byGestore ? !(await canActOnStructure(input.actor, b.structureId)) : b.userId !== input.actor.userId) return { status: "forbidden" };
  // il gestore chiede a un giocatore: una prenotazione senza giocatore (esterna) non ha nessuno a cui chiedere
  if (byGestore && !b.userId) return { status: "no_player" };
  const toEnd = new Date(toStart.getTime() + SLOT_MS);
  // il campo di arrivo si legge PRIMA della transazione: i due campi si bloccano insieme e in ordine (lockFields), mai uno dopo l'altro
  const toFieldId = byGestore ? (input.fieldId ?? b.fieldId) : b.fieldId;
  if (!byGestore && input.fieldId && input.fieldId !== b.fieldId) return { status: "invalid_field" };
  const [[fromField], [toField]] = await Promise.all([
    db.select({ footballType: fields.footballType }).from(fields).where(eq(fields.id, b.fieldId)),
    db.select({ structureId: fields.structureId, status: fields.status, footballType: fields.footballType, price90Cents: fields.price90Cents }).from(fields).where(eq(fields.id, toFieldId)),
  ]);
  if (!toField || toField.structureId !== b.structureId || toField.status !== "active" || toField.footballType !== fromField?.footballType) return { status: "invalid_field" };
  // il nuovo inizio cade negli orari di apertura della struttura (la fine puo' sforare)
  if (!startInWindow(toStart, await gridTimesOf(db, toFieldId))) return { status: "outside_hours" };
  const requesterId = input.actor.userId;
  const requestedBy = byGestore ? ("gestore" as const) : ("player" as const);

  return runTx<RequestMoveResult>(async (c) => {
    const { tx } = c;
    await lockFields(tx, [b.fieldId, toFieldId]);
    const [fresh] = await tx.select().from(bookings).where(eq(bookings.id, b.id)).for("update");
    if (!fresh) return { status: "not_found" };
    if (byGestore ? fresh.structureId !== b.structureId || !fresh.userId : fresh.userId !== requesterId) return { status: byGestore ? "no_player" : "forbidden" };
    // lo stato si controlla PRIMA di consumare la chiave: un rifiuto non la brucia
    if (fresh.status !== "BOOKED" || fresh.startAt.getTime() <= Date.now() || fresh.fieldId !== b.fieldId) return { status: "booking_not_active" };
    if (toStart.getTime() === fresh.startAt.getTime() && toFieldId === fresh.fieldId) return { status: "same_slot" };
    const [pending] = await tx.select().from(changeRequests).where(and(eq(changeRequests.bookingId, fresh.id), eq(changeRequests.status, "pending")));
    if (pending) {
      // the same attempt again (a retry with the same key, or the same requester asking for the same time): already done
      if (pending.requestedBy === requestedBy && pending.requestedByUserId === requesterId && pending.toStartAt.getTime() === toStart.getTime() && pending.toFieldId === toFieldId && (pending.oldSlotOutcome ?? null) === oldOutcome && (pending.oldSlotNote ?? null) === oldNote && pending.onDecline === onDecline) return { status: "duplicate" };
      if (input.idempotencyKey) {
        const used = await tx.execute(sql`select 1 from idempotency_keys where key = ${input.idempotencyKey} and scope = 'requestMove'`);
        if (used.rows.length > 0) return { status: "duplicate" };
      }
      return { status: "request_pending" };
    }
    const label = await slotLabels(c, toFieldId);
    if (label.fieldStatus !== "active" || label.structureStatus !== "active") return { status: "invalid_field" };
    // la prenotazione stessa non conta (uno spostamento di 30 minuti sullo stesso campo si sovrappone a se' stesso)
    if (await otherActiveBooking(tx, toFieldId, toStart, toEnd, fresh.id)) return { status: "slot_not_free" };
    if (await overlappingEvent(tx, toFieldId, toStart, toEnd)) return { status: "slot_not_free" };
    // the slot is already promised (an `available` option of another player) or being asked about (a pending leg with a live check)
    const promised = await tx
      .select({ id: searchOptions.id })
      .from(searchOptions)
      .innerJoin(searches, eq(searches.id, searchOptions.searchId))
      .leftJoin(schema.availabilityChecks, eq(schema.availabilityChecks.id, searchOptions.checkId))
      .where(
        and(
          eq(searchOptions.fieldId, toFieldId),
          lt(searchOptions.startAt, toEnd),
          gt(searchOptions.endAt, toStart),
          // the booking player's own searches do not block the move of their own booking
          sql`${searches.userId} <> ${fresh.userId!}`,
          inArray(searches.status, [...ACTIVE_SEARCH]),
          sql`(${searchOptions.state} = 'available' or (${searchOptions.state} = 'pending' and ${schema.availabilityChecks.status} = 'CHECKING'))`,
        ),
      )
      .limit(1);
    if (promised.length > 0) return { status: "slot_not_free" };
    if (!(await claimKey(tx, input.idempotencyKey, "requestMove"))) return { status: "duplicate" };

    // stesso campo: il prezzo della prenotazione non cambia. Un altro campo (solo il gestore lo propone): il prezzo del campo nuovo,
    // che il giocatore vede nella richiesta prima di decidere
    const toPriceCents = toFieldId === fresh.fieldId ? fresh.priceCents : toField.price90Cents;
    const fromLabel = toFieldId === fresh.fieldId ? label : await slotLabels(c, fresh.fieldId);
    const now = new Date();
    const hold = await markBusy(c, {
      fieldId: toFieldId,
      structureId: fresh.structureId,
      from: toStart,
      to: toEnd,
      kind: "busy",
      source: MOVE_HOLD_SOURCE,
      note: moveHoldNote(fresh.code),
      createdByUserId: requesterId,
      optionState: "external",
      skipBookingId: fresh.id,
      actor: input.actor,
    });
    // come `ensureCheck`: telefono come canale principale del gestore = subito; altrimenti dopo GESTORE_CHECK_FALLBACK_MINUTES.
    // Il giocatore (richiesta del gestore) non ha il telefono come canale: sempre dopo GESTORE_CHECK_FALLBACK_MINUTES
    const phonePrimary = !byGestore && (await resolvePreferredChannel({ structureId: fresh.structureId }, tx as unknown as typeof db)).channel === "phone";
    const fallbackAt = new Date(now.getTime() + (phonePrimary ? 0 : domainConfig.gestoreCheckFallbackMinutes * 60_000));
    const [req] = await tx
      .insert(changeRequests)
      .values({
        bookingId: fresh.id,
        structureId: fresh.structureId,
        requestedBy,
        requestedByUserId: requesterId,
        fromFieldId: fresh.fieldId,
        fromStartAt: fresh.startAt,
        fromEndAt: fresh.endAt,
        toFieldId,
        toStartAt: toStart,
        toEndAt: toEnd,
        toPriceCents,
        note,
        oldSlotOutcome: oldOutcome,
        oldSlotNote: oldOutcome ? oldNote : null,
        onDecline,
        holdEventId: hold.eventId,
        fallbackAt,
        expiresAt: new Date(Math.min(fresh.startAt.getTime(), toStart.getTime())),
      })
      .returning();
    const requestId = req!.id;

    const common = {
      requestId,
      bookingId: fresh.id,
      code: fresh.code,
      requestedBy,
      structureName: label.structureName,
      fieldName: fromLabel.fieldName,
      fromFieldId: fresh.fieldId,
      toFieldId,
      startAt: fresh.startAt.toISOString(),
      endAt: fresh.endAt.toISOString(),
      toFieldName: label.fieldName,
      toStartAt: toStart.toISOString(),
      toEndAt: toEnd.toISOString(),
      fromPriceCents: fresh.priceCents,
      toPriceCents,
      note,
    };
    if (byGestore) {
      // al giocatore: «Richiesta da: {struttura}»; risponde lui (a voce, se tace, dopo GESTORE_CHECK_FALLBACK_MINUTES)
      await inCommitOp(tx, fresh.id, () =>
        enqueueNotification(tx, {
          kind: "player.move_request",
          userId: fresh.userId!,
          bookingId: fresh.id,
          payload: { ...common, recipientRole: "player", counterpartName: label.structureName, onDecline },
        }),
      );
    } else {
      const [player] = await tx.select({ name: users.name }).from(users).where(eq(users.id, requesterId!));
      await inCommitOp(tx, fresh.id, () =>
        enqueueNotification(tx, {
          kind: "gestore.move_request",
          structureId: fresh.structureId,
          bookingId: fresh.id,
          payload: { ...common, counterpartName: player?.name ?? null, phoneAttempt: 1 },
        }),
      );
    }
    c.after.push(() => scheduler.scheduleChangeRequestFallback(requestId, fallbackAt));
    await audit(tx, {
      type: "booking.move.requested",
      entityType: "booking",
      entityId: fresh.id,
      actorUserId: requesterId,
      actorRole: input.actor.role,
      channel: input.actor.channel,
      structureId: fresh.structureId,
      payload: { requestId, requestedBy, toFieldId, toStartAt: toStart, toEndAt: toEnd, toPriceCents, ...(oldOutcome ? { oldSlot: { outcome: oldOutcome, note: oldNote } } : {}), ...(onDecline === "cancel" ? { onDecline } : {}) },
    });
    bookingEvent(c, fresh);
    // the push of «move.requested» is for the gestore who has to answer: a request made by the gestore does not ring his own devices
    if (!byGestore) c.events.push({ type: "move.requested", structureId: fresh.structureId, requestId });
    return { status: "requested", requestId };
  });
}

/**
 * Che cosa diventa il vecchio orario di una prenotazione del gestore (Trello #103, #111): `busy`/`closed` lo occupano (`closed` con la nota),
 * `open` lo riapre (VERIFIED_FREE, arbitrato dopo il commit); NULL (esito non dato) = le righe aperte del vecchio intervallo tornano «Da verificare» (UNKNOWN).
 * `newRange`: l'intervallo in cui la prenotazione e' finita, tolto dal vecchio (accettazione); senza, vale tutto il vecchio intervallo
 * (rifiuto che annulla). Dentro la transazione del chiamante, con i lock dei campi gia' presi.
 */
async function applyOldSlotOutcomeInTx(
  c: Ctx,
  req: ChangeRequestRow,
  booking: BookingRow,
  outcome: ChangeRequestRow["oldSlotOutcome"] | "open",
  newRange: { fieldId: string; from: Date; to: Date } | null,
  /** Origine dello slot che torna disponibile (`open`): `booking_moved` all'accettazione, `booking_cancelled` al rifiuto che annulla. */
  openSource = "booking_moved",
): Promise<void> {
  const { tx } = c;
  if (outcome === "busy" || outcome === "closed") {
    // occupato da terzi / chiuso con nota: il vecchio intervallo meno il nuovo (stesso campo) diventa un evento; nessuna opzione si riapre
    const closed = outcome === "closed";
    const [st] = await tx.select().from(schema.structures).where(eq(schema.structures.id, req.structureId));
    let rest = newRange && req.fromFieldId === newRange.fieldId ? subtractRanges([{ from: req.fromStartAt, to: req.fromEndAt }], [{ from: newRange.from, to: newRange.to }]) : [{ from: req.fromStartAt, to: req.fromEndAt }];
    if (closed) rest = (st ? normalizeRanges(rest, st) : rest) ?? [];
    // canale da cui il gestore ha proposto lo spostamento: lo dice la riga di audit della proposta (nessuna colonna); se manca, l'app
    const asked = await tx.execute(
      sql`select payload->>'channel' as channel from events_audit where type = 'booking.move.requested' and payload->>'requestId' = ${req.id} order by created_at desc limit 1`,
    );
    const askedChannel = (asked.rows[0] as { channel?: string | null } | undefined)?.channel;
    const channel: OperationChannel = (OPERATION_CHANNELS as readonly string[]).includes(askedChannel ?? "") ? (askedChannel as OperationChannel) : "pwa";
    const by: Actor = { userId: req.requestedByUserId, role: "gestore", channel };
    for (const piece of rest) {
      const r = await markBusy(c, {
        fieldId: req.fromFieldId,
        structureId: req.structureId,
        from: piece.from,
        to: piece.to,
        kind: outcome,
        source: "gestore",
        note: req.oldSlotNote ?? undefined,
        conflictDetails: closed ? (req.oldSlotNote ?? undefined) : undefined,
        scope: "field",
        createdByUserId: req.requestedByUserId,
        optionState: closed ? "unavailable" : "external",
        skipBookingId: booking.id,
        actor: by,
      });
      await audit(tx, {
        type: "external.booking.recorded",
        entityType: "external_event",
        entityId: r.eventId,
        actorUserId: by.userId,
        actorRole: "gestore",
        channel: by.channel,
        structureId: req.structureId,
        payload: { fieldId: req.fromFieldId, from: piece.from, to: piece.to, kind: outcome, conflicts: r.conflictBookingIds, moveRequestId: req.id },
      });
    }
  } else {
    // le opzioni `lost` che coprivano il vecchio slot tornano `pending`, tranne quelle che coprono anche il nuovo (restano `lost`)
    const freed = await reopenOptionsInTx(c, { fieldId: req.fromFieldId, from: req.fromStartAt, to: req.fromEndAt, exceptUserId: booking.userId ?? undefined });
    const freedOpts = freed.length ? await tx.select({ id: searchOptions.id, fieldId: searchOptions.fieldId, startAt: searchOptions.startAt, endAt: searchOptions.endAt }).from(searchOptions).where(inArray(searchOptions.id, freed)) : [];
    if (outcome === "open") {
      const opened = await openFreedInTx(c, { fieldId: req.fromFieldId, from: req.fromStartAt, to: req.fromEndAt, source: openSource, sourceRef: booking.id });
      c.after.push(async () => {
        for (const r of opened.ranges) await arbitrateCoveredTx(req.fromFieldId, r.from, r.to);
      });
    } else {
      // nessun esito (scelta del gestore, o proposta di prima del rilascio): il vecchio intervallo meno il nuovo torna «Da verificare»;
      // nessuna prenotazione automatica: lo slot si riapre solo se l'agente lo verifica
      const rest = newRange && req.fromFieldId === newRange.fieldId ? subtractRanges([{ from: req.fromStartAt, to: req.fromEndAt }], [{ from: newRange.from, to: newRange.to }]) : [{ from: req.fromStartAt, to: req.fromEndAt }];
      for (const piece of rest) await carveOpenRows(c, req.fromFieldId, piece, openSource, booking.id);
    }
    reevaluateAfter(c, freedOpts.filter((o) => !(newRange && o.fieldId === newRange.fieldId && o.startAt < newRange.to && o.endAt > newRange.from)).map((o) => o.id));
  }
}

/**
 * La prenotazione passa da BOOKED a CANCELLED per decisione della struttura (`cancelledBy` gestore, `cancelReason` structure): la richiesta
 * di spostamento ancora pendente muore con lei, l'avviso «nuova prenotazione» non consegnato si ritira, le opzioni della ricerca d'origine
 * diventano `conflict`. Nessuna riga `conflicts`, nessun avviso al giocatore: li aggiunge chi chiama (`openConflict`) o no (rifiuto che annulla).
 * Il blocco del campo e' del chiamante. `by`: `system` se l'attore non e' il gestore.
 */
export async function cancelAsStructureInTx(c: Ctx, booking: BookingRow, actor: Actor): Promise<"gestore" | "system"> {
  const { tx } = c;
  const now = new Date();
  const by = actor.role === "gestore" ? "gestore" : "system";
  await tx
    .update(bookings)
    .set({ status: "CANCELLED", cancelledAt: now, cancelledBy: by, cancelReason: "structure", updatedAt: now })
    .where(and(eq(bookings.id, booking.id), eq(bookings.status, "BOOKED")));
  // a move request still waiting dies with the booking: its block on the new slot is released
  await closePendingRequestInTx(c, booking, actor, "booking_cancelled_by_structure");
  // a «nuova prenotazione» notice not yet delivered is pointless now (as on the player's cancellation)
  await tx
    .update(notificationsOutbox)
    .set({ status: "failed", lastError: "cancelled:booking_cancelled_by_structure" })
    .where(and(eq(notificationsOutbox.kind, "booking.notice"), eq(notificationsOutbox.bookingId, booking.id), eq(notificationsOutbox.status, "pending"), eq(notificationsOutbox.attempts, 0)));
  if (booking.searchId) {
    await tx
      .update(searchOptions)
      .set({ state: "conflict", updatedAt: now })
      .where(and(eq(searchOptions.searchId, booking.searchId), eq(searchOptions.state, "booked")));
  }
  return by;
}

/* ───────────────────────── answerMoveRequest ───────────────────────── */

export interface AnswerMoveInput {
  requestId: string;
  answer: "accept" | "decline";
  reason?: string | null;
  actor: Actor;
  idempotencyKey?: string;
}

export type AnswerMoveResult = { status: "accepted" | "declined" | "expired" | "not_available" | "duplicate" | "not_found" | "forbidden" | "not_pending" | "reason_too_long" | "disabled"; /** Il rifiuto ha annullato la prenotazione (proposta del gestore con `onDecline: "cancel"`, Trello #111). */ cancelled?: true };

/** Chi puo rispondere: la controparte di chi ha chiesto (S6a: il gestore della struttura). */
async function mayAnswer(actor: Actor, req: ChangeRequestRow, booking: BookingRow): Promise<boolean> {
  if (req.requestedBy === "player") return actor.role === "gestore" && (await canActOnStructure(actor, req.structureId));
  return actor.role === "player" && !!actor.userId && actor.userId === booking.userId;
}

/**
 * La controparte risponde. Accetta: il blocco si rilascia, lo slot si ricontrolla e la prenotazione si aggiorna in place (stesso
 * codice, campo, orario, prezzo, storico in `snapshot.moves`); il vecchio slot si libera e le opzioni perse si riaprono dopo il
 * commit. Rifiuta: il blocco si rilascia e tutto resta com'e'. Il richiedente riceve l'esito. Ordine dei lock: campi, richiesta, prenotazione.
 */
export async function answerMoveRequest(input: AnswerMoveInput): Promise<AnswerMoveResult> {
  if (!domainConfig.moveRequests) return { status: "disabled" };
  const reason = input.reason?.trim() || null;
  if (reason && Array.from(reason).length > MOVE_NOTE_MAX) return { status: "reason_too_long" };
  const [r0] = await db.select().from(changeRequests).where(eq(changeRequests.id, input.requestId));
  if (!r0) return { status: "not_found" };
  const [b0] = await db.select().from(bookings).where(eq(bookings.id, r0.bookingId));
  if (!b0) return { status: "not_found" };
  if (!(await mayAnswer(input.actor, r0, b0))) return { status: "forbidden" };

  return runTx<AnswerMoveResult>(async (c) => {
    const { tx } = c;
    await lockFields(tx, [r0.fromFieldId, r0.toFieldId]);
    const [req] = await tx.select().from(changeRequests).where(eq(changeRequests.id, r0.id)).for("update");
    if (!req) return { status: "not_found" };
    const [booking] = await tx.select().from(bookings).where(eq(bookings.id, req.bookingId)).for("update");
    if (!booking) return { status: "not_found" };
    if (req.status !== "pending") {
      const same = (req.status === "accepted" && input.answer === "accept") || (req.status === "declined" && input.answer === "decline");
      // un secondo «no» a una proposta che annulla: il duplicato dice ancora che la prenotazione e' annullata
      const cancelled = same && req.status === "declined" && req.requestedBy === "gestore" && req.onDecline === "cancel" && booking.status === "CANCELLED" && booking.cancelReason === "structure";
      return { status: same ? "duplicate" : "not_pending", ...(cancelled ? { cancelled: true as const } : {}) };
    }
    const now = new Date();
    // scaduta e non ancora ripulita dallo sweep: si chiude qui, nessuno spostamento
    if (req.expiresAt.getTime() <= now.getTime() || booking.status !== "BOOKED" || booking.startAt.getTime() <= now.getTime()) {
      // il giocatore e' l'attore: nessun avviso a lui
      await expireInTx(c, req, booking, SYSTEM, now, false);
      return { status: "expired" };
    }
    // la chiave vale per questa richiesta: la stessa chiave su un'altra richiesta non e' un duplicato
    if (!(await claimKey(tx, input.idempotencyKey && `${req.id}:${input.idempotencyKey}`, "answerMoveRequest"))) return { status: "duplicate" };

    const reopened = await releaseHold(c, req, input.actor);

    const declinedAndCancelled = async (why: string | null, oldOutcome: ChangeRequestRow["oldSlotOutcome"]): Promise<AnswerMoveResult> => {
      await closeRow(c, req, { status: "declined", declineReason: why, actor: input.actor });
      await retireRequestOutbox(tx, req.id, "move_request_answered");
      // stessi lock dell'accettazione: il campo della prenotazione e quello della proposta sono gia' presi; la prenotazione e' bloccata
      // la decisione e' del gestore che ha proposto (cancelledBy gestore), non del giocatore che risponde. Il canale e' quello del giocatore
      // solo perche' l'attore deve averne uno: serve all'audit di una richiesta pendente, che qui non c'e' (la riga e' gia' chiusa)
      await cancelAsStructureInTx(c, booking, { userId: req.requestedByUserId, role: "gestore", channel: input.actor.channel });
      // niente «cerca un altro campo»: la struttura non ha annullato per un problema suo, e' il rifiuto del giocatore (Trello #111)
      await tx.update(bookings).set({ snapshot: sql`coalesce(${bookings.snapshot}, '{}'::jsonb) || '{"retryExhausted": true}'::jsonb` }).where(eq(bookings.id, booking.id));
      // il vecchio orario segue l'esito scelto dal gestore, su tutto l'intervallo (la prenotazione non si sposta)
      await applyOldSlotOutcomeInTx(c, req, booking, oldOutcome, null, "booking_cancelled");
      // al giocatore nessun avviso: il suo unico messaggio e' la risposta al comando; il gestore sa che lo slot e' ora «{esito}»
      await notifyResult(c, req, booking, "declined_cancelled", { oldSlotOutcome: oldOutcome, oldSlotNote: req.oldSlotNote });
      await audit(tx, {
        type: "booking.move.declined_cancelled",
        entityType: "booking",
        entityId: booking.id,
        actorUserId: input.actor.userId,
        actorRole: input.actor.role,
        channel: input.actor.channel,
        structureId: req.structureId,
        payload: { requestId: req.id, reason: why, oldSlot: { outcome: oldOutcome, note: req.oldSlotNote } },
      });
      reevaluateAfter(c, reopened);
      bookingEvent(c, booking);
      if (booking.userId && booking.searchId) c.events.push({ type: "search.updated", userId: booking.userId, searchId: booking.searchId });
      for (const fieldId of new Set([req.fromFieldId, req.toFieldId])) c.events.push({ type: "calendar.updated", structureId: req.structureId, fieldId });
      return { status: "declined", cancelled: true };
    };

    const declined = async (why: string | null, status: "declined" | "not_available"): Promise<AnswerMoveResult> => {
      await closeRow(c, req, { status: "declined", declineReason: why, actor: input.actor });
      await retireRequestOutbox(tx, req.id, "move_request_answered");
      await notifyResult(c, req, booking, why === "slot_not_free" ? "unavailable" : "declined");
      await audit(tx, {
        type: "booking.move.declined",
        entityType: "booking",
        entityId: booking.id,
        actorUserId: input.actor.userId,
        actorRole: input.actor.role,
        channel: input.actor.channel,
        structureId: req.structureId,
        payload: { requestId: req.id, reason: why },
      });
      reevaluateAfter(c, reopened);
      bookingEvent(c, booking);
      c.events.push({ type: "calendar.updated", structureId: req.structureId, fieldId: req.toFieldId });
      return { status };
    };

    if (input.answer === "decline") {
      // Trello #111: il «no» esplicito del giocatore a una proposta del gestore con `cancel` annulla la prenotazione (senza esito il vecchio orario torna «Da verificare»)
      if (req.requestedBy === "gestore" && req.onDecline === "cancel") return declinedAndCancelled(reason, req.oldSlotOutcome);
      return declined(reason, "declined");
    }

    // accetta: lo slot si ricontrolla (il blocco e' stato appena rilasciato, quindi non ci si blocca da soli)
    let toLabelName = "";
    // the target field (or its structure) may have been switched off meanwhile: the move cannot happen
    const target = await slotLabels(c, req.toFieldId);
    let moved =
      target.fieldStatus === "active" &&
      target.structureStatus === "active" &&
      !(await otherActiveBooking(tx, req.toFieldId, req.toStartAt, req.toEndAt, booking.id)) &&
      !(await overlappingEvent(tx, req.toFieldId, req.toStartAt, req.toEndAt));
    if (moved) {
      const toLabel = await slotLabels(c, req.toFieldId);
      toLabelName = toLabel.fieldName;
      const snap = (booking.snapshot ?? {}) as Record<string, unknown>;
      const moves = Array.isArray(snap.moves) ? (snap.moves as unknown[]) : [];
      try {
        // savepoint: il vincolo EXCLUDE e' l'ultima difesa (23P01 annulla solo il savepoint)
        await tx.transaction(async (sp) => {
          await sp
            .update(bookings)
            .set({
              fieldId: req.toFieldId,
              startAt: req.toStartAt,
              endAt: req.toEndAt,
              priceCents: req.toPriceCents,
              snapshot: {
                ...snap,
                fieldName: toLabel.fieldName,
                moves: [
                  ...moves,
                  { at: now.toISOString(), requestId: req.id, from: { fieldId: booking.fieldId, startAt: booking.startAt.toISOString(), endAt: booking.endAt.toISOString(), priceCents: booking.priceCents } },
                ],
              },
              updatedAt: now,
            })
            .where(and(eq(bookings.id, booking.id), eq(bookings.status, "BOOKED")));
        });
      } catch (e) {
        if (pgCode(e) !== "23P01") throw e;
        moved = false;
      }
    }
    // lo slot non e' piu' libero: la richiesta si chiude, la prenotazione resta com'e'
    if (!moved) return declined("slot_not_free", "not_available");

    // il nuovo slot si occupa; poi il vecchio segue l'esito scelto dal gestore (la richiesta del giocatore lo lascia aperto)
    await settleAfterBooking(c, { fieldId: req.toFieldId, start: req.toStartAt, end: req.toEndAt, bookingId: booking.id });
    // NULL = proposta inviata prima del rilascio
    const outcome = req.requestedBy === "gestore" ? req.oldSlotOutcome : "open";
    await applyOldSlotOutcomeInTx(c, req, booking, outcome, { fieldId: req.toFieldId, from: req.toStartAt, to: req.toEndAt });
    // the «nuova prenotazione» notice not delivered yet must carry the new time
    await tx
      .update(notificationsOutbox)
      .set({ payload: sql`${notificationsOutbox.payload} || ${JSON.stringify({ startAt: req.toStartAt.toISOString(), endAt: req.toEndAt.toISOString(), fieldId: req.toFieldId, fieldName: toLabelName })}::jsonb` })
      .where(and(eq(notificationsOutbox.kind, "booking.notice"), eq(notificationsOutbox.bookingId, booking.id), eq(notificationsOutbox.status, "pending")));
    await closeRow(c, req, { status: "accepted", actor: input.actor });
    await retireRequestOutbox(tx, req.id, "move_request_answered");
    const after: BookingRow = { ...booking, fieldId: req.toFieldId, startAt: req.toStartAt, endAt: req.toEndAt, priceCents: req.toPriceCents };
    await notifyResult(c, req, after, "accepted");
    await audit(tx, {
      type: "booking.moved",
      entityType: "booking",
      entityId: booking.id,
      actorUserId: input.actor.userId,
      actorRole: input.actor.role,
      channel: input.actor.channel,
      structureId: req.structureId,
      payload: {
        requestId: req.id,
        from: { fieldId: req.fromFieldId, startAt: req.fromStartAt, endAt: req.fromEndAt, priceCents: booking.priceCents },
        to: { fieldId: req.toFieldId, startAt: req.toStartAt, endAt: req.toEndAt, priceCents: req.toPriceCents },
        oldSlot: { outcome: outcome ?? null, note: req.requestedBy === "gestore" ? req.oldSlotNote : null },
      },
    });
    for (const fieldId of new Set([req.fromFieldId, req.toFieldId])) c.events.push({ type: "calendar.updated", structureId: req.structureId, fieldId });
    bookingEvent(c, booking);
    return { status: "accepted" };
  });
}

/* ───────────────────────── Ritiro, chiusura, scadenza ───────────────────────── */

export type CancelMoveResult = { status: "cancelled" | "duplicate" | "not_found" | "forbidden" | "not_pending" | "disabled" };

/** Il richiedente ritira la richiesta: il blocco si rilascia. Alla controparte nessun avviso, salvo il giocatore a cui la proposta della struttura era arrivata. */
export async function cancelMoveRequest(input: { requestId: string; actor: Actor; idempotencyKey?: string }): Promise<CancelMoveResult> {
  if (!domainConfig.moveRequests) return { status: "disabled" };
  const [r0] = await db.select().from(changeRequests).where(eq(changeRequests.id, input.requestId));
  if (!r0) return { status: "not_found" };
  const mine =
    r0.requestedBy === "player"
      ? input.actor.role === "player" && !!input.actor.userId && input.actor.userId === r0.requestedByUserId
      : input.actor.role === "gestore" && (await canActOnStructure(input.actor, r0.structureId));
  if (!mine) return { status: "forbidden" };
  return runTx<CancelMoveResult>(async (c) => {
    const { tx } = c;
    await lockFields(tx, [r0.fromFieldId, r0.toFieldId]);
    const [req] = await tx.select().from(changeRequests).where(eq(changeRequests.id, r0.id)).for("update");
    if (!req) return { status: "not_found" };
    if (req.status !== "pending") return { status: req.status === "cancelled" ? "duplicate" : "not_pending" };
    if (!(await claimKey(tx, input.idempotencyKey && `${req.id}:${input.idempotencyKey}`, "cancelMoveRequest"))) return { status: "duplicate" };
    const [booking] = await tx.select().from(bookings).where(eq(bookings.id, req.bookingId));
    const reopened = await releaseHold(c, req, input.actor);
    if (!(await closeRow(c, req, { status: "cancelled", declineReason: "withdrawn", actor: input.actor }))) return { status: "not_pending" };
    await notifyPlayerProposalClosed(c, req, booking, "withdrawn");
    await retireRequestOutbox(tx, req.id, "move_request_withdrawn");
    await audit(tx, {
      type: "booking.move.cancelled",
      entityType: "booking",
      entityId: req.bookingId,
      actorUserId: input.actor.userId,
      actorRole: input.actor.role,
      payload: { requestId: req.id },
    });
    reevaluateAfter(c, reopened);
    if (booking) bookingEvent(c, booking);
    c.events.push({ type: "calendar.updated", structureId: req.structureId, fieldId: req.toFieldId });
    return { status: "cancelled" };
  });
}

/**
 * La prenotazione si chiude (annullata dal giocatore o dalla struttura, conflitto): la richiesta pendente si chiude con lei,
 * il blocco si rilascia. Dentro la transazione del chiamante, con il lock del campo e della prenotazione gia' presi.
 * Nessun avviso: chi ha causato la chiusura la conosce, l'altro la legge nell'esito della prenotazione.
 */
export async function closePendingRequestInTx(c: Ctx, booking: Pick<BookingRow, "id" | "structureId" | "userId">, actor: Actor, why = "booking_closed"): Promise<boolean> {
  // the block lives on the request's TARGET field, which can be another field than the booking's (request of the gestore): the callers lock
  // it up front together with their own (sorted); here it is only re-checked, so a request created in between is still covered
  const [peek] = await c.tx
    .select({ toFieldId: changeRequests.toFieldId })
    .from(changeRequests)
    .where(and(eq(changeRequests.bookingId, booking.id), eq(changeRequests.status, "pending")));
  if (!peek) return false;
  await lockField(c.tx, peek.toFieldId);
  const [req] = await c.tx
    .select()
    .from(changeRequests)
    .where(and(eq(changeRequests.bookingId, booking.id), eq(changeRequests.status, "pending")))
    .for("update");
  if (!req) return false;
  const reopened = await releaseHold(c, req, actor);
  await closeRow(c, req, { status: "cancelled", declineReason: why, actor });
  await retireRequestOutbox(c.tx, req.id, why);
  await audit(c.tx, {
    type: "booking.move.closed",
    entityType: "booking",
    entityId: booking.id,
    actorUserId: actor.userId,
    actorRole: actor.role,
    payload: { requestId: req.id, reason: why },
  });
  reevaluateAfter(c, reopened);
  c.events.push({ type: "calendar.updated", structureId: req.structureId, fieldId: req.toFieldId });
  return true;
}

/**
 * Scade la richiesta (nessuna risposta in tempo): blocco rilasciato, avviso al richiedente e, per la proposta della struttura
 * consegnata, anche al giocatore (`tellPlayer`; falso quando e' lui a trovarla scaduta rispondendo). Le righe sono bloccate dal chiamante.
 */
async function expireInTx(c: Ctx, req: ChangeRequestRow, booking: BookingRow, actor: Actor, now: Date, tellPlayer = true): Promise<void> {
  const reopened = await releaseHold(c, req, actor);
  if (!(await closeRow(c, req, { status: "expired", actor }))) return;
  // una prenotazione gia' chiusa o gia' iniziata non ha nulla da raccontare: nessun esito
  if (booking.status === "BOOKED" && booking.startAt.getTime() > now.getTime()) {
    if (tellPlayer) await notifyPlayerProposalClosed(c, req, booking, "expired", now);
    await notifyResult(c, req, booking, "expired");
  }
  await retireRequestOutbox(c.tx, req.id, "move_request_expired");
  await audit(c.tx, {
    type: "booking.move.expired",
    entityType: "booking",
    entityId: booking.id,
    actorUserId: null,
    actorRole: "system",
    payload: { requestId: req.id },
  });
  reevaluateAfter(c, reopened);
  bookingEvent(c, booking);
  c.events.push({ type: "calendar.updated", structureId: req.structureId, fieldId: req.toFieldId });
}

const SYSTEM: Actor = { userId: null, role: "system", channel: "system" };

/**
 * Sweep al minuto: le richieste `pending` con `expiresAt <= now` scadono. `only` (test): limita lo sweep a quelle richieste.
 * Idempotente (la riga si blocca e si ricontrolla). Ritorna le richieste scadute.
 */
export async function sweepExpiredChangeRequests(
  limit = 200,
  now = new Date(),
  only?: { requestIds?: string[]; bookingIds?: string[] },
): Promise<Array<{ requestId: string; bookingId: string }>> {
  const rows = await db
    .select({ id: changeRequests.id, bookingId: changeRequests.bookingId, fromFieldId: changeRequests.fromFieldId, toFieldId: changeRequests.toFieldId })
    .from(changeRequests)
    .where(
      and(
        eq(changeRequests.status, "pending"),
        lte(changeRequests.expiresAt, now),
        only?.requestIds ? inArray(changeRequests.id, only.requestIds) : undefined,
        only?.bookingIds ? inArray(changeRequests.bookingId, only.bookingIds) : undefined,
      ),
    )
    .orderBy(asc(changeRequests.expiresAt))
    .limit(limit);
  const done: Array<{ requestId: string; bookingId: string }> = [];
  for (const r of rows) {
    try {
      const expired = await runTx<boolean>(async (c) => {
        await lockFields(c.tx, [r.fromFieldId, r.toFieldId]);
        const [req] = await c.tx.select().from(changeRequests).where(eq(changeRequests.id, r.id)).for("update");
        if (!req || req.status !== "pending") return false;
        const [booking] = await c.tx.select().from(bookings).where(eq(bookings.id, req.bookingId)).for("update");
        if (!booking) return false;
        await expireInTx(c, req, booking, SYSTEM, now);
        return true;
      });
      if (expired) done.push({ requestId: r.id, bookingId: r.bookingId });
    } catch (err) {
      console.error("[domain] expired move-request sweep failed for", r.id, err);
    }
  }
  return done;
}
