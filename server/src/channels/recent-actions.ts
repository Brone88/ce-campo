/**
 * Ponte fra telefono e chat per i gestori (D38): i due canali condividono i FATTI, non le conversazioni.
 * Legge dal registro (`events_audit`, con `channel` e `structureId` nel payload) le azioni dei gestori sulle loro
 * strutture fatte sull'ALTRO canale nelle ultime 48 ore e le rende in due forme:
 *  - `formatForChat`: righe per le istruzioni del gestore in chat (con il codice della prenotazione);
 *  - `formatForVoice`: una stringa per la variabile `recent_actions` dell'assistente Telnyx, SENZA codici,
 *    nomi o numeri di giocatori e testo libero (motivi, note, dettagli): solo azione, campo, giorno e ora.
 * Nessun modello, nessuna scrittura. Le righe dicono «gia' fatto»: non autorizzano mai nulla (D37).
 */
import { and, desc, gt, gte, inArray, isNull, sql } from "drizzle-orm";
import type { OperationChannel } from "@cecampo/shared";
import { db, schema } from "../db/client";
import { dayLabel, hhmm } from "../agent/format";
import { addDays, utcToLocal, ymd } from "../domain/time";
import { groupRuns, mergeRanges, subtractRanges } from "../domain/closure";

export const WINDOW_H = 48;
export const MAX_ITEMS = 5;
export const VOICE_MAX_CHARS = 600;
const SCAN_LIMIT = 200;

const TYPES = [
  "external.booking.recorded",
  "external.booking.released",
  "structure.closure.recorded",
  "structure.closure.released",
  "booking.conflict.reported",
  "booking.note.added",
  "availability.check.answered",
  "booking.move.requested",
  "booking.moved",
  "booking.move.declined",
  "booking.move.declined_cancelled",
  "slots.opened",
  "external.series.recorded",
  "external.series.released",
] as const;
export type RecentActionType = (typeof TYPES)[number];

/** Azione gia' risolta in dati semplici: il formato e' una funzione pura di questi campi. */
export interface RecentAction {
  at: Date;
  type: RecentActionType;
  structureName: string;
  /** Campo dell'azione (o della prenotazione). */
  fieldName: string | null;
  /** Codice della prenotazione: solo in chat. */
  code?: string;
  from?: Date;
  to?: Date;
  kind?: "busy" | "closed";
  /** Chiusura di struttura: gli intervalli (mai la nota, D39). */
  ranges?: Array<{ from: Date; to: Date }>;
  /** Chiusura di struttura: la serie e' fatta di giorni interi (una riga «tutto il giorno» o «da … a …»). */
  wholeDay?: boolean;
  /** Chiusura di struttura: prenotazioni annullate (solo il numero, mai i codici). */
  cancelled?: number;
  /** `already_busy` | `closure` | `other`: solo il codice, mai il testo libero. */
  reason?: string;
  answer?: "yes" | "no";
  footballType?: number;
  /** Spostamento: campo e orario di arrivo. */
  toFieldName?: string | null;
  toFrom?: Date;
  /** «Segna disponibile» (#103): quanti intervalli separati restano aperti e dove finisce l'ultimo (con `from`/`to` = il primo). */
  runs?: number;
  lastTo?: Date;
  /** Ricorrenza (#112): la regola e i giorni; mai la nota. `from` = primo giorno (recorded) o giorno da cui si libera (released). */
  series?: { weekdays: number[]; fromTime: string; toTime: string; lastDay?: Date; scope: "field" | "structure"; occurrences: number };
}

export interface RecentActionsQuery {
  structureIds: string[];
  /** Canali dell'azione: la chat chiede `voice`, la voce chiede gli altri. */
  channels: OperationChannel[];
  now?: Date;
}

/** Canali di testo (e app) letti dal telefono. */
export const CHAT_SIDE_CHANNELS: OperationChannel[] = ["whatsapp", "telegram", "pwa"];
export const VOICE_SIDE_CHANNELS: OperationChannel[] = ["voice"];

type Row = { type: RecentActionType; entityId: string | null; createdAt: Date; payload: Record<string, unknown> };

const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const dateOf = (v: unknown): Date | undefined => {
  const s = str(v);
  if (!s) return undefined;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? undefined : d;
};
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

export async function recentActions(q: RecentActionsQuery): Promise<RecentAction[]> {
  if (q.structureIds.length === 0 || q.channels.length === 0) return [];
  const now = q.now ?? new Date();
  const since = new Date(now.getTime() - WINDOW_H * 3600_000);
  const A = schema.eventsAudit;
  const structureOf = sql`${A.payload}->>'structureId'`;
  const channelOf = sql`${A.payload}->>'channel'`;
  const raw = await db
    .select({ type: A.type, entityId: A.entityId, createdAt: A.createdAt, payload: A.payload })
    .from(A)
    .where(
      and(
        inArray(A.type, [...TYPES]),
        gte(A.createdAt, since),
        inArray(structureOf, q.structureIds),
        inArray(channelOf, q.channels),
        // la verifica risposta al telefono ha l'attore di sistema (la chiamata e' della struttura): conta lo stesso
        sql`(${A.actorRole} = 'gestore' or (${A.type} = 'availability.check.answered' and ${channelOf} = 'voice'))`,
      ),
    )
    .orderBy(desc(A.createdAt))
    .limit(SCAN_LIMIT);

  // doppioni: stessa azione sulla stessa entita' (e richiesta) ripetuta
  const seen = new Set<string>();
  const rows: Row[] = [];
  for (const r of raw) {
    const payload = obj(r.payload);
    // le chiusure di struttura hanno per entita' la struttura: ogni chiusura e' distinta dai suoi intervalli
    const closureExtra = r.type.startsWith("structure.closure.") ? `|${str(payload.from) ?? ""}|${str(payload.to) ?? ""}|${JSON.stringify(payload.ranges ?? "")}|${r.createdAt.getTime()}` : "";
    const openingExtra = r.type === "slots.opened" ? `|${str(payload.openingId) ?? ""}` : "";
    const seriesExtra = r.type.startsWith("external.series.") ? `|${str(payload.seriesId) ?? ""}|${r.createdAt.getTime()}` : "";
    const key = `${r.type}|${r.entityId ?? ""}|${str(payload.requestId) ?? ""}|${str(payload.noteId) ?? ""}${closureExtra}${openingExtra}${seriesExtra}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ type: r.type as RecentActionType, entityId: r.entityId, createdAt: r.createdAt, payload });
  }
  if (rows.length === 0) return [];

  // letture a lotti
  const ids = (type: RecentActionType[]) => [...new Set(rows.filter((r) => type.includes(r.type) && r.entityId).map((r) => r.entityId!))];
  const eventIds = ids(["external.booking.recorded", "external.booking.released"]); // le chiusure di struttura non hanno un evento solo
  const bookingIds = ids(["booking.conflict.reported", "booking.note.added", "booking.move.requested", "booking.moved", "booking.move.declined", "booking.move.declined_cancelled"]);
  const checkIds = ids(["availability.check.answered"]);
  const requestIds = [...new Set(rows.map((r) => str(r.payload.requestId)).filter((x): x is string => !!x))];
  const noteIds = [...new Set(rows.filter((r) => r.type === "booking.note.added").map((r) => str(r.payload.noteId)).filter((x): x is string => !!x))];
  const [events, bookings, checks, requests, notes] = await Promise.all([
    eventIds.length ? db.select({ id: schema.externalEvents.id, releasedAt: schema.externalEvents.releasedAt, kind: schema.externalEvents.kind, source: schema.externalEvents.source }).from(schema.externalEvents).where(inArray(schema.externalEvents.id, eventIds)) : [],
    bookingIds.length ? db.select({ id: schema.bookings.id, code: schema.bookings.code, fieldId: schema.bookings.fieldId, startAt: schema.bookings.startAt, endAt: schema.bookings.endAt }).from(schema.bookings).where(inArray(schema.bookings.id, bookingIds)) : [],
    checkIds.length ? db.select({ id: schema.availabilityChecks.id, startAt: schema.availabilityChecks.startAt, endAt: schema.availabilityChecks.endAt, footballType: schema.availabilityChecks.footballType }).from(schema.availabilityChecks).where(inArray(schema.availabilityChecks.id, checkIds)) : [],
    requestIds.length ? db.select({ id: schema.changeRequests.id, status: schema.changeRequests.status, fromFieldId: schema.changeRequests.fromFieldId, fromStartAt: schema.changeRequests.fromStartAt, fromEndAt: schema.changeRequests.fromEndAt, toFieldId: schema.changeRequests.toFieldId, toStartAt: schema.changeRequests.toStartAt, toEndAt: schema.changeRequests.toEndAt }).from(schema.changeRequests).where(inArray(schema.changeRequests.id, requestIds)) : [],
    noteIds.length ? db.select({ id: schema.notices.id, removedAt: schema.notices.removedAt }).from(schema.notices).where(inArray(schema.notices.id, noteIds)) : [],
  ]);
  const fieldIds = new Set<string>();
  const structureIds = new Set<string>();
  for (const r of rows) {
    const p = r.payload;
    if (str(p.fieldId)) fieldIds.add(str(p.fieldId)!);
    for (const f of Array.isArray(p.fieldIds) ? p.fieldIds : []) if (str(f)) fieldIds.add(str(f)!);
    for (const pf of r.type === "slots.opened" && Array.isArray(p.perField) ? p.perField : []) if (str(obj(pf).fieldId)) fieldIds.add(str(obj(pf).fieldId)!);
    if (str(p.structureId)) structureIds.add(str(p.structureId)!);
  }
  for (const b of bookings) fieldIds.add(b.fieldId);
  for (const c of requests) {
    fieldIds.add(c.fromFieldId);
    fieldIds.add(c.toFieldId);
  }
  const [fieldRows, structureRows] = await Promise.all([
    fieldIds.size ? db.select({ id: schema.fields.id, name: schema.fields.name }).from(schema.fields).where(inArray(schema.fields.id, [...fieldIds])) : [],
    structureIds.size ? db.select({ id: schema.structures.id, name: schema.structures.name, openingTime: schema.structures.openingTime, closingTime: schema.structures.closingTime, timezone: schema.structures.timezone }).from(schema.structures).where(inArray(schema.structures.id, [...structureIds])) : [],
  ]);
  // ricorrenze create: le occorrenze ancora attive (non liberate, non finite); senza nessuna la riga non si racconta
  const seriesIds = [...new Set(rows.filter((r) => r.type === "external.series.recorded").map((r) => str(r.payload.seriesId)).filter((x): x is string => !!x))];
  const activeSeries = new Map<string, { days: Set<string>; first: Date; last: Date }>();
  if (seriesIds.length > 0) {
    const live = await db
      .select({ seriesId: schema.externalEvents.seriesId, startAt: schema.externalEvents.startAt })
      .from(schema.externalEvents)
      .where(and(inArray(schema.externalEvents.seriesId, seriesIds), isNull(schema.externalEvents.releasedAt), gt(schema.externalEvents.endAt, now)));
    for (const e of live) {
      const cur = activeSeries.get(e.seriesId!) ?? { days: new Set<string>(), first: e.startAt, last: e.startAt };
      cur.days.add(ymd(utcToLocal(e.startAt)));
      if (e.startAt < cur.first) cur.first = e.startAt;
      if (e.startAt > cur.last) cur.last = e.startAt;
      activeSeries.set(e.seriesId!, cur);
    }
  }
  const eventById = new Map(events.map((e) => [e.id, e]));
  const bookingById = new Map(bookings.map((b) => [b.id, b]));
  const checkById = new Map(checks.map((c) => [c.id, c]));
  const requestById = new Map(requests.map((c) => [c.id, c]));
  const noteById = new Map(notes.map((n) => [n.id, n]));
  const fieldName = new Map(fieldRows.map((f) => [f.id, f.name]));
  const structureName = new Map(structureRows.map((s) => [s.id, s.name]));
  const structureTimes = new Map(structureRows.map((s) => [s.id, s]));
  const defaultTimes = { openingTime: "14:00", closingTime: "23:00", timezone: "Europe/Rome" };
  // regole di compattazione
  const replaced = new Set<string>();
  const recorded = new Set<string>();
  for (const r of rows) {
    if (r.type === "external.booking.recorded" && r.entityId) {
      recorded.add(r.entityId);
      if (str(r.payload.replaces)) replaced.add(str(r.payload.replaces)!);
    }
  }

  // chiusure di struttura: una riapertura annulla la chiusura dello stesso intervallo (e viceversa), come per gli eventi
  const rangesOfClosure = (p: Record<string, unknown>): Array<{ from: Date; to: Date }> => {
    const listed = (Array.isArray(p.ranges) ? p.ranges : [])
      .map((x) => ({ from: dateOf(obj(x).from), to: dateOf(obj(x).to) }))
      .filter((x): x is { from: Date; to: Date } => !!x.from && !!x.to);
    // le righe di riapertura vecchie avevano un solo intervallo `from`/`to`
    const f = dateOf(p.from);
    const t = dateOf(p.to);
    return listed.length === 0 && f && t ? [{ from: f, to: t }] : listed;
  };
  // in ordine di tempo: una riapertura toglie dalle chiusure registrate prima solo le parti che copre, e una riapertura
  // toglie quelle coperte da chiusure precedenti (chiudi, riapri, richiudi: la seconda chiusura resta)
  const closureEvents = rows.filter((r) => r.type === "structure.closure.recorded" || r.type === "structure.closure.released");
  // `fid`: la lettura per un campo solo. Una chiusura di struttura (senza `fieldId`) vale per ogni campo; una chiusura di un
  // campo vale solo per quel campo, e una riapertura per campo (`perField`) toglie solo la parte di quel campo
  const coveredBy = (type: string, sid: string | undefined, when: (e: Row) => boolean, fid?: string) =>
    mergeRanges(
      closureEvents
        .filter((e) => e.type === type && str(e.payload.structureId) === sid && when(e))
        .filter((e) => (type === "structure.closure.recorded" ? !str(e.payload.fieldId) || !fid || str(e.payload.fieldId) === fid : true))
        .flatMap((e) => {
          if (type !== "structure.closure.released" || !fid) return rangesOfClosure(e.payload);
          const per = Array.isArray(e.payload.perField) ? e.payload.perField : null;
          if (per) return per.filter((pf) => str(obj(pf).fieldId) === fid).flatMap((pf) => rangesOfClosure({ ranges: obj(pf).ranges }));
          const listed = Array.isArray(e.payload.fieldIds) ? e.payload.fieldIds : [];
          return listed.length === 0 || listed.some((f) => str(f) === fid) ? rangesOfClosure(e.payload) : [];
        }),
    );
  const fieldReleasedLater = (r: Row, fid: string, until?: Date): Array<{ from: Date; to: Date }> =>
    rows
      .filter((x) => x.type === "external.booking.released" && x.createdAt > r.createdAt && (!until || x.createdAt < until) && str(x.payload.fieldId) === fid)
      .map((x) => ({ from: dateOf(x.payload.from), to: dateOf(x.payload.to) }))
      .filter((x): x is { from: Date; to: Date } => !!x.from && !!x.to);
  const fieldOpenedLater = (r: Row, fid: string, until?: Date): Array<{ from: Date; to: Date }> =>
    rows
      .filter((x) => x.type === "slots.opened" && x.createdAt > r.createdAt && (!until || x.createdAt < until))
      .flatMap((x) => (Array.isArray(x.payload.perField) ? x.payload.perField : []))
      .filter((pf) => str(obj(pf).fieldId) === fid)
      .flatMap((pf) => rangesOfClosure({ ranges: obj(pf).ranges }));
  // `until`: la situazione di quella chiusura a quel momento (senza: oggi)
  const liveRangesOf = (r: Row, until?: Date): Array<{ from: Date; to: Date }> => {
    const sid = str(r.payload.structureId);
    const fid = str(r.payload.fieldId);
    const reopened = coveredBy("structure.closure.released", sid, (e) => e.createdAt > r.createdAt && (!until || e.createdAt < until), fid);
    // una chiusura di un campo e' anche un evento del campo: lo si toglie dal dettaglio (o si accorcia: l'evento vecchio viene
    // rilasciato), o lo si copre con «Segna disponibile» — niente di tutto questo scrive una riapertura di struttura
    const later = fid ? [...fieldReleasedLater(r, fid, until), ...fieldOpenedLater(r, fid, until)] : [];
    return subtractRanges(rangesOfClosure(r.payload), mergeRanges([...reopened, ...later]), structureTimes.get(sid ?? "") ?? defaultTimes).filter((x) => x.to > now);
  };
  // le chiusure del campo ancora in vigore prima di `r`, senza la parte che una chiusura di struttura ancora in vigore copre
  // comunque: quella parte, tolta dal campo, non e' «annullata» ma resta chiusa dalla struttura
  const fieldClosedLiveBefore = (r: Row, sid: string | undefined, fid: string): Array<{ from: Date; to: Date }> => {
    const live = (pred: (e: Row) => boolean) =>
      mergeRanges(closureEvents.filter((e) => e.type === "structure.closure.recorded" && e.createdAt < r.createdAt && str(e.payload.structureId) === sid && pred(e)).flatMap((e) => liveRangesOf(e, r.createdAt)));
    return subtractRanges(live((e) => str(e.payload.fieldId) === fid), live((e) => !str(e.payload.fieldId)), structureTimes.get(sid ?? "") ?? defaultTimes);
  };
  // prenotazioni annullate da una chiusura: non si ripetono una per una, ma solo se la riga della chiusura c'e' davvero
  const closureCancelled = new Set<string>();
  for (const r of closureEvents) {
    if (r.type !== "structure.closure.recorded" || liveRangesOf(r).length === 0) continue;
    for (const id of Array.isArray(r.payload.conflicts) ? r.payload.conflicts : []) if (str(id)) closureCancelled.add(str(id)!);
  }

  // «Segna disponibile»: per campo gli intervalli ancora aperti, meno quello che dopo e' tornato occupato o chiuso (nella stessa lettura)
  const liveOpenings = (r: Row): Array<{ fieldId: string; ranges: Array<{ from: Date; to: Date }> }> => {
    const sid = str(r.payload.structureId);
    const times = structureTimes.get(sid ?? "") ?? defaultTimes;
    const out: Array<{ fieldId: string; ranges: Array<{ from: Date; to: Date }> }> = [];
    for (const pf of Array.isArray(r.payload.perField) ? r.payload.perField : []) {
      const fid = str(obj(pf).fieldId);
      if (!fid) continue;
      // la parte che annulla una chiusura del campo registrata prima non e' una novita' (come per la riapertura per campo)
      const fieldClosedBefore = fieldClosedLiveBefore(r, sid, fid);
      const opened = subtractRanges(rangesOfClosure({ ranges: obj(pf).ranges }), fieldClosedBefore, times).filter((x) => x.to > now);
      // richiusa dopo: una chiusura di struttura o del solo campo
      const closedLater = coveredBy("structure.closure.recorded", sid, (x) => x.createdAt > r.createdAt, fid);
      const busyLater = mergeRanges([
        ...rows
          .filter((x) => x.type === "external.booking.recorded" && x.createdAt > r.createdAt && str(x.payload.fieldId) === fid)
          .map((x) => ({ from: dateOf(x.payload.from), to: dateOf(x.payload.to) }))
          .filter((x): x is { from: Date; to: Date } => !!x.from && !!x.to),
        ...closedLater,
      ]);
      const ranges = subtractRanges(opened, busyLater, times).filter((x) => x.to > now);
      if (ranges.length > 0) out.push({ fieldId: fid, ranges });
    }
    return out;
  };
  // le prenotazioni annullate da un «Segna disponibile» non si ripetono una per una (solo se la riga dell'apertura c'e' davvero)
  for (const r of rows) {
    if (r.type !== "slots.opened" || liveOpenings(r).length === 0) continue;
    for (const id of Array.isArray(r.payload.cancelledBookings) ? r.payload.cancelledBookings : []) if (str(id)) closureCancelled.add(str(id)!);
  }

  // le prenotazioni annullate da una ricorrenza non si ripetono una per una (solo se la riga della serie c'e' davvero)
  for (const r of rows) {
    if (r.type !== "external.series.recorded") continue;
    const last = dateOf(r.payload.lastEndAt);
    if (!last || last <= now) continue;
    for (const id of Array.isArray(r.payload.cancelledBookingIds) ? r.payload.cancelledBookingIds : []) if (str(id)) closureCancelled.add(str(id)!);
  }

  const out: RecentAction[] = [];
  for (const r of rows) {
    const p = r.payload;
    const base = { at: r.createdAt, type: r.type, structureName: structureName.get(str(p.structureId) ?? "") ?? "" };
    switch (r.type) {
      case "structure.closure.recorded": {
        const sid = str(p.structureId);
        const live = liveRangesOf(r);
        if (live.length === 0) break;
        const runs = groupRuns(live, structureTimes.get(sid ?? "") ?? defaultTimes);
        const cancelled = Array.isArray(p.conflicts) ? p.conflicts.length : 0;
        // un solo conteggio: sull'ultima riga della chiusura
        const closedField = str(p.fieldId);
        runs.forEach((run, i) => out.push({ ...base, fieldName: closedField ? (str(p.fieldName) ?? fieldName.get(closedField) ?? null) : null, ranges: [{ from: run.from, to: run.to }], wholeDay: run.wholeDay, kind: "closed", ...(i === runs.length - 1 && cancelled > 0 ? { cancelled } : {}) }));
        break;
      }
      case "slots.opened": {
        // le righe di prima di perField non dicono quali intervalli: nessuna riga
        const cancelled = Array.isArray(p.cancelledBookings) ? p.cancelledBookings.length : 0;
        let first = true;
        for (const o of liveOpenings(r)) {
          const f = fieldName.get(o.fieldId) ?? null;
          const head = o.ranges[0]!;
          const last = o.ranges[o.ranges.length - 1]!;
          // un solo conteggio: sulla prima riga dell'apertura
          const extra = first && cancelled > 0 ? { cancelled } : {};
          first = false;
          out.push(
            o.ranges.length === 1
              ? { ...base, fieldName: f, from: head.from, to: head.to, ...extra }
              : { ...base, fieldName: f, from: head.from, to: head.to, runs: o.ranges.length, lastTo: last.to, ...extra },
          );
        }
        break;
      }
      case "external.series.recorded":
      case "external.series.released": {
        const sid = str(p.structureId);
        const scope = str(p.scope) === "structure" ? "structure" : "field";
        const kind = str(p.kind) === "closed" ? "closed" : "busy";
        const fid = str(p.fieldId);
        const fname = scope === "field" ? (fid ? (fieldName.get(fid) ?? null) : null) : null;
        if (r.type === "external.series.released") {
          const from = dateOf(p.fromStartAt);
          const n = typeof p.released === "number" ? p.released : 0;
          if (!from || n === 0) break;
          out.push({ ...base, fieldName: fname, from, kind, series: { weekdays: [], fromTime: "", toTime: "", scope, occurrences: n } });
          break;
        }
        const rule = obj(p.rule);
        const live = activeSeries.get(str(p.seriesId) ?? "");
        if (!live) break;
        const first = live.first;
        const lastDay = live.last;
        const n = live.days.size;
        const cancelled = Array.isArray(p.cancelledBookingIds) ? p.cancelledBookingIds.length : 0;
        out.push({
          ...base,
          fieldName: fname,
          from: first,
          kind,
          ...(cancelled > 0 ? { cancelled } : {}),
          series: {
            weekdays: (Array.isArray(rule.weekdays) ? rule.weekdays : []).filter((x): x is number => typeof x === "number").sort((a, b) => a - b),
            fromTime: str(rule.fromTime) ?? "",
            toTime: str(rule.toTime) ?? "",
            lastDay,
            scope,
            occurrences: n,
          },
        });
        break;
      }
      case "structure.closure.released": {
        const sid = str(p.structureId);
        // la liberazione di una serie ha la sua riga (`external.series.released`)
        if (str(p.seriesId)) break;
        // riapertura di soli eventi di un campo: una riga «{campo} riaperto …» per campo e serie
        if (Array.isArray(p.perField)) {
          for (const pf of p.perField) {
            const fid = str(obj(pf).fieldId);
            // la parte che annulla una chiusura del campo registrata prima (e non sostituita) non e' una novita'
            const before = mergeRanges(
              rows
                .filter((x) => x.type === "external.booking.recorded" && x.createdAt < r.createdAt && str(x.payload.fieldId) === fid && str(x.payload.kind) === "closed" && !(x.entityId && replaced.has(x.entityId)))
                .map((x) => ({ from: dateOf(x.payload.from), to: dateOf(x.payload.to) }))
                .filter((x): x is { from: Date; to: Date } => !!x.from && !!x.to),
            );
            const rs = subtractRanges(rangesOfClosure({ ranges: obj(pf).ranges }), before, structureTimes.get(sid ?? "") ?? defaultTimes).filter((x) => x.to > now);
            for (const run of groupRuns(rs, structureTimes.get(sid ?? "") ?? defaultTimes)) out.push({ ...base, fieldName: fieldName.get(fid ?? "") ?? null, ranges: [{ from: run.from, to: run.to }], wholeDay: run.wholeDay, kind: "closed" });
          }
          break;
        }
        // la parte che annulla una chiusura registrata prima non e' una novita: resta solo la riapertura del resto
        // (una chiusura di un solo campo non assorbe la riapertura della struttura)
        // il resto si calcola campo per campo: le chiusure di struttura valgono per ogni campo, quelle di un campo per il suo.
        // `byField` dice cosa si e' riaperto su ogni campo; le righe di prima hanno solo l'unione (`fieldIds` + intervalli)
        const times = structureTimes.get(sid ?? "") ?? defaultTimes;
        const before = (e: Row) => e.createdAt < r.createdAt;
        const remainder = (fid: string | undefined, rs: Array<{ from: Date; to: Date }>) => subtractRanges(rs, coveredBy("structure.closure.recorded", sid, before, fid), times).filter((x) => x.to > now);
        const byField = (Array.isArray(p.byField) ? p.byField : []).map((pf) => ({ fid: str(obj(pf).fieldId), rs: rangesOfClosure({ ranges: obj(pf).ranges }) }));
        const listed = (Array.isArray(p.fieldIds) ? p.fieldIds : []).map(str).filter((x): x is string => !!x);
        const parts = byField.length > 0 ? byField : listed.length > 0 ? listed.map((f) => ({ fid: f as string | undefined, rs: rangesOfClosure(p) })) : [{ fid: undefined as string | undefined, rs: rangesOfClosure(p) }];
        const left = parts.map((x) => remainder(x.fid, x.rs)).filter((x) => x.length > 0);
        if (left.length === 0) break;
        // un solo campo riaperto e la chiusura assorbita era di quel campo: il nome del campo; altrimenti la struttura
        const only = parts.length === 1 ? parts[0]!.fid : undefined;
        const absorbedField = !!only && closureEvents.some((e) => e.type === "structure.closure.recorded" && before(e) && str(e.payload.structureId) === sid && str(e.payload.fieldId) === only);
        const name = absorbedField ? (fieldName.get(only!) ?? null) : null;
        // l'unione dei resti dei campi (di solito uguali: una riga sola)
        const net = mergeRanges(left.flat());
        for (const run of groupRuns(net, times)) out.push({ ...base, fieldName: name, ranges: [{ from: run.from, to: run.to }], wholeDay: run.wholeDay, kind: "closed" });
        break;
      }
      case "external.booking.recorded":
      case "external.booking.released": {
        const id = r.entityId ?? "";
        const ev = eventById.get(id);
        // il blocco di una richiesta di spostamento non e' un'occupazione detta dal gestore
        if (ev?.source === "move_hold") break;
        if (replaced.has(id)) break;
        if (r.type === "external.booking.recorded" && ev?.releasedAt) break;
        if (r.type === "external.booking.released" && recorded.has(id)) break;
        const from = dateOf(p.from);
        const to = dateOf(p.to);
        if (!from || !to || to <= now) break;
        const kind = str(p.kind) === "closed" || ev?.kind === "closed" ? "closed" : "busy";
        // togliere dal dettaglio una chiusura di un campo registrata prima (nella finestra) la annulla: nessuna riga «di nuovo disponibile»
        if (r.type === "external.booking.released" && kind === "closed") {
          const fid = str(p.fieldId);
          const closedBefore = fid ? fieldClosedLiveBefore(r, str(p.structureId), fid) : [];
          if (fid && subtractRanges([{ from, to }], closedBefore, structureTimes.get(str(p.structureId) ?? "") ?? defaultTimes).length === 0) break;
        }
        out.push({ ...base, fieldName: fieldName.get(str(p.fieldId) ?? "") ?? null, from, to, kind });
        break;
      }
      case "booking.conflict.reported":
      case "booking.note.added": {
        const b = bookingById.get(r.entityId ?? "");
        if (!b || b.endAt <= now) break;
        if (r.type === "booking.conflict.reported" && closureCancelled.has(b.id)) break;
        if (r.type === "booking.note.added" && noteById.get(str(p.noteId) ?? "")?.removedAt) break;
        out.push({ ...base, fieldName: fieldName.get(b.fieldId) ?? null, code: b.code, from: b.startAt, to: b.endAt, reason: r.type === "booking.conflict.reported" ? str(p.reason) : undefined });
        break;
      }
      case "booking.move.requested":
      case "booking.moved":
      case "booking.move.declined":
      case "booking.move.declined_cancelled": {
        const b = bookingById.get(r.entityId ?? "");
        const cr = requestById.get(str(p.requestId) ?? "");
        if (!b || !cr) break;
        // una richiesta ormai chiusa (accettata, rifiutata, scaduta, ritirata) non e' piu' «richiesta»: resta l'esito, se e' del gestore
        if (r.type === "booking.move.requested" && cr.status !== "pending") break;
        const end = r.type !== "booking.move.requested" && r.type !== "booking.moved" ? cr.fromEndAt : cr.toEndAt;
        if (end <= now) break;
        out.push({
          ...base,
          // il riferimento e' la prenotazione com'era quando e' stata chiesta (la riga della prenotazione puo' essere gia' spostata)
          fieldName: fieldName.get(cr.fromFieldId) ?? null,
          code: b.code,
          from: cr.fromStartAt,
          to: cr.fromEndAt,
          toFieldName: r.type === "booking.move.declined" || r.type === "booking.move.declined_cancelled" ? undefined : (fieldName.get(cr.toFieldId) ?? null),
          toFrom: r.type === "booking.move.declined" || r.type === "booking.move.declined_cancelled" ? undefined : cr.toStartAt,
        });
        break;
      }
      case "availability.check.answered": {
        const c = checkById.get(r.entityId ?? "");
        if (!c || c.endAt <= now) break;
        const answer = str(p.answer) === "yes" ? "yes" : "no";
        const f = str(p.fieldId) ?? (Array.isArray(p.fieldIds) && p.fieldIds.length === 1 ? str(p.fieldIds[0]) : undefined);
        out.push({ ...base, fieldName: f ? (fieldName.get(f) ?? null) : null, from: c.startAt, to: c.endAt, answer, footballType: c.footballType });
        break;
      }
    }
  }
  return out;
}

/* ───────────────────────── formato ───────────────────────── */

const lc = (s: string) => s.toLowerCase();
const localDay = (d: Date) => utcToLocal(d);
const sameDay = (a: { year: number; month: number; day: number }, b: { year: number; month: number; day: number }) => a.year === b.year && a.month === b.month && a.day === b.day;

/** «sabato 28 novembre alle 19:00». */
const when = (d: Date) => `${lc(dayLabel(d))} alle ${hhmm(d)}`;

/**
 * Intervallo in parole: «sabato 28 novembre dalle 15:00 alle 17:00», «sabato 28 novembre tutto il giorno»
 * (00:00 fino a fine giornata), «da sabato 28 novembre alle 22:00 a lunedi' 30 novembre alle 08:00».
 * Una fine a mezzanotte in punto appartiene al giorno prima.
 */
export function intervalPhrase(from: Date, to: Date): string {
  const s = localDay(from);
  const e = localDay(to);
  const endsAtMidnight = e.hour === 0 && e.minute === 0;
  const endDay = endsAtMidnight ? addDays(e, -1) : e;
  const startsAtMidnight = s.hour === 0 && s.minute === 0;
  const endsLate = endsAtMidnight || (e.hour === 23 && e.minute >= 59);
  if (sameDay(s, endDay)) {
    if (startsAtMidnight && endsLate) return `${lc(dayLabel(from))} tutto il giorno`;
    return `${lc(dayLabel(from))} dalle ${hhmm(from)} alle ${hhmm(to)}`;
  }
  return `da ${when(from)} a ${when(to)}`;
}

const footballLabel = (t?: number) => (t ? `calcio a ${t}` : "campo");
const reasonLabel = (r?: string) => (r === "closure" ? " per chiusura" : r === "already_busy" ? " perché il campo era occupato" : "");

/** Una serie di giorni interi: «giovedì 25 dicembre tutto il giorno» o «da mercoledì 24 dicembre a martedì 6 gennaio»; altrimenti le ore. */
function closureRange(a: RecentAction): string {
  const r = a.ranges?.[0];
  if (!r) return "";
  if (!a.wholeDay) return intervalPhrase(r.from, r.to);
  const last = new Date(r.to.getTime() - 1);
  return lc(dayLabel(r.from)) === lc(dayLabel(last)) ? `${lc(dayLabel(r.from))} tutto il giorno` : `da ${lc(dayLabel(r.from))} a ${lc(dayLabel(last))}`;
}

const WEEKDAY_NAMES = ["lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato", "domenica"];
const occurrencesLabel = (n: number) => (n === 1 ? "1 occorrenza" : `${n} occorrenze`);

/** «ogni lunedì e mercoledì», «ogni lunedì, mercoledì e venerdì». */
function weekdaysPhrase(days: number[]): string {
  const names = days.map((d) => WEEKDAY_NAMES[d - 1]).filter((x): x is string => !!x);
  return `ogni ${names.length > 1 ? `${names.slice(0, -1).join(", ")} e ${names[names.length - 1]}` : (names[0] ?? "")}`.trim();
}

const cancelledSuffix = (n?: number) => (n ? ` (${n === 1 ? "1 prenotazione annullata" : `${n} prenotazioni annullate`})` : "");

function line(a: RecentAction, voice: boolean): string {
  const field = a.fieldName ?? "il campo";
  const where = [a.fieldName, a.from ? when(a.from) : ""].filter(Boolean).join(", ");
  const refB = [!voice && a.code ? `#${a.code}` : "", where ? `(${where})` : ""].filter(Boolean).join(" ");
  const sp = (x: string) => (x ? ` ${x}` : "");
  switch (a.type) {
    case "slots.opened":
      return a.runs && a.runs > 1 && a.from && a.lastTo
        ? `${field} segnato disponibile in ${a.runs} orari, da ${lc(dayLabel(a.from))} a ${lc(dayLabel(a.lastTo))}${cancelledSuffix(a.cancelled)}`
        : `${field} segnato disponibile ${a.from && a.to ? intervalPhrase(a.from, a.to) : ""}${cancelledSuffix(a.cancelled)}`.trim();
    case "structure.closure.recorded":
      return a.fieldName ? `${a.fieldName} segnato chiuso ${closureRange(a)}${cancelledSuffix(a.cancelled)}` : `Struttura chiusa ${closureRange(a)}${cancelledSuffix(a.cancelled)}`;
    case "structure.closure.released":
      return a.fieldName ? `${a.fieldName} di nuovo disponibile ${closureRange(a)}` : `Struttura di nuovo disponibile ${closureRange(a)}`;
    case "external.series.recorded": {
      const s = a.series;
      const subject = a.kind === "closed" ? (a.series?.scope === "structure" ? "Struttura chiusa" : `${field} segnato chiuso`) : `${field} segnato occupato`;
      if (!s) return subject;
      const span = a.from && s.lastDay ? (lc(dayLabel(a.from)) === lc(dayLabel(s.lastDay)) ? `, ${lc(dayLabel(a.from))}` : `, da ${lc(dayLabel(a.from))} a ${lc(dayLabel(s.lastDay))}`) : "";
      return `${subject} ${weekdaysPhrase(s.weekdays)} dalle ${s.fromTime} alle ${s.toTime}${span} (${occurrencesLabel(s.occurrences)})${cancelledSuffix(a.cancelled)}`;
    }
    case "external.series.released": {
      const closed = a.kind === "closed";
      const subject = a.series?.scope === "structure" ? "Struttura" : field;
      return `${subject}: ricorrenza ${closed ? "resa disponibile" : "liberata"} da ${a.from ? lc(dayLabel(a.from)) : ""} (${occurrencesLabel(a.series?.occurrences ?? 0)})`;
    }
    case "external.booking.recorded":
      return `${field} segnato ${a.kind === "closed" ? "chiuso" : "occupato"} ${a.from && a.to ? intervalPhrase(a.from, a.to) : ""}`.trim();
    case "external.booking.released":
      return `${field} ${a.kind === "closed" ? "di nuovo disponibile" : "liberato"} ${a.from && a.to ? intervalPhrase(a.from, a.to) : ""}`.trim();
    case "booking.conflict.reported":
      return `Prenotazione${sp(refB)} annullata${reasonLabel(a.reason)}`;
    case "booking.note.added":
      return `Avviso inviato al giocatore sulla prenotazione${sp(refB)}`;
    case "availability.check.answered":
      return `Verifica ${footballLabel(a.footballType)} di ${a.from ? when(a.from) : ""}: risposto ${a.answer === "yes" ? "sì" : "no"}${a.fieldName ? ` (${a.fieldName})` : ""}`;
    case "booking.move.requested":
      return `Spostamento della prenotazione${sp(refB)} richiesto${a.toFrom ? `: ${a.toFieldName ? `${a.toFieldName}, ` : ""}${when(a.toFrom)}` : ""}`;
    case "booking.moved":
      return `Spostamento della prenotazione${sp(refB)} accettato${a.toFrom ? `: ora ${a.toFieldName ? `${a.toFieldName}, ` : ""}${when(a.toFrom)}` : ""}`;
    case "booking.move.declined":
      return `Spostamento della prenotazione${sp(refB)} rifiutato`;
    case "booking.move.declined_cancelled":
      return `Spostamento della prenotazione${sp(refB)} rifiutato dal giocatore: prenotazione annullata`;
  }
}

function render(actions: RecentAction[], multiStructure: boolean, voice: boolean): string[] {
  return [...actions]
    .sort((x, y) => y.at.getTime() - x.at.getTime())
    .map((a) => (multiStructure && a.structureName ? `${a.structureName} · ` : "") + line(a, voice));
}

const more = (n: number) => (n === 1 ? "e un'altra" : `e altre ${n}`);

/** Righe per la chat: massimo 5, poi «e altre N». */
export function formatForChat(actions: RecentAction[], multiStructure: boolean): string[] {
  const lines = render(actions, multiStructure, false);
  if (lines.length <= MAX_ITEMS) return lines;
  return [...lines.slice(0, MAX_ITEMS), more(lines.length - MAX_ITEMS)];
}

/**
 * Stringa per la variabile `recent_actions` (va a Telnyx): niente codici, nomi di giocatori, note o motivi liberi.
 * Massimo 5 azioni e 600 caratteri, tagliata a confine di azione.
 */
export function formatForVoice(actions: RecentAction[], multiStructure: boolean): string {
  const lines = render(actions, multiStructure, true);
  const shown = lines.slice(0, MAX_ITEMS);
  const rest = lines.length - shown.length;
  const tail = (n: number) => (n > 0 ? more(n) : "");
  const build = (items: string[], extra: number) => [...items, tail(extra)].filter(Boolean).join("; ");
  let items = shown;
  let extra = rest;
  while (items.length > 0 && build(items, extra).length > VOICE_MAX_CHARS) {
    items = items.slice(0, -1);
    extra = lines.length - items.length;
  }
  // una sola riga piu' lunga del limite: si taglia quella, non si manda solo «e altre N»
  if (items.length === 0 && lines[0]) return lines[0].slice(0, VOICE_MAX_CHARS).trimEnd();
  return build(items, extra);
}
