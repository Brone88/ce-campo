/**
 * Conflicts after a concluded booking (docs/01 §8, docs/03 §7, UC17). A new report (closure, external booking, blocking «other»)
 * cancels the booking AT ONCE (S3b): the player is told with the reason and offered a new search; the slot stays blocked.
 * The suspended state CONFLICT_REPORTED with alternatives (#76) only survives for rows created before: they still close with an
 * explicit authorization of an alternative, a decline, or by themselves at the start time of the game (sweepExpiredConflicts).
 */
import { and, eq, inArray, lte, notInArray } from "drizzle-orm";
import { db, schema } from "../db/client";
import { runInOperation } from "../metering";
import { canActOnStructure } from "./access";
import type { Actor, CommandResult, ReportConflictInput } from "./commands";
import { settleAfterBooking, slotLabels } from "./arbitration";
import { closeOp, openOp } from "./metering";
import { closePendingRequestInTx, pendingTargetFields } from "./change-requests";
import { markBusy } from "./external";
import { enqueueNotification } from "./ports";
import { slotInfo, isBookable, type BookingRow } from "./slots";
import { audit, claimKey, lockFields, pgCode, randomBookingCode, runTx, type Ctx, type Tx } from "./tx";
import { domainConfig } from "./config";
import { photoUrlOf } from "../storage/field-photos";

const { bookings, conflicts, searchOptions, fields, structures, users, operations } = schema;

/** Lunghezza minima del motivo scritto quando la ragione e' «Altro». */
export const MIN_OTHER_DETAILS = 3;

/** Segnaposto che non dicono nulla al giocatore («altro», «nessun motivo»…): valgono come motivo mancante. */
const PLACEHOLDER_REASONS = new Set(["altro", "altro motivo", "nessun motivo", "motivo non specificato"]);

/** «Altro» senza un motivo vero: vuoto, troppo corto o un segnaposto. Unica regola per dominio, agente, tool vocale. */
export function otherDetailsMissing(reason: string, details: string | undefined | null): boolean {
  if (reason !== "other") return false;
  const d = (details ?? "").trim();
  if (d.length < MIN_OTHER_DETAILS) return true;
  const plain = d.toLowerCase().replace(/[\p{P}\p{S}]/gu, " ").replace(/\s+/g, " ").trim();
  return PLACEHOLDER_REASONS.has(plain);
}

/**
 * Motivo che il giocatore legge quando «Segna aperto» annulla la sua prenotazione (Trello #103, §4.6). Un solo punto da
 * cambiare: testo approvato dall'utente il 2026-12-03.
 */
export const OPEN_CANCEL_DETAILS = "Decisione della struttura";

export interface OpenConflictParams {
  reason: "already_busy" | "closure" | "other";
  details?: string;
  occupiedFrom?: Date | null;
  occupiedTo?: Date | null;
  reportedByUserId?: string | null;
  actor: Actor;
  externalEventId?: string;
}

/**
 * Search whose cycle a booking belongs to (docs/07 §11.1). A replacement booking has no `searchId`:
 * its cycle is the one of its own `booking_commit` operation, so a later conflict stays in the same cycle.
 */
async function cycleSearchId(tx: Ctx["tx"], booking: BookingRow): Promise<string | null> {
  if (booking.searchId) return booking.searchId;
  const [row] = await tx
    .select({ searchId: operations.searchId })
    .from(operations)
    .where(and(eq(operations.type, "booking_commit"), eq(operations.bookingId, booking.id)))
    .limit(1);
  return row?.searchId ?? null;
}

/**
 * Strutture della ricerca d'origine che si possono ancora offrire per «cerca un altro campo»: quelle dello snapshot della
 * prenotazione meno la sua (e quelle dei conflitti precedenti della catena di sostituzioni), nell'ordine della ricerca.
 */
export async function retryOfferStructures(tx: Tx, booking: BookingRow): Promise<Array<{ id: string; name: string }>> {
  const snap = (booking.snapshot as { searchSnapshot?: { orderedStructures?: Array<{ structureId?: string; structureName?: string }> } } | null)?.searchSnapshot;
  const excluded = new Set(await conflictedStructures(tx, booking));
  return (snap?.orderedStructures ?? [])
    .filter((x): x is { structureId: string; structureName?: string } => !!x.structureId && !excluded.has(x.structureId))
    .map((x) => ({ id: x.structureId, name: x.structureName ?? "" }));
}

/**
 * Core: BOOKED -> CANCELLED at once (decisione S3b), cancelled_by `gestore` (or `system` with no gestore actor), cancel_reason
 * `structure`. The conflict row is kept as the structured record of the report, already `declined` (terminal: the legacy
 * readers of the cancellation reason and of the cycle report keep working). The slot stays blocked by the external
 * event the caller wrote; nothing is reopened. The player is told with the reason and, when the original search had other
 * structures, offered a new search at the same time. Field lock held by the caller.
 */
export async function openConflict(c: Ctx, booking: BookingRow, p: OpenConflictParams): Promise<string> {
  const { tx } = c;
  const now = new Date();
  const by = p.actor.role === "gestore" ? "gestore" : "system";
  await tx
    .update(bookings)
    .set({ status: "CANCELLED", cancelledAt: now, cancelledBy: by, cancelReason: "structure", updatedAt: now })
    .where(and(eq(bookings.id, booking.id), eq(bookings.status, "BOOKED")));
  // a move request still waiting dies with the booking: its block on the new slot is released
  await closePendingRequestInTx(c, booking, p.actor, "booking_cancelled_by_structure");
  const [cf] = await tx
    .insert(conflicts)
    .values({
      bookingId: booking.id,
      reportedByUserId: p.reportedByUserId ?? p.actor.userId,
      occupiedFrom: p.occupiedFrom ?? booking.startAt,
      occupiedTo: p.occupiedTo ?? booking.endAt,
      reason: p.reason + (p.details ? `: ${p.details}` : ""),
      reasonCode: p.reason,
      details: p.details || null,
      status: "declined",
      resolvedAt: now,
    })
    .returning();
  const conflictId = cf!.id;

  // a «nuova prenotazione» notice not yet delivered is pointless now (as on the player's cancellation)
  await tx
    .update(schema.notificationsOutbox)
    .set({ status: "failed", lastError: "cancelled:booking_cancelled_by_structure" })
    .where(and(eq(schema.notificationsOutbox.kind, "booking.notice"), eq(schema.notificationsOutbox.bookingId, booking.id), eq(schema.notificationsOutbox.status, "pending"), eq(schema.notificationsOutbox.attempts, 0)));
  if (booking.searchId) {
    await tx
      .update(searchOptions)
      .set({ state: "conflict", updatedAt: now })
      .where(and(eq(searchOptions.searchId, booking.searchId), eq(searchOptions.state, "booked")));
  }

  const op = await openOp("conflict", {
    structureId: booking.structureId,
    bookingId: booking.id,
    searchId: await cycleSearchId(tx, booking),
    actor: p.actor,
  }, tx);
  // nothing to authorize: the conflict operation closes as not completed, like a decline
  c.after.push(async () => {
    await db
      .update(schema.operations)
      .set({ outcome: "not_completed", endedAt: new Date() })
      .where(and(eq(schema.operations.type, "conflict"), eq(schema.operations.bookingId, booking.id), eq(schema.operations.outcome, "open")));
  });
  const label = await slotLabels(c, booking.fieldId);
  const retry = booking.startAt.getTime() > Date.now() ? await retryOfferStructures(tx, booking) : [];
  const notify = async () => {
    if (booking.userId) {
      await enqueueNotification(tx, {
        kind: "player.conflict",
        userId: booking.userId,
        bookingId: booking.id,
        payload: {
          conflictId,
          bookingId: booking.id,
          stage: "cancelled",
          code: booking.code,
          structureName: label.structureName,
          fieldName: label.fieldName,
          startAt: booking.startAt.toISOString(),
          endAt: booking.endAt.toISOString(),
          reason: p.reason,
          // testo libero scritto dal gestore (null se non c'è): è il «motivo» del template WhatsApp
          details: p.details ?? null,
          // la prenotazione è già annullata: nessuna alternativa da autorizzare (template `prenotazione_annullata`)
          alternatives: 0,
          // «Vuoi che cerchi un altro campo alla stessa ora?»: solo con altre strutture nella ricerca d'origine
          retryOffer: retry.length > 0,
          searchStructures: retry.map((x) => x.name).filter(Boolean),
        },
      });
    }
    await enqueueNotification(tx, {
      kind: "gestore.conflict_ack",
      structureId: booking.structureId,
      bookingId: booking.id,
      payload: { conflictId, code: booking.code, stage: "cancelled" },
    });
  };
  if (op) await runInOperation(op, notify);
  else await notify();

  await audit(tx, {
    type: "booking.conflict.reported",
    entityType: "booking",
    entityId: booking.id,
    actorUserId: p.actor.userId,
    actorRole: p.actor.role,
    channel: p.actor.channel,
    structureId: booking.structureId,
    payload: {
      conflictId,
      reason: p.reason,
      details: p.details ?? null,
      externalEventId: p.externalEventId ?? null,
      outcome: "cancelled",
      cancelledBy: by,
      // timeline (docs/03 §7): verified availability, booking recorded, external occupation
      timeline: ["availability.verified", "booking.committed", "external.occupation"],
    },
  });
  if (booking.userId && booking.searchId) {
    c.events.push({ type: "search.updated", userId: booking.userId, searchId: booking.searchId });
  }
  c.events.push(
    { type: "calendar.updated", structureId: booking.structureId, fieldId: booking.fieldId },
    { type: "booking.updated", bookingId: booking.id, structureId: booking.structureId, userId: booking.userId },
  );
  return conflictId;
}

export async function reportConflict(
  input: ReportConflictInput,
): Promise<CommandResult & { conflictId?: string }> {
  const [booking] = await db.select().from(bookings).where(eq(bookings.id, input.bookingId));
  if (!booking) return { status: "rejected", reason: "not_found" };
  if (!(await canActOnStructure(input.actor, booking.structureId))) return { status: "rejected", reason: "forbidden" };
  // «Altro» senza motivo non parte da nessun canale: il giocatore deve leggere perche' (nessuna scrittura prima di questo controllo)
  if (otherDetailsMissing(input.reason, input.details)) {
    return { status: "rejected", reason: "details_required" };
  }

  // a pending move request of this booking can hold another field: both are locked together, in order
  return runTx(async (c) => {
    const { tx } = c;
    await lockFields(tx, [booking.fieldId, ...(await pendingTargetFields({ bookingId: booking.id }))]);
    if (!(await claimKey(tx, input.idempotencyKey, "reportConflict"))) return { status: "duplicate" as const };
    const [fresh] = await tx.select().from(bookings).where(eq(bookings.id, booking.id)).for("update");
    if (!fresh) return { status: "rejected" as const, reason: "not_found" };
    if (fresh.status === "CONFLICT_REPORTED" || (fresh.status === "CANCELLED" && fresh.cancelReason === "structure")) return { status: "duplicate" as const };
    if (fresh.status !== "BOOKED" || fresh.endAt.getTime() <= Date.now()) return { status: "rejected" as const, reason: "booking_not_active" };

    // the slot stays blocked after the cancellation: closure -> `closed`, already_busy -> `busy`, blocking «other» -> `closed`
    // with the reason as note. The booking itself is cancelled by openConflict, so markBusy skips it.
    await markBusy(c, {
      fieldId: fresh.fieldId,
      structureId: fresh.structureId,
      from: fresh.startAt,
      to: fresh.endAt,
      kind: input.reason === "already_busy" ? "busy" : "closed",
      source: "conflict_report",
      note: input.details,
      createdByUserId: input.actor.userId,
      optionState: input.reason === "already_busy" ? "external" : "unavailable",
      skipBookingId: fresh.id,
      actor: input.actor,
    });
    const conflictId = await openConflict(c, fresh, {
      reason: input.reason,
      details: input.details?.trim() || undefined,
      actor: input.actor,
    });
    return { status: "applied" as const, conflictId };
  });
}

export interface AlternativeOption {
  fieldId: string;
  structureId: string;
  structureName: string;
  fieldName: string;
  startAt: Date;
  endAt: Date;
  priceCents: number;
  /** newPrice - oldPrice, for «€100 -> €90» (docs/03 §7). */
  priceDiffCents: number;
  footballType: number;
  /** Foto del campo alternativo, null = nessuna. */
  photoUrl: string | null;
  availability: "available" | "needs_verification";
}

/** Alternatives for a booking right now: snapshot constraints, other structure, active, price cap. Pure read. */
/**
 * Structures that already had a conflict in this cycle: the booking's own and, walking the replacement chain
 * backwards (conflicts.replacementBookingId), the ones of every previous booking.
 */
export async function conflictedStructures(tx: Tx, booking: BookingRow): Promise<string[]> {
  const out = new Set([booking.structureId]);
  let current = booking.id;
  for (let i = 0; i < 20; i++) {
    const [prev] = await tx
      .select({ bookingId: conflicts.bookingId, structureId: bookings.structureId })
      .from(conflicts)
      .innerJoin(bookings, eq(bookings.id, conflicts.bookingId))
      .where(eq(conflicts.replacementBookingId, current))
      .limit(1);
    if (!prev) break;
    out.add(prev.structureId);
    current = prev.bookingId;
  }
  return [...out];
}

export async function computeAlternatives(tx: Tx, booking: BookingRow): Promise<AlternativeOption[]> {
  const snap = (booking.snapshot as { searchSnapshot?: { orderedFields?: Array<{ fieldId: string }>; maxPriceCents?: number | null } } | null)?.searchSnapshot;
  const orderedIds = snap?.orderedFields?.map((f) => f.fieldId) ?? [];
  const maxPrice = snap?.maxPriceCents ?? null;
  const options: AlternativeOption[] = [];
  const excluded = await conflictedStructures(tx, booking);
  for (const fid of orderedIds) {
    const [row] = await tx
      .select({
        f: fields,
        sName: structures.name,
        sStatus: structures.status,
      })
      .from(fields)
      .innerJoin(structures, eq(structures.id, fields.structureId))
      .where(and(eq(fields.id, fid), notInArray(fields.structureId, excluded)));
    if (!row || row.f.status !== "active" || row.sStatus !== "active") continue;
    if (maxPrice != null && row.f.price90Cents > maxPrice) continue;
    const info = await slotInfo(tx, fid, booking.startAt, booking.endAt);
    if (isBookable(info) || info.kind === "unknown" || info.kind === "checking") {
      options.push({
        fieldId: fid,
        structureId: row.f.structureId,
        structureName: row.sName,
        fieldName: row.f.name,
        startAt: booking.startAt,
        endAt: booking.endAt,
        priceCents: row.f.price90Cents,
        priceDiffCents: row.f.price90Cents - booking.priceCents,
        footballType: row.f.footballType,
        photoUrl: photoUrlOf(row.f),
        availability: isBookable(info) ? "available" : "needs_verification",
      });
    }
  }
  return options;
}

/**
 * «Sì, cerca alternative»: same constraints (the original search snapshot), same time, excluding the
 * structure that reported the problem. Only slots already bookable are acceptable immediately.
 */
export async function proposeAlternatives(
  bookingId: string,
  opts: { userId?: string } = {},
): Promise<
  | { status: "ok"; conflictId: string; options: AlternativeOption[] }
  | { status: "not_found" | "forbidden" | "not_in_conflict" }
> {
  const [booking] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
  if (!booking) return { status: "not_found" };
  if (opts.userId && booking.userId !== opts.userId) return { status: "forbidden" };
  if (booking.status !== "CONFLICT_REPORTED") return { status: "not_in_conflict" };
  const [cf] = await db
    .select()
    .from(conflicts)
    .where(and(eq(conflicts.bookingId, bookingId), inArray(conflicts.status, ["open", "replacement_offered"])));
  if (!cf) return { status: "not_in_conflict" };

  return runTx(async (c) => {
    const { tx } = c;
    const options = await computeAlternatives(tx, booking);
    const firstOffer = await tx
      .update(conflicts)
      .set({ status: "replacement_offered" })
      .where(and(eq(conflicts.id, cf.id), eq(conflicts.status, "open")))
      .returning({ id: conflicts.id });
    if (firstOffer.length) {
      await audit(tx, {
        type: "booking.replacement.offered",
        entityType: "booking",
        entityId: bookingId,
        actorUserId: booking.userId,
        actorRole: "system",
        payload: { conflictId: cf.id, options: options.map((o) => ({ fieldId: o.fieldId, availability: o.availability })) },
      });
    }
    // No notification: the caller (booking page GET, chat turn) shows the options to the player who asked.
    // The page refetches this on every mount/focus, so enqueuing here re-sent «Problema segnalato» each time.
    return { status: "ok" as const, conflictId: cf.id, options };
  });
}

export type AcceptAlternativeResult =
  | { status: "replaced"; newBookingId: string; code: string }
  | { status: "authorization_required" | "forbidden" | "not_found" | "not_in_conflict" | "not_available" | "not_offered" };

/**
 * «Autorizza questa alternativa»: needs the player's explicit authorization. Atomically books the
 * alternative and cancels the old booking (the record is kept, linked from the conflict).
 */
export async function acceptAlternative(input: {
  bookingId: string;
  fieldId: string;
  userId: string;
  authorized: boolean;
}): Promise<AcceptAlternativeResult> {
  if (input.authorized !== true) return { status: "authorization_required" };
  const [old] = await db.select().from(bookings).where(eq(bookings.id, input.bookingId));
  if (!old) return { status: "not_found" };
  if (old.userId !== input.userId) return { status: "forbidden" };
  if (old.status !== "CONFLICT_REPORTED") return { status: "not_in_conflict" };

  return runTx(async (c) => {
    const { tx } = c;
    await lockFields(tx, [old.fieldId, input.fieldId]);
    const [fresh] = await tx.select().from(bookings).where(eq(bookings.id, old.id)).for("update");
    if (!fresh || fresh.status !== "CONFLICT_REPORTED") return { status: "not_in_conflict" as const };
    // the client's fieldId is only a choice among what proposeAlternatives would return right now
    const offered = await computeAlternatives(tx, fresh);
    if (!offered.some((o) => o.fieldId === input.fieldId)) return { status: "not_offered" as const };
    const label = await slotLabels(c, input.fieldId);
    const [f] = await tx.select().from(fields).where(eq(fields.id, input.fieldId));
    if (!f || label.fieldStatus !== "active" || label.structureStatus !== "active" || f.structureId === old.structureId) {
      return { status: "not_available" as const };
    }
    const info = await slotInfo(tx, input.fieldId, old.startAt, old.endAt);
    if (!isBookable(info)) return { status: "not_available" as const };

    let created: BookingRow | undefined;
    for (let i = 0; i < 6 && !created; i++) {
      try {
        created = await tx.transaction(async (sp) => {
          const [b] = await sp
            .insert(bookings)
            .values({
              code: randomBookingCode(),
              searchId: null,
              userId: old.userId,
              structureId: f.structureId,
              fieldId: f.id,
              startAt: old.startAt,
              endAt: old.endAt,
              priceCents: f.price90Cents,
              origin: "cecampo",
              status: "BOOKED",
              // the original search constraints travel with the replacement so a second conflict can offer alternatives too
              snapshot: { replacementFor: old.id, authorizedByPlayer: true, searchSnapshot: (old.snapshot as { searchSnapshot?: unknown } | null)?.searchSnapshot, fieldName: f.name, structureName: label.structureName },
            })
            .returning();
          return b!;
        });
      } catch (e) {
        const code = pgCode(e);
        if (code === "23P01") return { status: "not_available" as const };
        if (code === "23505") continue;
        throw e;
      }
    }
    if (!created) throw new Error("could not allocate a booking code");

    await tx
      .update(bookings)
      .set({ status: "CANCELLED", cancelledAt: new Date(), cancelledBy: "player", cancelReason: "replaced", updatedAt: new Date() })
      .where(eq(bookings.id, old.id));
    await tx
      .update(conflicts)
      .set({ status: "replaced", replacementBookingId: created.id, resolvedAt: new Date() })
      .where(and(eq(conflicts.bookingId, old.id), inArray(conflicts.status, ["open", "replacement_offered"])));

    const dropped = await settleAfterBooking(c, {
      fieldId: f.id,
      start: old.startAt,
      end: old.endAt,
      bookingId: created.id,
    });

    // metering: the replacement is a new commit for the new structure (docs/07 §5.2), child of the conflict.
    const [conflictOp] = await tx
      .select({ id: operations.id })
      .from(operations)
      .where(and(eq(operations.type, "conflict"), eq(operations.bookingId, old.id)))
      .limit(1);
    const commitOp = await openOp("booking_commit", {
      structureId: f.structureId,
      userId: input.userId,
      searchId: await cycleSearchId(tx, old),
      bookingId: created.id,
      parentOperationId: conflictOp?.id,
      actor: { userId: input.userId, role: "player", channel: "system" },
    }, tx);
    await closeOp(commitOp, "completed", {}, tx);
    const noticeOp = await openOp("booking_notice", {
      structureId: f.structureId,
      bookingId: created.id,
      parentOperationId: commitOp?.operationId,
      actor: { userId: null, role: "system", channel: "system" },
    }, tx);
    const [player] = await tx.select().from(users).where(eq(users.id, input.userId));
    const sendNotice = () =>
      enqueueNotification(tx, {
        kind: "booking.notice",
        structureId: f.structureId,
        bookingId: created!.id,
        payload: {
          bookingId: created!.id,
          code: created!.code,
          structureId: f.structureId,
          structureName: label.structureName,
          fieldId: f.id,
          fieldName: f.name,
          startAt: old.startAt.toISOString(),
          endAt: old.endAt.toISOString(),
          priceCents: f.price90Cents,
          origin: "cecampo",
          replacementFor: old.code,
          informational: false,
          player: { name: player?.name ?? null, phoneE164: player?.phoneE164 ?? null },
          phoneAttempt: 1,
        },
      });
    if (noticeOp) await runInOperation(noticeOp, sendNotice);
    else await sendNotice();
    // player.booked: billed to the replacement commit via its bookingId (ports.ts billingOperationId).
    await enqueueNotification(tx, {
      kind: "player.booked",
      userId: input.userId,
      bookingId: created.id,
      payload: {
        bookingId: created.id,
        code: created.code,
        replacementFor: old.code,
        fieldName: f.name,
        structureName: label.structureName,
        startAt: old.startAt.toISOString(),
        endAt: old.endAt.toISOString(),
      },
    });
    const sendAck = () =>
      enqueueNotification(tx, {
        kind: "gestore.conflict_ack",
        structureId: old.structureId,
        bookingId: old.id,
        payload: { code: old.code, stage: "replaced", replacementCode: created!.code },
      });
    if (conflictOp) await runInOperation({ operationId: conflictOp.id, type: "conflict" }, sendAck);
    else await sendAck();
    await audit(tx, {
      type: "booking.replaced",
      entityType: "booking",
      entityId: old.id,
      actorUserId: input.userId,
      actorRole: "player",
      payload: { newBookingId: created.id, fieldId: f.id },
    });
    c.events.push(
      { type: "booking.committed", userId: input.userId, bookingId: created.id, structureId: f.structureId },
      { type: "calendar.updated", structureId: f.structureId, fieldId: f.id },
      { type: "calendar.updated", structureId: old.structureId, fieldId: old.fieldId },
    );
    c.after.push(async () => {
      const { closeCheckOps } = await import("./arbitration");
      await closeCheckOps(dropped);
      await db
        .update(schema.operations)
        .set({ outcome: "completed", endedAt: new Date() })
        .where(and(eq(schema.operations.type, "conflict"), eq(schema.operations.bookingId, old.id), eq(schema.operations.outcome, "open")));
    });
    return { status: "replaced" as const, newBookingId: created.id, code: created.code };
  });
}

export type DeclineConflictResult = { status: "declined" | "already_declined" } | { status: "not_found" | "forbidden" | "not_in_conflict" };

/**
 * Core of «Annulla la prenotazione» (and of a conflict opened with no alternatives): CONFLICT_REPORTED -> CANCELLED,
 * conflict `declined`, conflict op `not_completed`. The booking row is locked by the caller. The search is not touched
 * (as in acceptAlternative); the gestore is not notified, nothing is charged.
 */
async function declineInTx(c: Ctx, booking: BookingRow, actor: Actor, by: "gestore" | "system" = "system"): Promise<boolean> {
  const { tx } = c;
  const now = new Date();
  // prima il conflitto aperto (senza, non c'è nulla da chiudere), poi la prenotazione, nella stessa transazione
  if (!(await closeOpenConflictInTx(c, booking, actor))) return false;
  await tx
    .update(bookings)
    .set({ status: "CANCELLED", cancelledAt: now, cancelledBy: actor.role === "player" ? "player" : by, cancelReason: "conflict", updatedAt: now })
    .where(eq(bookings.id, booking.id));
  c.events.push({ type: "calendar.updated", structureId: booking.structureId, fieldId: booking.fieldId });
  if (booking.userId && booking.searchId) {
    c.events.push({ type: "search.updated", userId: booking.userId, searchId: booking.searchId });
  }
  return true;
}

/**
 * The open conflict of a booking closes as `declined` (resolvedAt, audit, conflict op `not_completed`). Shared by the
 * player's decline and by the player's own cancellation of a CONFLICT_REPORTED booking. The booking row is locked by the caller.
 * Returns false when there is no open conflict.
 */
export async function closeOpenConflictInTx(c: Ctx, booking: BookingRow, actor: Actor): Promise<boolean> {
  const { tx } = c;
  const [cf] = await tx
    .select()
    .from(conflicts)
    .where(and(eq(conflicts.bookingId, booking.id), inArray(conflicts.status, ["open", "replacement_offered"])));
  if (!cf) return false;
  await tx.update(conflicts).set({ status: "declined", resolvedAt: new Date() }).where(eq(conflicts.id, cf.id));
  await audit(tx, {
    type: "booking.conflict.declined",
    entityType: "booking",
    entityId: booking.id,
    actorUserId: actor.userId,
    actorRole: actor.role,
    payload: { conflictId: cf.id },
  });
  c.after.push(async () => {
    await db
      .update(schema.operations)
      .set({ outcome: "not_completed", endedAt: new Date() })
      .where(and(eq(schema.operations.type, "conflict"), eq(schema.operations.bookingId, booking.id), eq(schema.operations.outcome, "open")));
  });
  return true;
}

/** The player authorizes no alternative: the booking closes (CANCELLED) and the conflict becomes `declined`. Idempotent. */
export async function declineConflict(
  bookingId: string,
  actor: Actor,
  opts: { userId?: string } = {},
): Promise<DeclineConflictResult> {
  const [booking] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
  if (!booking) return { status: "not_found" };
  if (opts.userId && booking.userId !== opts.userId) return { status: "forbidden" };
  return runTx(async (c) => {
    const { tx } = c;
    await lockFields(tx, [booking.fieldId]);
    const [fresh] = await tx.select().from(bookings).where(eq(bookings.id, bookingId)).for("update");
    if (!fresh) return { status: "not_found" as const };
    if (fresh.status === "CANCELLED") {
      const [done] = await tx
        .select({ id: conflicts.id })
        .from(conflicts)
        .where(and(eq(conflicts.bookingId, bookingId), eq(conflicts.status, "declined")));
      // annullata subito dalla struttura (D27) non è un rifiuto delle alternative: nulla da rifiutare
      return done && fresh.cancelReason !== "structure" ? { status: "already_declined" as const } : { status: "not_in_conflict" as const };
    }
    if (fresh.status !== "CONFLICT_REPORTED") return { status: "not_in_conflict" as const };
    if (!(await declineInTx(c, fresh, actor))) return { status: "not_in_conflict" as const };
    return { status: "declined" as const };
  });
}

/**
 * A booking still CONFLICT_REPORTED when its start is reached closes like a decline (nobody answered): CANCELLED,
 * conflict `declined`. No notice to the player or to the gestore. Idempotent: declineConflict locks the booking row and
 * does nothing on one already closed, so concurrent sweeps close it once. `only` (tests): limit the sweep to those bookings.
 */
export async function sweepExpiredConflicts(limit = 200, now = new Date(), only?: { bookingIds: string[] }): Promise<Array<{ bookingId: string; userId: string | null }>> {
  const rows = await db
    .select({ id: bookings.id, userId: bookings.userId })
    .from(bookings)
    .innerJoin(conflicts, eq(conflicts.bookingId, bookings.id))
    .where(and(eq(bookings.status, "CONFLICT_REPORTED"), lte(bookings.startAt, now), inArray(conflicts.status, ["open", "replacement_offered"]), only ? inArray(bookings.id, only.bookingIds) : undefined))
    .limit(limit);
  const closed: Array<{ bookingId: string; userId: string | null }> = [];
  for (const r of rows) {
    try {
      const out = await declineConflict(r.id, { userId: null, role: "system", channel: "system" });
      if (out.status === "declined") closed.push({ bookingId: r.id, userId: r.userId });
    } catch (err) {
      console.error("[domain] expired-conflict sweep failed for", r.id, err);
    }
  }
  return closed;
}
