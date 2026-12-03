/**
 * Stato degli slot in un posto solo (Trello #103): «Aperto» e' `VERIFIED_FREE`. Una prenotazione non consuma lo slot aperto
 * della griglia, una cancellazione o uno spostamento accettato lo riaprono, la liberazione di un'occupazione lo apre solo
 * se il gestore lo chiede. Ogni funzione prende il `Ctx` del chiamante e ESIGE il lock del campo gia' preso.
 * Importa solo slots, calendar, time, tx e lo schema: niente external/arbitration/availability (cicli).
 */
import { and, eq, gt, inArray, isNull, lt, ne } from "drizzle-orm";
import type { SlotState } from "@cecampo/shared";
import { schema } from "../db/client";
import { gridForDay, type GridSlot } from "./calendar";
import {
  ACTIVE_SEARCH,
  cancelChecks,
  cancelOrphanChecks,
  overlappingEvents,
  overlappingSlotRows,
  setSlotRowState,
  slotInfo,
  upsertSlot,
  type ExternalEventRow,
} from "./slots";
import { addDays, utcToLocal, ymd } from "./time";
import type { Ctx, Tx } from "./tx";

const { fields, structures, searchOptions, searches } = schema;

/** Evento `external_events.source` del blocco di una richiesta di spostamento (stesso valore di external.ts, senza importarlo). */
const HOLD_SOURCE = "move_hold";

export interface GridTimes {
  openingTime: string;
  closingTime: string;
  timezone: string;
}

/** Orari di gioco e fuso della struttura del campo. */
export async function gridTimesOf(tx: Tx, fieldId: string): Promise<GridTimes> {
  const [st] = await tx
    .select({ openingTime: structures.openingTime, closingTime: structures.closingTime, timezone: structures.timezone })
    .from(fields)
    .innerJoin(structures, eq(structures.id, fields.structureId))
    .where(eq(fields.id, fieldId));
  if (!st) throw new Error("field not found");
  return st;
}

/** [start,end) e' esattamente uno slot della griglia del giorno locale di `start`. */
export function isGridSlot(st: GridTimes, start: Date, end: Date): boolean {
  const d = utcToLocal(start, st.timezone);
  return gridForDay({ year: d.year, month: d.month, day: d.day }, st.openingTime, st.closingTime, st.timezone).some(
    (g) => g.start.getTime() === start.getTime() && g.end.getTime() === end.getTime(),
  );
}

/** Slot della griglia interamente dentro [from,to). */
export function gridSlotsWithin(st: GridTimes, from: Date, to: Date): GridSlot[] {
  const out: GridSlot[] = [];
  const f = utcToLocal(new Date(from.getTime() - 24 * 3600_000), st.timezone);
  let day = { year: f.year, month: f.month, day: f.day };
  const lastKey = ymd(utcToLocal(new Date(to.getTime() + 24 * 3600_000), st.timezone));
  for (let guard = 0; guard < 800 && ymd(day) <= lastKey; guard++) {
    for (const g of gridForDay(day, st.openingTime, st.closingTime, st.timezone)) {
      if (g.start >= from && g.end <= to) out.push(g);
    }
    day = addDays(day, 1);
  }
  return out;
}

export const isOpenState = (s: SlotState): boolean => s === "VERIFIED_FREE" || s === "DELEGATED_FREE";

/**
 * Righe di slot dopo una prenotazione su [start,end). Uno slot aperto della griglia resta aperto (versione +1: `liveCandidates`
 * si fida della versione); un «Si'» fuori griglia consuma la sua riga esatta; una verifica in corso torna `UNKNOWN`.
 */
export async function consumeOnBooking(c: Ctx, p: { fieldId: string; start: Date; end: Date; bookingId: string }): Promise<void> {
  const { tx } = c;
  const st = await gridTimesOf(tx, p.fieldId);
  for (const row of await overlappingSlotRows(tx, p.fieldId, p.start, p.end)) {
    if (row.state === "CHECKING") {
      await setSlotRowState(tx, row.id, "UNKNOWN", "booking", p.bookingId);
    } else if (isOpenState(row.state) && !isGridSlot(st, row.startAt, row.endAt)) {
      await setSlotRowState(tx, row.id, "UNKNOWN", "booking", p.bookingId);
    } else {
      await setSlotRowState(tx, row.id, row.state, row.source ?? undefined, row.sourceRef ?? undefined);
    }
  }
}

/**
 * Gli slot della griglia interamente dentro [from,to), futuri, senza prenotazione attiva ne' evento reale, diventano
 * `VERIFIED_FREE`. Ritorna quelli aperti e non trattenuti (il blocco di uno spostamento in attesa li maschera: si scrive la
 * riga, ma nessuno li arbitra). Una riga gia' aperta resta com'e' e viene ritornata.
 */
export async function openFreedInTx(
  c: Ctx,
  p: { fieldId: string; from: Date; to: Date; source: string; sourceRef?: string; now?: Date },
): Promise<GridSlot[]> {
  const { tx } = c;
  const now = p.now ?? new Date();
  const st = await gridTimesOf(tx, p.fieldId);
  const opened: GridSlot[] = [];
  for (const g of gridSlotsWithin(st, p.from, p.to)) {
    if (g.start.getTime() <= now.getTime()) continue;
    const info = await slotInfo(tx, p.fieldId, g.start, g.end);
    if (info.kind === "booked" || info.kind === "closed" || info.kind === "external") continue;
    if (info.kind === "verified" || info.kind === "delegated") {
      opened.push(g);
      continue;
    }
    if (info.kind === "held") {
      await upsertSlot(tx, p.fieldId, g.start, g.end, { state: "VERIFIED_FREE", source: p.source, sourceRef: p.sourceRef });
      continue;
    }
    // una verifica aperta di esattamente questo slot e' superflua: il campo esce dalla verifica
    const gone = await cancelChecks(c, p.fieldId, g.start, g.end, "opened", { exact: true });
    gone.push(...(await cancelOrphanChecks(c, p.fieldId, g.start, g.end)));
    if (gone.length > 0) {
      const ids = gone.map((x) => x.id);
      c.after.push(async () => {
        const { closeCheckOps } = await import("./arbitration");
        await closeCheckOps(ids);
      });
    }
    await upsertSlot(tx, p.fieldId, g.start, g.end, { state: "VERIFIED_FREE", source: p.source, sourceRef: p.sourceRef });
    opened.push(g);
  }
  return opened;
}

/**
 * Righe di slot dopo la liberazione dell'evento reale `ev` (gia' marcato rilasciato): le righe `EXTERNAL_BUSY`/`CLOSED` che lo
 * sovrapponevano seguono gli eventi rimasti (la chiusura vince), altrimenti `UNKNOWN`. Con `open` gli slot della griglia
 * liberati per intero diventano aperti; quelli coperti solo in parte restano `UNKNOWN`. Mai `DELEGATED_FREE`.
 */
export async function rowsAfterRelease(c: Ctx, ev: ExternalEventRow, opts: { open?: boolean; now?: Date }): Promise<GridSlot[]> {
  const { tx } = c;
  for (const row of await overlappingSlotRows(tx, ev.fieldId, ev.startAt, ev.endAt)) {
    if (row.state !== "EXTERNAL_BUSY" && row.state !== "CLOSED") continue;
    const remaining = (await overlappingEvents(tx, ev.fieldId, row.startAt, row.endAt)).filter((r) => r.source !== HOLD_SOURCE);
    if (remaining.length > 0) {
      const kind = remaining.some((r) => r.kind === "closed") ? "CLOSED" : "EXTERNAL_BUSY";
      if (kind !== row.state) await setSlotRowState(tx, row.id, kind, "external_event", remaining[0]!.id);
      continue;
    }
    await setSlotRowState(tx, row.id, "UNKNOWN", "external_event_released", ev.id);
  }
  if (!opts.open) return [];
  return openFreedInTx(c, { fieldId: ev.fieldId, from: ev.startAt, to: ev.endAt, source: "external_event_released", sourceRef: ev.id, now: opts.now });
}

/**
 * Le opzioni `lost` / `external` / `unavailable` di ricerche attive sotto [from,to), non rifiutate, il cui slot ora e' libero,
 * tornano `pending`. Non valuta niente: il chiamante lancia `evaluateOptionTx` dopo il commit, una volta sola.
 */
export async function reopenOptionsInTx(
  c: Ctx,
  p: { fieldId: string; from: Date; to: Date; exceptUserId?: string },
): Promise<string[]> {
  const { tx } = c;
  const cands = await tx
    .select({ option: searchOptions })
    .from(searchOptions)
    .innerJoin(searches, eq(searches.id, searchOptions.searchId))
    .where(
      and(
        eq(searchOptions.fieldId, p.fieldId),
        lt(searchOptions.startAt, p.to),
        gt(searchOptions.endAt, p.from),
        inArray(searchOptions.state, ["lost", "external", "unavailable"]),
        isNull(searchOptions.declinedAt),
        inArray(searches.status, [...ACTIVE_SEARCH]),
        ...(p.exceptUserId ? [ne(searches.userId, p.exceptUserId)] : []),
      ),
    );
  const free: string[] = [];
  for (const { option } of cands) {
    const info = await slotInfo(tx, p.fieldId, option.startAt, option.endAt);
    if (info.kind === "booked" || info.kind === "external" || info.kind === "closed" || info.kind === "held") continue;
    free.push(option.id);
  }
  if (free.length === 0) return [];
  await tx
    .update(searchOptions)
    .set({ state: "pending", checkId: null, slotVersion: null, updatedAt: new Date() })
    .where(inArray(searchOptions.id, free));
  return free;
}
