/**
 * Chiusura di tutta la struttura (Trello #82, D39): un intervallo (o piu) chiuso su tutti i campi attivi in
 * una sola transazione. Ogni campo riceve un evento esterno `closed` per intervallo (stessa `markBusy`
 * dell'occupazione di un campo: slot, opzioni, verifiche, conflitti); le prenotazioni sovrapposte si
 * annullano con la nota come motivo. La riapertura libera gli eventi chiusi dello stesso intervallo.
 */
import { and, asc, eq, gt, gte, inArray, isNull, lt, lte, or } from "drizzle-orm";
import { db, schema } from "../db/client";
import { runInOperation } from "../metering";
import { canActOnStructure } from "./access";
import { gridForDay } from "./calendar";
import { evaluateOptionTx } from "./availability";
import type { Actor, CommandResult } from "./commands";
import { closeOp, openOp } from "./metering";
import { markBusy, releaseInTx } from "./external";
import { closePendingRequestInTx, pendingTargetFields } from "./change-requests";
import { audit, claimKey, lockFields, runTx } from "./tx";
import { addDays, parseYMD, utcToLocal, ymd } from "./time";

const { externalEvents, bookings, fields } = schema;

export const CLOSURE_MAX_RANGES = 31;
export const CLOSURE_MAX_SPAN_DAYS = 62;

export interface ClosureRange {
  from: Date;
  to: Date;
}

/** Intervalli ordinati; null se non validi (vuoti, troppi, sovrapposti, troppo lontani). */
export function normalizeRanges(ranges: ClosureRange[]): ClosureRange[] | null {
  if (ranges.length < 1 || ranges.length > CLOSURE_MAX_RANGES) return null;
  if (ranges.some((r) => Number.isNaN(r.from.getTime()) || Number.isNaN(r.to.getTime()) || !(r.from < r.to))) return null;
  const sorted = [...ranges].sort((a, b) => a.from.getTime() - b.from.getTime());
  for (let i = 1; i < sorted.length; i++) if (sorted[i]!.from < sorted[i - 1]!.to) return null;
  const span = sorted[sorted.length - 1]!.to.getTime() - sorted[0]!.from.getTime();
  if (span > CLOSURE_MAX_SPAN_DAYS * 86400_000) return null;
  return sorted;
}

/** Il giorno `YYYY-MM-DD` dall'apertura alla chiusura della struttura (primo inizio, ultima fine della griglia). */
export function dayRange(date: string, structure: { openingTime: string; closingTime: string; timezone: string }): ClosureRange | null {
  const grid = gridForDay(parseYMD(date), structure.openingTime, structure.closingTime, structure.timezone);
  if (grid.length === 0) return null;
  return { from: grid[0]!.start, to: grid[grid.length - 1]!.end };
}

export interface ClosureStructureTimes {
  openingTime: string;
  closingTime: string;
  timezone: string;
}

/** Giorno locale (`YYYY-MM-DD`) dell'istante. */
const localDate = (d: Date, tz: string) => ymd(utcToLocal(d, tz));

/** L'intervallo e' esattamente l'apertura-chiusura del giorno in cui inizia. */
export function isWholeDay(r: ClosureRange, st: ClosureStructureTimes): boolean {
  const day = dayRange(localDate(r.from, st.timezone), st);
  return !!day && day.from.getTime() === r.from.getTime() && day.to.getTime() === r.to.getTime();
}

export interface ClosureRun extends ClosureRange {
  /** Giorni interi consecutivi (anche uno solo); false per una fascia oraria. */
  wholeDay: boolean;
}

/**
 * Intervalli ordinati raggruppati per la lettura: i giorni interi in giorni locali consecutivi diventano
 * un'unica serie (dal primo inizio all'ultima fine); le fasce orarie restano una per una.
 */
export function groupRuns(ranges: ClosureRange[], st: ClosureStructureTimes): ClosureRun[] {
  const sorted = [...ranges].sort((a, b) => a.from.getTime() - b.from.getTime());
  const runs: ClosureRun[] = [];
  let lastDay: string | null = null;
  for (const r of sorted) {
    const whole = isWholeDay(r, st);
    const day = localDate(r.from, st.timezone);
    const prev = runs[runs.length - 1];
    if (whole && prev?.wholeDay && lastDay) {
      const p = parseYMD(lastDay);
      if (ymd(addDays(p, 1)) === day) {
        prev.to = r.to;
        lastDay = day;
        continue;
      }
    }
    runs.push({ from: r.from, to: r.to, wholeDay: whole });
    lastDay = whole ? day : null;
  }
  return runs;
}

/**
 * Per ogni evento del calendario: `structureWide` (chiuso e, su ogni campo attivo, c'e' un evento chiuso attivo con
 * lo stesso inizio e la stessa fine) e `wholeDay` (l'intervallo e' il giorno intero della struttura).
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
            gte(externalEvents.startAt, minStart),
            lte(externalEvents.endAt, maxEnd),
          ),
        )
    : [];
  const byInterval = new Map<string, Set<string>>();
  for (const e of closed) {
    const k = `${e.startAt.getTime()}|${e.endAt.getTime()}`;
    (byInterval.get(k) ?? byInterval.set(k, new Set()).get(k)!).add(e.fieldId);
  }
  for (const e of evs) {
    const have = byInterval.get(`${e.startAt.getTime()}|${e.endAt.getTime()}`);
    const structureWide = e.kind === "closed" && fieldIds.length > 0 && fieldIds.every((f) => have?.has(f));
    out.set(e.id, { structureWide, wholeDay: st ? isWholeDay({ from: e.startAt, to: e.endAt }, st) : false });
  }
  return out;
}

async function activeFieldIds(structureId: string): Promise<string[]> {
  const rows = await db.select({ id: fields.id }).from(fields).where(and(eq(fields.structureId, structureId), eq(fields.status, "active")));
  return rows.map((r) => r.id);
}

export interface CloseStructureInput {
  structureId: string;
  ranges: ClosureRange[];
  note?: string;
  actor: Actor;
  idempotencyKey?: string;
}

export type CloseStructureResult = CommandResult & { conflictBookingIds?: string[] };

export async function closeStructure(input: CloseStructureInput): Promise<CloseStructureResult> {
  const ranges = normalizeRanges(input.ranges);
  if (!ranges) return { status: "rejected", reason: "invalid_interval" };
  if (!(await canActOnStructure(input.actor, input.structureId))) return { status: "rejected", reason: "forbidden" };
  const fieldIds = await activeFieldIds(input.structureId);
  if (fieldIds.length === 0) return { status: "rejected", reason: "no_fields" };
  const note = input.note?.trim() || undefined;

  const op = await openOp("external_event", { structureId: input.structureId, actor: input.actor });
  // un evento sopra una prenotazione chiude la sua richiesta di spostamento, il cui blocco puo stare su un altro campo
  const targets: string[] = [];
  for (const id of fieldIds) targets.push(...(await pendingTargetFields({ fromFieldId: id })));
  const run = () =>
    runTx(async (c) => {
      await lockFields(c.tx, [...fieldIds, ...targets]);
      if (!(await claimKey(c.tx, input.idempotencyKey, "closeStructure"))) return { status: "duplicate" } as CloseStructureResult;
      // le prenotazioni che la chiusura annulla chiudono prima le loro richieste di spostamento (su qualunque campo): il giocatore
      // riceve solo l'annullamento, mai un «spostamento non più possibile», qualunque sia l'ordine dei campi
      const doomed = await c.tx
        .select()
        .from(bookings)
        .where(
          and(
            inArray(bookings.fieldId, fieldIds),
            eq(bookings.status, "BOOKED"),
            gt(bookings.endAt, new Date()),
            or(...ranges.map((r) => and(lt(bookings.startAt, r.to), gt(bookings.endAt, r.from)))),
          ),
        );
      for (const b of doomed) await closePendingRequestInTx(c, b, input.actor, "booking_cancelled_by_structure");
      const conflictBookingIds: string[] = [];
      for (const fieldId of [...fieldIds].sort()) {
        for (const r of ranges) {
          const res = await markBusy(c, {
            fieldId,
            structureId: input.structureId,
            from: r.from,
            to: r.to,
            kind: "closed",
            source: "gestore",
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
          fieldIds,
          kind: "closed",
          conflicts: conflictBookingIds,
          ...(note ? { note } : {}),
        },
      });
      return { status: "applied", conflictBookingIds } as CloseStructureResult;
    });
  const result = op ? await runInOperation(op, run) : await run();
  await closeOp(op, "completed");
  return result;
}

export interface ClosurePreviewBooking {
  id: string;
  code: string;
  fieldName: string;
  startAt: Date;
  endAt: Date;
}

/** Prenotazioni che la chiusura annullerebbe (sola lettura, nessun nome di giocatore). */
export async function previewClosure(input: {
  structureId: string;
  ranges: ClosureRange[];
  actor: Actor;
}): Promise<CommandResult & { bookings?: ClosurePreviewBooking[] }> {
  const ranges = normalizeRanges(input.ranges);
  if (!ranges) return { status: "rejected", reason: "invalid_interval" };
  if (!(await canActOnStructure(input.actor, input.structureId))) return { status: "rejected", reason: "forbidden" };
  const fieldIds = await activeFieldIds(input.structureId);
  if (fieldIds.length === 0) return { status: "rejected", reason: "no_fields" };
  const rows = await db
    .select({ id: bookings.id, code: bookings.code, fieldName: fields.name, startAt: bookings.startAt, endAt: bookings.endAt })
    .from(bookings)
    .innerJoin(fields, eq(fields.id, bookings.fieldId))
    .where(
      and(
        inArray(bookings.fieldId, fieldIds),
        eq(bookings.status, "BOOKED"),
        gt(bookings.endAt, new Date()),
        or(...ranges.map((r) => and(lt(bookings.startAt, r.to), gt(bookings.endAt, r.from)))),
      ),
    )
    .orderBy(asc(bookings.startAt), asc(fields.name));
  return { status: "applied", bookings: rows };
}

/** Riapre l'intervallo chiuso: libera gli eventi `closed` attivi della struttura con inizio e fine identici. */
export async function reopenClosure(input: { structureId: string; from: Date; to: Date; actor: Actor }): Promise<CommandResult> {
  if (!(input.from < input.to)) return { status: "rejected", reason: "invalid_interval" };
  if (!(await canActOnStructure(input.actor, input.structureId))) return { status: "rejected", reason: "forbidden" };
  const allFields = (await db.select({ id: fields.id }).from(fields).where(eq(fields.structureId, input.structureId))).map((f) => f.id);
  if (allFields.length === 0) return { status: "rejected", reason: "not_found" };

  const op = await openOp("external_event", { structureId: input.structureId, actor: input.actor });
  const reopened: string[] = [];
  const result = await runTx(async (c) => {
    await lockFields(c.tx, allFields);
    const events = await c.tx
      .select()
      .from(externalEvents)
      .where(
        and(
          inArray(externalEvents.fieldId, allFields),
          eq(externalEvents.kind, "closed"),
          eq(externalEvents.startAt, input.from),
          eq(externalEvents.endAt, input.to),
          isNull(externalEvents.releasedAt),
        ),
      );
    if (events.length === 0) return { status: "rejected", reason: "not_found" } as CommandResult;
    for (const ev of events) {
      const r = await releaseInTx(c, ev, input.actor, { audit: false });
      if (r) reopened.push(...r);
    }
    await audit(c.tx, {
      type: "structure.closure.released",
      entityType: "structure",
      entityId: input.structureId,
      actorUserId: input.actor.userId,
      actorRole: input.actor.role,
      channel: input.actor.channel,
      structureId: input.structureId,
      payload: { from: input.from.toISOString(), to: input.to.toISOString(), fieldIds: [...new Set(events.map((e) => e.fieldId))] },
    });
    return { status: "applied" } as CommandResult;
  });
  if (result.status === "applied") for (const id of reopened) await evaluateOptionTx(id);
  await closeOp(op, "completed");
  return result;
}
