import { and, eq, inArray } from "drizzle-orm";
import { db, plus, schema } from "./helpers";

/**
 * Moves the slot of a check to `startAt` COHERENTLY, in one transaction: the check, the slot_states rows of its fields
 * (same state and version, so the candidates stay live), the search_options of the structure at that slot and the
 * searches they belong to. Moving only the check would leave no live candidate, and any refusal would pass for the
 * wrong reason (slot_version / field_unavailable) with nothing that could be booked or marked busy.
 *
 * It expects only ONE check for that structure and start (the options and slots are matched by structure and exact start).
 */
export async function moveCheckSlot(checkId: string, startAt: Date, endAt: Date = plus(startAt, 90)): Promise<void> {
  const { availabilityChecks, availabilityCheckFields, slotStates, searchOptions, searches } = schema;
  await db.transaction(async (tx) => {
    const [chk] = await tx.select().from(availabilityChecks).where(eq(availabilityChecks.id, checkId));
    if (!chk) throw new Error("no such check");
    const candidateFields = (await tx.select({ f: availabilityCheckFields.fieldId }).from(availabilityCheckFields).where(eq(availabilityCheckFields.checkId, checkId))).map((r) => r.f);
    const legs = await tx
      .select({ id: searchOptions.id, searchId: searchOptions.searchId, fieldId: searchOptions.fieldId })
      .from(searchOptions)
      .where(and(eq(searchOptions.structureId, chk.structureId), eq(searchOptions.startAt, chk.startAt)));
    const fieldIds = [...new Set([...candidateFields, ...legs.map((l) => l.fieldId)])];
    if (legs.length) {
      await tx.update(searchOptions).set({ startAt, endAt }).where(inArray(searchOptions.id, legs.map((l) => l.id)));
      await tx.update(searches).set({ startAt, endAt }).where(inArray(searches.id, [...new Set(legs.map((l) => l.searchId))]));
    }
    if (fieldIds.length) {
      await tx
        .update(slotStates)
        .set({ startAt, endAt })
        .where(and(inArray(slotStates.fieldId, fieldIds), eq(slotStates.startAt, chk.startAt), eq(slotStates.endAt, chk.endAt)));
    }
    await tx.update(availabilityChecks).set({ startAt, endAt }).where(eq(availabilityChecks.id, checkId));
  });
}
