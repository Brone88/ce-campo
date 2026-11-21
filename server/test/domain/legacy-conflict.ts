/**
 * Fixture del vecchio flusso (#76), prima di S3b: una segnalazione che SOSPENDE la prenotazione (CONFLICT_REPORTED, conflitto
 * `open`, alternative da autorizzare). In produzione non si crea più (reportConflict annulla subito), ma le righe già esistenti
 * continuano a vivere: gli endpoint delle alternative, lo sweep e l'annullamento del giocatore da quello stato si provano da qui.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "../../src/db/client";
import { runInOperation } from "../../src/metering";
import { slotLabels } from "../../src/domain/arbitration";
import type { ReportConflictInput } from "../../src/domain/commands";
import { computeAlternatives } from "../../src/domain/conflict";
import { markBusy } from "../../src/domain/external";
import { openOp } from "../../src/domain/metering";
import { enqueueNotification } from "../../src/domain/ports";
import { audit, claimKey, lockFields, runTx } from "../../src/domain/tx";

const { bookings, conflicts, searchOptions, operations } = schema;

export async function legacyReportConflict(input: ReportConflictInput): Promise<{ status: "applied" | "duplicate" | "rejected"; reason?: string; conflictId?: string }> {
  const [booking] = await db.select().from(bookings).where(eq(bookings.id, input.bookingId));
  if (!booking) return { status: "rejected", reason: "not_found" };
  return runTx(async (c) => {
    const { tx } = c;
    await lockFields(tx, [booking.fieldId]);
    if (!(await claimKey(tx, input.idempotencyKey, "reportConflict"))) return { status: "duplicate" as const };
    const [fresh] = await tx.select().from(bookings).where(eq(bookings.id, booking.id)).for("update");
    if (!fresh) return { status: "rejected" as const, reason: "not_found" };
    if (fresh.status === "CONFLICT_REPORTED") return { status: "duplicate" as const };
    if (fresh.status !== "BOOKED") return { status: "rejected" as const, reason: "booking_not_active" };
    if (input.reason === "already_busy" || input.reason === "closure") {
      await markBusy(c, {
        fieldId: fresh.fieldId,
        structureId: fresh.structureId,
        from: fresh.startAt,
        to: fresh.endAt,
        kind: input.reason === "closure" ? "closed" : "busy",
        source: "conflict_report",
        note: input.details,
        createdByUserId: input.actor.userId,
        optionState: input.reason === "closure" ? "unavailable" : "external",
        skipBookingId: fresh.id,
        actor: input.actor,
      });
    }
    await tx.update(bookings).set({ status: "CONFLICT_REPORTED", updatedAt: new Date() }).where(and(eq(bookings.id, fresh.id), eq(bookings.status, "BOOKED")));
    const details = input.details?.trim() || undefined;
    const [cf] = await tx
      .insert(conflicts)
      .values({
        bookingId: fresh.id,
        reportedByUserId: input.actor.userId,
        occupiedFrom: fresh.startAt,
        occupiedTo: fresh.endAt,
        reason: input.reason + (details ? `: ${details}` : ""),
        reasonCode: input.reason,
        details: details ?? null,
        status: "open",
      })
      .returning();
    if (fresh.searchId) {
      await tx.update(searchOptions).set({ state: "conflict", updatedAt: new Date() }).where(and(eq(searchOptions.searchId, fresh.searchId), eq(searchOptions.state, "booked")));
    }
    let searchId = fresh.searchId;
    if (!searchId) {
      const [o] = await tx.select({ searchId: operations.searchId }).from(operations).where(and(eq(operations.type, "booking_commit"), eq(operations.bookingId, fresh.id))).limit(1);
      searchId = o?.searchId ?? null;
    }
    const op = await openOp("conflict", { structureId: fresh.structureId, bookingId: fresh.id, searchId, actor: input.actor }, tx);
    const label = await slotLabels(c, fresh.fieldId);
    const alternatives = (await computeAlternatives(tx, fresh)).length;
    const snap = (fresh.snapshot as { searchSnapshot?: { orderedStructures?: Array<{ structureName?: string }> } } | null)?.searchSnapshot;
    const notify = async () => {
      if (fresh.userId) {
        await enqueueNotification(tx, {
          kind: "player.conflict",
          userId: fresh.userId,
          bookingId: fresh.id,
          payload: {
            conflictId: cf!.id,
            bookingId: fresh.id,
            stage: "reported",
            code: fresh.code,
            structureName: label.structureName,
            fieldName: label.fieldName,
            startAt: fresh.startAt.toISOString(),
            endAt: fresh.endAt.toISOString(),
            reason: input.reason,
            details: details ?? null,
            alternatives,
            searchStructures: (snap?.orderedStructures ?? []).map((x) => x.structureName).filter((n): n is string => !!n),
          },
        });
      }
      await enqueueNotification(tx, { kind: "gestore.conflict_ack", structureId: fresh.structureId, bookingId: fresh.id, payload: { conflictId: cf!.id, code: fresh.code, stage: "reported" } });
    };
    if (op) await runInOperation(op, notify);
    else await notify();
    await audit(tx, {
      type: "booking.conflict.reported",
      entityType: "booking",
      entityId: fresh.id,
      actorUserId: input.actor.userId,
      actorRole: input.actor.role,
      payload: { conflictId: cf!.id, reason: input.reason, details: details ?? null, externalEventId: null, timeline: ["availability.verified", "booking.committed", "external.occupation"] },
    });
    c.events.push({ type: "calendar.updated", structureId: fresh.structureId, fieldId: fresh.fieldId });
    return { status: "applied" as const, conflictId: cf!.id };
  });
}
