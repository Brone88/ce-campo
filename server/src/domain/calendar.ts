/** Calendar read model for the gestore (docs/03 §6): 90-minute grid, 7 display states, overlays. */
import { and, asc, eq, gt, inArray, isNull, lt, or } from "drizzle-orm";
import type { SlotState } from "@cecampo/shared";
import { db, schema } from "../db/client";
import { SLOT_MINUTES, domainConfig } from "./config";
import { MOVE_HOLD_SOURCE } from "./external";
import { ACTIVE_BOOKING, covers } from "./slots";
import { addDays, addMinutes, isoWeekday, localToUtc, overlaps, parseHHMM, utcToLocal, ymd } from "./time";

const { structures, bookings, externalEvents, slotStates, availabilityChecks, availabilityCheckFields, fields, changeRequests } = schema;

/** Display state: the 7 states of the table plus overlays (CONFLICT_REPORTED / BOOKED win over the rest). */
export type CalendarState = SlotState | "BOOKED" | "CONFLICT_REPORTED";

export const CALENDAR_LABELS: Record<Exclude<CalendarState, "CHECKING">, { symbol: string; key: string }> = {
  UNKNOWN: { symbol: "…", key: "to_verify" },
  VERIFIED_FREE: { symbol: "✓", key: "verified" },
  DELEGATED_FREE: { symbol: "✦", key: "delegated" },
  BOOKED: { symbol: "●", key: "cecampo" },
  EXTERNAL_BUSY: { symbol: "↗", key: "external" },
  CLOSED: { symbol: "×", key: "closed" },
  CONFLICT_REPORTED: { symbol: "!", key: "conflict" },
};

export interface GridSlot {
  start: Date;
  end: Date;
}

/** 90-minute slots from opening to closing (default 14:00-23:00) for one local calendar day. */
export function gridForDay(
  day: { year: number; month: number; day: number },
  openingTime = "14:00",
  closingTime = "23:00",
  tz: string = domainConfig.timezone,
): GridSlot[] {
  const o = parseHHMM(openingTime);
  const cl = parseHHMM(closingTime);
  const closeUtc = localToUtc(day.year, day.month, day.day, cl.hour, cl.minute, tz);
  const out: GridSlot[] = [];
  let start = localToUtc(day.year, day.month, day.day, o.hour, o.minute, tz);
  while (addMinutes(start, SLOT_MINUTES) <= closeUtc) {
    const end = addMinutes(start, SLOT_MINUTES);
    out.push({ start, end });
    start = end;
  }
  return out;
}

export interface CalendarSlot {
  startAt: Date;
  endAt: Date;
  state: CalendarState;
  symbol: string;
  labelKey: string;
  /** A verification is in progress (state is UNKNOWN until the answer). */
  checking: boolean;
  bookingId?: string;
  bookingCode?: string;
  bookingOrigin?: "cecampo" | "external";
  externalEventIds: string[];
  /**
   * Slot bloccato SOLO da blocchi di spostamento in attesa (Trello #108): lo stato resta EXTERNAL_BUSY, la prenotazione e' quella da
   * spostare. Mai se c'e' anche una prenotazione, una chiusura o un'occupazione vera (precedenza prenotazione > chiuso > esterno > blocco).
   */
  moveHold?: { bookingId: string; requestedBy: "player" | "gestore" };
  /** Slot prenotato la cui prenotazione ha una richiesta di spostamento in attesa, e chi l'ha fatta. */
  movePending?: "player" | "gestore";
}

export interface CalendarView {
  fieldId: string;
  structureId: string;
  timezone: string;
  slots: CalendarSlot[];
  bookings: Array<typeof bookings.$inferSelect>;
  externalEvents: Array<typeof externalEvents.$inferSelect>;
  /** Per id del blocco `move_hold`: la prenotazione della richiesta (join su `change_requests.hold_event_id`). */
  moveHolds: Record<string, { bookingId: string; requestedBy: "player" | "gestore" }>;
}

/** Grid + overlays for `fieldId` between the instants `from` (inclusive) and `to` (exclusive). */
export async function getCalendar(structureId: string, fieldId: string, from: Date, to: Date): Promise<CalendarView> {
  const [st] = await db.select().from(structures).where(eq(structures.id, structureId));
  if (!st) throw new Error("structure not found");
  const [f] = await db.select().from(fields).where(and(eq(fields.id, fieldId), eq(fields.structureId, structureId)));
  if (!f) throw new Error("field not in structure");
  const tz = st.timezone || domainConfig.timezone;

  const [bs, evs, rows, checks] = await Promise.all([
    db
      .select()
      .from(bookings)
      .where(
        and(
          eq(bookings.fieldId, fieldId),
          inArray(bookings.status, [...ACTIVE_BOOKING]),
          lt(bookings.startAt, to),
          gt(bookings.endAt, from),
        ),
      )
      .orderBy(asc(bookings.startAt)),
    db
      .select()
      .from(externalEvents)
      .where(
        and(
          eq(externalEvents.fieldId, fieldId),
          isNull(externalEvents.releasedAt),
          lt(externalEvents.startAt, to),
          gt(externalEvents.endAt, from),
        ),
      )
      .orderBy(asc(externalEvents.startAt)),
    db
      .select()
      .from(slotStates)
      .where(and(eq(slotStates.fieldId, fieldId), lt(slotStates.startAt, to), gt(slotStates.endAt, from))),
    db
      .select({ startAt: availabilityChecks.startAt })
      .from(availabilityCheckFields)
      .innerJoin(availabilityChecks, eq(availabilityChecks.id, availabilityCheckFields.checkId))
      .where(
        and(
          eq(availabilityCheckFields.fieldId, fieldId),
          isNull(availabilityCheckFields.droppedAt),
          eq(availabilityChecks.status, "CHECKING"),
          lt(availabilityChecks.startAt, to),
          gt(availabilityChecks.endAt, from),
        ),
      ),
  ]);

  // blocchi di spostamento (id → richiesta) e prenotazioni con una richiesta in attesa
  const holdIds = evs.filter((e) => e.source === MOVE_HOLD_SOURCE).map((e) => e.id);
  const bookingIds = bs.map((b) => b.id);
  const reqRows =
    holdIds.length || bookingIds.length
      ? await db
          .select({ bookingId: changeRequests.bookingId, requestedBy: changeRequests.requestedBy, status: changeRequests.status, holdEventId: changeRequests.holdEventId })
          .from(changeRequests)
          .where(
            or(
              holdIds.length ? inArray(changeRequests.holdEventId, holdIds) : undefined,
              bookingIds.length ? and(inArray(changeRequests.bookingId, bookingIds), eq(changeRequests.status, "pending")) : undefined,
            ),
          )
      : [];
  const moveHolds: CalendarView["moveHolds"] = {};
  for (const r of reqRows) if (r.holdEventId && holdIds.includes(r.holdEventId)) moveHolds[r.holdEventId] = { bookingId: r.bookingId, requestedBy: r.requestedBy };
  const pendingOf = new Map(reqRows.filter((r) => r.status === "pending").map((r) => [r.bookingId, r.requestedBy] as const));

  const slots: CalendarSlot[] = [];
  const first = utcToLocal(from, tz);
  let day: { year: number; month: number; day: number } = { year: first.year, month: first.month, day: first.day };
  const last = utcToLocal(new Date(to.getTime() - 1), tz);
  const lastKey = ymd(last);
  for (let guard = 0; guard < 400; guard++) {
    for (const g of gridForDay(day, st.openingTime, st.closingTime, tz)) {
      if (!(g.start < to && g.end > from)) continue;
      const booking = bs.find((b) => overlaps(g.start, g.end, b.startAt, b.endAt));
      const evsHere = evs.filter((e) => overlaps(g.start, g.end, e.startAt, e.endAt));
      const row = rows.find((r) => r.startAt.getTime() === g.start.getTime() && r.endAt.getTime() === g.end.getTime());
      const checking = checks.some((c) => c.startAt.getTime() === g.start.getTime());
      let state: CalendarState = "UNKNOWN";
      if (booking) state = booking.status === "CONFLICT_REPORTED" ? "CONFLICT_REPORTED" : "BOOKED";
      else if (evsHere.some((e) => e.kind === "closed")) state = "CLOSED";
      else if (evsHere.length > 0) state = "EXTERNAL_BUSY";
      // «Aperto» è VERIFIED_FREE: una riga DELEGATED_FREE di prima della migrazione si legge come aperta
      else if (row?.state === "DELEGATED_FREE" || row?.state === "VERIFIED_FREE") state = "VERIFIED_FREE";
      // aperto anche per copertura: le righe aperte che si toccano coprono lo slot per intero (stessa regola di `slotInfo`)
      else if (row?.state !== "EXTERNAL_BUSY" && row?.state !== "CLOSED" && covers(rows, g.start, g.end)) state = "VERIFIED_FREE";
      const label = CALENDAR_LABELS[state as Exclude<CalendarState, "CHECKING">];
      // due richieste con il blocco nello stesso slot: se ne segnala solo la prima (accettabile)
      const holdHere = state === "EXTERNAL_BUSY" && evsHere.every((e) => e.source === MOVE_HOLD_SOURCE) ? moveHolds[evsHere[0]!.id] : undefined;
      const movePending = booking ? pendingOf.get(booking.id) : undefined;
      slots.push({
        startAt: g.start,
        endAt: g.end,
        state,
        symbol: label.symbol,
        labelKey: label.key,
        checking: checking && state === "UNKNOWN",
        bookingId: booking?.id,
        bookingCode: booking?.code,
        bookingOrigin: booking?.origin,
        externalEventIds: evsHere.map((e) => e.id),
        ...(holdHere ? { moveHold: holdHere } : {}),
        ...(movePending ? { movePending } : {}),
      });
    }
    if (ymd(day) >= lastKey) break;
    day = addDays(day, 1);
  }
  void isoWeekday;
  return { fieldId, structureId, timezone: tz, slots, bookings: bs, externalEvents: evs, moveHolds };
}

export interface FieldCalendar {
  field: { id: string; name: string; structureId: string };
  timezone: string;
  /** Only the grid slots overlapping [from, to): the grid is 90 minutes, so the edges may stick out. */
  slots: CalendarSlot[];
}

/**
 * ONE read of the calendar for a set of fields (chat `free_slots_query` and the voice `get-calendar` tool):
 * per field, the slots overlapping [from, to) with their display state. `rangeOf` lets a caller give each field
 * its own range (voice: each structure has its own timezone); chat passes the same range for all.
 */
export async function fieldsCalendar(
  fs: Array<{ id: string; name: string; structureId: string }>,
  rangeOf: (f: { id: string; name: string; structureId: string }) => { from: Date; to: Date },
): Promise<FieldCalendar[]> {
  const out: FieldCalendar[] = [];
  for (const f of fs) {
    const { from, to } = rangeOf(f);
    const cal = await getCalendar(f.structureId, f.id, from, to);
    out.push({ field: f, timezone: cal.timezone, slots: cal.slots.filter((s) => s.startAt < to && s.endAt > from) });
  }
  return out;
}
