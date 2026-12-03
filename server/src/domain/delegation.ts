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
import { arbitrateSlotTx, closeCheckOps } from "./arbitration";
import { evaluateOptionTx } from "./availability";
import { gridForDay } from "./calendar";
import { pendingTargetFields } from "./change-requests";
import { SLOT_MS } from "./config";
import { OPEN_CANCEL_DETAILS, openConflict } from "./conflict";
import { mergeRanges, subtractRanges, type ClosureRange } from "./closure";
import { markBusy, MOVE_HOLD_SOURCE, releaseInTx } from "./external";
import { closeOp, openOp } from "./metering";
import { bookedOn, bookingsToken, overwriteGate, type PreviewBooking } from "./overwrite";
import { isGridSlot, isOpenState, reopenOptionsInTx } from "./slot-state";
import {
  ACTIVE_BOOKING,
  cancelChecks,
  cancelOrphanChecks,
  overlappingEvents,
  slotInfo,
  upsertSlot,
  type ExternalEventRow,
} from "./slots";
import { addDays, isoWeekday, localToUtc, parseHHMM, parseYMD, utcToLocal, ymd } from "./time";
import { audit, claimKey, lockFields, readKeyResponse, runTx, storeKeyResponse, type Tx } from "./tx";

const { fields, structures, bookings } = schema;

export type DelegationSpec =
  | { kind: "single"; fieldId: string; startAt: Date }
  | {
      kind: "multi" | "multiple";
      /** Either explicit slots... */
      slots?: Array<{ fieldId: string; startAt: Date }>;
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
}

type StructureRow = typeof structures.$inferSelect;

const MAX_PERIOD_MS = 400 * 24 * 3600_000;
/** Ambito della chiave di idempotenza. */
const KEY_SCOPE = "openSlots";

/** Gli slot scelti, sempre della griglia della struttura: niente orari fuori griglia, niente periodi oltre 400 giorni. */
async function expand(structureId: string, spec: DelegationSpec): Promise<{ cands: Candidate[]; st: StructureRow } | { error: string }> {
  const [st] = await db.select().from(structures).where(eq(structures.id, structureId));
  if (!st) return { error: "structure_not_found" };
  const tz = st.timezone;
  const mine = await db.select({ id: fields.id }).from(fields).where(eq(fields.structureId, structureId));
  const own = new Set(mine.map((f) => f.id));
  const check = (id: string) => own.has(id);

  if (spec.kind === "single") {
    if (!check(spec.fieldId)) return { error: "field_not_in_structure" };
    const end = new Date(spec.startAt.getTime() + SLOT_MS);
    if (!isGridSlot(st, spec.startAt, end)) return { error: "not_on_grid" };
    return { cands: [{ fieldId: spec.fieldId, start: spec.startAt, end }], st };
  }
  if (spec.kind === "multi" || spec.kind === "multiple") {
    if (spec.slots) {
      for (const s of spec.slots) if (!check(s.fieldId)) return { error: "field_not_in_structure" };
      const seen = new Set<string>();
      const out: Candidate[] = [];
      for (const s of spec.slots) {
        const end = new Date(s.startAt.getTime() + SLOT_MS);
        if (!isGridSlot(st, s.startAt, end)) return { error: "not_on_grid" };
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
    // a range selects the grid slots fully inside it
    const out: Candidate[] = [];
    const d0 = utcToLocal(new Date(rangeFrom.getTime() - 24 * 3600_000), tz);
    let day = { year: d0.year, month: d0.month, day: d0.day };
    for (let i = 0; i < 402; i++) {
      for (const g of gridForDay(day, st.openingTime, st.closingTime, tz)) {
        if (g.start >= rangeFrom && g.end <= rangeTo) out.push({ fieldId: rangeField, start: g.start, end: g.end });
      }
      day = addDays(day, 1);
      if (localToUtc(day.year, day.month, day.day, 0, 0, tz) > rangeTo) break;
    }
    return { cands: out, st };
  }
  // recurring
  if (spec.kind !== "recurring") return { error: "invalid_spec" };
  if (!check(spec.fieldId)) return { error: "field_not_in_structure" };
  const exceptions = new Set(spec.exceptions ?? []);
  const from = parseHHMM(spec.fromTime);
  const to = parseHHMM(spec.toTime);
  const pf = parseYMD(spec.periodFrom);
  const pt = parseYMD(spec.periodTo);
  if (Date.UTC(pt.year, pt.month - 1, pt.day) - Date.UTC(pf.year, pf.month - 1, pf.day) > MAX_PERIOD_MS) return { error: "period_too_long" };
  const out: Candidate[] = [];
  let day = pf;
  for (let i = 0; i < 402 && ymd(day) <= ymd(pt); i++, day = addDays(day, 1)) {
    if (!spec.weekdays.includes(isoWeekday(day))) continue;
    const winStart = localToUtc(day.year, day.month, day.day, from.hour, from.minute, tz);
    const winEnd = localToUtc(day.year, day.month, day.day, to.hour, to.minute, tz);
    // solo slot della griglia dentro la fascia (prima la fascia poteva partire fuori griglia)
    for (const g of gridForDay(day, st.openingTime, st.closingTime, tz)) {
      if (g.start >= winStart && g.end <= winEnd) {
        out.push({ fieldId: spec.fieldId, start: g.start, end: g.end, forcedReason: exceptions.has(ymd(day)) ? "exception" : undefined });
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
    const base = { fieldId: c.fieldId, startAt: c.start, endAt: c.end };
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
      if (info.row && isOpenState(info.row.state)) {
        exclude("already_open");
        continue;
      }
    }
    out.push({ ...base, status: "included" });
  }
  return out;
}

const summarize = (slots: PreviewSlot[]): DelegationPreview => ({
  slots,
  included: slots.filter((s) => s.status === "included").length,
  excluded: slots.filter((s) => s.status === "excluded").length,
});

/** «Controlla le occorrenze»: elenca gli slot inclusi/esclusi senza cambiare niente; con `overwrite` anche il codice delle prenotazioni. */
export async function previewOpenSlots(
  structureId: string,
  spec: DelegationSpec,
  opts: { now?: Date; overwrite?: boolean; withBookings?: boolean } = {},
): Promise<OpenPreview | { error: string }> {
  const now = opts.now ?? new Date();
  const ex = await expand(structureId, spec);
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
  const now = opts.now ?? new Date();
  const overwrite = opts.overwrite === true;
  if (!(await canActOnStructure(actor, structureId))) return { status: "rejected", reason: "forbidden" };
  const ex = await expand(structureId, spec);
  if ("error" in ex) return { status: "rejected", reason: ex.error };
  const { cands, st } = ex;
  if (cands.length === 0) return { status: "rejected", reason: "nothing_to_open" };

  const fieldIds = [...new Set(cands.map((x) => x.fieldId))];
  // la prenotazione annullata chiude la sua richiesta di spostamento, il cui blocco puo' stare su un altro campo: bloccati insieme
  const targets = overwrite ? (await Promise.all(fieldIds.map((f) => pendingTargetFields({ fromFieldId: f })))).flat() : [];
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
      await lockFields(tx, [...fieldIds, ...targets]);
      const key = opts.idempotencyKey;
      if (key) {
        const replay = await replayOf(tx, key, hash);
        if (replay) return replay;
      }
      const doomed = overwrite ? await doomedOf(tx, cands, now) : [];
      const gate = overwriteGate(doomed, { requirePreview: true, previewToken: opts.previewToken, skipBooked: opts.skipBooked });
      if ("reject" in gate) return { status: "rejected", reason: gate.reject };
      const skipped = gate.skip;
      const skippedIds = new Set(skipped.map((b) => b.id));
      const cancel = new Set(doomed.filter((b) => !skippedIds.has(b.id)).map((b) => b.id));
      const preview = summarize(await classifyOpen(tx, cands, now, { overwrite, cancel }));
      if (preview.included === 0) return { status: "rejected", reason: "nothing_to_open", preview };
      if (!(await claimKey(tx, key, KEY_SCOPE))) {
        // perso la corsa con una richiesta identica: la sua risposta e' gia' salvata
        const replay = key ? await replayOf(tx, key, hash) : undefined;
        return replay ?? { status: "rejected", reason: "key_reused" };
      }

      const openingId = randomUUID();
      const included = preview.slots.filter((s) => s.status === "included");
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
              actor,
            });
          }
          const reopened = await releaseInTx(c, ev, actor, { audit: false });
          if (reopened) toEvaluate.push(...reopened);
          releasedEventIds.push(ev.id);
        }
      }

      // 7. gli slot diventano aperti: il campo esce dalla verifica di esattamente quello slot
      for (const s of included) {
        const gone = await cancelChecks(c, s.fieldId, s.startAt, s.endAt, "opened", { exact: true });
        gone.push(...(await cancelOrphanChecks(c, s.fieldId, s.startAt, s.endAt)));
        if (gone.length > 0) c.after.push(() => closeCheckOps(gone.map((x) => x.id)));
        await upsertSlot(tx, s.fieldId, s.startAt, s.endAt, { state: "VERIFIED_FREE", source: "opened", sourceRef: openingId });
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
      try {
        await arbitrateSlotTx(s.fieldId, s.start, s.end);
      } catch (err) {
        console.error("[open-slots] arbitration of", s.fieldId, s.start.toISOString(), "failed", err);
      }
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
