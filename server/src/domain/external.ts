/**
 * External occupations and their release (docs/01 §4.7, docs/03 §3, UC16/19).
 * `markBusy` is the single place that turns a busy interval into invalidated slots, options,
 * cancelled checks and (if a booking is overlapped) a conflict.
 */
import { randomUUID } from "node:crypto";
import { and, asc, eq, gt, gte, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import type { OptionState } from "@cecampo/shared";
import { db, schema } from "../db/client";
import { runInOperation } from "../metering";
import { canActOnStructure } from "./access";
import type { Actor, CommandResult } from "./commands";
import { evaluateOptionTx } from "./availability";
import { openConflict } from "./conflict";
import { mergeRanges, normalizeRanges, type ClosureStructureTimes } from "./closure";
import { reopenOptionsInTx, rowsAfterRelease, type Range } from "./slot-state";
import { bookedOn, bookingsToken, minusBookings, overwriteGate, type PreviewBooking } from "./overwrite";
import { arbitrateCoveredTx, closeCheckOps } from "./arbitration";
import { declineRequestsOnSlotInTx, pendingTargetFields } from "./change-requests";
import { closeOp, openOp } from "./metering";
import { enqueueNotification } from "./ports";
import { refreshSearch } from "./searchState";
import {
  ACTIVE_SEARCH,
  cancelChecks,
  cancelOrphanChecks,
  overlappingSlotRows,
  setSlotRowState,
  upsertSlot,
  type ExternalEventRow,
} from "./slots";
import { audit, claimKey, lockField, lockFields, queueReevaluate, runTx, type Ctx, type Tx } from "./tx";

const { externalEvents, bookings, searchOptions, searches, fields } = schema;

/** `external_events.source` of the block that keeps the new slot of a pending move request (docs/01 §8). */
export const MOVE_HOLD_SOURCE = "move_hold";

/**
 * Le righe vecchie di una risposta «no» (`source = check_no`) portano il codice del motivo (`external`, `maintenance`, `closure`,
 * `other`) come nota: non e' un testo da mostrare ne' da far leggere al giocatore. `maintenance` diventa «Manutenzione», come
 * scrivono le risposte nuove; gli altri codici spariscono.
 */
const LEGACY_REASON_NOTES = new Set(["external", "maintenance", "closure", "other"]);
export function cleanEventNote(source: string | null | undefined, note: string | null | undefined): string | null {
  if (!note) return null;
  if (source !== "check_no" || !LEGACY_REASON_NOTES.has(note)) return note;
  return note === "maintenance" ? "Manutenzione" : null;
}

/** Le note scritte dal gestore: le chiusure/occupazioni del calendario (`gestore`) e la risposta «no» a una verifica (`check_no`). */
export function isGestoreNoteSource(source: string | null | undefined): boolean {
  return source === "gestore" || source === "check_no";
}

export interface BusyParams {
  fieldId: string;
  structureId: string;
  from: Date;
  to: Date;
  kind: "busy" | "closed";
  source: string;
  note?: string;
  /** Motivo «Altro» che chi cerca legge (colonna `public_note`, Trello #125): lo scrive solo la risposta «no» con motivo `other`, e i ritagli lo conservano. */
  publicNote?: string | null;
  createdByUserId?: string | null;
  /** State given to the waiting options of active searches. */
  optionState: Extract<OptionState, "external" | "unavailable">;
  /** A booking already handled by the caller (conflict report) must not open a second conflict. */
  skipBookingId?: string;
  /** Testo che il giocatore legge come motivo dell'annullamento al posto dell'etichetta «Chiusura» (solo per le chiusure). */
  conflictDetails?: string;
  /** Chiusura di tutta la struttura o di un solo campo (default): dice al giocatore «la struttura ha chiuso» o «il campo è chiuso». */
  scope?: "structure" | "field";
  /** Il chiamante emette da sé `calendar.updated` (chiusura di struttura: uno per campo). */
  quiet?: boolean;
  /** Ricorrenza (Trello #112): l'occorrenza appartiene a questa serie. */
  seriesId?: string | null;
  actor: Actor;
}

export interface BusyResult {
  eventId: string;
  conflictBookingIds: string[];
  invalidatedOptions: number;
}

export async function markBusy(c: Ctx, p: BusyParams): Promise<BusyResult> {
  const { tx } = c;
  // il motivo che legge chi perde l'opzione: solo le note del gestore, mai un codice di motivo delle righe vecchie
  const closedNote = isGestoreNoteSource(p.source) ? cleanEventNote(p.source, p.note?.trim()) : undefined;
  const [ev] = await tx
    .insert(externalEvents)
    .values({
      structureId: p.structureId,
      fieldId: p.fieldId,
      startAt: p.from,
      endAt: p.to,
      kind: p.kind,
      source: p.source,
      createdByUserId: p.createdByUserId ?? null,
      note: p.note ?? null,
      publicNote: p.publicNote || null,
      seriesId: p.seriesId ?? null,
    })
    .returning();
  const eventId = ev!.id;

  // a real occupation over the slot of a pending move request: the request cannot be accepted any more
  if (p.source !== MOVE_HOLD_SOURCE) await declineRequestsOnSlotInTx(c, p.fieldId, p.from, p.to, p.skipBookingId, p.actor);

  // 1. open verifications on overlapping slots are moot
  const cancelled = await cancelChecks(c, p.fieldId, p.from, p.to, "external_busy");
  if (cancelled.length > 0) c.after.push(() => closeCheckOps(cancelled.map((x) => x.id)));

  // 2. slot rows -> EXTERNAL_BUSY / CLOSED (version++)
  // the block of a move request touches none (VERIFIED_FREE stays: `slotInfo` masks the slot through the event)
  const isHold = p.source === MOVE_HOLD_SOURCE;
  const newState = p.kind === "closed" ? "CLOSED" : "EXTERNAL_BUSY";
  const rows = isHold ? [] : await overlappingSlotRows(tx, p.fieldId, p.from, p.to);
  for (const r of rows) {
    if (r.state === "CLOSED" && newState === "EXTERNAL_BUSY") continue;
    await setSlotRowState(tx, r.id, newState, "external_event", eventId);
    // una riga aperta piu' lunga dell'occupazione non si perde per intero: le parti fuori restano aperte, con origine e riferimento di prima
    if (r.state === "VERIFIED_FREE" || r.state === "DELEGATED_FREE") {
      const keep = { state: "VERIFIED_FREE" as const, source: r.source ?? undefined, sourceRef: r.sourceRef };
      if (r.startAt < p.from) await upsertSlot(tx, p.fieldId, r.startAt, p.from, keep);
      if (r.endAt > p.to) await upsertSlot(tx, p.fieldId, p.to, r.endAt, keep);
    }
  }

  // 3. options of active searches overlapping the interval
  // the block of a move request leaves the legs of other searches alone (a release would not reopen what a search closed):
  // arbitration cannot commit on the slot (`held` is not bookable), and the accept makes them `lost` (settleAfterBooking)
  const hit = p.source === MOVE_HOLD_SOURCE ? [] : await tx
    .select({ option: searchOptions, search: searches })
    .from(searchOptions)
    .innerJoin(searches, eq(searches.id, searchOptions.searchId))
    .where(
      and(
        eq(searchOptions.fieldId, p.fieldId),
        lt(searchOptions.startAt, p.to),
        gt(searchOptions.endAt, p.from),
        inArray(searchOptions.state, ["pending", "available"]),
        inArray(searches.status, [...ACTIVE_SEARCH]),
      ),
    );
  if (hit.length > 0) {
    await tx
      .update(searchOptions)
      .set({ state: p.optionState, updatedAt: new Date() })
      .where(
        inArray(
          searchOptions.id,
          hit.map((h) => h.option.id),
        ),
      );
  }
  const touched = new Set<string>();
  // luogo e orario dell'avviso «non piu libero» di una chiusura (solo per le opzioni che erano proposte)
  const place =
    p.kind === "closed" && hit.some((h) => h.option.state === "available")
      ? (
          await tx
            .select({ fieldName: fields.name, structureName: schema.structures.name })
            .from(fields)
            .innerJoin(schema.structures, eq(schema.structures.id, fields.structureId))
            .where(eq(fields.id, p.fieldId))
        )[0]
      : undefined;
  for (const h of hit) {
    c.events.push({ type: "option.updated", userId: h.search.userId, searchId: h.search.id, optionId: h.option.id });
    if (h.option.state === "available") {
      await enqueueNotification(tx, {
        kind: "player.option_lost",
        userId: h.search.userId,
        payload: {
          searchId: h.search.id,
          optionId: h.option.id,
          fieldId: p.fieldId,
          // chiusura: il giocatore legge «Chiuso» e, se il gestore l'ha scritto, il motivo (mai le note di altre fonti)
          ...(p.kind === "closed"
            ? {
                reason: "closed",
                scope: p.scope ?? "field",
                ...(closedNote ? { closedNote } : {}),
                ...(place ? { structureName: place.structureName, fieldName: place.fieldName } : {}),
                startAt: h.option.startAt.toISOString(),
                endAt: h.option.endAt.toISOString(),
              }
            : {}),
        },
      });
    }
    touched.add(h.search.id);
    // the other legs of the structure may need a check of their own now
    queueReevaluate(c, h.search.id, h.option.structureId);
  }
  // checks that only waited for the legs just closed are moot
  const orphans = await cancelOrphanChecks(c, p.fieldId, p.from, p.to);
  if (orphans.length > 0) c.after.push(() => closeCheckOps(orphans.map((x) => x.id)));
  if (hit.length > 0 || rows.length > 0) {
    await audit(tx, {
      type: "availability.invalidated",
      entityType: "field",
      entityId: p.fieldId,
      actorUserId: p.actor.userId,
      actorRole: p.actor.role,
      payload: { eventId, from: p.from, to: p.to, options: hit.length, slots: rows.length, cancelledChecks: cancelled.length },
    });
  }

  // 4. a concluded booking on the interval opens a conflict (docs/01 §8): never silently cancelled
  const overlapped = await tx
    .select()
    .from(bookings)
    .where(
      and(
        eq(bookings.fieldId, p.fieldId),
        eq(bookings.status, "BOOKED"),
        lt(bookings.startAt, p.to),
        gt(bookings.endAt, p.from),
        // a finished booking is not cancelled by a later calendar event
        gt(bookings.endAt, new Date()),
        p.skipBookingId ? ne(bookings.id, p.skipBookingId) : sql`true`,
      ),
    );
  const conflictBookingIds: string[] = [];
  for (const b of overlapped) {
    await openConflict(c, b, {
      reason: p.kind === "closed" ? "closure" : "already_busy",
      occupiedFrom: p.from,
      occupiedTo: p.to,
      reportedByUserId: p.createdByUserId ?? null,
      actor: p.actor,
      externalEventId: eventId,
      ...(p.conflictDetails ? { details: p.conflictDetails } : {}),
    });
    conflictBookingIds.push(b.id);
  }

  for (const sid of [...touched].sort()) await refreshSearch(c, sid); // fixed order: search rows are locked
  if (!p.quiet) c.events.push({ type: "calendar.updated", structureId: p.structureId, fieldId: p.fieldId });
  return { eventId, conflictBookingIds, invalidatedOptions: hit.length };
}

export interface RecordExternalEventInput {
  structureId: string;
  fieldId: string;
  from: Date;
  to: Date;
  kind?: "busy" | "closed";
  note?: string;
  /** Refuse (`rejected` / `slot_booked`, nothing written, key not used up) when a booking is on the interval. */
  ifUnbooked?: boolean;
  requirePreview?: boolean;
  previewToken?: string;
  skipBooked?: boolean;
  actor: Actor;
  idempotencyKey?: string;
}

export type RecordExternalEventResult = CommandResult & {
  eventId?: string;
  conflictBookingIds?: string[];
  skippedBookingIds?: string[];
};

export interface RecordExternalEventsInput {
  structureId: string;
  fieldId: string;
  ranges: Array<{ from: Date; to: Date }>;
  kind?: "busy" | "closed";
  note?: string;
  ifUnbooked?: boolean;
  /** Agent channels (Trello #103): with bookings on the pieces, write only with the token of exactly those (`preview_required` / `preview_changed`). */
  requirePreview?: boolean;
  previewToken?: string;
  /** With the token: record everything except the times of the listed bookings, which stay valid (`nothing_left` when no time remains). */
  skipBooked?: boolean;
  actor: Actor;
  idempotencyKey?: string;
}

export type RecordExternalEventsResult = CommandResult & {
  eventIds?: string[];
  conflictBookingIds?: string[];
  skippedBookingIds?: string[];
};

/** Intervalli di una chiusura normalizzati sugli orari della struttura; null se non resta niente da chiudere. */
async function closedPieces(structureId: string, from: Date, to: Date) {
  return closedPiecesOf(structureId, [{ from, to }]);
}

async function closedPiecesOf(structureId: string, ranges: Array<{ from: Date; to: Date }>) {
  const [st] = await db.select().from(schema.structures).where(eq(schema.structures.id, structureId));
  return normalizeRanges(ranges, st);
}

/** The pieces an occupation of one field is recorded as: a closure respects the opening hours, anything else is merged. Null = nothing to record. */
async function externalPieces(structureId: string, ranges: Array<{ from: Date; to: Date }>, kind?: "busy" | "closed"): Promise<Array<{ from: Date; to: Date }> | null> {
  return kind === "closed" ? closedPiecesOf(structureId, ranges) : mergeRanges(ranges);
}

async function structureTimes(structureId: string, kind?: "busy" | "closed"): Promise<ClosureStructureTimes | undefined> {
  if (kind !== "closed") return undefined;
  const [st] = await db.select().from(schema.structures).where(eq(schema.structures.id, structureId));
  return st;
}

/** Read-only: the bookings an occupation of this field would cancel, the token that binds a confirmation to them, and whether something would remain after leaving them. */
export async function previewExternalEvents(input: {
  structureId: string;
  fieldId: string;
  ranges: Array<{ from: Date; to: Date }>;
  kind?: "busy" | "closed";
  actor: Actor;
}): Promise<CommandResult & { bookings?: PreviewBooking[]; previewToken?: string; leftAfterSkip?: boolean }> {
  if (input.ranges.length < 1 || input.ranges.some((r) => !(r.from < r.to))) return { status: "rejected", reason: "invalid_interval" };
  const [field] = await db.select().from(fields).where(eq(fields.id, input.fieldId));
  if (!field || field.structureId !== input.structureId) return { status: "rejected", reason: "field_not_in_structure" };
  if (!(await canActOnStructure(input.actor, input.structureId))) return { status: "rejected", reason: "forbidden" };
  const pieces = await externalPieces(input.structureId, input.ranges, input.kind);
  if (!pieces) return { status: "rejected", reason: "invalid_interval" };
  const rows = await bookedOn(db, [input.fieldId], pieces);
  const st = await structureTimes(input.structureId, input.kind);
  return { status: "applied", bookings: rows, previewToken: bookingsToken(rows), leftAfterSkip: minusBookings(pieces, rows, st).length > 0 };
}

/** UC16: the gestore communicates an external occupation. A thin wrapper of `recordExternalEvents` (one interval). */
export async function recordExternalEvent(input: RecordExternalEventInput): Promise<RecordExternalEventResult> {
  const { from, to, ...rest } = input;
  const r = await recordExternalEvents({ ...rest, ranges: [{ from, to }] });
  const { eventIds, ...out } = r;
  return { ...out, ...(eventIds?.[0] ? { eventId: eventIds[0] } : {}) };
}

/**
 * Several intervals of one field in ONE transaction with one idempotency key: all recorded or none. With `ifUnbooked`
 * a booking on any piece refuses the whole request (`slot_booked`) before the key is claimed and before any write.
 */
export async function recordExternalEvents(input: RecordExternalEventsInput): Promise<RecordExternalEventsResult> {
  if (input.ranges.length < 1 || input.ranges.some((r) => !(r.from < r.to))) return { status: "rejected", reason: "invalid_interval" };
  const [field] = await db.select().from(fields).where(eq(fields.id, input.fieldId));
  if (!field || field.structureId !== input.structureId) return { status: "rejected", reason: "field_not_in_structure" };
  if (!(await canActOnStructure(input.actor, input.structureId))) return { status: "rejected", reason: "forbidden" };
  // una chiusura rispetta l'invariante (serie di giorni interi o fascia di un solo giorno); fuori orario di gioco non c'e' niente da chiudere
  const pieces = await externalPieces(input.structureId, input.ranges, input.kind);
  if (!pieces) return { status: "rejected", reason: "invalid_interval" };
  const st = await structureTimes(input.structureId, input.kind);

  const op = await openOp("external_event", { structureId: input.structureId, actor: input.actor });
  // an event over a booking closes its pending move request, whose block can be on another field: locked together, in order
  const run = () =>
    runTx(async (c) => {
      await lockFields(c.tx, [input.fieldId, ...(await pendingTargetFields({ fromFieldId: input.fieldId }))]);
      // the refusal comes before the key: a refused request does not use it up
      const doomed = await bookedOn(c.tx, [input.fieldId], pieces);
      if (input.ifUnbooked && doomed.length > 0) return { status: "rejected", reason: "slot_booked" } as RecordExternalEventsResult;
      const gate = overwriteGate(doomed, input);
      if ("reject" in gate) return { status: "rejected", reason: gate.reject } as RecordExternalEventsResult;
      const skipped = gate.skip;
      const toWrite = skipped.length > 0 ? minusBookings(pieces, skipped, st) : pieces;
      // the bookings cover everything: nothing to record, the key stays free
      if (toWrite.length === 0) return { status: "rejected", reason: "nothing_left" } as RecordExternalEventsResult;
      if (!(await claimKey(c.tx, input.idempotencyKey, "recordExternalEvent"))) return { status: "duplicate" } as RecordExternalEventsResult;
      const done: Array<{ eventId: string; conflictBookingIds: string[] }> = [];
      for (const piece of toWrite) {
        const r = await markBusy(c, {
          fieldId: input.fieldId,
          structureId: input.structureId,
          from: piece.from,
          to: piece.to,
          kind: input.kind ?? "busy",
          source: "gestore",
          note: input.note?.trim() || undefined,
          // la nota di una chiusura arriva al giocatore come motivo
          conflictDetails: input.kind === "closed" ? input.note?.trim() || undefined : undefined,
          createdByUserId: input.actor.userId,
          optionState: input.kind === "closed" ? "unavailable" : "external",
          actor: input.actor,
        });
        await audit(c.tx, {
          type: "external.booking.recorded",
          entityType: "external_event",
          entityId: r.eventId,
          actorUserId: input.actor.userId,
          actorRole: input.actor.role,
          channel: input.actor.channel,
          structureId: input.structureId,
          payload: { fieldId: input.fieldId, from: piece.from, to: piece.to, kind: input.kind ?? "busy", conflicts: r.conflictBookingIds, ...(skipped.length > 0 ? { skipped: skipped.map((b) => b.id) } : {}) },
        });
        done.push(r);
      }
      return {
        status: "applied",
        eventIds: done.map((d) => d.eventId),
        conflictBookingIds: [...new Set(done.flatMap((d) => d.conflictBookingIds))],
        ...(skipped.length > 0 ? { skippedBookingIds: skipped.map((b) => b.id) } : {}),
      } as RecordExternalEventsResult;
    });
  const result = op ? await runInOperation(op, run) : await run();
  await closeOp(op, "completed");
  return result;
}


/** Mezz'ore (celle) coperte dagli intervalli scritti aperti: le celle ai bordi degli orari di gioco contano come una. */
export const halfHoursOf = (ranges: Range[]): number => ranges.reduce((n, r) => n + Math.ceil((+r.to - +r.from) / 1_800_000), 0);

/**
 * Release `ev` inside the caller's transaction (field lock held). Slot rows fall back to what the remaining events say
 * (`rowsAfterRelease`); with `open` the exact freed interval becomes Disponibile. Only options whose slot is no longer
 * covered by any other active event, closure, NO-answer block or booking are reopened. Returns the reopened option ids,
 * or null when the event was already released. With `openedRanges` the caller receives the intervals written open.
 */

export async function releaseInTx(
  c: Ctx,
  ev: ExternalEventRow,
  actor: Actor,
  opts: { audit?: boolean; open?: boolean; openedRanges?: Array<Range & { fieldId: string }> } = {},
): Promise<string[] | null> {
  const { tx } = c;
  const upd = await tx
    .update(externalEvents)
    .set({ releasedAt: new Date() })
    .where(and(eq(externalEvents.id, ev.id), isNull(externalEvents.releasedAt)))
    .returning();
  if (upd.length === 0) return null;
  const eventId = ev.id;

  // il blocco di una richiesta di spostamento non apre mai niente: lo slot non e' stato toccato
  const opened = await rowsAfterRelease(c, ev, { open: opts.open === true && ev.source !== MOVE_HOLD_SOURCE });
  if (opts.openedRanges) opts.openedRanges.push(...opened.ranges.map((r) => ({ ...r, fieldId: ev.fieldId })));

  // options blocked by the occupation come back to pending (declined proposals do not), but only
  // when nothing else still occupies their slot
  const blocked = await reopenOptionsInTx(c, { fieldId: ev.fieldId, from: ev.startAt, to: ev.endAt });

  // la riapertura di una chiusura di struttura scrive una sola riga di registro, non una per evento
  if (opts.audit !== false) {
    await audit(tx, {
      type: "external.booking.released",
      entityType: "external_event",
      entityId: eventId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      channel: actor.channel,
      structureId: ev.structureId,
      payload: { fieldId: ev.fieldId, from: ev.startAt, to: ev.endAt, reopened: blocked.length, opened: halfHoursOf(opened.ranges), ...(ev.seriesId ? { seriesId: ev.seriesId } : {}) },
    });
  }
  c.events.push({ type: "calendar.updated", structureId: ev.structureId, fieldId: ev.fieldId });
  return blocked;
}

/**
 * Le occorrenze della serie di `ev` da liberare con «da questa in poi» (Trello #112): `ev` stessa e le successive non
 * ancora finite, su tutti i campi della serie (una chiusura di struttura ha una riga per campo). Il blocco di uno
 * spostamento non fa mai parte di una serie.
 */
export async function seriesFromRows(q: Pick<Tx, "select">, ev: ExternalEventRow, now = new Date()): Promise<ExternalEventRow[]> {
  if (!ev.seriesId) return [ev];
  const rows = await q
    .select()
    .from(externalEvents)
    .where(and(eq(externalEvents.seriesId, ev.seriesId), eq(externalEvents.kind, ev.kind), isNull(externalEvents.releasedAt), gte(externalEvents.startAt, ev.startAt), gt(externalEvents.endAt, now)))
    .orderBy(asc(externalEvents.startAt), asc(externalEvents.id));
  return rows.some((r) => r.id === ev.id) ? rows : [ev, ...rows];
}

/** Scrive la riga di registro del rilascio di una serie (una sola, non una per occorrenza). */
export async function auditSeriesReleased(c: Ctx, actor: Actor, ev: ExternalEventRow, rows: ExternalEventRow[]): Promise<void> {
  const [recorded] = await c.tx
    .select({ payload: schema.eventsAudit.payload })
    .from(schema.eventsAudit)
    .where(and(eq(schema.eventsAudit.type, "external.series.recorded"), sql`${schema.eventsAudit.payload}->>'seriesId' = ${ev.seriesId}`))
    .limit(1);
  const fieldIds = [...new Set(rows.map((r) => r.fieldId))];
  const scope = (recorded?.payload as { scope?: string } | undefined)?.scope ?? (fieldIds.length > 1 ? "structure" : "field");
  await audit(c.tx, {
    type: "external.series.released",
    entityType: "structure",
    entityId: ev.structureId,
    actorUserId: actor.userId,
    actorRole: actor.role,
    channel: actor.channel,
    structureId: ev.structureId,
    payload: {
      seriesId: ev.seriesId,
      kind: ev.kind,
      scope,
      fieldIds,
      ...(scope === "field" ? { fieldId: fieldIds[0] } : {}),
      fromStartAt: ev.startAt.toISOString(),
      released: new Set(rows.map((r) => r.startAt.getTime())).size,
    },
  });
}

/**
 * UC19: release an external event. Slot rows go back to what the remaining events say (UNKNOWN otherwise; with `open`
 * the grid slots left entirely free become «Aperto») and availability is re-run for the active searches blocked by it.
 * Con `series: "from"` (Trello #112) libera anche le occorrenze successive non finite della stessa serie; `released` conta le occorrenze (giorni).
 */
export async function removeExternalEvent(
  eventId: string,
  actor: Actor,
  opts: { open?: boolean; series?: "from" } = {},
): Promise<CommandResult & { reopenedOptions?: number; openedSlots?: number; released?: number }> {
  const [ev] = await db.select().from(externalEvents).where(eq(externalEvents.id, eventId));
  if (!ev) return { status: "rejected", reason: "not_found" };
  if (!(await canActOnStructure(actor, ev.structureId))) return { status: "rejected", reason: "forbidden" };
  if (ev.releasedAt) return { status: "duplicate" };
  // the block of a pending move request is released by the request itself (answer, withdrawal, expiry), never by hand
  if (ev.source === MOVE_HOLD_SOURCE) return { status: "rejected", reason: "held_by_move_request" };
  const wholeSeries = opts.series === "from" && !!ev.seriesId;

  const op = await openOp("external_event", { structureId: ev.structureId, actor });
  let reopened: string[] = [];
  let opened = 0;
  let released = 1;
  const ranges: Array<Range & { fieldId: string }> = [];
  const result = await runTx(async (c) => {
    const rows = wholeSeries ? await seriesFromRows(db, ev) : [ev];
    await lockFields(c.tx, rows.map((r) => r.fieldId));
    if (wholeSeries) {
      // riletta sotto i lock: solo cio' che e' ancora attivo
      const fresh = await seriesFromRows(c.tx, ev);
      const done: ExternalEventRow[] = [];
      for (const row of fresh) {
        const r = await releaseInTx(c, row, actor, { audit: false, open: opts.open, openedRanges: ranges });
        if (r) {
          reopened.push(...r);
          done.push(row);
        }
      }
      if (done.length === 0) return { status: "duplicate" } as CommandResult;
      await auditSeriesReleased(c, actor, ev, done);
      released = new Set(done.map((r) => r.startAt.getTime())).size;
    } else {
      const r = await releaseInTx(c, ev, actor, { open: opts.open, openedRanges: ranges });
      if (!r) return { status: "duplicate" } as CommandResult;
      reopened = r;
    }
    opened = halfHoursOf(ranges);
    return { status: "applied" } as CommandResult;
  });

  if (result.status === "applied") {
    // re-run availability for the searches that were blocked (own transaction per option)
    for (const id of new Set(reopened)) await evaluateOptionTx(id);
    // le opzioni in attesa sotto cio' che si e' aperto (anche per copertura) si svegliano
    for (const r of ranges) await arbitrateCoveredTx(r.fieldId, r.from, r.to);
  }
  await closeOp(op, "completed");
  return { ...result, reopenedOptions: reopened.length, ...(opts.open ? { openedSlots: opened } : {}), ...(wholeSeries ? { released } : {}) };
}

export interface UpdateExternalEventInput {
  eventId: string;
  from: Date;
  to: Date;
  kind: "busy" | "closed";
  note?: string;
  /** Refuse (`slot_booked`, nothing written) when a booking is on the new interval. */
  ifUnbooked?: boolean;
  /** Gli slot della griglia che l'accorciamento libera per intero diventano «Aperto». */
  open?: boolean;
  actor: Actor;
}

export type UpdateExternalEventResult = CommandResult & {
  eventId?: string;
  conflictBookingIds?: string[];
  openedSlots?: number;
};

/**
 * Modify an external event atomically: the replacement is recorded and the old one released in ONE
 * transaction under the field lock. The still-busy window is never re-evaluated; only parts of the
 * old interval no longer covered are reopened (after the commit).
 */
export async function updateExternalEvent(input: UpdateExternalEventInput): Promise<UpdateExternalEventResult> {
  if (!(input.from < input.to)) return { status: "rejected", reason: "invalid_interval" };
  const [ev] = await db.select().from(externalEvents).where(eq(externalEvents.id, input.eventId));
  if (!ev) return { status: "rejected", reason: "not_found" };
  if (!(await canActOnStructure(input.actor, ev.structureId))) return { status: "rejected", reason: "forbidden" };
  if (ev.releasedAt) return { status: "duplicate" };
  if (ev.source === MOVE_HOLD_SOURCE) return { status: "rejected", reason: "held_by_move_request" };
  const pieces = input.kind === "closed" ? await closedPieces(ev.structureId, input.from, input.to) : [{ from: input.from, to: input.to }];
  if (!pieces) return { status: "rejected", reason: "invalid_interval" };

  const op = await openOp("external_event", { structureId: ev.structureId, actor: input.actor });
  let reopened: string[] = [];
  let opened = 0;
  const ranges: Array<Range & { fieldId: string }> = [];
  const run = () =>
    runTx(async (c) => {
      await lockFields(c.tx, [ev.fieldId, ...(await pendingTargetFields({ fromFieldId: ev.fieldId }))]);
      const [fresh] = await c.tx.select().from(externalEvents).where(eq(externalEvents.id, ev.id)).for("update");
      if (!fresh || fresh.releasedAt) return { status: "duplicate" } as UpdateExternalEventResult;
      if (input.ifUnbooked && (await bookedOn(c.tx, [ev.fieldId], pieces)).length > 0) {
        return { status: "rejected", reason: "slot_booked" } as UpdateExternalEventResult;
      }
      const done: Array<{ eventId: string; conflictBookingIds: string[] }> = [];
      for (const piece of pieces) {
        const r = await markBusy(c, {
          fieldId: ev.fieldId,
          structureId: ev.structureId,
          from: piece.from,
          to: piece.to,
          kind: input.kind,
          source: "gestore",
          // una nota svuotata («») si salva vuota: il giocatore legge «Chiusura»
          note: input.note?.trim() || undefined,
          // il motivo «Altro» resta solo se la nota e' la stessa dopo il trim; se cambia o si svuota sparisce (mai una nota del gestore al giocatore)
          publicNote: fresh.publicNote && (cleanEventNote(fresh.source, fresh.note) ?? "") === (input.note?.trim() ?? "") ? fresh.publicNote : null,
          conflictDetails: input.kind === "closed" ? input.note?.trim() || undefined : undefined,
          createdByUserId: input.actor.userId,
          optionState: input.kind === "closed" ? "unavailable" : "external",
          // la modifica di una occorrenza resta nella sua serie
          seriesId: ev.seriesId,
          actor: input.actor,
        });
        done.push(r);
        await audit(c.tx, {
          type: "external.booking.recorded",
          entityType: "external_event",
          entityId: r.eventId,
          actorUserId: input.actor.userId,
          actorRole: input.actor.role,
          channel: input.actor.channel,
          structureId: ev.structureId,
          payload: { fieldId: ev.fieldId, from: piece.from, to: piece.to, kind: input.kind, conflicts: r.conflictBookingIds, replaces: ev.id, ...(ev.seriesId ? { seriesId: ev.seriesId } : {}) },
        });
      }
      reopened = (await releaseInTx(c, fresh, input.actor, { open: input.open, openedRanges: ranges })) ?? [];
      opened = halfHoursOf(ranges);
      const r = { eventId: done[0]!.eventId, conflictBookingIds: [...new Set(done.flatMap((d) => d.conflictBookingIds))] };
      return { status: "applied", eventId: r.eventId, conflictBookingIds: r.conflictBookingIds, ...(input.open ? { openedSlots: opened } : {}) } as UpdateExternalEventResult;
    });
  const result = await (op ? runInOperation(op, run) : run());
  if (result.status === "applied") {
    for (const id of reopened) await evaluateOptionTx(id);
    for (const r of ranges) await arbitrateCoveredTx(r.fieldId, r.from, r.to);
  }
  await closeOp(op, "completed");
  return result;
}
