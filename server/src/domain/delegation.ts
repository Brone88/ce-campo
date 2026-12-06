/**
 * «Segna aperto» (Trello #103, docs/01 §7, docs/03 §6): il gestore dice che uno slot e' libero e prenotabile subito.
 * `VERIFIED_FREE` e' «Aperto»: nessuna riga in `delegations`. Senza `overwrite` non tocca prenotazioni, chiusure ne'
 * occupazioni (le esclude); con `overwrite` le sovrascrive, e le prenotazioni si annullano solo con il codice dell'anteprima
 * (stessa protezione della fase 1: `overwrite.ts`). «Affida» e «Riprendi controllo» non esistono piu'.
 */
import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray, lt, gt } from "drizzle-orm";
import { db, schema } from "../db/client";
import { runInOperation } from "../metering";
import { canActOnStructure } from "./access";
import type { Actor, CommandResult } from "./commands";
import { arbitrateCoveredTx } from "./arbitration";
import { evaluateOptionTx } from "./availability";
import { fieldGrid, loadAnchors, slotStartingAt, type DaySlot } from "./grid";
import { pendingTargetFields } from "./change-requests";
import { OPEN_CANCEL_DETAILS, openConflict } from "./conflict";
import { mergeRanges, subtractRanges, type ClosureRange } from "./closure";
import { markBusy, MOVE_HOLD_SOURCE, releaseInTx } from "./external";
import { closeOp, openOp } from "./metering";
import { bookedOn, bookingsToken, overwriteGate, type PreviewBooking } from "./overwrite";
import { cancelCoveredChecks, reopenOptionsInTx } from "./slot-state";
import {
  ACTIVE_BOOKING,
  overlappingEvents,
  slotInfo,
  upsertSlot,
  type ExternalEventRow,
} from "./slots";
import { MAX_PERIOD_MS, recurrenceDays } from "./recurrence";
import { audit, claimKey, lockFields, readKeyResponse, runTx, storeKeyResponse, type Tx } from "./tx";

const { fields, structures, bookings } = schema;

export type DelegationSpec =
  | { kind: "single"; fieldId: string; startAt: Date; /** Se c'e', deve coincidere con la fine dello slot di griglia. */ endAt?: Date }
  | {
      kind: "multi" | "multiple";
      /** Either explicit slots... */
      slots?: Array<{ fieldId: string; startAt: Date; endAt?: Date }>;
      /** ...or a range on one field (the grid slots fully inside it). */
      fieldId?: string;
      from?: Date;
      to?: Date;
    }
  | {
      kind: "recurring";
      fieldId: string;
      /** ISO weekdays: 1 = Monday .. 7 = Sunday. */
      weekdays: number[];
      fromTime: string; // HH:MM local
      toTime: string; // HH:MM local
      periodFrom: string; // YYYY-MM-DD
      periodTo: string; // YYYY-MM-DD
      exceptions?: string[]; // YYYY-MM-DD
    };

export type ExclusionReason = "booked" | "external" | "closed" | "past" | "exception" | "already_open" | "held";

export interface PreviewSlot {
  fieldId: string;
  startAt: Date;
  endAt: Date;
  status: "included" | "excluded";
  reason?: ExclusionReason;
  /** Solo dentro `openSlots`: un ritaglio (mai nell'anteprima ne' nelle risposte). */
  remnant?: true;
}

export interface DelegationPreview {
  slots: PreviewSlot[];
  included: number;
  excluded: number;
}

/** Anteprima con `overwrite`: codice delle prenotazioni che la scrittura annullerebbe e il loro numero. */
export interface OpenPreview extends DelegationPreview {
  previewToken?: string;
  bookings?: number;
  /** Solo con `withBookings` (agente): le prenotazioni che la scrittura annullerebbe, nello stesso ordine del codice. Mai nella risposta HTTP. */
  bookingList?: PreviewBooking[];
  /** Solo con `withBookings`: aprirebbe ancora qualcosa se le prenotazioni elencate restassero valide? */
  leftAfterSkip?: boolean;
}

export interface OpenSlotsOptions {
  idempotencyKey?: string;
  now?: Date;
  /** Sovrascrive chiusure, occupazioni e prenotazioni degli slot scelti (le prenotazioni solo con `previewToken`). */
  overwrite?: boolean;
  previewToken?: string;
  /** Solo dominio (chat): le prenotazioni elencate restano valide e i loro slot sono esclusi (`booked`). */
  skipBooked?: boolean;
}

export type OpenSlotsResult =
  | { status: "applied" | "duplicate"; openingId: string; preview: DelegationPreview; cancelledBookingIds: string[]; skippedBookingIds?: string[] }
  | { status: "rejected"; reason: string; preview?: DelegationPreview };

interface Candidate {
  fieldId: string;
  start: Date;
  end: Date;
  forcedReason?: ExclusionReason;
  /** Ritaglio della griglia (< 90') dentro un intervallo o una ricorrenza: si scrive aperto ma non si conta ne' si mostra. */
  remnant?: true;
}

type StructureRow = typeof structures.$inferSelect;

/** Ambito della chiave di idempotenza. */
const KEY_SCOPE = "openSlots";

/** Campi toccati dallo spec: servono a prendere i lock PRIMA di leggere la griglia (che dipende da prenotazioni e occupazioni). */
function specFieldIds(spec: DelegationSpec): string[] {
  if (spec.kind === "single" || spec.kind === "recurring") return [spec.fieldId];
  if (spec.slots) return [...new Set(spec.slots.map((s) => s.fieldId))];
  return spec.fieldId ? [spec.fieldId] : [];
}

const GRID_MARGIN_MS = 26 * 3600_000;

/**
 * Gli slot scelti, sempre della griglia ANCORATA del campo (Trello #117): niente orari fuori griglia ne' ritagli, niente periodi
 * oltre 400 giorni. Uno slot ancora (prenotazione o occupazione) si apre di qualunque lunghezza. Va chiamata sotto il lock dei
 * campi (scrittura) o con `db` (anteprima): la griglia cambia con le prenotazioni.
 */
async function expand(q: Pick<Tx, "select">, structureId: string, spec: DelegationSpec, now: Date): Promise<{ cands: Candidate[]; st: StructureRow } | { error: string }> {
  const [st] = await q.select().from(structures).where(eq(structures.id, structureId));
  if (!st) return { error: "structure_not_found" };
  const mine = await q.select({ id: fields.id }).from(fields).where(eq(fields.structureId, structureId));
  const own = new Set(mine.map((f) => f.id));
  const check = (id: string) => own.has(id);
  const times = { openingTime: st.openingTime, closingTime: st.closingTime, timezone: st.timezone };

  /** Slot della griglia ancorata del campo che toccano [from, to): le ancore si leggono una volta sola. */
  const gridOf = async (fieldId: string, from: Date, to: Date) => {
    const anchors = await loadAnchors(q, fieldId, new Date(+from - GRID_MARGIN_MS), new Date(+to + GRID_MARGIN_MS));
    return fieldGrid(q, fieldId, from, to, { now, times, anchors });
  };
  /** Lo slot che inizia a `start`: deve esistere, non essere un ritaglio e, se c'e', finire a `endAt`. */
  const pick = (grid: DaySlot[], start: Date, endAt?: Date): Date | undefined => {
    const slot = slotStartingAt(grid, start);
    if (!slot || slot.remnant) return undefined;
    if (endAt && +endAt !== +slot.end) return undefined;
    return slot.end;
  };

  if (spec.kind === "single") {
    if (!check(spec.fieldId)) return { error: "field_not_in_structure" };
    const end = pick(await gridOf(spec.fieldId, spec.startAt, new Date(+spec.startAt + 1)), spec.startAt, spec.endAt);
    if (!end) return { error: "not_on_grid" };
    return { cands: [{ fieldId: spec.fieldId, start: spec.startAt, end }], st };
  }
  if (spec.kind === "multi" || spec.kind === "multiple") {
    if (spec.slots) {
      for (const s of spec.slots) if (!check(s.fieldId)) return { error: "field_not_in_structure" };
      // una griglia per campo, sull'arco di tutti i suoi slot
      const grids = new Map<string, DaySlot[]>();
      for (const fid of new Set(spec.slots.map((s) => s.fieldId))) {
        const starts = spec.slots.filter((s) => s.fieldId === fid).map((s) => +s.startAt);
        grids.set(fid, await gridOf(fid, new Date(Math.min(...starts)), new Date(Math.max(...starts) + 1)));
      }
      const seen = new Set<string>();
      const out: Candidate[] = [];
      for (const s of spec.slots) {
        const end = pick(grids.get(s.fieldId)!, s.startAt, s.endAt);
        if (!end) return { error: "not_on_grid" };
        const key = `${s.fieldId}|${s.startAt.getTime()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ fieldId: s.fieldId, start: s.startAt, end });
      }
      return { cands: out, st };
    }
    if (!spec.fieldId || !spec.from || !spec.to || !check(spec.fieldId)) return { error: "field_not_in_structure" };
    const { fieldId: rangeField, from: rangeFrom, to: rangeTo } = spec;
    if (rangeTo.getTime() - rangeFrom.getTime() > MAX_PERIOD_MS) return { error: "period_too_long" };
    // un intervallo sceglie gli slot di griglia che ci stanno per intero, ritagli compresi
    const out: Candidate[] = [];
    for (const g of await gridOf(rangeField, rangeFrom, rangeTo)) {
      // i ritagli dentro l'intervallo si aprono con gli slot (cosi' la giornata resta Disponibile per copertura quando la griglia cambia)
      if (g.start >= rangeFrom && g.end <= rangeTo) out.push({ fieldId: rangeField, start: g.start, end: g.end, ...(g.remnant ? { remnant: true as const } : {}) });
    }
    return { cands: out, st };
  }
  // recurring
  if (spec.kind !== "recurring") return { error: "invalid_spec" };
  if (!check(spec.fieldId)) return { error: "field_not_in_structure" };
  const days = recurrenceDays(spec, st.timezone);
  if ("error" in days) return { error: days.error };
  const out: Candidate[] = [];
  if (days.length === 0) return { cands: out, st };
  const grid = await gridOf(spec.fieldId, new Date(Math.min(...days.map((d) => +d.start))), new Date(Math.max(...days.map((d) => +d.end))));
  for (const d of days) {
    // gli slot della griglia ancorata dentro la fascia, ritagli compresi
    for (const g of grid) {
      if (g.start >= d.start && g.end <= d.end) {
        out.push({ fieldId: spec.fieldId, start: g.start, end: g.end, forcedReason: d.exception ? "exception" : undefined, ...(g.remnant ? { remnant: true as const } : {}) });
      }
    }
  }
  return { cands: out, st };
}

/** Prenotazioni attive (anche il vecchio `CONFLICT_REPORTED`) che sovrappongono lo slot. */
async function activeBookingsOver(tx: Tx, fieldId: string, start: Date, end: Date): Promise<string[]> {
  const rows = await tx
    .select({ id: bookings.id })
    .from(bookings)
    .where(and(eq(bookings.fieldId, fieldId), inArray(bookings.status, [...ACTIVE_BOOKING]), lt(bookings.startAt, end), gt(bookings.endAt, start)));
  return rows.map((r) => r.id);
}

/** Intervalli (uniti) degli slot ancora in gioco di un campo: sono il perimetro delle prenotazioni che `overwrite` annullerebbe. */
function piecesOf(cands: Candidate[], now: Date): Map<string, ClosureRange[]> {
  const byField = new Map<string, ClosureRange[]>();
  for (const c of cands) {
    if (c.forcedReason || c.start.getTime() <= now.getTime()) continue;
    (byField.get(c.fieldId) ?? byField.set(c.fieldId, []).get(c.fieldId)!).push({ from: c.start, to: c.end });
  }
  for (const [f, rs] of byField) byField.set(f, mergeRanges(rs));
  return byField;
}

/** Le prenotazioni `BOOKED` che `overwrite` annullerebbe: lo stesso predicato dell'anteprima, della scrittura e del codice. */
async function doomedOf(q: Pick<Tx, "select">, cands: Candidate[], now: Date): Promise<PreviewBooking[]> {
  const out: PreviewBooking[] = [];
  for (const [fieldId, pieces] of piecesOf(cands, now)) out.push(...(await bookedOn(q, [fieldId], pieces)));
  return out.sort((a, b) => a.startAt.getTime() - b.startAt.getTime() || a.fieldName.localeCompare(b.fieldName) || (a.id < b.id ? -1 : 1));
}

/**
 * Classifica gli slot (sola lettura: anteprima con `db`, scrittura sotto i lock). In ordine: eccezione o passato; prenotazione
 * (con `overwrite` passa solo se tutte quelle che lo toccano sono in `cancel`); evento attivo (un blocco di spostamento
 * trattiene lo slot; con `overwrite` gli eventi reali non escludono); riga gia' aperta; altrimenti incluso.
 */
async function classifyOpen(tx: Tx, cands: Candidate[], now: Date, o: { overwrite: boolean; cancel: Set<string> }): Promise<PreviewSlot[]> {
  const out: PreviewSlot[] = [];
  for (const c of cands) {
    const base = { fieldId: c.fieldId, startAt: c.start, endAt: c.end, ...(c.remnant ? { remnant: true as const } : {}) };
    const exclude = (reason: ExclusionReason) => out.push({ ...base, status: "excluded", reason });
    if (c.forcedReason) {
      exclude(c.forcedReason);
      continue;
    }
    if (c.start.getTime() <= now.getTime()) {
      exclude("past");
      continue;
    }
    const over = await activeBookingsOver(tx, c.fieldId, c.start, c.end);
    if (over.length > 0 && !(o.overwrite && over.every((id) => o.cancel.has(id)))) {
      exclude("booked");
      continue;
    }
    const events = await overlappingEvents(tx, c.fieldId, c.start, c.end);
    if (events.some((e) => e.source === MOVE_HOLD_SOURCE)) {
      exclude("held");
      continue;
    }
    if (events.length > 0 && !o.overwrite) {
      exclude(events.some((e) => e.kind === "closed") ? "closed" : "external");
      continue;
    }
    if (over.length === 0 && events.length === 0) {
      const info = await slotInfo(tx, c.fieldId, c.start, c.end);
      if (info.kind === "verified" || info.kind === "delegated") {
        exclude("already_open");
        continue;
      }
    }
    out.push({ ...base, status: "included" });
  }
  return out;
}

/** Elenco e conteggi dei soli slot veri: i ritagli si scrivono ma non si contano ne' si mostrano. */
const summarize = (all: PreviewSlot[]): DelegationPreview => {
  const slots = all.filter((s) => !s.remnant);
  return {
    slots,
    included: slots.filter((s) => s.status === "included").length,
    excluded: slots.filter((s) => s.status === "excluded").length,
  };
};

/** «Controlla le occorrenze»: elenca gli slot inclusi/esclusi senza cambiare niente; con `overwrite` anche il codice delle prenotazioni. */
export async function previewOpenSlots(
  structureId: string,
  spec: DelegationSpec,
  opts: { now?: Date; overwrite?: boolean; withBookings?: boolean } = {},
): Promise<OpenPreview | { error: string }> {
  const now = opts.now ?? new Date();
  const ex = await expand(db, structureId, spec, now);
  if ("error" in ex) return ex;
  const overwrite = opts.overwrite === true;
  const doomed = overwrite ? await doomedOf(db, ex.cands, now) : [];
  const slots = await classifyOpen(db as unknown as Tx, ex.cands, now, { overwrite, cancel: new Set(doomed.map((b) => b.id)) });
  const extra: Partial<OpenPreview> = {};
  if (overwrite && opts.withBookings) {
    extra.bookingList = doomed;
    // che cosa si aprirebbe ancora se le prenotazioni elencate restassero valide
    extra.leftAfterSkip = summarize(await classifyOpen(db as unknown as Tx, ex.cands, now, { overwrite: true, cancel: new Set() })).included > 0;
  }
  return { ...summarize(slots), ...(overwrite ? { previewToken: bookingsToken(doomed), bookings: doomed.length } : {}), ...extra };
}

/* ───────────────────────── Risposta salvata per le ripetizioni ───────────────────────── */

interface StoredOpen {
  hash: string;
  result: { openingId: string; preview: { included: number; excluded: number; slots: Array<Omit<PreviewSlot, "startAt" | "endAt"> & { startAt: string; endAt: string }> }; cancelledBookingIds: string[]; skippedBookingIds?: string[] };
}

const toStored = (r: Extract<OpenSlotsResult, { openingId: string }>): StoredOpen["result"] => ({
  openingId: r.openingId,
  preview: { ...r.preview, slots: r.preview.slots.map((s) => ({ ...s, startAt: s.startAt.toISOString(), endAt: s.endAt.toISOString() })) },
  cancelledBookingIds: r.cancelledBookingIds,
  ...(r.skippedBookingIds ? { skippedBookingIds: r.skippedBookingIds } : {}),
});

const fromStored = (s: StoredOpen["result"]): Extract<OpenSlotsResult, { openingId: string }> => ({
  status: "duplicate",
  openingId: s.openingId,
  preview: { ...s.preview, slots: s.preview.slots.map((x) => ({ ...x, startAt: new Date(x.startAt), endAt: new Date(x.endAt) })) },
  cancelledBookingIds: s.cancelledBookingIds,
  ...(s.skippedBookingIds ? { skippedBookingIds: s.skippedBookingIds } : {}),
});

/** Ripetizione di una richiesta gia' eseguita: stessa chiave e stesso contenuto = stessa risposta; altro contenuto = `key_reused`. */
async function replayOf(tx: Tx, key: string, hash: string): Promise<OpenSlotsResult | undefined> {
  const k = await readKeyResponse(tx, key, KEY_SCOPE);
  if (!k.exists) return undefined;
  const stored = k.response as StoredOpen | null;
  if (stored && stored.hash === hash) return fromStored(stored.result);
  return { status: "rejected", reason: "key_reused" };
}

/**
 * «Segna aperto». Ordine: lock dei campi (in ordine) -> controlli (ripetizione, anteprima, slot da aprire) -> chiave di
 * idempotenza -> righe di prenotazioni, verifiche e richieste. I lock dei campi bastano a serializzare queste ultime. Una ripetizione con la stessa chiave risponde `duplicate` con lo stesso risultato; una richiesta
 * rifiutata (`preview_*`, `nothing_to_open`) non consuma la chiave.
 */
export async function openSlots(structureId: string, spec: DelegationSpec, actor: Actor, opts: OpenSlotsOptions = {}): Promise<OpenSlotsResult> {
  const overwrite = opts.overwrite === true;
  if (!(await canActOnStructure(actor, structureId))) return { status: "rejected", reason: "forbidden" };

  // i lock dei campi si prendono PRIMA di leggere la griglia: dipende da prenotazioni e occupazioni, che i lock serializzano
  const lockIds = specFieldIds(spec);
  // i campi citati devono essere della struttura: si controlla prima di prendere i lock
  if (lockIds.length) {
    const own = await db.select({ id: fields.id }).from(fields).where(and(inArray(fields.id, lockIds), eq(fields.structureId, structureId)));
    if (own.length !== lockIds.length) return { status: "rejected", reason: "field_not_in_structure" };
  }
  // la prenotazione annullata chiude la sua richiesta di spostamento, il cui blocco puo' stare su un altro campo: bloccati insieme
  const targets = overwrite ? (await Promise.all(lockIds.map((f) => pendingTargetFields({ fromFieldId: f })))).flat() : [];
  const hash = createHash("sha256").update(JSON.stringify({ structureId, spec, overwrite, skipBooked: opts.skipBooked === true })).digest("hex");

  const op = await openOp("delegation", { structureId, actor });
  // raccolti dentro la transazione (azzerati a ogni tentativo) e usati solo dopo il commit
  let toArbitrate: Array<{ fieldId: string; start: Date; end: Date }> = [];
  let toEvaluate: string[] = [];
  const run = () =>
    runTx(async (c): Promise<OpenSlotsResult> => {
      toArbitrate = [];
      toEvaluate = [];
      const { tx } = c;
      await lockFields(tx, [...lockIds, ...targets]);
      // dopo l'attesa dei lock: la griglia e le classificazioni si leggono all'istante in cui si scrive
      const now = opts.now ?? new Date();
      // la ripetizione si riconosce PRIMA di leggere la griglia: dopo un'apertura che ha annullato una prenotazione la griglia e' cambiata
      const key = opts.idempotencyKey;
      if (key) {
        const replay = await replayOf(tx, key, hash);
        if (replay) return replay;
      }
      const ex = await expand(tx, structureId, spec, now);
      if ("error" in ex) return { status: "rejected", reason: ex.error };
      const { cands, st } = ex;
      if (cands.length === 0) return { status: "rejected", reason: "nothing_to_open" };
      const fieldIds = [...new Set(cands.map((x) => x.fieldId))];
      const doomed = overwrite ? await doomedOf(tx, cands, now) : [];
      const gate = overwriteGate(doomed, { requirePreview: true, previewToken: opts.previewToken, skipBooked: opts.skipBooked });
      if ("reject" in gate) return { status: "rejected", reason: gate.reject };
      const skipped = gate.skip;
      const skippedIds = new Set(skipped.map((b) => b.id));
      const cancel = new Set(doomed.filter((b) => !skippedIds.has(b.id)).map((b) => b.id));
      const classified = await classifyOpen(tx, cands, now, { overwrite, cancel });
      const preview = summarize(classified);
      if (preview.included === 0) return { status: "rejected", reason: "nothing_to_open", preview };
      if (!(await claimKey(tx, key, KEY_SCOPE))) {
        // perso la corsa con una richiesta identica: la sua risposta e' gia' salvata
        const replay = key ? await replayOf(tx, key, hash) : undefined;
        return replay ?? { status: "rejected", reason: "key_reused" };
      }

      const openingId = randomUUID();
      // si scrivono anche i ritagli inclusi (non contati): non toccano mai un'ancora che resta, perche' sono fra le ancore
      const included = classified.filter((s) => s.status === "included");
      const includedOf = (fieldId: string, f?: (s: PreviewSlot) => boolean) => included.filter((s) => s.fieldId === fieldId && (!f || f(s)));
      const cancelledBookingIds: string[] = [];
      const releasedEventIds: string[] = [];

      if (overwrite) {
        // a. prenotazioni annullate (solo quelle dell'anteprima che toccano uno slot incluso), con il motivo e l'avviso al giocatore
        for (const b of doomed) {
          if (skippedIds.has(b.id)) continue;
          if (!included.some((s) => s.fieldId === b.fieldId && s.startAt < b.endAt && s.endAt > b.startAt)) continue;
          const [row] = await tx.select().from(bookings).where(eq(bookings.id, b.id)).for("update");
          if (!row || row.status !== "BOOKED") continue;
          await openConflict(c, row, { reason: "other", details: OPEN_CANCEL_DETAILS, occupiedFrom: row.startAt, occupiedTo: row.endAt, actor });
          toEvaluate.push(...(await reopenOptionsInTx(c, { fieldId: row.fieldId, from: row.startAt, to: row.endAt })));
          cancelledBookingIds.push(row.id);
        }
        // b. eventi reali sotto gli slot inclusi: si ricrea il resto fuori dagli slot, poi si libera l'evento
        const seen = new Map<string, ExternalEventRow>();
        for (const s of included) {
          for (const ev of await overlappingEvents(tx, s.fieldId, s.startAt, s.endAt)) {
            if (ev.source !== MOVE_HOLD_SOURCE) seen.set(ev.id, ev);
          }
        }
        for (const ev of [...seen.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) {
          const cut = mergeRanges(includedOf(ev.fieldId).map((s) => ({ from: s.startAt, to: s.endAt })));
          const closed = ev.kind === "closed";
          for (const part of subtractRanges([{ from: ev.startAt, to: ev.endAt }], cut, closed ? st : undefined)) {
            await markBusy(c, {
              fieldId: ev.fieldId,
              structureId: ev.structureId,
              from: part.from,
              to: part.to,
              kind: closed ? "closed" : "busy",
              source: ev.source ?? "gestore",
              scope: "field",
              ...(ev.note ? { note: ev.note, ...(closed ? { conflictDetails: ev.note } : {}) } : {}),
              createdByUserId: ev.createdByUserId,
              optionState: closed ? "unavailable" : "external",
              quiet: true,
              seriesId: ev.seriesId,
              actor,
            });
          }
          const reopened = await releaseInTx(c, ev, actor, { audit: false });
          if (reopened) toEvaluate.push(...reopened);
          releasedEventIds.push(ev.id);
        }
      }

      // 7. gli slot diventano aperti: il campo esce dalle verifiche che la copertura rende inutili (cancelCoveredChecks)
      for (const s of included) {
        await upsertSlot(tx, s.fieldId, s.startAt, s.endAt, { state: "VERIFIED_FREE", source: "opened", sourceRef: openingId });
        // anche le verifiche di intervalli vicini che questo slot completa per copertura escono
        await cancelCoveredChecks(c, s.fieldId, s.startAt, s.endAt);
        toArbitrate.push({ fieldId: s.fieldId, start: s.startAt, end: s.endAt });
      }

      // per campo, gli intervalli (uniti) davvero aperti: servono alle azioni recenti dell'agente; al massimo 40 per campo
      const MAX_RANGES = 40;
      const perField = fieldIds
        .map((fieldId) => {
          const ranges = mergeRanges(includedOf(fieldId).map((s) => ({ from: s.startAt, to: s.endAt })));
          if (ranges.length === 0) return null;
          const kept = ranges.slice(0, MAX_RANGES).map((r) => ({ from: r.from.toISOString(), to: r.to.toISOString() }));
          return { fieldId, ranges: kept, ...(ranges.length > MAX_RANGES ? { more: ranges.length - MAX_RANGES } : {}) };
        })
        .filter((x) => x !== null);
      await audit(tx, {
        type: "slots.opened",
        entityType: "structure",
        entityId: structureId,
        actorUserId: actor.userId,
        actorRole: actor.role,
        channel: actor.channel,
        structureId,
        payload: {
          openingId,
          kind: spec.kind,
          rule: spec.kind === "recurring" ? JSON.parse(JSON.stringify(spec)) : null,
          fieldIds,
          included: preview.included,
          excluded: preview.excluded,
          overwrite,
          cancelledBookings: cancelledBookingIds,
          releasedEvents: releasedEventIds,
          perField,
          ...(skipped.length > 0 ? { skipped: skipped.map((b) => b.id) } : {}),
        },
      });
      for (const fid of new Set(included.map((s) => s.fieldId))) c.events.push({ type: "calendar.updated", structureId, fieldId: fid });

      const result: Extract<OpenSlotsResult, { openingId: string }> = {
        status: "applied",
        openingId,
        preview,
        cancelledBookingIds,
        ...(skipped.length > 0 ? { skippedBookingIds: skipped.map((b) => b.id) } : {}),
      };
      if (key) await storeKeyResponse(tx, key, { hash, result: toStored(result) });
      return result;
    });
  const result = await (op ? runInOperation(op, run) : run());

  if (result.status === "applied") {
    // dopo il commit, fuori dalla transazione: un errore di valutazione non fa fallire la richiesta (`sweepOrphanLegs` recupera)
    for (const s of toArbitrate) {
      await arbitrateCoveredTx(s.fieldId, s.start, s.end);
    }
    for (const id of new Set(toEvaluate)) {
      try {
        await evaluateOptionTx(id);
      } catch (err) {
        console.error("[open-slots] evaluation of option", id, "failed", err);
      }
    }
  }
  await closeOp(op, "completed", { delegationId: result.status === "applied" || result.status === "duplicate" ? result.openingId : undefined });
  return result;
}

export interface RevokeResult extends CommandResult {
  revoked?: number;
  keptBooked?: number;
}

/** «Riprendi controllo» non esiste piu' (Trello #103): le deleghe sono storia, nessuno slot e' piu' affidato. */
export async function revokeDelegation(_delegationId: string, _actor: Actor, _opts: { now?: Date } = {}): Promise<RevokeResult> {
  return { status: "rejected", reason: "not_supported" };
}
