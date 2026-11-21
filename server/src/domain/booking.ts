/** Booking release (a positive availability event: docs/01 §5 «booking released»). */
import { and, eq, gt, inArray, lt } from "drizzle-orm";
import { db, schema } from "../db/client";
import { canActOnStructure } from "./access";
import type { Actor, CommandResult } from "./commands";
import { evaluateOptionTx } from "./availability";
import { ACTIVE_SEARCH } from "./slots";
import { audit, lockField, runTx } from "./tx";

const { bookings, searchOptions, searches } = schema;

/**
 * Cancel an active booking (not part of the demo UI; used by tests, support and replacements).
 * Searches that lost the slot because of it get their options back and the slot is re-evaluated.
 */
export async function releaseBooking(bookingId: string, actor: Actor, reason = "released"): Promise<CommandResult> {
  const [b] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
  if (!b) return { status: "rejected", reason: "not_found" };
  if (!(await canActOnStructure(actor, b.structureId))) return { status: "rejected", reason: "forbidden" };
  const reopen: string[] = [];
  const res = await runTx(async (c) => {
    const { tx } = c;
    await lockField(tx, b.fieldId);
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
    const lost = await tx
      .select({ option: searchOptions, search: searches })
      .from(searchOptions)
      .innerJoin(searches, eq(searches.id, searchOptions.searchId))
      .where(
        and(
          eq(searchOptions.fieldId, b.fieldId),
          lt(searchOptions.startAt, b.endAt),
          gt(searchOptions.endAt, b.startAt),
          eq(searchOptions.state, "lost"),
          inArray(searches.status, [...ACTIVE_SEARCH]),
        ),
      );
    if (lost.length > 0) {
      await tx
        .update(searchOptions)
        .set({ state: "pending", checkId: null, slotVersion: null, updatedAt: new Date() })
        .where(inArray(searchOptions.id, lost.map((l) => l.option.id)));
      reopen.push(...lost.map((l) => l.option.id));
    }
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
