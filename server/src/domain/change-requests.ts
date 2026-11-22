/**
 * Richieste di spostamento della partita (Trello #79/#80, docs/01 §8). Lo spostamento e' un UPDATE in place della stessa
 * prenotazione (stesso codice, nessun secondo addebito) che avviene solo se la controparte accetta. Finche' non risponde la
 * prenotazione resta com'e' e il nuovo orario e' bloccato da una riga `external_events` (`source='move_hold'`), cosi' verifiche,
 * opzioni e deleghe lo vedono occupato. Una sola richiesta `pending` per prenotazione; scade a min(inizio attuale, inizio proposto).
 *
 * Con il flag `MOVE_REQUESTS` spento richiesta, risposta e ritiro rispondono `disabled`; scadenza (sweep) e chiusura con la prenotazione
 * restano attive, cosi' un blocco gia' creato si rilascia sempre.
 * S6a: solo il ramo del giocatore (stesso campo, nuova data e ora); risponde il gestore. S6b: se il gestore non risponde entro
 * `fallbackAt` parte la chiamata di ripiego (`runChangeRequestFallback` in phone.ts, riga `move.fallback_call`).
 */
import { and, asc, eq, gt, inArray, lt, lte, sql } from "drizzle-orm";
import { db, schema } from "../db/client";
import { runInOperation } from "../metering";
import { canActOnStructure } from "./access";
import { settleAfterBooking, slotLabels } from "./arbitration";
import type { Actor } from "./commands";
import { evaluateOptionTx } from "./availability";
import { freeBookedSlotInTx } from "./booking";
import { resolvePreferredChannel } from "./channels";
import { SLOT_MS, domainConfig } from "./config";
import { markBusy, MOVE_HOLD_SOURCE, releaseInTx } from "./external";
import { enqueueNotification } from "./ports";
import { scheduler } from "./scheduler";
import { otherActiveBooking, overlappingEvent, type BookingRow } from "./slots";
import { ACTIVE_SEARCH } from "./slots";
import { audit, claimKey, lockFields, pgCode, queueReevaluate, runTx, type Ctx } from "./tx";

const { bookings, changeRequests, externalEvents, fields, users, notificationsOutbox, searchOptions, searches } = schema;
export type ChangeRequestRow = typeof changeRequests.$inferSelect;

export const MOVE_NOTE_MAX = 300;

/** Etichetta della riga di blocco nel calendario del gestore. */
export const moveHoldNote = (code: string) => `Spostamento in attesa · #${code.replace(/^#/, "")}`;

export type MoveOutcome = "accepted" | "declined" | "expired";

/* ───────────────────────── Lettura ───────────────────────── */

export interface MoveRequestView {
  id: string;
  requestedBy: "player" | "gestore";
  status: ChangeRequestRow["status"];
  toStartAt: string;
  toEndAt: string;
  toFieldName: string;
  toPriceCents: number;
  note: string | null;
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
      toFieldName: fieldName,
      toPriceCents: r.toPriceCents,
      note: r.note,
    });
  }
  return out;
}

export async function pendingMoveRequestOf(bookingId: string): Promise<MoveRequestView | null> {
  return (await pendingMoveRequestsOf([bookingId])).get(bookingId) ?? null;
}

/** La riga `pending` della prenotazione (agente, prompt). */
export async function pendingRequestRow(bookingId: string): Promise<ChangeRequestRow | undefined> {
  const [r] = await db.select().from(changeRequests).where(and(eq(changeRequests.bookingId, bookingId), eq(changeRequests.status, "pending")));
  return r;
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
        inArray(notificationsOutbox.kind, ["gestore.move_request", "move.fallback_call"]),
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
export async function declineRequestsOnSlotInTx(c: Ctx, fieldId: string, from: Date, to: Date, skipBookingId?: string): Promise<void> {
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
    await retireRequestOutbox(c.tx, req.id, "move_request_slot_taken");
    await notifyResult(c, req, booking, "declined");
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
  return upd.length > 0;
}

/** Notifica al richiedente l'esito; qui solo il giocatore (S7 aggiungera' `gestore.move_result`). */
async function notifyResult(c: Ctx, req: ChangeRequestRow, booking: BookingRow, outcome: MoveOutcome): Promise<void> {
  if (req.requestedBy !== "player" || !booking.userId) return;
  const label = await slotLabels(c, booking.fieldId);
  await enqueueNotification(c.tx, {
    kind: "player.move_result",
    userId: booking.userId,
    bookingId: booking.id,
    payload: {
      requestId: req.id,
      bookingId: booking.id,
      outcome,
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
  /** Nuovo inizio. Il giocatore cambia solo giorno e ora: lo stesso campo, durata fissa. */
  startAt: Date;
  note?: string | null;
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
        | "invalid_start"
        | "same_slot"
        | "invalid_field"
        | "slot_not_free"
        | "request_pending"
        | "note_too_long";
    };

export async function requestMove(input: RequestMoveInput): Promise<RequestMoveResult> {
  if (!domainConfig.moveRequests) return { status: "disabled" };
  // S6a: solo il giocatore (stesso campo); la richiesta del gestore, con campo e formato, e' di S7
  if (input.actor.role !== "player" || !input.actor.userId) return { status: "forbidden" };
  const note = input.note?.trim() || null;
  if (note && Array.from(note).length > MOVE_NOTE_MAX) return { status: "note_too_long" };
  const toStart = new Date(input.startAt);
  if (Number.isNaN(toStart.getTime())) return { status: "invalid_start" };
  if (toStart.getTime() <= Date.now()) return { status: "start_in_past" };

  const [b] = await db.select().from(bookings).where(eq(bookings.id, input.bookingId));
  if (!b) return { status: "not_found" };
  if (b.userId !== input.actor.userId) return { status: "forbidden" };
  const toEnd = new Date(toStart.getTime() + SLOT_MS);
  const toFieldId = b.fieldId;
  const userId = input.actor.userId;

  return runTx<RequestMoveResult>(async (c) => {
    const { tx } = c;
    await lockFields(tx, [b.fieldId, toFieldId]);
    const [fresh] = await tx.select().from(bookings).where(eq(bookings.id, b.id)).for("update");
    if (!fresh) return { status: "not_found" };
    if (fresh.userId !== userId) return { status: "forbidden" };
    // lo stato si controlla PRIMA di consumare la chiave: un rifiuto non la brucia
    if (fresh.status !== "BOOKED" || fresh.startAt.getTime() <= Date.now()) return { status: "booking_not_active" };
    if (toStart.getTime() === fresh.startAt.getTime()) return { status: "same_slot" };
    const [pending] = await tx.select().from(changeRequests).where(and(eq(changeRequests.bookingId, fresh.id), eq(changeRequests.status, "pending")));
    if (pending) {
      // the same attempt again (a retry with the same key, or the same requester asking for the same time): already done
      if (pending.requestedByUserId === userId && pending.toStartAt.getTime() === toStart.getTime()) return { status: "duplicate" };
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
          sql`${searches.userId} <> ${userId}`,
          inArray(searches.status, [...ACTIVE_SEARCH]),
          sql`(${searchOptions.state} = 'available' or (${searchOptions.state} = 'pending' and ${schema.availabilityChecks.status} = 'CHECKING'))`,
        ),
      )
      .limit(1);
    if (promised.length > 0) return { status: "slot_not_free" };
    if (!(await claimKey(tx, input.idempotencyKey, "requestMove"))) return { status: "duplicate" };

    // stesso campo chiesto dal giocatore: il prezzo della prenotazione non cambia (il prezzo di un altro campo e' di S7)
    const toPriceCents = fresh.priceCents;
    const now = new Date();
    const hold = await markBusy(c, {
      fieldId: toFieldId,
      structureId: fresh.structureId,
      from: toStart,
      to: toEnd,
      kind: "busy",
      source: MOVE_HOLD_SOURCE,
      note: moveHoldNote(fresh.code),
      createdByUserId: userId,
      optionState: "external",
      skipBookingId: fresh.id,
      actor: input.actor,
    });
    // come `ensureCheck`: telefono come canale principale del gestore = subito; altrimenti dopo GESTORE_CHECK_FALLBACK_MINUTES
    const phonePrimary = (await resolvePreferredChannel({ structureId: fresh.structureId }, tx as unknown as typeof db)).channel === "phone";
    const fallbackAt = new Date(now.getTime() + (phonePrimary ? 0 : domainConfig.gestoreCheckFallbackMinutes * 60_000));
    const [req] = await tx
      .insert(changeRequests)
      .values({
        bookingId: fresh.id,
        structureId: fresh.structureId,
        requestedBy: "player",
        requestedByUserId: userId,
        fromFieldId: fresh.fieldId,
        fromStartAt: fresh.startAt,
        fromEndAt: fresh.endAt,
        toFieldId,
        toStartAt: toStart,
        toEndAt: toEnd,
        toPriceCents,
        note,
        holdEventId: hold.eventId,
        fallbackAt,
        expiresAt: new Date(Math.min(fresh.startAt.getTime(), toStart.getTime())),
      })
      .returning();
    const requestId = req!.id;

    const [player] = await tx.select({ name: users.name }).from(users).where(eq(users.id, userId));
    await inCommitOp(tx, fresh.id, () =>
      enqueueNotification(tx, {
        kind: "gestore.move_request",
        structureId: fresh.structureId,
        bookingId: fresh.id,
        payload: {
          requestId,
          bookingId: fresh.id,
          code: fresh.code,
          requestedBy: "player",
          structureName: label.structureName,
          fieldName: label.fieldName,
          startAt: fresh.startAt.toISOString(),
          endAt: fresh.endAt.toISOString(),
          toFieldName: label.fieldName,
          toStartAt: toStart.toISOString(),
          toEndAt: toEnd.toISOString(),
          fromPriceCents: fresh.priceCents,
          toPriceCents,
          counterpartName: player?.name ?? null,
          note,
          phoneAttempt: 1,
        },
      }),
    );
    c.after.push(() => scheduler.scheduleChangeRequestFallback(requestId, fallbackAt));
    await audit(tx, {
      type: "booking.move.requested",
      entityType: "booking",
      entityId: fresh.id,
      actorUserId: userId,
      actorRole: input.actor.role,
      payload: { requestId, toFieldId, toStartAt: toStart, toEndAt: toEnd, toPriceCents },
    });
    bookingEvent(c, fresh);
    c.events.push({ type: "move.requested", structureId: fresh.structureId, requestId });
    return { status: "requested", requestId };
  });
}

/* ───────────────────────── answerMoveRequest ───────────────────────── */

export interface AnswerMoveInput {
  requestId: string;
  answer: "accept" | "decline";
  reason?: string | null;
  actor: Actor;
  idempotencyKey?: string;
}

export type AnswerMoveResult = { status: "accepted" | "declined" | "expired" | "not_available" | "duplicate" | "not_found" | "forbidden" | "not_pending" | "reason_too_long" | "disabled" };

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
      return { status: same ? "duplicate" : "not_pending" };
    }
    const now = new Date();
    // scaduta e non ancora ripulita dallo sweep: si chiude qui, nessuno spostamento
    if (req.expiresAt.getTime() <= now.getTime() || booking.status !== "BOOKED" || booking.startAt.getTime() <= now.getTime()) {
      await expireInTx(c, req, booking, SYSTEM, now);
      return { status: "expired" };
    }
    // la chiave vale per questa richiesta: la stessa chiave su un'altra richiesta non e' un duplicato
    if (!(await claimKey(tx, input.idempotencyKey && `${req.id}:${input.idempotencyKey}`, "answerMoveRequest"))) return { status: "duplicate" };

    const reopened = await releaseHold(c, req, input.actor);

    const declined = async (why: string | null, status: "declined" | "not_available"): Promise<AnswerMoveResult> => {
      await closeRow(c, req, { status: "declined", declineReason: why, actor: input.actor });
      await retireRequestOutbox(tx, req.id, "move_request_answered");
      await notifyResult(c, req, booking, "declined");
      await audit(tx, {
        type: "booking.move.declined",
        entityType: "booking",
        entityId: booking.id,
        actorUserId: input.actor.userId,
        actorRole: input.actor.role,
        payload: { requestId: req.id, reason: why },
      });
      reevaluateAfter(c, reopened);
      bookingEvent(c, booking);
      c.events.push({ type: "calendar.updated", structureId: req.structureId, fieldId: req.toFieldId });
      return { status };
    };

    if (input.answer === "decline") return declined(reason, "declined");

    // accetta: lo slot si ricontrolla (il blocco e' stato appena rilasciato, quindi non ci si blocca da soli)
    let toLabelName = "";
    let moved =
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

    // prima il vecchio slot si libera (le opzioni `lost` che lo coprivano tornano `pending`), poi il nuovo si occupa: quelle che coprono
    // anche il nuovo intervallo tornano `lost` e non si rivalutano (valutarle le chiuderebbe `unavailable`: un annullamento non le riaprirebbe)
    const freed = await freeBookedSlotInTx(c, { fieldId: req.fromFieldId, startAt: req.fromStartAt, endAt: req.fromEndAt }, { exceptUserId: booking.userId ?? undefined });
    await settleAfterBooking(c, { fieldId: req.toFieldId, start: req.toStartAt, end: req.toEndAt, bookingId: booking.id });
    const freedOpts = freed.length ? await tx.select({ id: searchOptions.id, fieldId: searchOptions.fieldId, startAt: searchOptions.startAt, endAt: searchOptions.endAt }).from(searchOptions).where(inArray(searchOptions.id, freed)) : [];
    reevaluateAfter(c, freedOpts.filter((o) => !(o.fieldId === req.toFieldId && o.startAt < req.toEndAt && o.endAt > req.toStartAt)).map((o) => o.id));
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
      payload: {
        requestId: req.id,
        from: { fieldId: req.fromFieldId, startAt: req.fromStartAt, endAt: req.fromEndAt, priceCents: booking.priceCents },
        to: { fieldId: req.toFieldId, startAt: req.toStartAt, endAt: req.toEndAt, priceCents: req.toPriceCents },
      },
    });
    for (const fieldId of new Set([req.fromFieldId, req.toFieldId])) c.events.push({ type: "calendar.updated", structureId: req.structureId, fieldId });
    bookingEvent(c, booking);
    return { status: "accepted" };
  });
}

/* ───────────────────────── Ritiro, chiusura, scadenza ───────────────────────── */

export type CancelMoveResult = { status: "cancelled" | "duplicate" | "not_found" | "forbidden" | "not_pending" | "disabled" };

/** Il richiedente ritira la richiesta: il blocco si rilascia, nessun avviso (la controparte vede sparire il banner). */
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
    await closeRow(c, req, { status: "cancelled", declineReason: "withdrawn", actor: input.actor });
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

/** Scade la richiesta (nessuna risposta in tempo): blocco rilasciato, avviso solo al richiedente. Le righe sono bloccate dal chiamante. */
async function expireInTx(c: Ctx, req: ChangeRequestRow, booking: BookingRow, actor: Actor, now: Date): Promise<void> {
  const reopened = await releaseHold(c, req, actor);
  if (!(await closeRow(c, req, { status: "expired", actor }))) return;
  await retireRequestOutbox(c.tx, req.id, "move_request_expired");
  // una prenotazione gia' chiusa o gia' iniziata non ha nulla da raccontare: nessun esito
  if (booking.status === "BOOKED" && booking.startAt.getTime() > now.getTime()) await notifyResult(c, req, booking, "expired");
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
