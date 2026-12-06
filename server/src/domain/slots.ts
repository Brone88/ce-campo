/** Calendar primitives: effective slot state, slot_states upserts, check cancellation. docs/01 §3-4. */
import { and, eq, gt, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import type { SlotState } from "@cecampo/shared";
import { schema } from "../db/client";
import { queueReevaluate, queueSettle, type Ctx, type Tx } from "./tx";

const { bookings, externalEvents, slotStates, availabilityChecks, availabilityCheckFields, fields, searchOptions, searches } = schema;

export type SlotRow = typeof slotStates.$inferSelect;
export type CheckRow = typeof availabilityChecks.$inferSelect;
export type CheckFieldRow = typeof availabilityCheckFields.$inferSelect;
export type BookingRow = typeof bookings.$inferSelect;
export type ExternalEventRow = typeof externalEvents.$inferSelect;
export type OptionRow = typeof searchOptions.$inferSelect;
export type SearchRow = typeof searches.$inferSelect;

export const ACTIVE_BOOKING = ["BOOKED", "CONFLICT_REPORTED"] as const;
export const ACTIVE_SEARCH = ["SEARCHING", "OPTIONS_AVAILABLE"] as const;

/** `held`: the slot is blocked by a pending move request (`move_hold`): nothing can be committed on it, but searches are not told it is gone. */
export type SlotKind = "booked" | "external" | "closed" | "delegated" | "verified" | "checking" | "unknown" | "held";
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

/**
 * A booking OTHER than `exceptBookingId` on the field over [start,end): `overlappingBooking` also sees the booking being
 * moved itself, which would make a 30-minute shift on the same field look occupied.
 */
export async function otherActiveBooking(tx: Tx, fieldId: string, start: Date, end: Date, exceptBookingId: string) {
  const [b] = await tx
    .select()
    .from(bookings)
    .where(
      and(
        eq(bookings.fieldId, fieldId),
        inArray(bookings.status, [...ACTIVE_BOOKING]),
        lt(bookings.startAt, end),
        gt(bookings.endAt, start),
        ne(bookings.id, exceptBookingId),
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

/**
 * [start,end) e' coperto per intero dall'unione delle righe aperte (`VERIFIED_FREE`/`DELEGATED_FREE`) fra `rows`: le righe si
 * ordinano per inizio e si scorre tenendo il punto fin dove la copertura arriva. Pura.
 */
export function covers(rows: Pick<SlotRow, "state" | "startAt" | "endAt">[], start: Date, end: Date): boolean {
  const open = rows
    .filter((r) => r.state === "VERIFIED_FREE" || r.state === "DELEGATED_FREE")
    .sort((a, b) => +a.startAt - +b.startAt);
  let reach = +start;
  for (const r of open) {
    if (+r.startAt > reach) return false;
    if (+r.endAt > reach) reach = +r.endAt;
    if (reach >= +end) return true;
  }
  return reach >= +end;
}

/**
 * Le righe `rows` rendono aperto [start,end)? Una riga esatta chiusa o occupata no; altrimenti basta che le righe aperte lo
 * coprano per intero. E' la regola di `slotInfo`, condivisa col calendario (Trello #117). Pura.
 */
export function openByRows(rows: Pick<SlotRow, "state" | "startAt" | "endAt">[], start: Date, end: Date): boolean {
  const exact = rows.find((r) => +r.startAt === +start && +r.endAt === +end);
  if (exact?.state === "EXTERNAL_BUSY" || exact?.state === "CLOSED") return false;
  return covers(rows, start, end);
}

/** Effective state of the exact slot [start,end) given bookings, external events and slot_states. */
export async function slotInfo(tx: Tx, fieldId: string, start: Date, end: Date): Promise<SlotInfo> {
  const booking = await overlappingBooking(tx, fieldId, start, end);
  if (booking) return { kind: "booked", booking };
  const events = await overlappingEvents(tx, fieldId, start, end);
  // a closure wins, then a real external occupation; the block of a move request only holds the slot
  const closed = events.find((e) => e.kind === "closed");
  if (closed) return { kind: "closed", event: closed };
  const real = events.find((e) => e.source !== "move_hold");
  if (real) return { kind: "external", event: real };
  if (events[0]) return { kind: "held", event: events[0] };
  // un intervallo e' aperto quando le righe aperte che lo toccano lo coprono per intero (anche se nessuna e' esattamente lui)
  const overlapping = await overlappingSlotRows(tx, fieldId, start, end);
  const row = overlapping.find((r) => +r.startAt === +start && +r.endAt === +end);
  if (row?.state === "DELEGATED_FREE") return { kind: "delegated", row };
  if (row?.state === "VERIFIED_FREE") return { kind: "verified", row };
  if (row?.state === "EXTERNAL_BUSY") return { kind: "external", row };
  if (row?.state === "CLOSED") return { kind: "closed", row };
  if (covers(overlapping, start, end)) {
    return { kind: "verified", ...(row ? { row } : {}) };
  }
  const [live] = await tx
    .select({ check: availabilityChecks })
    .from(availabilityCheckFields)
    .innerJoin(availabilityChecks, eq(availabilityChecks.id, availabilityCheckFields.checkId))
    .where(
      and(
        eq(availabilityCheckFields.fieldId, fieldId),
        isNull(availabilityCheckFields.droppedAt),
        eq(availabilityChecks.startAt, start),
        eq(availabilityChecks.status, "CHECKING"),
      ),
    )
    .limit(1);
  const check = live?.check;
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

/**
 * Nessuna riga di `slot_states` e' piu' lunga di un giorno locale (25 ore al massimo): le righe si scrivono per slot (90'),
 * per l'intervallo di una verifica o per un pezzo di liberazione, che `openFreedInTx` taglia per giorno; i resti di un taglio
 * sono piu' corti. Con questo limite l'indice puo' tagliare da sotto la scansione.
 */
const MAX_ROW_MS = 26 * 3600_000;

/** Rows of slot_states whose interval overlaps [start,end). */
export async function overlappingSlotRows(tx: Tx, fieldId: string, start: Date, end: Date): Promise<SlotRow[]> {
  return tx
    .select()
    .from(slotStates)
    .where(
      and(
        eq(slotStates.fieldId, fieldId),
        gt(slotStates.startAt, new Date(+start - MAX_ROW_MS)),
        lt(slotStates.startAt, end),
        gt(slotStates.endAt, start),
      ),
    );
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

export interface LiveCandidate {
  fieldId: string;
  ord: number;
  name: string;
  slotVersion: number;
}

/**
 * Candidates of `check` that still count: not dropped, and whose slot is still the CHECKING row this check opened
 * (the version guard of docs/01 §4.8: any later write on the slot makes the candidate stale). Sorted by `ord`.
 */
export async function liveCandidates(tx: Tx, check: Pick<CheckRow, "id" | "startAt" | "endAt">): Promise<LiveCandidate[]> {
  return tx
    .select({
      fieldId: availabilityCheckFields.fieldId,
      ord: availabilityCheckFields.ord,
      slotVersion: availabilityCheckFields.slotVersion,
      name: fields.name,
    })
    .from(availabilityCheckFields)
    .innerJoin(fields, eq(fields.id, availabilityCheckFields.fieldId))
    .innerJoin(
      slotStates,
      and(
        eq(slotStates.fieldId, availabilityCheckFields.fieldId),
        eq(slotStates.startAt, check.startAt),
        eq(slotStates.endAt, check.endAt),
      ),
    )
    .where(
      and(
        eq(availabilityCheckFields.checkId, check.id),
        isNull(availabilityCheckFields.droppedAt),
        eq(slotStates.state, "CHECKING"),
        eq(slotStates.version, availabilityCheckFields.slotVersion),
      ),
    )
    .orderBy(availabilityCheckFields.ord);
}

/** Live candidates that at least one pending leg of an active search linked to the check is on. */
export async function wantedCandidates(
  tx: Tx,
  check: Pick<CheckRow, "id" | "startAt" | "endAt">,
  live?: LiveCandidate[],
): Promise<LiveCandidate[]> {
  const cands = live ?? (await liveCandidates(tx, check));
  if (cands.length === 0) return [];
  const legs = await tx
    .select({ fieldId: searchOptions.fieldId })
    .from(searchOptions)
    .innerJoin(searches, eq(searches.id, searchOptions.searchId))
    .where(and(eq(searchOptions.checkId, check.id), eq(searchOptions.state, "pending"), inArray(searches.status, [...ACTIVE_SEARCH])));
  const on = new Set(legs.map((l) => l.fieldId));
  return cands.filter((c) => on.has(c.fieldId));
}

/**
 * Put every candidate slot that is still this check's CHECKING row back to UNKNOWN. Guarded updates only
 * (`state='CHECKING' AND source_ref=checkId`): they never need the lock of the other candidates' fields.
 */
export async function resetCandidateSlots(tx: Tx, check: Pick<CheckRow, "id" | "startAt" | "endAt">): Promise<void> {
  await tx
    .update(slotStates)
    .set({ state: "UNKNOWN", updatedAt: new Date(), version: sql`${slotStates.version} + 1` })
    .where(
      and(
        eq(slotStates.state, "CHECKING"),
        eq(slotStates.sourceRef, check.id),
        eq(slotStates.startAt, check.startAt),
        eq(slotStates.endAt, check.endAt),
        inArray(
          slotStates.fieldId,
          tx.select({ id: availabilityCheckFields.fieldId }).from(availabilityCheckFields).where(eq(availabilityCheckFields.checkId, check.id)),
        ),
      ),
    );
}

/** Pending legs waiting on a cancelled check lose the link and are evaluated again after the commit. */
export async function releaseWaitingLegs(c: Ctx, checkIds: string[]): Promise<void> {
  if (checkIds.length === 0) return;
  const legs = await c.tx
    .update(searchOptions)
    .set({ checkId: null, slotVersion: null, updatedAt: new Date() })
    .where(and(inArray(searchOptions.checkId, checkIds), eq(searchOptions.state, "pending")))
    .returning({ searchId: searchOptions.searchId, structureId: searchOptions.structureId });
  for (const l of legs) queueReevaluate(c, l.searchId, l.structureId);
}

/**
 * A check ended (answered, cancelled, expired): every pending leg of an active search on the same (structure, format,
 * slot) is evaluated again after the commit, whether or not it was linked to the check (a leg on a field that never
 * became a candidate would otherwise stay pending for ever).
 */
export async function queueGroupsAt(c: Ctx, check: Pick<CheckRow, "structureId" | "footballType" | "startAt">): Promise<void> {
  const rows = await c.tx
    .selectDistinct({ searchId: searchOptions.searchId })
    .from(searchOptions)
    .innerJoin(searches, eq(searches.id, searchOptions.searchId))
    .innerJoin(fields, eq(fields.id, searchOptions.fieldId))
    .where(
      and(
        eq(searchOptions.structureId, check.structureId),
        eq(fields.footballType, check.footballType),
        eq(searchOptions.startAt, check.startAt),
        eq(searchOptions.state, "pending"),
        inArray(searches.status, [...ACTIVE_SEARCH]),
      ),
    );
  for (const r of rows) queueReevaluate(c, r.searchId, check.structureId);
}

/**
 * The slot of `fieldId` on [start,end) is no longer free to ask about: the field is dropped from the CHECKING checks
 * overlapping it (`exact`: only the checks of exactly that slot), and a check left with no candidate is cancelled
 * (late answers are `stale`, docs/01 §4.8). Pending legs on the dropped field lose their link. When the gestore
 * already said yes and the wanted fields shrink, the check is settled after the commit.
 * The dropped field's own slot row is not touched: callers set the new state. Returns the cancelled checks.
 */
export async function cancelChecks(
  c: Ctx,
  fieldId: string,
  start: Date,
  end: Date,
  why: string,
  opts: { exact?: boolean } = {},
): Promise<CheckRow[]> {
  const { tx } = c;
  const hit = await tx
    .select({ check: availabilityChecks })
    .from(availabilityCheckFields)
    .innerJoin(availabilityChecks, eq(availabilityChecks.id, availabilityCheckFields.checkId))
    .where(
      and(
        eq(availabilityCheckFields.fieldId, fieldId),
        isNull(availabilityCheckFields.droppedAt),
        eq(availabilityChecks.status, "CHECKING"),
        opts.exact
          ? and(eq(availabilityChecks.startAt, start), eq(availabilityChecks.endAt, end))
          : and(lt(availabilityChecks.startAt, end), gt(availabilityChecks.endAt, start)),
      ),
    );
  const cancelled: CheckRow[] = [];
  for (const { check } of hit) {
    // two transactions holding different field locks may drop their candidate at the same time: the check row
    // serializes them (always taken after the field locks, so no lock cycle) and each sees the other's drop
    const [locked] = await tx.select().from(availabilityChecks).where(eq(availabilityChecks.id, check.id)).for("update");
    if (!locked || locked.status !== "CHECKING") continue;
    await tx
      .update(availabilityCheckFields)
      .set({ droppedAt: new Date(), droppedReason: why })
      .where(and(eq(availabilityCheckFields.checkId, check.id), eq(availabilityCheckFields.fieldId, fieldId)));
    const legs = await tx
      .update(searchOptions)
      .set({ checkId: null, slotVersion: null, updatedAt: new Date() })
      .where(and(eq(searchOptions.checkId, check.id), eq(searchOptions.fieldId, fieldId), eq(searchOptions.state, "pending")))
      .returning({ searchId: searchOptions.searchId, structureId: searchOptions.structureId });
    for (const l of legs) queueReevaluate(c, l.searchId, l.structureId);
    const left = await tx
      .select({ f: availabilityCheckFields.fieldId })
      .from(availabilityCheckFields)
      .where(and(eq(availabilityCheckFields.checkId, check.id), isNull(availabilityCheckFields.droppedAt)))
      .limit(1);
    if (left.length > 0) {
      // il campo esce ma la verifica resta viva: chi la guarda (campanella, dialog in diretta) deve ricaricarla
      c.events.push({ type: "check.updated", structureId: locked.structureId, checkId: check.id });
      if (locked.yesAt) queueSettle(c, check.id);
      continue;
    }
    const [done] = await tx
      .update(availabilityChecks)
      .set({ status: "CANCELLED", reason: why })
      .where(and(eq(availabilityChecks.id, check.id), eq(availabilityChecks.status, "CHECKING")))
      .returning();
    if (!done) continue;
    await resetCandidateSlots(tx, done);
    await queueGroupsAt(c, done);
    c.events.push({ type: "check.updated", structureId: done.structureId, checkId: done.id });
    cancelled.push(done);
  }
  const ids = cancelled.map((x) => x.id);
  await cancelCheckOutbox(tx, ids, why);
  await releaseWaitingLegs(c, ids);
  return cancelled;
}

/** CHECKING checks no longer awaited by any pending option get cancelled (everyone lost/closed the slot). */
export async function cancelOrphanChecks(c: Ctx, fieldId: string, start: Date, end: Date): Promise<CheckRow[]> {
  const { tx } = c;
  const found = await tx
    .selectDistinct({ id: availabilityChecks.id })
    .from(availabilityCheckFields)
    .innerJoin(availabilityChecks, eq(availabilityChecks.id, availabilityCheckFields.checkId))
    .where(
      and(
        eq(availabilityCheckFields.fieldId, fieldId),
        eq(availabilityChecks.status, "CHECKING"),
        lt(availabilityChecks.startAt, end),
        gt(availabilityChecks.endAt, start),
      ),
    );
  const cancelled: CheckRow[] = [];
  for (const { id } of found) {
    const [locked] = await tx.select().from(availabilityChecks).where(eq(availabilityChecks.id, id)).for("update");
    if (!locked || locked.status !== "CHECKING") continue;
    const waiting = await tx
      .select({ id: searchOptions.id })
      .from(searchOptions)
      .innerJoin(searches, eq(searches.id, searchOptions.searchId))
      .where(
        and(
          eq(searchOptions.checkId, id),
          eq(searchOptions.state, "pending"),
          inArray(searches.status, [...ACTIVE_SEARCH]),
        ),
      )
      .limit(1);
    if (waiting.length > 0) {
      // a search left: with a yes pending, the wanted fields may have shrunk to one
      if (locked.yesAt) queueSettle(c, id);
      continue;
    }
    const [done] = await tx
      .update(availabilityChecks)
      .set({ status: "CANCELLED", reason: "no_waiting_search" })
      .where(and(eq(availabilityChecks.id, id), eq(availabilityChecks.status, "CHECKING")))
      .returning();
    if (!done) continue;
    await cancelCheckOutbox(tx, [id], "no_waiting_search");
    await resetCandidateSlots(tx, done);
    await queueGroupsAt(c, done);
    c.events.push({ type: "check.updated", structureId: done.structureId, checkId: done.id });
    cancelled.push(done);
  }
  return cancelled;
}

/** Close the availability_check operations of cancelled checks (post-commit helper input). */
export function checkIds(rows: CheckRow[]): string[] {
  return rows.map((r) => r.id);
}
