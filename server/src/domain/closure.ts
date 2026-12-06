/**
 * Chiusura di tutta la struttura (Trello #82, D39): un intervallo (o piu) chiuso su tutti i campi attivi in
 * una sola transazione. Ogni campo riceve un evento esterno `closed` per intervallo (stessa `markBusy`
 * dell'occupazione di un campo: slot, opzioni, verifiche, conflitti); le prenotazioni sovrapposte si
 * annullano con la nota come motivo. Le chiusure si sommano (si chiude solo cio che non lo e' gia) e la riapertura e' per intervalli,
 * senza limiti: libera gli eventi chiusi che li sovrappongono e ricrea il resto.
 */
import { and, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import { db, schema } from "../db/client";
import { runInOperation } from "../metering";
import { canActOnStructure } from "./access";
import { dayBounds, legacyGridEnd } from "./grid";
import { evaluateOptionTx } from "./availability";
import type { Actor, CommandResult } from "./commands";
import { closeOp, openOp } from "./metering";
import { auditSeriesReleased, markBusy, releaseInTx, seriesFromRows } from "./external";
import type { ExternalEventRow } from "./slots";
import { closePendingRequestInTx, pendingTargetFields } from "./change-requests";
import { bookedOn, bookingsToken, minusBookings, overwriteGate, type PreviewBooking } from "./overwrite";
import { audit, claimKey, lockFields, runTx } from "./tx";
import { addDays, parseYMD, utcToLocal, ymd } from "./time";

const { externalEvents, bookings, fields } = schema;

export interface ClosureRange {
  from: Date;
  to: Date;
}

/**
 * Intervalli ordinati e uniti; null se non validi (vuoti o con `from >= to`). Nessun limite di numero o di durata.
 * Gli intervalli sovrapposti o contigui si fondono; con gli orari della struttura (`st`) si fondono anche i giorni
 * interi consecutivi (chiusura di un giorno -> apertura del successivo): una sola serie, un solo evento per campo.
 */
export function normalizeRanges(ranges: ClosureRange[], st?: ClosureStructureTimes): ClosureRange[] | null {
  if (ranges.length < 1) return null;
  if (ranges.some((r) => Number.isNaN(r.from.getTime()) || Number.isNaN(r.to.getTime()) || !(r.from < r.to))) return null;
  const merged = mergeRanges(ranges, st);
  // fuori dall'orario di gioco non resta niente da chiudere: mai una lista vuota (un filtro vuoto non deve combaciare con tutto)
  return merged.length > 0 ? merged : null;
}

/** Unisce (senza validare) intervalli sovrapposti o contigui e, con `st`, i giorni interi consecutivi. */
export function mergeRanges(ranges: ClosureRange[], st?: ClosureStructureTimes): ClosureRange[] {
  const sorted = [...ranges].sort((a, b) => a.from.getTime() - b.from.getTime());
  const out: ClosureRange[] = [];
  for (const r of sorted) {
    const prev = out[out.length - 1];
    if (prev && r.from <= prev.to) {
      if (r.to > prev.to) prev.to = r.to;
      continue;
    }
    if (prev && st && isWholeDay(prev, st) && isWholeDay(r, st) && ymd(addDays(parseYMD(lastDayOf(prev, st)), 1)) === localDate(r.from, st.timezone)) {
      prev.to = r.to;
      continue;
    }
    out.push({ from: r.from, to: r.to });
  }
  return st ? out.flatMap((r) => splitDays(r, st)) : out;
}

/**
 * Invariante di ogni evento chiuso: o una serie di giorni interi, o una fascia dentro un solo giorno. Un intervallo di piu
 * giorni che non e' una serie intera si divide al confine di giorno: un giorno per volta, limitato all'orario di gioco (la
 * notte non e' chiusura da raccontare), con i giorni interi consecutivi di nuovo uniti in una serie.
 */
export function splitDays(r: ClosureRange, st: ClosureStructureTimes): ClosureRange[] {
  const first = localDate(r.from, st.timezone);
  const last = lastDayOf(r, st);
  if (isWholeDay(r, st)) return [r];
  if (first === last) {
    // una fascia di un solo giorno si limita all'orario di gioco; fuori da quello non resta niente da chiudere
    const win = dayRange(first, st);
    if (!win) return [];
    const from = r.from > win.from ? r.from : win.from;
    const to = r.to < win.to ? r.to : win.to;
    return from < to ? [{ from, to }] : [];
  }
  // tempo costante: primo giorno (parziale), una serie unica di giorni interi per quelli in mezzo, ultimo giorno (parziale)
  const clip = (d: string): ClosureRange | null => {
    const win = dayRange(d, st);
    if (!win) return null;
    const from = r.from > win.from ? r.from : win.from;
    const to = r.to < win.to ? r.to : win.to;
    return from < to ? { from, to } : null;
  };
  const dayAfter = ymd(addDays(parseYMD(first), 1));
  const dayBefore = ymd(addDays(parseYMD(last), -1));
  const midFrom = dayAfter <= dayBefore ? dayRange(dayAfter, st) : null;
  const midTo = dayAfter <= dayBefore ? dayRange(dayBefore, st) : null;
  const pieces = [clip(first), midFrom && midTo && midFrom.from < midTo.to ? { from: midFrom.from, to: midTo.to } : null, clip(last)].filter((x): x is ClosureRange => !!x);
  // giorni interi consecutivi: una serie sola
  const out: ClosureRange[] = [];
  for (const piece of pieces) {
    const prev = out[out.length - 1];
    if (prev && isWholeDay(prev, st) && isWholeDay(piece, st) && ymd(addDays(parseYMD(lastDayOf(prev, st)), 1)) === localDate(piece.from, st.timezone)) prev.to = piece.to;
    else out.push({ from: piece.from, to: piece.to });
  }
  return out;
}

/** Il giorno `YYYY-MM-DD` dall'apertura alla chiusura della struttura (anche il ritaglio finale, Trello #117). */
export function dayRange(date: string, structure: { openingTime: string; closingTime: string; timezone: string }): ClosureRange | null {
  const b = dayBounds(parseYMD(date), structure);
  return b ? { from: b.open, to: b.close } : null;
}

export interface ClosureStructureTimes {
  openingTime: string;
  closingTime: string;
  timezone: string;
}

/** Giorno locale (`YYYY-MM-DD`) dell'istante. */
const localDate = (d: Date, tz: string) => ymd(utcToLocal(d, tz));

/** Ultimo giorno locale coperto dall'intervallo (la fine esclusiva non conta). */
const lastDayOf = (r: ClosureRange, st: ClosureStructureTimes) => localDate(new Date(r.to.getTime() - 1), st.timezone);

/** L'intervallo va dall'apertura del giorno in cui inizia alla chiusura del giorno in cui finisce (anche piu giorni). */
export function isWholeDay(r: ClosureRange, st: ClosureStructureTimes): boolean {
  const first = dayRange(localDate(r.from, st.timezone), st);
  const last = dayRange(lastDayOf(r, st), st);
  if (!first || !last || first.from.getTime() !== r.from.getTime()) return false;
  if (last.to.getTime() === r.to.getTime()) return true;
  // chiusure salvate prima della griglia ancorata: finivano alla fine dell'ultimo slot da 90' dall'apertura
  const old = legacyGridEnd(parseYMD(lastDayOf(r, st)), st);
  return !!old && old.getTime() === r.to.getTime();
}

/**
 * `a` meno le parti coperte da `cut` (entrambi ordinati e uniti). Con gli orari della struttura (`st`) un bordo creato dal
 * taglio si porta sull'orario di gioco: il resto non comincia nella notte dopo la chiusura ne' finisce nella notte prima
 * dell'apertura, cosi il resto di un giorno intero resta un giorno intero.
 */
export function subtractRanges(a: ClosureRange[], cut: ClosureRange[], st?: ClosureStructureTimes): ClosureRange[] {
  const parts: Array<ClosureRange & { cutFrom: boolean; cutTo: boolean }> = [];
  for (const r of a) {
    let from = r.from;
    let cutFrom = false;
    for (const c of cut) {
      if (c.to <= from || c.from >= r.to) continue;
      if (c.from > from) parts.push({ from, to: c.from, cutFrom, cutTo: true });
      if (c.to > from) {
        from = c.to;
        cutFrom = true;
      }
      if (from >= r.to) break;
    }
    if (from < r.to) parts.push({ from, to: r.to, cutFrom, cutTo: false });
  }
  if (!st) return parts.map(({ from, to }) => ({ from, to }));
  const out: ClosureRange[] = [];
  for (const p of parts) {
    const from = p.cutFrom ? snapForward(p.from, st) : p.from;
    const to = p.cutTo ? snapBackward(p.to, st) : p.to;
    if (from < to) out.push(...splitDays({ from, to }, st));
  }
  return out;
}

/** Il primo istante di gioco da `t` in avanti (notte, o prima dell'apertura, porta all'apertura). */
function snapForward(t: Date, st: ClosureStructureTimes): Date {
  const day = dayRange(localDate(t, st.timezone), st);
  if (!day) return t;
  if (t < day.from) return day.from;
  if (t >= day.to) return dayRange(ymd(addDays(parseYMD(localDate(t, st.timezone)), 1)), st)?.from ?? t;
  return t;
}

/** L'ultimo istante di gioco fino a `t` (notte, o dopo la chiusura, porta alla chiusura). */
function snapBackward(t: Date, st: ClosureStructureTimes): Date {
  const probe = new Date(t.getTime() - 1);
  const day = dayRange(localDate(probe, st.timezone), st);
  if (!day) return t;
  if (t > day.to) return day.to;
  if (t <= day.from) return dayRange(ymd(addDays(parseYMD(localDate(probe, st.timezone)), -1)), st)?.to ?? t;
  return t;
}

export interface ClosureRun extends ClosureRange {
  /** Uno o piu giorni interi consecutivi; false per una fascia oraria. */
  wholeDay: boolean;
}

/** Intervalli ordinati e uniti per la lettura: i giorni interi consecutivi diventano una serie, le fasce restano tali. */
export function groupRuns(ranges: ClosureRange[], st: ClosureStructureTimes): ClosureRun[] {
  return mergeRanges(ranges, st).map((r) => ({ ...r, wholeDay: isWholeDay(r, st) }));
}

/**
 * Per ogni evento del calendario: `structureWide` (chiuso e, su ogni campo attivo, le chiusure attive del campo lo coprono
 * per intero nell'orario di gioco: la notte fra due giorni non conta) e `wholeDay` (dall'apertura di un giorno alla chiusura
 * dello stesso o di un giorno successivo).
 */
export async function eventFlags(
  structureId: string,
  evs: Array<{ id: string; kind: string; startAt: Date; endAt: Date }>,
): Promise<Map<string, { structureWide: boolean; wholeDay: boolean }>> {
  const out = new Map<string, { structureWide: boolean; wholeDay: boolean }>();
  if (evs.length === 0) return out;
  const [st] = await db.select().from(schema.structures).where(eq(schema.structures.id, structureId));
  const closedEvs = evs.filter((e) => e.kind === "closed");
  // nessuna chiusura nella vista: niente da cercare sugli altri campi
  if (closedEvs.length === 0) {
    for (const e of evs) out.set(e.id, { structureWide: false, wholeDay: st ? isWholeDay({ from: e.startAt, to: e.endAt }, st) : false });
    return out;
  }
  const fieldIds = await activeFieldIds(structureId);
  const minStart = new Date(Math.min(...closedEvs.map((e) => e.startAt.getTime())));
  const maxEnd = new Date(Math.max(...closedEvs.map((e) => e.endAt.getTime())));
  const closed = fieldIds.length
    ? await db
        .select({ fieldId: externalEvents.fieldId, startAt: externalEvents.startAt, endAt: externalEvents.endAt })
        .from(externalEvents)
        .where(
          and(
            inArray(externalEvents.fieldId, fieldIds),
            eq(externalEvents.kind, "closed"),
            isNull(externalEvents.releasedAt),
            lt(externalEvents.startAt, maxEnd),
            gt(externalEvents.endAt, minStart),
          ),
        )
    : [];
  // per campo, le chiusure attive unite: l'evento e' «di struttura» se ogni campo attivo lo copre per intero
  const byField = new Map<string, ClosureRange[]>();
  for (const e of closed) (byField.get(e.fieldId) ?? byField.set(e.fieldId, []).get(e.fieldId)!).push({ from: e.startAt, to: e.endAt });
  const merged = new Map([...byField].map(([f, rs]) => [f, mergeRanges(rs, st)]));
  for (const e of evs) {
    const structureWide =
      e.kind === "closed" &&
      fieldIds.length > 0 &&
      fieldIds.every((f) => {
        const own = merged.get(f) ?? [];
        // coperto per intero nell'orario di gioco: niente resta una volta tolte le chiusure del campo
        return st ? subtractRanges([{ from: e.startAt, to: e.endAt }], own, st).length === 0 : own.some((r) => r.from <= e.startAt && r.to >= e.endAt);
      });
    out.set(e.id, { structureWide, wholeDay: st ? isWholeDay({ from: e.startAt, to: e.endAt }, st) : false });
  }
  return out;
}

type DbLike = Pick<typeof db, "select">;

/** Per campo, cio che la chiusura chiuderebbe davvero: gli intervalli meno le chiusure attive del campo (sola lettura). */
async function closureTodo(q: DbLike, fieldIds: string[], ranges: ClosureRange[], st?: ClosureStructureTimes): Promise<Map<string, ClosureRange[]>> {
  const lo = ranges[0]!.from;
  const hi = ranges[ranges.length - 1]!.to;
  const existing = await q
    .select({ fieldId: externalEvents.fieldId, startAt: externalEvents.startAt, endAt: externalEvents.endAt })
    .from(externalEvents)
    .where(
      and(
        inArray(externalEvents.fieldId, fieldIds),
        eq(externalEvents.kind, "closed"),
        isNull(externalEvents.releasedAt),
        lt(externalEvents.startAt, hi),
        gt(externalEvents.endAt, lo),
      ),
    );
  const closedOf = new Map<string, ClosureRange[]>();
  for (const e of existing) (closedOf.get(e.fieldId) ?? closedOf.set(e.fieldId, []).get(e.fieldId)!).push({ from: e.startAt, to: e.endAt });
  const todo = new Map<string, ClosureRange[]>();
  for (const fieldId of fieldIds) todo.set(fieldId, subtractRanges(ranges, mergeRanges(closedOf.get(fieldId) ?? []), st));
  return todo;
}

async function activeFieldIds(structureId: string, q: DbLike = db): Promise<string[]> {
  const rows = await q.select({ id: fields.id }).from(fields).where(and(eq(fields.structureId, structureId), eq(fields.status, "active")));
  return rows.map((r) => r.id);
}

/** Hash of the bookings a closure would cancel (kept under its old name: same function as `bookingsToken`). */
export function closurePreviewToken(rows: Array<{ id: string; fieldId: string; startAt: Date; endAt: Date }>): string {
  return bookingsToken(rows);
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join(",") === [...b].sort().join(",");

/** Marker: the active fields changed between the read and the lock, the whole body runs again with the new list. */
const RETRY = Symbol("closure-retry");
const MAX_ATTEMPTS = 3;

export interface CloseStructureInput {
  structureId: string;
  ranges: ClosureRange[];
  note?: string;
  /** Token of the preview the gestore saw: required when the closure cancels bookings (`preview_required` / `preview_changed`). */
  previewToken?: string;
  /** With the token: close everything except the times of the listed bookings, which stay valid (`nothing_left` when no time remains). */
  skipBooked?: boolean;
  /** Solo questo campo (attivo e della struttura); senza, tutti i campi attivi. */
  fieldId?: string;
  actor: Actor;
  idempotencyKey?: string;
}

/** `nothingToClose`: duplicate perche' tutto era gia chiuso (non una ripetizione della stessa richiesta). */
export type CloseStructureResult = CommandResult & { conflictBookingIds?: string[]; skippedBookingIds?: string[]; nothingToClose?: boolean };

export async function closeStructure(input: CloseStructureInput): Promise<CloseStructureResult> {
  const [st] = await db.select().from(schema.structures).where(eq(schema.structures.id, input.structureId));
  const ranges = normalizeRanges(input.ranges, st);
  if (!ranges) return { status: "rejected", reason: "invalid_interval" };
  if (!(await canActOnStructure(input.actor, input.structureId))) return { status: "rejected", reason: "forbidden" };
  // un campo solo: deve essere attivo e della struttura, altrimenti non esiste per questa chiusura
  const fieldSet = async (q: DbLike = db): Promise<string[]> => {
    const active = await activeFieldIds(input.structureId, q);
    return input.fieldId ? active.filter((id) => id === input.fieldId) : active;
  };
  let fieldIds = await fieldSet();
  if (fieldIds.length === 0) return { status: "rejected", reason: input.fieldId ? "not_found" : "no_fields" };
  const note = input.note?.trim() || undefined;
  const [singleField] = input.fieldId ? await db.select({ name: fields.name }).from(fields).where(eq(fields.id, input.fieldId)) : [];

  const op = await openOp("external_event", { structureId: input.structureId, actor: input.actor });
  const attempt = async (ids: string[]): Promise<CloseStructureResult | typeof RETRY> => {
    // un evento sopra una prenotazione chiude la sua richiesta di spostamento, il cui blocco puo stare su un altro campo
    const targets: string[] = [];
    for (const id of ids) targets.push(...(await pendingTargetFields({ fromFieldId: id })));
    return runTx(async (c) => {
      await lockFields(c.tx, [...ids, ...targets]);
      // un campo attivato o disattivato fra la lettura e il blocco: la lista bloccata non basta piu, si rilegge tutto
      if (!sameSet(await fieldSet(c.tx), ids)) return RETRY;
      // le prenotazioni che la chiusura annulla (il filtro dell'anteprima): lette dopo i blocchi e PRIMA della chiave, cosi un rifiuto non la consuma
      const doomed = await bookedOn(c.tx, ids, ranges);
      // la chiusura chiede sempre l'anteprima: senza prenotazioni da annullare non serve il codice
      const gate = overwriteGate(doomed, { requirePreview: true, previewToken: input.previewToken, skipBooked: input.skipBooked });
      if ("reject" in gate) return { status: "rejected", reason: gate.reject } as CloseStructureResult;
      const skipped = gate.skip;
      // su ogni campo si chiude solo cio che non e' gia chiuso (le chiusure esistenti tengono evento e nota)
      let todo = await closureTodo(c.tx, ids, ranges, st);
      if (skipped.length > 0) {
        const left = new Map<string, ClosureRange[]>();
        for (const [fieldId, parts] of todo) left.set(fieldId, minusBookings(parts, skipped.filter((b) => b.fieldId === fieldId), st));
        // niente da chiudere perche' le prenotazioni coprono tutto (non perche' era gia tutto chiuso)
        if ([...todo.values()].some((x) => x.length > 0) && [...left.values()].every((x) => x.length === 0)) return { status: "rejected", reason: "nothing_left" } as CloseStructureResult;
        todo = left;
      }
      if (!(await claimKey(c.tx, input.idempotencyKey, "closeStructure"))) return { status: "duplicate" } as CloseStructureResult;
      // le prenotazioni che la chiusura annulla chiudono prima le loro richieste di spostamento (su qualunque campo): il giocatore
      // riceve solo l'annullamento, mai un «spostamento non più possibile», qualunque sia l'ordine dei campi
      if (skipped.length === 0 && doomed.length > 0) {
        const rows = await c.tx.select().from(bookings).where(inArray(bookings.id, doomed.map((b) => b.id)));
        for (const b of rows) await closePendingRequestInTx(c, b, input.actor, "booking_cancelled_by_structure");
      }
      if ([...todo.values()].every((x) => x.length === 0)) return { status: "duplicate", nothingToClose: true } as CloseStructureResult;
      const conflictBookingIds: string[] = [];
      for (const fieldId of [...ids].sort()) {
        const parts = todo.get(fieldId)!;
        if (parts.length === 0) continue;
        for (const r of parts) {
          const res = await markBusy(c, {
            fieldId,
            structureId: input.structureId,
            from: r.from,
            to: r.to,
            kind: "closed",
            source: "gestore",
            scope: input.fieldId ? "field" : "structure",
            note,
            conflictDetails: note,
            createdByUserId: input.actor.userId,
            optionState: "unavailable",
            quiet: true,
            actor: input.actor,
          });
          conflictBookingIds.push(...res.conflictBookingIds);
        }
        c.events.push({ type: "calendar.updated", structureId: input.structureId, fieldId });
      }
      await audit(c.tx, {
        type: "structure.closure.recorded",
        entityType: "structure",
        entityId: input.structureId,
        actorUserId: input.actor.userId,
        actorRole: input.actor.role,
        channel: input.actor.channel,
        structureId: input.structureId,
        // la nota resta nel registro per la storia; il ponte telefono-chat non la legge mai (D38, D39)
        payload: {
          ranges: ranges.map((r) => ({ from: r.from.toISOString(), to: r.to.toISOString() })),
          fieldIds: ids,
          ...(input.fieldId ? { fieldId: input.fieldId, fieldName: singleField?.name } : {}),
          kind: "closed",
          conflicts: conflictBookingIds,
          ...(skipped.length > 0 ? { skipped: skipped.map((b) => b.id) } : {}),
          ...(note ? { note } : {}),
        },
      });
      return { status: "applied", conflictBookingIds, ...(skipped.length > 0 ? { skippedBookingIds: skipped.map((b) => b.id) } : {}) } as CloseStructureResult;
    });
  };
  const run = async (): Promise<CloseStructureResult> => {
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      const r = await attempt(fieldIds);
      if (r !== RETRY) return r;
      fieldIds = await fieldSet();
      if (fieldIds.length === 0) return { status: "rejected", reason: input.fieldId ? "not_found" : "no_fields" };
    }
    return { status: "rejected", reason: "preview_changed" };
  };
  const result = op ? await runInOperation(op, run) : await run();
  await closeOp(op, "completed");
  return result;
}

export type ClosurePreviewBooking = PreviewBooking;

/** Prenotazioni che la chiusura annullerebbe (sola lettura, nessun nome di giocatore). */
export async function previewClosure(input: {
  structureId: string;
  ranges: ClosureRange[];
  /** Solo questo campo (attivo e della struttura); senza, tutti i campi attivi. */
  fieldId?: string;
  actor: Actor;
}): Promise<CommandResult & { bookings?: ClosurePreviewBooking[]; changes?: boolean; previewToken?: string; leftAfterSkip?: boolean }> {
  const [st] = await db.select().from(schema.structures).where(eq(schema.structures.id, input.structureId));
  const ranges = normalizeRanges(input.ranges, st);
  if (!ranges) return { status: "rejected", reason: "invalid_interval" };
  if (!(await canActOnStructure(input.actor, input.structureId))) return { status: "rejected", reason: "forbidden" };
  const active = await activeFieldIds(input.structureId);
  const fieldIds = input.fieldId ? active.filter((id) => id === input.fieldId) : active;
  if (fieldIds.length === 0) return { status: "rejected", reason: input.fieldId ? "not_found" : "no_fields" };
  const rows = await bookedOn(db, fieldIds, ranges);
  // `changes` = la chiusura chiuderebbe qualcosa di nuovo (false: e' gia tutto chiuso, niente da proporre)
  const todo = await closureTodo(db, fieldIds, ranges, st);
  // `leftAfterSkip` = lasciando le prenotazioni resterebbe qualcosa da chiudere
  const leftAfterSkip = [...todo].some(([fieldId, parts]) => minusBookings(parts, rows.filter((b) => b.fieldId === fieldId), st).length > 0);
  return { status: "applied", bookings: rows, changes: [...todo.values()].some((x) => x.length > 0), previewToken: bookingsToken(rows), leftAfterSkip };
}

/**
 * Riapre per intervalli: ogni evento `closed` attivo della struttura (tutti i campi, anche le chiusure di un solo campo)
 * che li sovrappone viene liberato e, fuori dagli intervalli, ricreato con stessa fonte, nota e autore. Una sola
 * transazione, un solo registro; se non c'e niente da riaprire e' `duplicate`.
 */
export async function reopenClosure(input: { structureId: string; ranges: ClosureRange[]; actor: Actor; open?: boolean; series?: "from"; seriesId?: string }): Promise<CommandResult & { released?: number }> {
  const [st] = await db.select().from(schema.structures).where(eq(schema.structures.id, input.structureId));
  const ranges = normalizeRanges(input.ranges, st);
  if (!ranges) return { status: "rejected", reason: "invalid_interval" };
  if (!(await canActOnStructure(input.actor, input.structureId))) return { status: "rejected", reason: "forbidden" };
  const allFields = (await db.select({ id: fields.id }).from(fields).where(eq(fields.structureId, input.structureId))).map((f) => f.id);
  if (allFields.length === 0) return { status: "rejected", reason: "not_found" };

  const op = await openOp("external_event", { structureId: input.structureId, actor: input.actor });
  const reopened: string[] = [];
  const lo = ranges[0]!.from;
  const hi = ranges[ranges.length - 1]!.to;
  const result = await runTx<CommandResult & { released?: number }>(async (c) => {
    await lockFields(c.tx, allFields);
    const candidates = await c.tx
      .select()
      .from(externalEvents)
      .where(
        and(
          inArray(externalEvents.fieldId, allFields),
          eq(externalEvents.kind, "closed"),
          isNull(externalEvents.releasedAt),
          lt(externalEvents.startAt, hi),
          gt(externalEvents.endAt, lo),
        ),
      );
    const matched = candidates.filter((e) => ranges.some((r) => e.startAt < r.to && e.endAt > r.from));
    if (matched.length === 0) return { status: "duplicate" } as CommandResult;
    // «da questa in poi» (Trello #112): con la serie si liberano per intero anche le occorrenze successive non finite
    // (di tutti i campi della serie); le occorrenze scelte si riaprono solo negli intervalli, come sempre
    // «da questa in poi» vale solo per la serie indicata (`seriesId`): le altre chiusure trovate si riaprono come sempre
    const seriesExtra: ExternalEventRow[] = [];
    let seriesFirst: ExternalEventRow | undefined;
    if (input.series === "from" && input.seriesId) {
      const taken = new Set(matched.map((e) => e.id));
      for (const e of matched) if (e.seriesId === input.seriesId && (!seriesFirst || e.startAt < seriesFirst.startAt)) seriesFirst = e;
      if (seriesFirst) for (const e of await seriesFromRows(c.tx, seriesFirst)) if (!taken.has(e.id) && e.kind === "closed") seriesExtra.push(e);
    }
    const events = [...matched, ...seriesExtra];
    const inSeries = (e: ExternalEventRow) => !!seriesFirst && e.seriesId === input.seriesId;
    const wholeIds = new Set(seriesExtra.map((e) => e.id));
    const rangesOf = (e: ExternalEventRow): ClosureRange[] => (wholeIds.has(e.id) ? [{ from: e.startAt, to: e.endAt }] : ranges);
    // gli eventi di un solo campo hanno una riga di registro propria: il resto che resta chiuso la sostituisce
    const own = new Set(
      (
        await c.tx
          .select({ entityId: schema.eventsAudit.entityId })
          .from(schema.eventsAudit)
          .where(and(eq(schema.eventsAudit.entityType, "external_event"), eq(schema.eventsAudit.type, "external.booking.recorded"), inArray(schema.eventsAudit.entityId, events.map((e) => e.id))))
      ).map((x) => x.entityId),
    );
    // due gruppi, due righe di registro: le chiusure della serie (la sua riga racconta il rilascio) e le altre (riga normale)
    const mkGroup = () => ({ events: [] as ExternalEventRow[], released: [] as ClosureRange[], releasedOf: new Map<string, ClosureRange[]>() });
    const groups = { series: mkGroup(), rest: mkGroup() };
    for (const ev of events) {
      const g = inSeries(ev) ? groups.series : groups.rest;
      g.events.push(ev);
      const { released, releasedOf } = g;
      const evRanges = rangesOf(ev);
      for (const r of evRanges) {
        const f = ev.startAt > r.from ? ev.startAt : r.from;
        const t = ev.endAt < r.to ? ev.endAt : r.to;
        if (f < t) {
          released.push({ from: f, to: t });
          (releasedOf.get(ev.fieldId) ?? releasedOf.set(ev.fieldId, []).get(ev.fieldId)!).push({ from: f, to: t });
        }
      }
      // prima il resto che resta chiuso (come updateExternalEvent), poi la liberazione: le opzioni sotto il resto non si riaprono
      for (const part of subtractRanges([{ from: ev.startAt, to: ev.endAt }], evRanges, st)) {
        const res = await markBusy(c, {
          fieldId: ev.fieldId,
          structureId: ev.structureId,
          from: part.from,
          to: part.to,
          kind: "closed",
          source: ev.source ?? "gestore",
          scope: "structure",
          ...(ev.note ? { note: ev.note, conflictDetails: ev.note } : {}),
          createdByUserId: ev.createdByUserId,
          optionState: "unavailable",
          quiet: true,
          seriesId: ev.seriesId,
          actor: input.actor,
        });
        if (own.has(ev.id)) {
          await audit(c.tx, {
            type: "external.booking.recorded",
            entityType: "external_event",
            entityId: res.eventId,
            actorUserId: input.actor.userId,
            actorRole: input.actor.role,
            channel: input.actor.channel,
            structureId: ev.structureId,
            payload: { fieldId: ev.fieldId, from: part.from, to: part.to, kind: "closed", conflicts: res.conflictBookingIds, replaces: ev.id },
          });
        }
      }
      const r = await releaseInTx(c, ev, input.actor, { audit: false, open: input.open });
      if (r) reopened.push(...r);
    }
    // il registro dice cio che si e' riaperto davvero (ogni evento ristretto agli intervalli chiesti, uniti), non cio che si e' chiesto
    const writeReleased = async (g: ReturnType<typeof mkGroup>, seriesId?: string) => {
      if (g.events.length === 0) return;
      const { released, releasedOf } = g;
      await audit(c.tx, {
        type: "structure.closure.released",
        entityType: "structure",
        entityId: input.structureId,
        actorUserId: input.actor.userId,
        actorRole: input.actor.role,
        channel: input.actor.channel,
        structureId: input.structureId,
        payload: {
          ranges: mergeRanges(released, st).map((r) => ({ from: r.from.toISOString(), to: r.to.toISOString() })),
          fieldIds: [...new Set(g.events.map((e) => e.fieldId))],
          // per campo, la parte riaperta davvero: il ponte telefono-chat toglie da ogni campo la chiusura che questa annulla
          byField: [...releasedOf].map(([fieldId, rs]) => ({ fieldId, ranges: mergeRanges(rs, st).map((r) => ({ from: r.from.toISOString(), to: r.to.toISOString() })) })),
          // tutti eventi di un solo campo (non di una chiusura di struttura): il ponte racconta «{campo} riaperto», non «Struttura riaperta»
          ...(g.events.every((e) => own.has(e.id))
            ? { perField: [...releasedOf].map(([fieldId, rs]) => ({ fieldId, ranges: mergeRanges(rs, st).map((r) => ({ from: r.from.toISOString(), to: r.to.toISOString() })) })) }
            : {}),
          // la riga della serie (`external.series.released`) racconta il rilascio: questa non compare fra le azioni recenti
          ...(seriesId ? { seriesId } : {}),
        },
      });
    };
    await writeReleased(groups.rest);
    await writeReleased(groups.series, input.seriesId);
    let releasedOccurrences = 0;
    if (seriesFirst) {
      await auditSeriesReleased(c, input.actor, seriesFirst, groups.series.events);
      releasedOccurrences = new Set(groups.series.events.map((e) => e.startAt.getTime())).size;
    }
    return { status: "applied", ...(input.series === "from" ? { released: releasedOccurrences } : {}) } as CommandResult & { released?: number };
  });
  if (result.status === "applied") for (const id of [...new Set(reopened)]) await evaluateOptionTx(id);
  await closeOp(op, "completed");
  return result;
}
