/**
 * Ricorrenze di occupazione esterna e di chiusura (Trello #112, D47): «ogni sabato dalle 18:00 alle 22:30» per un periodo.
 * Una occorrenza e' la finestra esatta di un giorno (non la griglia di 90'), per ogni campo coinvolto (una chiusura di
 * struttura: tutti i campi attivi). Non c'e' una tabella della regola: la serie e' l'insieme delle righe di
 * `external_events` con lo stesso `series_id`. Le prenotazioni sovrapposte si saltano, e si annullano solo con
 * `overwrite` + il codice dell'anteprima (come «Segna disponibile»).
 */
import { createHash, randomUUID } from "node:crypto";
import { and, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import { db, schema } from "../db/client";
import { runInOperation } from "../metering";
import { canActOnStructure } from "./access";
import type { Actor } from "./commands";
import { closePendingRequestInTx, pendingTargetFields } from "./change-requests";
import { normalizeRanges, type ClosureRange } from "./closure";
import { OPEN_CANCEL_DETAILS, openConflict } from "./conflict";
import { markBusy, MOVE_HOLD_SOURCE } from "./external";
import { closeOp, openOp } from "./metering";
import { bookedOn, bookingsToken, overwriteGate, type PreviewBooking } from "./overwrite";
import { recurrenceDays, type RecurrenceRule } from "./recurrence";
import { audit, claimKey, lockFields, readKeyResponse, runTx, storeKeyResponse, type Tx } from "./tx";

const { fields, structures, bookings, externalEvents } = schema;

export interface RecurringEventsSpec extends RecurrenceRule {
  kind: "busy" | "closed";
  fieldId: string;
  /** Solo `closed`: il campo (default) o tutta la struttura (tutti i campi attivi). */
  scope?: "field" | "structure";
  note?: string;
}

export type SkipReason = "exception" | "past" | "taken" | "held" | "booked";

export interface RecurringPreview {
  /** Giorni della regola nel periodo (date escluse e passate comprese). */
  days: number;
  /** Occorrenze: giorno x campo. */
  total: number;
  included: number;
  skipped: Record<SkipReason, number>;
  bookings: Array<{ id: string; code: string; fieldName: string; startAt: string; endAt: string }>;
  previewToken?: string;
}

export type RecurringCreateResult =
  | { status: "applied" | "duplicate"; seriesId: string; created: number; cancelledBookingIds: string[]; preview: RecurringPreview }
  | { status: "rejected"; reason: string; preview?: RecurringPreview };

interface Occurrence {
  fieldId: string;
  date: string;
  pieces: ClosureRange[];
  reason?: SkipReason;
  bookings: PreviewBooking[];
}

interface Expanded {
  st: typeof structures.$inferSelect;
  fieldIds: string[];
  scope: "field" | "structure";
  days: number;
  /** Le occorrenze (giorno x campo) con almeno un pezzo da scrivere. */
  occs: Array<{ fieldId: string; date: string; start: Date; pieces: ClosureRange[]; exception: boolean }>;
}

const KEY_SCOPE = "recurringEvents";

/** Giorni e campi della regola. Per un campo solo: deve essere della struttura; per la struttura: tutti i campi attivi. */
async function expand(structureId: string, spec: RecurringEventsSpec): Promise<Expanded | { error: string }> {
  const [st] = await db.select().from(structures).where(eq(structures.id, structureId));
  if (!st) return { error: "structure_not_found" };
  const scope = spec.kind === "closed" && spec.scope === "structure" ? "structure" : "field";
  let fieldIds: string[];
  if (scope === "structure") {
    fieldIds = (await db.select({ id: fields.id }).from(fields).where(and(eq(fields.structureId, structureId), eq(fields.status, "active")))).map((f) => f.id);
    if (fieldIds.length === 0) return { error: "no_fields" };
  } else {
    const [f] = await db.select({ id: fields.id }).from(fields).where(and(eq(fields.id, spec.fieldId), eq(fields.structureId, structureId)));
    if (!f) return { error: "field_not_in_structure" };
    fieldIds = [f.id];
  }
  const days = recurrenceDays(spec, st.timezone);
  if ("error" in days) return { error: days.error };
  // orario invertito nella regola: errore; un solo giorno con inizio >= fine (salto dell'ora legale) si salta in silenzio
  if (!(spec.fromTime < (spec.toTime === "00:00" ? "24:00" : spec.toTime))) return { error: "invalid_interval" }; // "00:00" in fine = mezzanotte di fine giornata
  const occs: Expanded["occs"] = [];
  for (const d of days) {
    if (!(d.start < d.end)) continue;
    // una chiusura rispetta gli orari della struttura (come closeStructure); fuori orario di gioco non resta niente da chiudere
    const pieces = spec.kind === "closed" ? normalizeRanges([{ from: d.start, to: d.end }], st) : [{ from: d.start, to: d.end }];
    if (!pieces) continue;
    for (const fieldId of [...fieldIds].sort()) occs.push({ fieldId, date: d.date, start: pieces[0]!.from, pieces, exception: d.exception });
  }
  return { st, fieldIds, scope, days: days.length, occs };
}

/**
 * Classifica ogni occorrenza (sola lettura). Ordine: eccezione, passata, spostamento in corso, gia' occupata o chiusa,
 * prenotazioni. Eventi e prenotazioni si leggono una volta per tutto il periodo e le sovrapposizioni si calcolano in memoria.
 */
async function classify(q: Tx, ex: Expanded, now: Date): Promise<Occurrence[]> {
  const live = ex.occs.filter((o) => !o.exception && o.start.getTime() > now.getTime());
  const fieldIds = [...new Set(live.map((o) => o.fieldId))];
  const froms = live.flatMap((o) => o.pieces.map((p) => p.from.getTime()));
  const tos = live.flatMap((o) => o.pieces.map((p) => p.to.getTime()));
  const lo = new Date(Math.min(...froms));
  const hi = new Date(Math.max(...tos));
  const events =
    fieldIds.length === 0
      ? []
      : await q
          .select()
          .from(externalEvents)
          .where(and(inArray(externalEvents.fieldId, fieldIds), isNull(externalEvents.releasedAt), lt(externalEvents.startAt, hi), gt(externalEvents.endAt, lo)));
  const booked = fieldIds.length === 0 ? [] : await bookedOn(q, fieldIds, [{ from: lo, to: hi }]);
  const hits = <T extends { startAt: Date; endAt: Date }>(rows: T[], pieces: ClosureRange[]) => rows.filter((r) => pieces.some((p) => r.startAt < p.to && r.endAt > p.from));
  const out: Occurrence[] = [];
  for (const o of ex.occs) {
    const base = { fieldId: o.fieldId, date: o.date, pieces: o.pieces, bookings: [] as PreviewBooking[] };
    if (o.exception) {
      out.push({ ...base, reason: "exception" });
      continue;
    }
    if (o.start.getTime() <= now.getTime()) {
      out.push({ ...base, reason: "past" });
      continue;
    }
    const evs = hits(events.filter((e) => e.fieldId === o.fieldId), o.pieces);
    if (evs.some((e) => e.source === MOVE_HOLD_SOURCE)) {
      out.push({ ...base, reason: "held" });
      continue;
    }
    if (evs.length > 0) {
      out.push({ ...base, reason: "taken" });
      continue;
    }
    const over = hits(booked.filter((b) => b.fieldId === o.fieldId), o.pieces);
    out.push(over.length > 0 ? { ...base, reason: "booked", bookings: over } : base);
  }
  return out;
}

/** Le prenotazioni che la scrittura annullerebbe (senza doppioni, ordinate come `bookedOn`). */
function doomedOf(occs: Occurrence[]): PreviewBooking[] {
  const byId = new Map<string, PreviewBooking>();
  for (const o of occs) if (o.reason === "booked") for (const b of o.bookings) byId.set(b.id, b);
  return [...byId.values()].sort((a, b) => a.startAt.getTime() - b.startAt.getTime() || a.fieldName.localeCompare(b.fieldName) || (a.id < b.id ? -1 : 1));
}

const isIncluded = (o: Occurrence, overwrite: boolean) => !o.reason || (overwrite && o.reason === "booked");

function summarize(ex: Expanded, occs: Occurrence[], overwrite: boolean): RecurringPreview {
  const skipped: Record<SkipReason, number> = { exception: 0, past: 0, taken: 0, held: 0, booked: 0 };
  for (const o of occs) if (!isIncluded(o, overwrite) && o.reason) skipped[o.reason]++;
  const doomed = doomedOf(occs);
  return {
    days: ex.days,
    total: occs.length,
    included: occs.filter((o) => isIncluded(o, overwrite)).length,
    skipped,
    bookings: doomed.map((b) => ({ id: b.id, code: b.code, fieldName: b.fieldName, startAt: b.startAt.toISOString(), endAt: b.endAt.toISOString() })),
    ...(doomed.length > 0 ? { previewToken: bookingsToken(doomed) } : {}),
  };
}

/** «Controlla le occorrenze» per occupazioni e chiusure: conteggi, prenotazioni sovrapposte e codice; non scrive niente. */
export async function previewRecurringEvents(
  structureId: string,
  spec: RecurringEventsSpec,
  opts: { now?: Date; overwrite?: boolean } = {},
): Promise<RecurringPreview | { error: string }> {
  const ex = await expand(structureId, spec);
  if ("error" in ex) return ex;
  const occs = await classify(db as unknown as Tx, ex, opts.now ?? new Date());
  return summarize(ex, occs, opts.overwrite === true);
}

/** Ripetizione di una richiesta gia' eseguita: stessa chiave e stesso contenuto = stessa risposta; altro contenuto = `key_reused`. */
async function replayOf(tx: Tx, key: string, hash: string): Promise<RecurringCreateResult | undefined> {
  const k = await readKeyResponse(tx, key, KEY_SCOPE);
  if (!k.exists) return undefined;
  const stored = k.response as { hash: string; result: Extract<RecurringCreateResult, { seriesId: string }> } | null;
  if (stored && stored.hash === hash) return { ...stored.result, status: "duplicate" };
  return { status: "rejected", reason: "key_reused" };
}

/**
 * Crea la serie. Ordine: lock dei campi -> controlli (ripetizione, anteprima, occorrenze) -> chiave -> annullamento delle
 * prenotazioni -> un `markBusy` per occorrenza (stesso `seriesId`) -> una riga di registro. Un rifiuto non consuma la chiave.
 */
export async function createRecurringEvents(
  structureId: string,
  spec: RecurringEventsSpec,
  actor: Actor,
  opts: { idempotencyKey?: string; now?: Date; overwrite?: boolean; previewToken?: string } = {},
): Promise<RecurringCreateResult> {
  const now = opts.now ?? new Date();
  const overwrite = opts.overwrite === true;
  if (!(await canActOnStructure(actor, structureId))) return { status: "rejected", reason: "forbidden" };
  const ex = await expand(structureId, spec);
  if ("error" in ex) return { status: "rejected", reason: ex.error };
  if (ex.occs.length === 0) return { status: "rejected", reason: "nothing_to_set" };
  const note = spec.note?.trim() || undefined;
  const hash = createHash("sha256").update(JSON.stringify({ structureId, spec, overwrite })).digest("hex");
  const targets = (await Promise.all(ex.fieldIds.map((f) => pendingTargetFields({ fromFieldId: f })))).flat();

  const op = await openOp("external_event", { structureId, actor });
  const run = () =>
    runTx(async (c): Promise<RecurringCreateResult> => {
      const { tx } = c;
      await lockFields(tx, [...ex.fieldIds, ...targets]);
      const key = opts.idempotencyKey;
      if (key) {
        const replay = await replayOf(tx, key, hash);
        if (replay) return replay;
      }
      const occs = await classify(tx, ex, now);
      const doomed = overwrite ? doomedOf(occs) : [];
      const gate = overwriteGate(doomed, { requirePreview: true, previewToken: opts.previewToken });
      if ("reject" in gate) return { status: "rejected", reason: gate.reject };
      const preview = summarize(ex, occs, overwrite);
      const included = occs.filter((o) => isIncluded(o, overwrite));
      if (included.length === 0) return { status: "rejected", reason: "nothing_to_set", preview };
      if (!(await claimKey(tx, key, KEY_SCOPE))) {
        const replay = key ? await replayOf(tx, key, hash) : undefined;
        return replay ?? { status: "rejected", reason: "key_reused" };
      }

      const seriesId = randomUUID();
      const closed = spec.kind === "closed";
      const cancelledBookingIds: string[] = [];
      if (doomed.length > 0) {
        const doomedRows = await tx.select().from(bookings).where(inArray(bookings.id, doomed.map((b) => b.id)));
        for (const row of doomedRows) {
          // la richiesta di spostamento della prenotazione si chiude prima: il giocatore legge solo l'annullamento
          await closePendingRequestInTx(c, row, actor, "booking_cancelled_by_structure");
          if (!closed) {
            // occupazione: «Decisione della struttura», come «Segna disponibile»
            const [fresh] = await tx.select().from(bookings).where(eq(bookings.id, row.id)).for("update");
            if (!fresh || fresh.status !== "BOOKED") continue;
            await openConflict(c, fresh, { reason: "other", details: OPEN_CANCEL_DETAILS, occupiedFrom: fresh.startAt, occupiedTo: fresh.endAt, actor });
            cancelledBookingIds.push(fresh.id);
          }
        }
      }
      for (const o of included.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.fieldId < b.fieldId ? -1 : 1))) {
        for (const piece of o.pieces) {
          const res = await markBusy(c, {
            fieldId: o.fieldId,
            structureId,
            from: piece.from,
            to: piece.to,
            kind: spec.kind,
            source: "gestore",
            note,
            // chiusura: il motivo scritto (o «Chiusura») e' quello che il giocatore legge, come «Segna chiuso»
            conflictDetails: closed ? note : undefined,
            scope: ex.scope,
            createdByUserId: actor.userId,
            optionState: closed ? "unavailable" : "external",
            quiet: true,
            seriesId,
            actor,
          });
          // chiusura: l'annullamento lo fa `markBusy` (motivo «closure»)
          if (closed) cancelledBookingIds.push(...res.conflictBookingIds);
        }
      }
      for (const fieldId of new Set(included.map((o) => o.fieldId))) c.events.push({ type: "calendar.updated", structureId, fieldId });
      const uniqueCancelled = [...new Set(cancelledBookingIds)];
      const starts = included.flatMap((o) => o.pieces.map((p) => p.from.getTime()));
      const ends = included.flatMap((o) => o.pieces.map((p) => p.to.getTime()));
      await audit(tx, {
        type: "external.series.recorded",
        entityType: "structure",
        entityId: structureId,
        actorUserId: actor.userId,
        actorRole: actor.role,
        channel: actor.channel,
        structureId,
        payload: {
          seriesId,
          kind: spec.kind,
          scope: ex.scope,
          ...(ex.scope === "field" ? { fieldId: ex.fieldIds[0] } : {}),
          fieldIds: ex.fieldIds,
          rule: {
            weekdays: spec.weekdays,
            fromTime: spec.fromTime,
            toTime: spec.toTime,
            periodFrom: spec.periodFrom,
            periodTo: spec.periodTo,
            ...(spec.exceptions?.length ? { exceptions: spec.exceptions } : {}),
          },
          included: included.length,
          days: new Set(included.map((o) => o.date)).size,
          firstDate: included.map((o) => o.date).sort()[0],
          lastDate: included.map((o) => o.date).sort().at(-1),
          firstStartAt: new Date(Math.min(...starts)).toISOString(),
          lastEndAt: new Date(Math.max(...ends)).toISOString(),
          skipped: preview.skipped,
          cancelledBookingIds: uniqueCancelled,
          // la nota resta nel registro per la storia; le azioni recenti non la leggono mai
          ...(note ? { note } : {}),
        },
      });
      const result = { status: "applied" as const, seriesId, created: included.length, cancelledBookingIds: uniqueCancelled, preview };
      if (key) await storeKeyResponse(tx, key, { hash, result });
      return result;
    });
  const result = await (op ? runInOperation(op, run) : run());
  await closeOp(op, "completed");
  return result;
}
