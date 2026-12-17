/**
 * Calendar read model for the gestore (docs/03 §6): 7 display states, overlays. Two modes:
 *  - `cells` (default, Trello #123): one entry per half-hour cell aligned to :00/:30, state decided here;
 *  - `anchored` (Trello #117, D49): the anchored 90-minute grid, only for what the agent proposes to the gestore/player.
 */
import { and, asc, eq, gt, inArray, isNull, lt, or } from "drizzle-orm";
import type { SlotState } from "@cecampo/shared";
import { db, schema } from "../db/client";
import { domainConfig } from "./config";
import { anchoredGridForDay, dayBounds, loadAnchors } from "./grid";
import { MOVE_HOLD_SOURCE } from "./external";
import { ACTIVE_BOOKING, openByRows } from "./slots";
import { addDays, ceilHalfHour, floorHalfHour, HALF_HOUR_MS, isHalfHour, isoWeekday, localToUtc, overlaps, parseYMD, utcToLocal, ymd } from "./time";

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

export interface CalendarSlot {
  startAt: Date;
  endAt: Date;
  state: CalendarState;
  symbol: string;
  labelKey: string;
  /** Solo modo `anchored`: avanzo della griglia ancorata piu' corto di 90' (non si propone). Mai nelle celle. */
  remnant?: true;
  /** A verification is in progress (state is UNKNOWN until the answer). */
  checking: boolean;
  bookingId?: string;
  bookingCode?: string;
  bookingOrigin?: "cecampo" | "external";
  /** Orari veri della prenotazione mostrata (la cella e' una mezz'ora, la prenotazione puo' non essere allineata). */
  bookingStartAt?: Date;
  bookingEndAt?: Date;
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
  /** Orari di gioco della struttura (HH:MM): l'asse del giorno va da qui a qui. */
  openingTime: string;
  closingTime: string;
  slots: CalendarSlot[];
  bookings: Array<typeof bookings.$inferSelect>;
  externalEvents: Array<typeof externalEvents.$inferSelect>;
  /** Per id del blocco `move_hold`: la prenotazione della richiesta (join su `change_requests.hold_event_id`). */
  moveHolds: Record<string, { bookingId: string; requestedBy: "player" | "gestore" }>;
}

export type CalendarMode = "cells" | "anchored";

/** Celle da mezz'ora (o griglia ancorata, `mode: "anchored"`) + sovrapposizioni di `fieldId` fra gli istanti `from` (incluso) e `to` (escluso). */
export async function getCalendar(
  structureId: string,
  fieldId: string,
  from: Date,
  to: Date,
  now: Date = new Date(),
  mode: CalendarMode = "cells",
): Promise<CalendarView> {
  const [st] = await db.select().from(structures).where(eq(structures.id, structureId));
  if (!st) throw new Error("structure not found");
  const [f] = await db.select().from(fields).where(and(eq(fields.id, fieldId), eq(fields.structureId, structureId)));
  if (!f) throw new Error("field not in structure");
  const tz = st.timezone || domainConfig.timezone;

  const times = { openingTime: st.openingTime, closingTime: st.closingTime, timezone: tz };
  const [bs, evs, rows, checks, rawAnchors] = await Promise.all([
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
      .select({ startAt: availabilityChecks.startAt, endAt: availabilityChecks.endAt })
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
    // le ancore del giorno (solo per la griglia ancorata) si leggono una volta sola, con 26 ore di margine (un giorno locale puo' durare 25 ore)
    mode === "anchored" ? loadAnchors(db, fieldId, new Date(from.getTime() - 26 * 3600_000), new Date(to.getTime() + 26 * 3600_000)) : Promise.resolve([]),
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

  // griglia ancorata (solo agente): le ancore si allargano alla mezz'ora (inizio per difetto, fine per eccesso), cosi' gli slot che
  // seguono un'occupazione non allineata partono comunque alle :00/:30 e il giocatore li puo' prenotare (Trello #123)
  const anchors = rawAnchors.map((a) => ({ ...a, start: floorHalfHour(a.start, tz), end: ceilHalfHour(a.end, tz) }));
  const slots: CalendarSlot[] = [];
  const first = utcToLocal(from, tz);
  let day: { year: number; month: number; day: number } = { year: first.year, month: first.month, day: first.day };
  const last = utcToLocal(new Date(to.getTime() - 1), tz);
  const lastKey = ymd(last);
  /** Evento di un blocco di spostamento in attesa (non una chiusura). */
  const isHold = (e: (typeof evs)[number]) => e.source === MOVE_HOLD_SOURCE && e.kind !== "closed";
  for (let guard = 0; guard < 400; guard++) {
    if (mode === "anchored") {
      for (const g of anchoredGridForDay(day, times, anchors, now)) {
        if (!(g.start < to && g.end > from)) continue;
        // lo slot ancora porta la sua prenotazione; per gli altri (chiusure, blocchi, occupazione arrivata dopo che lo slot era passato) si sovrappone
        const booking = g.anchor?.bookingId ? bs.find((b) => b.id === g.anchor!.bookingId) : bs.find((b) => overlaps(g.start, g.end, b.startAt, b.endAt));
        const evsHere = evs.filter((e) => overlaps(g.start, g.end, e.startAt, e.endAt));
        const checking = checks.some((c) => c.startAt.getTime() === g.start.getTime() && c.endAt.getTime() === g.end.getTime());
        let state: CalendarState = "UNKNOWN";
        if (booking) state = booking.status === "CONFLICT_REPORTED" ? "CONFLICT_REPORTED" : "BOOKED";
        else if (evsHere.some((e) => e.kind === "closed")) state = "CLOSED";
        else if (evsHere.length > 0) state = "EXTERNAL_BUSY";
        // «Aperto» e' VERIFIED_FREE (anche una riga DELEGATED_FREE di prima della migrazione), per riga esatta o per copertura: stessa regola di `slotInfo`
        else if (openByRows(rows, g.start, g.end)) state = "VERIFIED_FREE";
        const label = CALENDAR_LABELS[state as Exclude<CalendarState, "CHECKING">];
        // due richieste con il blocco nello stesso slot: se ne segnala solo la prima (accettabile)
        const holdHere = state === "EXTERNAL_BUSY" && evsHere.every((e) => e.source === MOVE_HOLD_SOURCE) ? moveHolds[evsHere[0]!.id] : undefined;
        const movePending = booking ? pendingOf.get(booking.id) : undefined;
        // uno slot ancora e' allargato alla mezz'ora per costruire la griglia, ma si mostra con gli orari veri (dentro lo slot)
        let startAt = g.start;
        let endAt = g.end;
        if (g.anchor) {
          const real = [...(booking ? [booking] : []), ...evsHere.filter((e) => e.source !== MOVE_HOLD_SOURCE && e.kind !== "closed")];
          if (real.length > 0) {
            const lo = new Date(Math.min(...real.map((r) => +r.startAt)));
            const hi = new Date(Math.max(...real.map((r) => +r.endAt)));
            startAt = lo > g.start ? lo : g.start;
            endAt = hi < g.end ? hi : g.end;
          }
        }
        slots.push({
          startAt,
          endAt,
          state,
          symbol: label.symbol,
          labelKey: label.key,
          ...(g.remnant ? { remnant: true as const } : {}),
          checking: checking && state === "UNKNOWN",
          bookingId: booking?.id,
          bookingCode: booking?.code,
          bookingOrigin: booking?.origin,
          externalEventIds: evsHere.map((e) => e.id),
          ...(holdHere ? { moveHold: holdHere } : {}),
          ...(movePending ? { movePending } : {}),
        });
      }
    } else {
      // celle da mezz'ora: da apertura (per difetto) a chiusura (per eccesso), allargate a prenotazioni e occupazioni che escono dagli orari
      const dayStart = localToUtc(day.year, day.month, day.day, 0, 0, tz);
      const nextDay = addDays(day, 1);
      const dayEnd = localToUtc(nextDay.year, nextDay.month, nextDay.day, 0, 0, tz);
      const b = dayBounds(day, times);
      let lo: Date | null = b ? floorHalfHour(b.open, tz) : null;
      let hi: Date | null = b ? ceilHalfHour(b.close, tz) : null;
      const widen = (s: Date, e: Date) => {
        // la coda di qualcosa iniziato il giorno prima non allarga questo giorno
        if (s < dayStart) return;
        const cs = s;
        const ce = e > dayEnd ? dayEnd : e;
        if (cs >= ce) return;
        const f = floorHalfHour(cs, tz);
        const c = ceilHalfHour(ce, tz);
        if (!lo || f < lo) lo = f;
        if (!hi || c > hi) hi = c;
      };
      // le chiusure non allargano il giorno: fuori dagli orari di gioco non c'e' niente da mostrare ne' da selezionare
      for (const x of bs) widen(x.startAt, x.endAt);
      for (const e of evs) if (e.kind !== "closed") widen(e.startAt, e.endAt);
      if (lo && hi) {
        for (let t = lo; t < hi; t = new Date(t.getTime() + HALF_HOUR_MS)) {
          const cs = t;
          const ce = new Date(t.getTime() + HALF_HOUR_MS);
          if (!(cs < to && ce > from)) continue;
          const booking = bs.find((x) => overlaps(cs, ce, x.startAt, x.endAt));
          const evsHere = evs.filter((e) => overlaps(cs, ce, e.startAt, e.endAt));
          const holds = evsHere.filter(isHold);
          const closed = evsHere.filter((e) => e.kind === "closed");
          const external = evsHere.filter((e) => e.kind !== "closed" && !isHold(e));
          // precedenza: prenotazione (anche con problema) > spostamento in attesa > esterno > chiuso > disponibile > da verificare
          let state: CalendarState = "UNKNOWN";
          let ids: string[] = [];
          if (booking) state = booking.status === "CONFLICT_REPORTED" ? "CONFLICT_REPORTED" : "BOOKED";
          else if (holds.length > 0) [state, ids] = ["EXTERNAL_BUSY", holds.map((e) => e.id)];
          else if (external.length > 0) [state, ids] = ["EXTERNAL_BUSY", external.map((e) => e.id)];
          else if (closed.length > 0) [state, ids] = ["CLOSED", closed.map((e) => e.id)];
          // «Disponibile» solo se le righe aperte coprono tutta la mezz'ora (anche una riga DELEGATED_FREE di prima della migrazione)
          else if (openByRows(rows, cs, ce)) state = "VERIFIED_FREE";
          const label = CALENDAR_LABELS[state as Exclude<CalendarState, "CHECKING">];
          const holdHere = !booking && holds.length > 0 ? moveHolds[holds[0]!.id] : undefined;
          const movePending = booking ? pendingOf.get(booking.id) : undefined;
          slots.push({
            startAt: cs,
            endAt: ce,
            state,
            symbol: label.symbol,
            labelKey: label.key,
            checking: state === "UNKNOWN" && checks.some((c) => overlaps(cs, ce, c.startAt, c.endAt)),
            bookingId: booking?.id,
            bookingCode: booking?.code,
            bookingOrigin: booking?.origin,
            ...(booking ? { bookingStartAt: booking.startAt, bookingEndAt: booking.endAt } : {}),
            externalEventIds: ids,
            ...(holdHere ? { moveHold: holdHere } : {}),
            ...(movePending ? { movePending } : {}),
          });
        }
      }
    }
    if (ymd(day) >= lastKey) break;
    day = addDays(day, 1);
  }
  return { fieldId, structureId, timezone: tz, openingTime: st.openingTime, closingTime: st.closingTime, slots, bookings: bs, externalEvents: evs, moveHolds };
}

export interface FieldCalendar {
  field: { id: string; name: string; structureId: string };
  timezone: string;
  /** Only the anchored-grid slots (D49) overlapping [from, to), remnants left out, starting at :00 or :30: the edges may stick out. */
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
    const cal = await getCalendar(f.structureId, f.id, from, to, new Date(), "anchored");
    // il giocatore prenota solo con inizio alle :00 o alle :30 (Trello #123): uno slot libero (Disponibile o Da verificare) che inizia
    // altrove (dopo un'occupazione non allineata) non si propone, e non si arrotonda perche' i 90' dopo l'arrotondamento non sono verificati.
    // Prenotazioni, occupazioni e chiusure restano: sono lo stato vero del calendario.
    const proposable = (s: CalendarSlot) => s.bookingId || s.externalEventIds.length > 0 || s.state === "CLOSED" || isHalfHour(s.startAt, cal.timezone);
    out.push({ field: f, timezone: cal.timezone, slots: cal.slots.filter((s) => !s.remnant && s.startAt < to && s.endAt > from && proposable(s)) });
  }
  return out;
}

/** Stato di un inizio partita per il giocatore (D58): vedi `playerCalendar`. */
export type PlayerStartState = "available" | "unavailable";

export type PlayerCalendar =
  | { visible: false }
  | { visible: true; timezone: string; week: string; openingTime: string; closingTime: string; starts: Array<{ startAt: string; state: PlayerStartState }> };

const MATCH_CELLS = 3; // 90' = tre mezz'ore
const PLAYER_WEEKS_LOOKAHEAD = 4; // settimana corrente + 3 successive

/** Lunedi' (YYYY-MM-DD, ora locale di `tz`) della settimana che contiene `now`. */
export function currentMonday(now: Date, tz: string): string {
  const p = utcToLocal(now, tz);
  return ymd(addDays({ year: p.year, month: p.month, day: p.day }, -(isoWeekday(p) - 1)));
}

/**
 * Calendario di una struttura per formato, per il giocatore (Trello #129 e #149, D58 modificata da D67): per ogni giorno locale lun-dom
 * e ogni inizio a :00/:30 da apertura a chiusura-90', non passato, lo stato della finestra [inizio, inizio+90') sui soli campi attivi del formato:
 *  - `available`: almeno un campo ha le tre mezz'ore dichiarate libere (VERIFIED_FREE o DELEGATED_FREE, senza prenotazioni, occupazioni o chiusure);
 *  - `unavailable`: tutto il resto. Occupato e sconosciuto non si distinguono (privacy: l'attivita' degli altri giocatori e del gestore non si rivela).
 * Quale settimana: `week` (un lunedi', lo controlla la route) la dice esattamente; `firstAvailable` chiede la settimana del primo inizio
 * `available` entro 4 settimane dalla corrente (se nessuno, la corrente), calcolata con una sola lettura dell'intervallo; senza nessuno dei due, la corrente.
 * Nessun nome, codice o motivo di campo. `null` = struttura inesistente o non attiva.
 */
export async function playerCalendar(
  structureId: string,
  footballType: number,
  opts: { week?: string; firstAvailable?: boolean } = {},
  now: Date = new Date(),
): Promise<PlayerCalendar | null> {
  const ctx = await playerContext(structureId, footballType);
  if (!ctx) return null;
  if (!ctx.visible) return { visible: false };
  const { st, tz, times, fieldIds } = ctx;
  const base = { visible: true as const, timezone: tz, openingTime: st.openingTime, closingTime: st.closingTime };

  if (opts.week) return { ...base, week: opts.week, starts: await playerStarts(structureId, fieldIds, opts.week, 7, times, now) };
  const current = currentMonday(now, tz);
  if (!opts.firstAvailable) return { ...base, week: current, starts: await playerStarts(structureId, fieldIds, current, 7, times, now) };

  // una sola lettura di tutte le settimane: si sceglie la prima con un inizio disponibile e se ne tagliano gli inizi
  const all = await playerStarts(structureId, fieldIds, current, 7 * PLAYER_WEEKS_LOOKAHEAD, times, now);
  const hit = all.find((s) => s.state === "available");
  const week = hit ? currentMonday(new Date(hit.startAt), tz) : current;
  const monday = parseYMD(week);
  const next = addDays(monday, 7);
  const from = localToUtc(monday.year, monday.month, monday.day, 0, 0, tz).getTime();
  const to = localToUtc(next.year, next.month, next.day, 0, 0, tz).getTime();
  return { ...base, week, starts: all.filter((s) => { const t = Date.parse(s.startAt); return t >= from && t < to; }) };
}

/** Struttura e campi attivi del formato, per il calendario del giocatore. `null` = struttura inesistente o non attiva. */
async function playerContext(structureId: string, footballType: number) {
  const [st] = await db.select().from(structures).where(eq(structures.id, structureId));
  if (!st || st.status !== "active") return null;
  const tz = st.timezone || domainConfig.timezone;
  const fs = await db.select({ id: fields.id }).from(fields).where(and(eq(fields.structureId, structureId), eq(fields.status, "active"), eq(fields.footballType, footballType as 5)));
  return { st, tz, visible: st.playerCalendarVisible, times: { openingTime: st.openingTime, closingTime: st.closingTime, timezone: tz }, fieldIds: fs.map((f) => f.id) };
}

/** Gli inizi di `days` giorni locali a partire da `firstDay` (YYYY-MM-DD) con il loro stato per il giocatore: una lettura del calendario per campo. */
async function playerStarts(
  structureId: string,
  fieldIds: string[],
  firstDay: string,
  days: number,
  times: { openingTime: string; closingTime: string; timezone: string },
  now: Date,
): Promise<Array<{ startAt: string; state: PlayerStartState }>> {
  if (fieldIds.length === 0) return [];
  const tz = times.timezone;
  const d0 = parseYMD(firstDay);
  const dN = addDays(d0, days);
  const rangeStart = localToUtc(d0.year, d0.month, d0.day, 0, 0, tz);
  const rangeEnd = localToUtc(dN.year, dN.month, dN.day, 0, 0, tz);
  const perField = await Promise.all(
    fieldIds.map(async (fieldId) => {
      const cal = await getCalendar(structureId, fieldId, rangeStart, rangeEnd, now, "cells");
      return new Map(cal.slots.map((c) => [c.startAt.getTime(), c.state] as const));
    }),
  );

  const starts: Array<{ startAt: string; state: PlayerStartState }> = [];
  for (let i = 0; i < days; i++) {
    const b = dayBounds(addDays(d0, i), times);
    if (!b) continue;
    for (let t = b.open.getTime(); t + MATCH_CELLS * HALF_HOUR_MS <= b.close.getTime(); t += HALF_HOUR_MS) {
      if (t <= now.getTime()) continue;
      const free = perField.some((cells) => Array.from({ length: MATCH_CELLS }, (_, k) => cells.get(t + k * HALF_HOUR_MS)).every((c) => c === "VERIFIED_FREE" || c === "DELEGATED_FREE"));
      starts.push({ startAt: new Date(t).toISOString(), state: free ? "available" : "unavailable" });
    }
  }
  return starts;
}

/**
 * Il giocatore puo' prenotare questo inizio (D67)? E' `available` nel suo calendario: stessa regola e stessa griglia
 * (inizi a :00/:30 da apertura a chiusura-90', non passati), calcolate sul solo giorno locale dell'inizio.
 */
export async function isPlayerStartAvailable(structureId: string, footballType: number, startAt: Date, now: Date = new Date()): Promise<boolean> {
  const ctx = await playerContext(structureId, footballType);
  if (!ctx) return false;
  const day = utcToLocal(startAt, ctx.tz);
  const starts = await playerStarts(structureId, ctx.fieldIds, ymd({ year: day.year, month: day.month, day: day.day }), 1, ctx.times, now);
  return starts.some((s) => s.state === "available" && Date.parse(s.startAt) === startAt.getTime());
}
