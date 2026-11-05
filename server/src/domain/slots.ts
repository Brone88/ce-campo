/** Calendar primitives: effective slot state, slot_states upserts, check cancellation. docs/01 §3-4. */
import { and, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import type { SlotState } from "@cecampo/shared";
import { schema } from "../db/client";
import type { Tx } from "./tx";

const { bookings, externalEvents, slotStates, availabilityChecks, searchOptions, searches } = schema;

export type SlotRow = typeof slotStates.$inferSelect;
export type CheckRow = typeof availabilityChecks.$inferSelect;
export type BookingRow = typeof bookings.$inferSelect;
export type ExternalEventRow = typeof externalEvents.$inferSelect;
export type OptionRow = typeof searchOptions.$inferSelect;
export type SearchRow = typeof searches.$inferSelect;

export const ACTIVE_BOOKING = ["BOOKED", "CONFLICT_REPORTED"] as const;
export const ACTIVE_SEARCH = ["SEARCHING", "OPTIONS_AVAILABLE"] as const;

export type SlotKind = "booked" | "external" | "closed" | "delegated" | "verified" | "checking" | "unknown";
export interface SlotInfo {
  kind: SlotKind;
  row?: SlotRow;
  check?: CheckRow;
  booking?: BookingRow;
  event?: ExternalEventRow;
}

export async function overlappingBooking(tx: Tx, fieldId: string, start: Date, end: Date) {
  const [b] = await tx
    .select()
    .from(bookings)
    .where(
      and(
        eq(bookings.fieldId, fieldId),
        inArray(bookings.status, [...ACTIVE_BOOKING]),
        lt(bookings.startAt, end),
        gt(bookings.endAt, start),
      ),
    )
    .limit(1);
  return b;
}

export async function overlappingEvents(tx: Tx, fieldId: string, start: Date, end: Date) {
  return tx
    .select()
    .from(externalEvents)
    .where(
      and(
        eq(externalEvents.fieldId, fieldId),
        isNull(externalEvents.releasedAt),
        lt(externalEvents.startAt, end),
        gt(externalEvents.endAt, start),
      ),
    );
}

export async function overlappingEvent(tx: Tx, fieldId: string, start: Date, end: Date) {
  const rows = await overlappingEvents(tx, fieldId, start, end);
  // a closure wins over a plain busy interval
  return rows.find((r) => r.kind === "closed") ?? rows[0];
}

/** Effective state of the exact slot [start,end) given bookings, external events and slot_states. */
export async function slotInfo(tx: Tx, fieldId: string, start: Date, end: Date): Promise<SlotInfo> {
  const booking = await overlappingBooking(tx, fieldId, start, end);
  if (booking) return { kind: "booked", booking };
  const event = await overlappingEvent(tx, fieldId, start, end);
  if (event) return { kind: event.kind === "closed" ? "closed" : "external", event };
  const [row] = await tx
    .select()
    .from(slotStates)
    .where(and(eq(slotStates.fieldId, fieldId), eq(slotStates.startAt, start), eq(slotStates.endAt, end)));
  if (row?.state === "DELEGATED_FREE") return { kind: "delegated", row };
  if (row?.state === "VERIFIED_FREE") return { kind: "verified", row };
  if (row?.state === "EXTERNAL_BUSY") return { kind: "external", row };
  if (row?.state === "CLOSED") return { kind: "closed", row };
  const [check] = await tx
    .select()
    .from(availabilityChecks)
    .where(
      and(
        eq(availabilityChecks.fieldId, fieldId),
        eq(availabilityChecks.startAt, start),
        eq(availabilityChecks.status, "CHECKING"),
      ),
    );
  if (check) return { kind: "checking", row, check };
  return { kind: "unknown", row };
}

/** Is the slot bookable right now according to the internal calendar only (docs/01 §5.2)? */
export function isBookable(info: SlotInfo): boolean {
  return info.kind === "delegated" || info.kind === "verified";
}

export async function upsertSlot(
  tx: Tx,
  fieldId: string,
  start: Date,
  end: Date,
  patch: { state: SlotState; source?: string; sourceRef?: string | null },
): Promise<SlotRow> {
  const now = new Date();
  const [row] = await tx
    .insert(slotStates)
    .values({
      fieldId,
      startAt: start,
      endAt: end,
      state: patch.state,
      source: patch.source ?? null,
      sourceRef: patch.sourceRef ?? null,
      declaredAt: now,
    })
    .onConflictDoUpdate({
      target: [slotStates.fieldId, slotStates.startAt, slotStates.endAt],
      set: {
        state: patch.state,
        source: patch.source ?? null,
        sourceRef: patch.sourceRef ?? null,
        declaredAt: now,
        updatedAt: now,
        version: sql`${slotStates.version} + 1`,
      },
    })
    .returning();
  return row!;
}

/** Rows of slot_states whose interval overlaps [start,end). */
export async function overlappingSlotRows(tx: Tx, fieldId: string, start: Date, end: Date): Promise<SlotRow[]> {
  return tx
    .select()
    .from(slotStates)
    .where(and(eq(slotStates.fieldId, fieldId), lt(slotStates.startAt, end), gt(slotStates.endAt, start)));
}

export async function setSlotRowState(tx: Tx, id: string, state: SlotState, source?: string, sourceRef?: string) {
  await tx
    .update(slotStates)
    .set({
      state,
      source: source ?? null,
      sourceRef: sourceRef ?? null,
      updatedAt: new Date(),
      version: sql`${slotStates.version} + 1`,
    })
    .where(eq(slotStates.id, id));
}

/** Withdraw undelivered outbox rows (request / fallback call) that belong to cancelled checks. */
export async function cancelCheckOutbox(tx: Tx, checkIds: string[], why: string) {
  if (checkIds.length === 0) return;
  await tx.execute(
    sql`update notifications_outbox set status = 'failed', last_error = ${"cancelled:" + why}
        where status = 'pending' and kind in ('check.request','check.fallback_call')
          and payload->>'checkId' in (${sql.join(
            checkIds.map((i) => sql`${i}`),
            sql`, `,
          )})`,
  );
}

/**
 * Cancel the CHECKING checks overlapping [start,end). Late answers to a cancelled check are
 * `stale` (docs/01 §4.8). Slot rows left in CHECKING are not touched: callers set the new state.
 */
export async function cancelChecks(tx: Tx, fieldId: string, start: Date, end: Date, why: string): Promise<CheckRow[]> {
  const cancelled = await tx
    .update(availabilityChecks)
    .set({ status: "CANCELLED", reason: why })
    .where(
      and(
        eq(availabilityChecks.fieldId, fieldId),
        eq(availabilityChecks.status, "CHECKING"),
        lt(availabilityChecks.startAt, end),
        gt(availabilityChecks.endAt, start),
      ),
    )
    .returning();
  await cancelCheckOutbox(
    tx,
    cancelled.map((c) => c.id),
    why,
  );
  return cancelled;
}

/** CHECKING checks no longer awaited by any pending option get cancelled (everyone lost/closed the slot). */
export async function cancelOrphanChecks(tx: Tx, fieldId: string, start: Date, end: Date): Promise<CheckRow[]> {
  const checks = await tx
    .select()
    .from(availabilityChecks)
    .where(
      and(
        eq(availabilityChecks.fieldId, fieldId),
        eq(availabilityChecks.status, "CHECKING"),
        lt(availabilityChecks.startAt, end),
        gt(availabilityChecks.endAt, start),
      ),
    );
  const cancelled: CheckRow[] = [];
  for (const c of checks) {
    const waiting = await tx
      .select({ id: searchOptions.id })
      .from(searchOptions)
      .innerJoin(searches, eq(searches.id, searchOptions.searchId))
      .where(
        and(
          eq(searchOptions.checkId, c.id),
          eq(searchOptions.state, "pending"),
          inArray(searches.status, [...ACTIVE_SEARCH]),
        ),
      )
      .limit(1);
    if (waiting.length > 0) continue;
    await tx
      .update(availabilityChecks)
      .set({ status: "CANCELLED", reason: "no_waiting_search" })
      .where(and(eq(availabilityChecks.id, c.id), eq(availabilityChecks.status, "CHECKING")));
    await cancelCheckOutbox(tx, [c.id], "no_waiting_search");
    await tx
      .update(slotStates)
      .set({ state: "UNKNOWN", updatedAt: new Date(), version: sql`${slotStates.version} + 1` })
      .where(
        and(
          eq(slotStates.fieldId, c.fieldId),
          eq(slotStates.startAt, c.startAt),
          eq(slotStates.endAt, c.endAt),
          eq(slotStates.state, "CHECKING"),
        ),
      );
    cancelled.push(c);
  }
  return cancelled;
}

/** Close the availability_check operations of cancelled checks (post-commit helper input). */
export function checkIds(rows: CheckRow[]): string[] {
  return rows.map((r) => r.id);
}
