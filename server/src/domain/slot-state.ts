/**
 * Stato degli slot in un posto solo (Trello #103): «Aperto» e' `VERIFIED_FREE`. Una prenotazione non consuma lo slot aperto
 * della griglia, una cancellazione o uno spostamento accettato lo riaprono, la liberazione di un'occupazione lo apre solo
 * se il gestore lo chiede. Ogni funzione prende il `Ctx` del chiamante e ESIGE il lock del campo gia' preso.
 * Importa solo slots, calendar, time, tx e lo schema: niente external/arbitration/availability (cicli).
 */
import { and, eq, gt, inArray, isNull, lt, ne } from "drizzle-orm";
import type { SlotState } from "@cecampo/shared";
import { schema } from "../db/client";
import { dayBounds, gridTimesOf, type GridTimes } from "./grid";
import {
  ACTIVE_BOOKING,
  ACTIVE_SEARCH,
  cancelChecks,
  cancelOrphanChecks,
  overlappingEvents,
  overlappingSlotRows,
  setSlotRowState,
  slotInfo,
  upsertSlot,
  type ExternalEventRow,
  type SlotRow,
} from "./slots";
import { addDays, utcToLocal, ymd } from "./time";
import type { Ctx } from "./tx";

const { bookings, availabilityChecks, availabilityCheckFields, searchOptions, searches } = schema;

/** Evento `external_events.source` del blocco di una richiesta di spostamento (stesso valore di external.ts, senza importarlo). */
const HOLD_SOURCE = "move_hold";

export { gridTimesOf, type GridTimes };

export const isOpenState = (s: SlotState): boolean => s === "VERIFIED_FREE" || s === "DELEGATED_FREE";

/**
 * Righe di slot dopo una prenotazione su [start,end). Una prenotazione non consuma mai una riga aperta (`VERIFIED_FREE` /
 * `DELEGATED_FREE`, qualunque origine): resta aperta, con la versione +1 (`liveCandidates` si fida della versione). Solo una verifica
 * in corso (`CHECKING`) torna `UNKNOWN`. Trello #123: sostituisce la regola D49 del «Si'» fuori griglia che si consumava.
 */
export async function consumeOnBooking(c: Ctx, p: { fieldId: string; start: Date; end: Date; bookingId: string }): Promise<void> {
  const { tx } = c;
  for (const row of await overlappingSlotRows(tx, p.fieldId, p.start, p.end)) {
    if (row.state === "CHECKING") await setSlotRowState(tx, row.id, "UNKNOWN", "booking", p.bookingId);
    else await setSlotRowState(tx, row.id, row.state, row.source ?? undefined, row.sourceRef ?? undefined);
  }
}

export interface Range {
  from: Date;
  to: Date;
}

/** `a` meno i tagli `cuts` (tutti intervalli [from,to)). */
function minusRanges(a: Range[], cuts: Range[]): Range[] {
  let out = a;
  for (const cut of cuts) {
    out = out.flatMap((r) => {
      if (cut.to <= r.from || cut.from >= r.to) return [r];
      const parts: Range[] = [];
      if (cut.from > r.from) parts.push({ from: r.from, to: cut.from });
      if (cut.to < r.to) parts.push({ from: cut.to, to: r.to });
      return parts;
    });
  }
  return out;
}

/** [from,to) ristretto a ogni giorno locale fra apertura e chiusura e al futuro (da `now` in poi): un pezzo per giorno. */
export async function clampToOpening(q: Parameters<typeof gridTimesOf>[0], fieldId: string, fromAt: Date, toAt: Date, now: Date): Promise<Range[]> {
  const st = await gridTimesOf(q, fieldId);
  const pieces: Range[] = [];
  const f = utcToLocal(fromAt, st.timezone);
  let day = { year: f.year, month: f.month, day: f.day };
  const lastKey = ymd(utcToLocal(new Date(+toAt - 1), st.timezone));
  for (let guard = 0; guard < 800 && ymd(day) <= lastKey; guard++) {
    const b = dayBounds(day, st);
    if (b) {
      let from = b.open > fromAt ? b.open : fromAt;
      if (from < now) from = now;
      const to = b.close < toAt ? b.close : toAt;
      if (from < to) pieces.push({ from, to });
    }
    day = addDays(day, 1);
  }
  return pieces;
}

/**
 * Libera [from,to) del campo: per ogni giorno locale la parte dentro apertura e chiusura, senza cio' che e' gia' passato, meno
 * prenotazioni attive, occupazioni reali e chiusure, diventa UNA riga `VERIFIED_FREE` esatta (il blocco di uno spostamento
 * in attesa maschera ma non toglie: la riga si scrive e nessuno la arbitra). Le righe vicine e la nuova si saldano per copertura
 * (`slotInfo`); le verifiche in corso che la copertura rende superflue vengono annullate. Ritorna i pezzi scritti e gli slot
 * della griglia ancorata nuova, futuri e non avanzi, che toccano [from,to) e che ora sono aperti (anche per copertura con le righe vicine).
 */
export async function openFreedInTx(
  c: Ctx,
  p: { fieldId: string; from: Date; to: Date; source: string; sourceRef?: string; now?: Date },
): Promise<{ ranges: Range[] }> {
  const { tx } = c;
  const now = p.now ?? new Date();

  // 1. [from,to) ristretto a ogni giorno locale fra apertura e chiusura e al futuro (da adesso in poi)
  let pieces = await clampToOpening(tx, p.fieldId, p.from, p.to, now);

  // 2. meno prenotazioni attive, occupazioni reali (non i blocchi di spostamento) e chiusure
  const lo = pieces[0]?.from;
  const hi = pieces[pieces.length - 1]?.to;
  if (lo && hi) {
    const bks = await tx
      .select({ from: bookings.startAt, to: bookings.endAt })
      .from(bookings)
      .where(and(eq(bookings.fieldId, p.fieldId), inArray(bookings.status, [...ACTIVE_BOOKING]), lt(bookings.startAt, hi), gt(bookings.endAt, lo)));
    const evs = (await overlappingEvents(tx, p.fieldId, lo, hi))
      .filter((e) => e.source !== HOLD_SOURCE || e.kind === "closed")
      .map((e) => ({ from: e.startAt, to: e.endAt }));
    pieces = minusRanges(pieces, [...bks, ...evs]);
  }

  // 3. una riga esatta per pezzo; 4. le verifiche rese superflue dalla copertura escono
  for (const r of pieces) {
    await upsertSlot(tx, p.fieldId, r.from, r.to, { state: "VERIFIED_FREE", source: p.source, sourceRef: p.sourceRef });
    await cancelCoveredChecks(c, p.fieldId, r.from, r.to);
  }

  return { ranges: pieces };
}

/**
 * Le verifiche in corso che toccano [from,to) sul campo e che la copertura ha reso superflue (il loro intervallo ora e' aperto)
 * escono: il campo lascia la verifica, e una verifica senza piu' nessuno in attesa si annulla. Va chiamata dopo aver scritto le
 * righe aperte, con il lock del campo. Ritorna le verifiche annullate; la chiusura delle loro operazioni e' dopo il commit.
 */
export async function cancelCoveredChecks(c: Ctx, fieldId: string, from: Date, to: Date): Promise<Array<{ id: string }>> {
  const { tx } = c;
  const gone: Array<{ id: string }> = [];
  const live = await tx
    .selectDistinct({ check: availabilityChecks })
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
    );
  for (const { check } of live) {
    const info = await slotInfo(tx, fieldId, check.startAt, check.endAt);
    if (info.kind !== "verified" && info.kind !== "delegated") continue;
    gone.push(...(await cancelChecks(c, fieldId, check.startAt, check.endAt, "opened", { exact: true })));
    gone.push(...(await cancelOrphanChecks(c, fieldId, check.startAt, check.endAt)));
  }
  if (gone.length > 0) {
    const ids = [...new Set(gone.map((x) => x.id))];
    c.after.push(async () => {
      const { closeCheckOps } = await import("./arbitration");
      await closeCheckOps(ids);
    });
  }
  return gone;
}

/**
 * Ogni riga aperta che tocca `piece` torna `UNKNOWN`; le parti fuori da `piece` si riscrivono come righe aperte, con lo stato,
 * l'origine e il riferimento della riga di prima (un intervallo lungo non si cancella per intero).
 */
export async function carveOpenRows(c: Ctx, fieldId: string, piece: Range, source: string, sourceRef: string): Promise<void> {
  const { tx } = c;
  const rows: SlotRow[] = (await overlappingSlotRows(tx, fieldId, piece.from, piece.to)).filter((r) => isOpenState(r.state));
  for (const row of rows) {
    await setSlotRowState(tx, row.id, "UNKNOWN", source, sourceRef);
    const keep = { state: "VERIFIED_FREE" as const, source: row.source ?? undefined, sourceRef: row.sourceRef };
    if (row.startAt < piece.from) await upsertSlot(tx, fieldId, row.startAt, piece.from, keep);
    if (row.endAt > piece.to) await upsertSlot(tx, fieldId, piece.to, row.endAt, keep);
  }
}

/**
 * Righe di slot dopo la liberazione dell'evento reale `ev` (gia' marcato rilasciato): le righe `EXTERNAL_BUSY`/`CLOSED` che lo
 * sovrapponevano seguono gli eventi rimasti (la chiusura vince), altrimenti `UNKNOWN`. Con `open` l'intervallo esatto
 * liberato (dentro gli orari di gioco, da adesso in poi) diventa `VERIFIED_FREE`. Mai `DELEGATED_FREE`.
 */
export async function rowsAfterRelease(c: Ctx, ev: ExternalEventRow, opts: { open?: boolean; now?: Date }): Promise<{ ranges: Range[] }> {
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
  if (!opts.open) return { ranges: [] };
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
