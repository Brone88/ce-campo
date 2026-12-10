/**
 * «Segna aperto» (Trello #103, docs/01 §7, docs/03 §6): il gestore dice che uno slot e' libero e prenotabile subito.
 * `VERIFIED_FREE` e' «Aperto»: nessuna riga in `delegations`. Senza `overwrite` non tocca prenotazioni, chiusure ne'
 * occupazioni (le esclude); con `overwrite` le sovrascrive, e le prenotazioni si annullano solo con il codice dell'anteprima
 * (stessa protezione della fase 1: `overwrite.ts`). «Affida» e «Riprendi controllo» non esistono piu'.
 * Trello #123: il gestore segna Disponibile qualunque intervallo allineato alla mezz'ora (anche una sola mezz'ora): si scrivono
 * righe `VERIFIED_FREE` esatte, ritagliate sugli orari di gioco; si contano e si classificano le mezz'ore (celle), non gli slot da 90'.
 */
import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray, lt, gt } from "drizzle-orm";
import { db, schema } from "../db/client";
import { runInOperation } from "../metering";
import { canActOnStructure } from "./access";
import type { Actor, CommandResult } from "./commands";
import { arbitrateCoveredTx } from "./arbitration";
import { evaluateOptionTx } from "./availability";
import { dayBounds } from "./grid";
import { pendingTargetFields } from "./change-requests";
import { OPEN_CANCEL_DETAILS, openConflict } from "./conflict";
import { mergeRanges, subtractRanges, type ClosureRange } from "./closure";
import { cleanEventNote, markBusy, MOVE_HOLD_SOURCE, releaseInTx } from "./external";
import { closeOp, openOp } from "./metering";
import { bookedOn, bookingsToken, overwriteGate, type PreviewBooking } from "./overwrite";
import { cancelCoveredChecks, reopenOptionsInTx } from "./slot-state";
import {
  ACTIVE_BOOKING,
  openByRows,
  overlappingEvents,
  overlappingSlotRows,
  upsertSlot,
  type ExternalEventRow,
} from "./slots";
import { MAX_PERIOD_MS, recurrenceDays } from "./recurrence";
import { addDays, ceilHalfHour, floorHalfHour, HALF_HOUR_MS, isHalfHour, parseHHMM, utcToLocal, ymd } from "./time";
import { SLOT_MINUTES } from "./config";
import { audit, claimKey, lockFields, readKeyResponse, runTx, storeKeyResponse, type Tx } from "./tx";

const { fields, structures, bookings } = schema;

export type DelegationSpec =
  | { kind: "single"; fieldId: string; startAt: Date; /** Allineata alla mezz'ora; senza, una partita (90'). */ endAt?: Date }
  | {
      kind: "multi" | "multiple";
      /** Either explicit intervals (half-hour aligned, any length from 30'; no end = a match, 90')... */
      slots?: Array<{ fieldId: string; startAt: Date; endAt?: Date }>;
      /** ...or a range on one field (the part of it inside the opening hours of each day). */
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

/**
 * `slots`: intervalli contigui con lo stesso esito (una riga per tratto, non per mezz'ora). `included` / `excluded` contano le
 * mezz'ore (celle) e `includedMinutes` / `excludedMinutes` i minuti veri (le celle ai bordi degli orari di gioco possono essere piu' corte).
 */
export interface DelegationPreview {
  slots: PreviewSlot[];
  included: number;
  excluded: number;
  includedMinutes: number;
  excludedMinutes: number;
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

/** Ambito della chiave di idempotenza. */
const KEY_SCOPE = "openSlots";

/** Campi toccati dallo spec: servono a prendere i lock PRIMA di leggere la griglia (che dipende da prenotazioni e occupazioni). */
function specFieldIds(spec: DelegationSpec): string[] {
  if (spec.kind === "single" || spec.kind === "recurring") return [spec.fieldId];
  if (spec.slots) return [...new Set(spec.slots.map((s) => s.fieldId))];
  return spec.fieldId ? [spec.fieldId] : [];
}

/** Orario `HH:MM` allineato alla mezz'ora, o uguale all'apertura/chiusura della struttura (che puo' non esserlo). */
const timeOk = (hhmm: string, st: StructureRow) => parseHHMM(hhmm).minute % 30 === 0 || hhmm === st.openingTime || hhmm === st.closingTime;

/**
 * Le mezz'ore (celle) di [from, to) dentro gli orari di gioco di ogni giorno locale: la prima e l'ultima possono essere piu' corte
 * se l'apertura o la chiusura non cadono su :00/:30. `forcedReason` per le celle di un giorno escluso (eccezione).
 */
function cellsOf(fieldId: string, from: Date, to: Date, st: StructureRow, forcedReason?: ExclusionReason): Candidate[] {
  const out: Candidate[] = [];
  const times = { openingTime: st.openingTime, closingTime: st.closingTime, timezone: st.timezone };
  const f = utcToLocal(from, st.timezone);
  let day = { year: f.year, month: f.month, day: f.day };
  const lastKey = ymd(utcToLocal(new Date(+to - 1), st.timezone));
  for (let n = 0; n < 800 && ymd(day) <= lastKey; n++, day = addDays(day, 1)) {
    const b = dayBounds(day, times);
    if (!b) continue;
    const start = b.open > from ? b.open : from;
    const end = b.close < to ? b.close : to;
    for (let t = floorHalfHour(start, st.timezone); t < end; t = new Date(+t + HALF_HOUR_MS)) {
      const cs = t < start ? start : t;
      const ce = new Date(Math.min(+t + HALF_HOUR_MS, +end));
      if (cs < ce) out.push({ fieldId, start: cs, end: ce, ...(forcedReason ? { forcedReason } : {}) });
    }
  }
  return out;
}

/** Un estremo di un intervallo scelto: allineato alla mezz'ora, o l'apertura/chiusura del suo giorno. */
function instantOk(d: Date, st: StructureRow): boolean {
  if (isHalfHour(d, st.timezone)) return true;
  const l = utcToLocal(d, st.timezone);
  const b = dayBounds({ year: l.year, month: l.month, day: l.day }, st);
  return !!b && (+b.open === +d || +b.close === +d);
}

/**
 * Le mezz'ore scelte (Trello #123), ognuna ritagliata sugli orari di gioco del suo giorno. Niente griglia: ogni intervallo
 * allineato alla mezz'ora vale, di qualunque lunghezza; un estremo non allineato e' `not_half_hour`; niente periodi oltre 400 giorni.
 */
async function expand(q: Pick<Tx, "select">, structureId: string, spec: DelegationSpec): Promise<{ cands: Candidate[]; st: StructureRow } | { error: string }> {
  const [st] = await q.select().from(structures).where(eq(structures.id, structureId));
  if (!st) return { error: "structure_not_found" };
  const mine = await q.select({ id: fields.id }).from(fields).where(eq(fields.structureId, structureId));
  const own = new Set(mine.map((f) => f.id));
  const check = (id: string) => own.has(id);
  const matchEnd = (start: Date) => new Date(+start + SLOT_MINUTES * 60_000);
  /** Dedup delle celle per campo e inizio (intervalli che si sovrappongono), in ordine di campo e inizio. */
  const unique = (cands: Candidate[]): Candidate[] => {
    const seen = new Set<string>();
    const out: Candidate[] = [];
    for (const c of cands) {
      const key = `${c.fieldId}|${+c.start}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(c);
    }
    return out;
  };

  const interval = (fieldId: string, start: Date, end: Date): Candidate[] | { error: string } => {
    if (+end - +start > MAX_PERIOD_MS) return { error: "period_too_long" };
    if (!(start < end) || !instantOk(start, st) || !instantOk(end, st)) return { error: "not_half_hour" };
    return cellsOf(fieldId, start, end, st);
  };

  if (spec.kind === "single") {
    if (!check(spec.fieldId)) return { error: "field_not_in_structure" };
    const r = interval(spec.fieldId, spec.startAt, spec.endAt ?? matchEnd(spec.startAt));
    return "error" in r ? r : { cands: unique(r), st };
  }
  if (spec.kind === "multi" || spec.kind === "multiple") {
    if (spec.slots) {
      for (const s of spec.slots) if (!check(s.fieldId)) return { error: "field_not_in_structure" };
      const out: Candidate[] = [];
      for (const s of spec.slots) {
        const r = interval(s.fieldId, s.startAt, s.endAt ?? matchEnd(s.startAt));
        if ("error" in r) return r;
        out.push(...r);
      }
      return { cands: unique(out), st };
    }
    if (!spec.fieldId || !spec.from || !spec.to || !check(spec.fieldId)) return { error: "field_not_in_structure" };
    const r = interval(spec.fieldId, spec.from, spec.to);
    return "error" in r ? r : { cands: unique(r), st };
  }
  // recurring
  if (spec.kind !== "recurring") return { error: "invalid_spec" };
  if (!check(spec.fieldId)) return { error: "field_not_in_structure" };
  if (!timeOk(spec.fromTime, st) || !timeOk(spec.toTime, st)) return { error: "not_half_hour" };
  const days = recurrenceDays(spec, st.timezone);
  if ("error" in days) return { error: days.error };
  const out: Candidate[] = [];
  for (const d of days) if (d.start < d.end) out.push(...cellsOf(spec.fieldId, d.start, d.end, st, d.exception ? "exception" : undefined));
  return { cands: unique(out), st };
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
 * Classifica le mezz'ore (sola lettura: anteprima con `db`, scrittura sotto i lock), con una sola lettura per campo di prenotazioni,
 * occupazioni e righe di slot sull'arco delle celle. In ordine: eccezione o passato; prenotazione (con `overwrite` passa solo se
 * tutte quelle che la toccano sono in `cancel`); evento attivo (un blocco di spostamento trattiene la cella; con `overwrite` gli
 * eventi reali non escludono); gia' aperta (righe aperte che la coprono); altrimenti inclusa.
 */
async function classifyOpen(tx: Tx, cands: Candidate[], now: Date, tz: string, o: { overwrite: boolean; cancel: Set<string> }): Promise<PreviewSlot[]> {
  const byField = new Map<string, Candidate[]>();
  for (const c of cands) (byField.get(c.fieldId) ?? byField.set(c.fieldId, []).get(c.fieldId)!).push(c);
  // prenotazioni, occupazioni e righe si dividono per giorno locale: una cella guarda solo quelle del suo giorno (una ricorrenza di
  // 400 giorni non costa celle x righe sotto il lock)
  type Bucket<T> = Map<string, T[]>;
  const dayKey = (d: Date) => ymd(utcToLocal(d, tz));
  const bucket = <T extends { startAt: Date; endAt: Date }>(items: T[]): Bucket<T> => {
    const m: Bucket<T> = new Map();
    for (const it of items) {
      const keys = new Set<string>();
      for (let t = +it.startAt; t < +it.endAt; t += 12 * 3600_000) keys.add(dayKey(new Date(t)));
      keys.add(dayKey(new Date(+it.endAt - 1)));
      for (const k of keys) (m.get(k) ?? m.set(k, []).get(k)!).push(it);
    }
    return m;
  };
  const data = new Map<string, { bks: Bucket<{ id: string; startAt: Date; endAt: Date }>; evs: Bucket<ExternalEventRow>; rows: Bucket<Awaited<ReturnType<typeof overlappingSlotRows>>[number]> }>();
  for (const [fieldId, cs] of byField) {
    const lo = new Date(Math.min(...cs.map((c) => +c.start)));
    const hi = new Date(Math.max(...cs.map((c) => +c.end)));
    const bks = await tx
      .select({ id: bookings.id, startAt: bookings.startAt, endAt: bookings.endAt })
      .from(bookings)
      .where(and(eq(bookings.fieldId, fieldId), inArray(bookings.status, [...ACTIVE_BOOKING]), lt(bookings.startAt, hi), gt(bookings.endAt, lo)));
    data.set(fieldId, { bks: bucket(bks), evs: bucket(await overlappingEvents(tx, fieldId, lo, hi)), rows: bucket(await overlappingSlotRows(tx, fieldId, lo, hi)) });
  }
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
    const d = data.get(c.fieldId)!;
    const k = dayKey(c.start);
    const over = (d.bks.get(k) ?? []).filter((b) => b.startAt < c.end && b.endAt > c.start).map((b) => b.id);
    if (over.length > 0 && !(o.overwrite && over.every((id) => o.cancel.has(id)))) {
      exclude("booked");
      continue;
    }
    const events = (d.evs.get(k) ?? []).filter((e) => e.startAt < c.end && e.endAt > c.start);
    if (events.some((e) => e.source === MOVE_HOLD_SOURCE)) {
      exclude("held");
      continue;
    }
    if (events.length > 0 && !o.overwrite) {
      exclude(events.some((e) => e.kind === "closed") ? "closed" : "external");
      continue;
    }
    if (over.length === 0 && events.length === 0 && openByRows(d.rows.get(k) ?? [], c.start, c.end)) {
      exclude("already_open");
      continue;
    }
    out.push({ ...base, status: "included" });
  }
  return out;
}

/**
 * Elenco (tratti contigui con lo stesso esito e lo stesso giorno) e conteggi: le mezz'ore e i minuti veri. `all` e' in ordine di
 * candidato (per campo e inizio).
 */
const summarize = (all: PreviewSlot[], tz: string): DelegationPreview => {
  const slots: PreviewSlot[] = [];
  const day = (d: Date) => ymd(utcToLocal(d, tz));
  for (const x of [...all].sort((a, b) => (a.fieldId < b.fieldId ? -1 : a.fieldId > b.fieldId ? 1 : +a.startAt - +b.startAt))) {
    const prev = slots[slots.length - 1];
    if (prev && prev.fieldId === x.fieldId && prev.status === x.status && prev.reason === x.reason && +prev.endAt === +x.startAt && day(prev.startAt) === day(x.startAt)) prev.endAt = x.endAt;
    else slots.push({ ...x });
  }
  const sum = (status: PreviewSlot["status"]) => all.filter((s) => s.status === status);
  const minutes = (xs: PreviewSlot[]) => xs.reduce((n, s) => n + (+s.endAt - +s.startAt) / 60_000, 0);
  return {
    slots,
    included: sum("included").length,
    excluded: sum("excluded").length,
    includedMinutes: minutes(sum("included")),
    excludedMinutes: minutes(sum("excluded")),
  };
};

/** «Controlla le occorrenze»: elenca gli slot inclusi/esclusi senza cambiare niente; con `overwrite` anche il codice delle prenotazioni. */
export async function previewOpenSlots(
  structureId: string,
  spec: DelegationSpec,
  opts: { now?: Date; overwrite?: boolean; withBookings?: boolean } = {},
): Promise<OpenPreview | { error: string }> {
  const now = opts.now ?? new Date();
  const ex = await expand(db, structureId, spec);
  if ("error" in ex) return ex;
  const overwrite = opts.overwrite === true;
  const doomed = overwrite ? await doomedOf(db, ex.cands, now) : [];
  const slots = await classifyOpen(db as unknown as Tx, ex.cands, now, ex.st.timezone, { overwrite, cancel: new Set(doomed.map((b) => b.id)) });
  const extra: Partial<OpenPreview> = {};
  if (overwrite && opts.withBookings) {
    extra.bookingList = doomed;
    // che cosa si aprirebbe ancora se le prenotazioni elencate restassero valide
    extra.leftAfterSkip = summarize(await classifyOpen(db as unknown as Tx, ex.cands, now, ex.st.timezone, { overwrite: true, cancel: new Set() }), ex.st.timezone).included > 0;
  }
  return { ...summarize(slots, ex.st.timezone), ...(overwrite ? { previewToken: bookingsToken(doomed), bookings: doomed.length } : {}), ...extra };
}

/* ───────────────────────── Risposta salvata per le ripetizioni ───────────────────────── */

interface StoredOpen {
  hash: string;
  result: { openingId: string; preview: { included: number; excluded: number; includedMinutes?: number; excludedMinutes?: number; slots: Array<Omit<PreviewSlot, "startAt" | "endAt"> & { startAt: string; endAt: string }> }; cancelledBookingIds: string[]; skippedBookingIds?: string[] };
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
  // una risposta salvata prima dei minuti li ricava dalle mezz'ore
  preview: {
    ...s.preview,
    includedMinutes: s.preview.includedMinutes ?? s.preview.included * 30,
    excludedMinutes: s.preview.excludedMinutes ?? s.preview.excluded * 30,
    slots: s.preview.slots.map((x) => ({ ...x, startAt: new Date(x.startAt), endAt: new Date(x.endAt) })),
  },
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
      const ex = await expand(tx, structureId, spec);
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
      const classified = await classifyOpen(tx, cands, now, st.timezone, { overwrite, cancel });
      const preview = summarize(classified, st.timezone);
      if (preview.included === 0) return { status: "rejected", reason: "nothing_to_open", preview };
      if (!(await claimKey(tx, key, KEY_SCOPE))) {
        // perso la corsa con una richiesta identica: la sua risposta e' gia' salvata
        const replay = key ? await replayOf(tx, key, hash) : undefined;
        return replay ?? { status: "rejected", reason: "key_reused" };
      }

      const openingId = randomUUID();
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
        for (const fid of fieldIds) {
          const mineCells = includedOf(fid);
          if (mineCells.length === 0) continue;
          const lo = new Date(Math.min(...mineCells.map((s) => +s.startAt)));
          const hi = new Date(Math.max(...mineCells.map((s) => +s.endAt)));
          for (const ev of await overlappingEvents(tx, fid, lo, hi)) {
            if (ev.source !== MOVE_HOLD_SOURCE && mineCells.some((s) => s.startAt < ev.endAt && s.endAt > ev.startAt)) seen.set(ev.id, ev);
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
              ...(ev.note ? { note: ev.note, ...(closed && cleanEventNote(ev.source, ev.note) ? { conflictDetails: cleanEventNote(ev.source, ev.note)! } : {}) } : {}),
              publicNote: ev.publicNote,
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

      // 7. gli intervalli diventano aperti: UNA riga esatta per tratto contiguo dello stesso giorno (non una per mezz'ora); le
      // righe vicine e la nuova si saldano per copertura. Il campo esce dalle verifiche che la copertura rende inutili.
      const dayOf = (d: Date) => ymd(utcToLocal(d, st.timezone));
      for (const fieldId of fieldIds) {
        const cells = includedOf(fieldId).sort((a, b) => +a.startAt - +b.startAt);
        const runs: Array<{ from: Date; to: Date }> = [];
        for (const x of cells) {
          const prev = runs[runs.length - 1];
          if (prev && +x.startAt === +prev.to && dayOf(x.startAt) === dayOf(prev.from)) prev.to = x.endAt;
          else runs.push({ from: x.startAt, to: x.endAt });
        }
        for (const r of runs) {
          await upsertSlot(tx, fieldId, r.from, r.to, { state: "VERIFIED_FREE", source: "opened", sourceRef: openingId });
          await cancelCoveredChecks(c, fieldId, r.from, r.to);
          toArbitrate.push({ fieldId, start: r.from, end: r.to });
        }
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
          includedMinutes: preview.includedMinutes,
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
