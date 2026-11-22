/** Booking release (a positive availability event: docs/01 §5 «booking released»). */
import { and, eq, gt, inArray, lt, ne } from "drizzle-orm";
import { db, schema } from "../db/client";
import { runInOperation } from "../metering";
import { canActOnStructure } from "./access";
import { slotLabels } from "./arbitration";
import type { Actor, CommandResult } from "./commands";
import { evaluateOptionTx } from "./availability";
import { closePendingRequestInTx, pendingTargetFields } from "./change-requests";
import { closeOpenConflictInTx } from "./conflict";
import { enqueueNotification } from "./ports";
import { ACTIVE_SEARCH, type BookingRow } from "./slots";
import { audit, claimKey, lockFields, runTx, type Ctx } from "./tx";

const { bookings, searchOptions, searches, users, operations } = schema;

/**
 * The slot of a booking that just stopped being active opens up again: `lost` options of active searches overlapping it
 * go back to `pending`. Returns their ids: the caller re-evaluates them (evaluateOptionTx) once the transaction has committed.
 * Field lock held by the caller. Delegations need nothing here: a DELEGATED_FREE event is not tied to the booking.
 */
export async function freeBookedSlotInTx(
  c: Ctx,
  booking: Pick<BookingRow, "fieldId" | "startAt" | "endAt">,
  /** The player who just gave the slot up: their OWN other searches keep it `lost` (an auto search would rebook what they just cancelled). */
  opts: { exceptUserId?: string } = {},
): Promise<string[]> {
  const { tx } = c;
  const lost = await tx
    .select({ option: searchOptions, search: searches })
    .from(searchOptions)
    .innerJoin(searches, eq(searches.id, searchOptions.searchId))
    .where(
      and(
        eq(searchOptions.fieldId, booking.fieldId),
        lt(searchOptions.startAt, booking.endAt),
        gt(searchOptions.endAt, booking.startAt),
        eq(searchOptions.state, "lost"),
        inArray(searches.status, [...ACTIVE_SEARCH]),
        ...(opts.exceptUserId ? [ne(searches.userId, opts.exceptUserId)] : []),
      ),
    );
  if (lost.length === 0) return [];
  const ids = lost.map((l) => l.option.id);
  await tx
    .update(searchOptions)
    .set({ state: "pending", checkId: null, slotVersion: null, updatedAt: new Date() })
    .where(inArray(searchOptions.id, ids));
  return ids;
}

/**
 * Cancel an active booking (not part of the demo UI; used by tests, support and replacements).
 * Searches that lost the slot because of it get their options back and the slot is re-evaluated.
 */
export async function releaseBooking(bookingId: string, actor: Actor, reason = "released"): Promise<CommandResult> {
  const [b] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
  if (!b) return { status: "rejected", reason: "not_found" };
  if (!(await canActOnStructure(actor, b.structureId))) return { status: "rejected", reason: "forbidden" };
  const reopen: string[] = [];
  // a pending move request of this booking can hold another field: both are locked together, in order
  const res = await runTx(async (c) => {
    const { tx } = c;
    await lockFields(tx, [b.fieldId, ...(await pendingTargetFields({ bookingId: b.id }))]);
    const upd = await tx
      .update(bookings)
      .set({
        status: "CANCELLED",
        cancelledAt: new Date(),
        cancelledBy: actor.role === "player" ? "player" : actor.role === "gestore" ? "gestore" : "system",
        updatedAt: new Date(),
      })
      .where(and(eq(bookings.id, bookingId), inArray(bookings.status, ["BOOKED", "CONFLICT_REPORTED"])))
      .returning();
    if (upd.length === 0) return { status: "duplicate" } as CommandResult;
    await closePendingRequestInTx(c, b, actor, "booking_released");
    reopen.push(...(await freeBookedSlotInTx(c, b)));
    await audit(tx, {
      type: "booking.released",
      entityType: "booking",
      entityId: bookingId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      payload: { reason },
    });
    c.events.push({ type: "calendar.updated", structureId: b.structureId, fieldId: b.fieldId });
    return { status: "applied" } as CommandResult;
  });
  for (const id of reopen) await evaluateOptionTx(id);
  return res;
}

export type CancelByPlayerResult =
  | { status: "cancelled" | "duplicate" }
  | { status: "not_found" | "forbidden" | "not_active" | "already_started" };

/**
 * The player cancels their own booking, at any time before the start (no free-cancellation window: `cancellationFreeWindowMinutes`
 * is data only). Allowed from BOOKED and from CONFLICT_REPORTED (the open conflict closes as `declined`, as on a decline).
 * The slot is freed at once and the gestore is told (`gestore.booking_cancelled`). Lock order as in declineConflict: field,
 * then booking; the idempotency key is claimed AFTER the state checks, so a rejection never burns it.
 */
export async function cancelBookingByPlayer(input: {
  bookingId: string;
  userId: string;
  actor: Actor;
  idempotencyKey?: string;
}): Promise<CancelByPlayerResult> {
  const [b] = await db.select().from(bookings).where(eq(bookings.id, input.bookingId));
  if (!b) return { status: "not_found" };
  if (b.userId !== input.userId) return { status: "forbidden" };
  // a pending move request of this booking (asked by the gestore) can hold another field: both are locked together, in order
  return runTx(async (c) => {
    const { tx } = c;
    await lockFields(tx, [b.fieldId, ...(await pendingTargetFields({ bookingId: b.id }))]);
    const [fresh] = await tx.select().from(bookings).where(eq(bookings.id, b.id)).for("update");
    if (!fresh) return { status: "not_found" as const };
    if (fresh.userId !== input.userId) return { status: "forbidden" as const };
    if (fresh.status === "CANCELLED") {
      // already cancelled by the player (a retry with another key, or a double tap): nothing to redo
      return fresh.cancelledBy === "player" && fresh.cancelReason === "player" ? { status: "duplicate" as const } : { status: "not_active" as const };
    }
    if (fresh.status !== "BOOKED" && fresh.status !== "CONFLICT_REPORTED") return { status: "not_active" as const };
    if (fresh.startAt.getTime() <= Date.now()) return { status: "already_started" as const };
    if (!(await claimKey(tx, input.idempotencyKey, "cancelBookingByPlayer"))) return { status: "duplicate" as const };

    const now = new Date();
    if (fresh.status === "CONFLICT_REPORTED") await closeOpenConflictInTx(c, fresh, input.actor);
    // a move request still waiting dies with the booking: its block on the new slot is released
    await closePendingRequestInTx(c, fresh, input.actor, "booking_cancelled_by_player");
    await tx
      .update(bookings)
      .set({ status: "CANCELLED", cancelledAt: now, cancelledBy: "player", cancelReason: "player", updatedAt: now })
      .where(eq(bookings.id, fresh.id));
    // From a reported conflict this is a decline (the booking was already suspended by the structure): the gestore
    // is not told and the slot is not reopened. Only a BOOKED cancellation frees the slot and notifies.
    if (fresh.status === "BOOKED") {
      // the gestore never got the «nuova prenotazione» notice (rows exist, none delivered: retired or failed before sending): nothing to take back
      const notices = await tx
        .select({ status: schema.notificationsOutbox.status })
        .from(schema.notificationsOutbox)
        .where(and(eq(schema.notificationsOutbox.kind, "booking.notice"), eq(schema.notificationsOutbox.bookingId, fresh.id)));
      const neverTold = notices.length > 0 && !notices.some((n) => n.status === "sent");
      const reopened = await freeBookedSlotInTx(c, fresh, { exceptUserId: input.userId });
      // a «nuova prenotazione» notice not yet delivered (any channel) is pointless now: a phone-primary gestore must not be rung for it
      await tx
        .update(schema.notificationsOutbox)
        .set({ status: "failed", lastError: "cancelled:booking_cancelled_by_player" })
        .where(and(eq(schema.notificationsOutbox.kind, "booking.notice"), eq(schema.notificationsOutbox.bookingId, fresh.id), eq(schema.notificationsOutbox.status, "pending")));
      c.after.push(async () => {
        for (const id of reopened) await evaluateOptionTx(id);
      });

      const label = await slotLabels(c, fresh.fieldId);
      const [player] = await tx.select({ name: users.name }).from(users).where(eq(users.id, input.userId));
      // the message and the informational call are billed to the booking's `booking_commit` (no new operation type), whatever
      // the ambient operation is (a chat turn, nothing): its id travels in the payload, where the voice leg also finds it
      const [commitOp] = await tx
        .select({ id: operations.id })
        .from(operations)
        .where(and(eq(operations.type, "booking_commit"), eq(operations.bookingId, fresh.id)))
        .limit(1);
      const notify = () =>
        enqueueNotification(tx, {
          kind: "gestore.booking_cancelled",
          structureId: fresh.structureId,
          bookingId: fresh.id,
          payload: {
            bookingId: fresh.id,
            code: fresh.code,
            structureName: label.structureName,
            fieldName: label.fieldName,
            startAt: fresh.startAt.toISOString(),
            endAt: fresh.endAt.toISOString(),
            playerName: player?.name ?? null,
            phoneAttempt: 1,
          },
        });
      if (neverTold) {
        // no message: the audit below still records the cancellation
      } else if (commitOp) await runInOperation({ operationId: commitOp.id, type: "booking_commit" }, notify);
      else await notify();
    }
    await audit(tx, {
      type: "booking.cancelled.by_player",
      entityType: "booking",
      entityId: fresh.id,
      actorUserId: input.actor.userId,
      actorRole: input.actor.role,
      payload: { from: fresh.status },
    });
    c.events.push(
      { type: "calendar.updated", structureId: fresh.structureId, fieldId: fresh.fieldId },
      { type: "booking.updated", bookingId: fresh.id, structureId: fresh.structureId, userId: fresh.userId },
    );
    if (fresh.searchId) c.events.push({ type: "search.updated", userId: input.userId, searchId: fresh.searchId });
    return { status: "cancelled" as const };
  });
}
