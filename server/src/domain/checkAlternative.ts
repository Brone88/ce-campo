/**
 * Un «no» che indica un altro intervallo libero (Trello #99): l'intervallo si scrive come Disponibile nel calendario e a ogni
 * ricerca che aspettava quella verifica si propone UNA opzione da 90' all'orario alternativo (Sì/No), mai prenotata da sola.
 * Tutto nella transazione della risposta, prima di occupare l'orario richiesto: la ricerca non si chiude per «nessuna disponibilita'».
 */
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { db, schema } from "../db/client";
import { canActOnStructure } from "./access";
import type { Actor } from "./commands";
import { arbitrateCoveredTx, arbitrateSlot, offerOption, slotLabels } from "./arbitration";
import { clampToOpening, openFreedInTx, type Range } from "./slot-state";
import { ACTIVE_SEARCH, isBookable, slotInfo, type CheckRow, type OptionRow, type SearchRow } from "./slots";
import { checkLockSet } from "./answer";
import { addDays, HALF_HOUR_MS, HHMM, intervalOf, isHalfHour, pad, parseYMD, ymd } from "./time";
import { audit, claimKey, lockFields, runTx, type Ctx } from "./tx";

const { availabilityChecks, fields, searchOptions, searches, structures } = schema;

export interface FreeSlotInput {
  fieldIds: string[];
  from: Date;
  to: Date;
}

export interface AlternativeResult {
  /** Gli intervalli scritti davvero come Disponibili (dopo prenotazioni, occupazioni, chiusure, passato e orari di gioco). */
  opened: Array<{ fieldId: string; from: Date; to: Date }>;
  /** Le ricerche a cui e' stata proposta l'opzione all'orario alternativo. */
  offeredSearchIds: string[];
}

/** L'intervallo ha senso per la verifica: inizio prima della fine, entrambi su :00/:30, campi attivi della stessa struttura, e non copre tutto l'orario controllato. */
export async function validFreeSlot(check: Pick<CheckRow, "structureId" | "startAt" | "endAt">, free: FreeSlotInput): Promise<boolean> {
  if (!(free.from < free.to) || free.fieldIds.length === 0) return false;
  const [st] = await db.select({ tz: structures.timezone }).from(structures).where(eq(structures.id, check.structureId));
  if (!st) return false;
  if (!isHalfHour(free.from, st.tz) || !isHalfHour(free.to, st.tz)) return false;
  // dirlo libero per intero e dire «no» all'orario controllato e' una contraddizione
  if (free.from <= check.startAt && free.to >= check.endAt) return false;
  const ids = [...new Set(free.fieldIds)];
  const rows = await db
    .select({ id: fields.id })
    .from(fields)
    .where(and(inArray(fields.id, ids), eq(fields.structureId, check.structureId), eq(fields.status, "active")));
  return rows.length === ids.length;
}

/** Gli intervalli `a` meno `[cut.from, cut.to)`. */
export function minusFree(a: Range[], cut: Range): Range[] {
  return a.flatMap((r) => {
    if (cut.to <= r.from || cut.from >= r.to) return [r];
    const parts: Range[] = [];
    if (cut.from > r.from) parts.push({ from: r.from, to: cut.from });
    if (cut.to < r.to) parts.push({ from: cut.to, to: r.to });
    return parts;
  });
}

/**
 * Da chiamare con i lock di tutti i campi del formato e di quelli indicati e con la riga della verifica gia' bloccata,
 * nella transazione del «no» e prima di occupare l'orario richiesto.
 */
export async function offerAlternativeInTx(c: Ctx, check: CheckRow, free: FreeSlotInput, now: Date = new Date(), busy?: Map<string, Range[]>): Promise<AlternativeResult> {
  const { tx } = c;
  const fieldIds = [...new Set(free.fieldIds)];
  const duration = check.endAt.getTime() - check.startAt.getTime();
  const fieldRows = await tx.select().from(fields).where(inArray(fields.id, fieldIds));
  const [st] = await tx.select({ tz: structures.timezone }).from(structures).where(eq(structures.id, check.structureId));
  const tz = st?.tz;

  // 1. l'intervallo diventa Disponibile (mai sopra prenotazioni, occupazioni o chiusure)
  const opened: AlternativeResult["opened"] = [];
  for (const fieldId of fieldIds) {
    const r = await openFreedInTx(c, { fieldId, from: free.from, to: free.to, source: "check_alt", sourceRef: check.id, now });
    for (const range of r.ranges) opened.push({ fieldId, ...range });
  }

  // whoever waited on a range covered by the new rows wakes up after commit (as for the other openFreedInTx callers)
  c.after.push(async () => {
    for (const o of opened) await arbitrateCoveredTx(o.fieldId, o.from, o.to);
  });

  // 2. gli orari da 90' (:00/:30) interi dentro un pezzo aperto, diversi da quello richiesto
  const windows: Array<{ fieldId: string; start: Date; end: Date }> = [];
  for (const o of opened) {
    // widened by one match on each side: rows already Disponibile next to the new interval complete the coverage (isBookable decides)
    const lo = o.from.getTime() - duration;
    const hi = o.to.getTime() + duration;
    const first = Math.ceil(lo / HALF_HOUR_MS) * HALF_HOUR_MS;
    for (let t = first; t + duration <= hi; t += HALF_HOUR_MS) {
      const start = new Date(t);
      if (start <= now || +start === +check.startAt) continue;
      if (tz && !isHalfHour(start, tz)) continue;
      // the busy pieces of the «no» are written only after this call: a window reaching into them is not bookable
      if ((busy?.get(o.fieldId) ?? []).some((b) => b.from < new Date(t + duration) && start < b.to)) continue;
      windows.push({ fieldId: o.fieldId, start, end: new Date(t + duration) });
    }
  }

  // 3. chi aspettava la verifica: gambe sull'orario richiesto, struttura e formato della verifica
  const waiting = await tx
    .select({ option: searchOptions, search: searches })
    .from(searchOptions)
    .innerJoin(searches, eq(searches.id, searchOptions.searchId))
    .innerJoin(fields, eq(fields.id, searchOptions.fieldId))
    .where(
      and(
        eq(searchOptions.structureId, check.structureId),
        eq(fields.footballType, check.footballType),
        eq(searchOptions.startAt, check.startAt),
        inArray(searchOptions.state, ["pending", "unavailable"]),
        isNull(searchOptions.declinedAt),
        inArray(searches.status, [...ACTIVE_SEARCH]),
      ),
    );

  // il normale trattamento di chi aspettava gia' quegli orari (come «Segna disponibile»)
  for (const w of windows) if (isBookable(await slotInfo(tx, w.fieldId, w.start, w.end))) await arbitrateSlot(c, w.fieldId, w.start, w.end);

  // 4. una sola opzione per ricerca: l'orario piu' vicino a quello richiesto (a pari distanza il primo), poi l'ordine dei campi
  const sameFormat = new Set(fieldRows.filter((f) => f.footballType === check.footballType).map((f) => f.id));
  const bySearch = new Map<string, { search: SearchRow; legs: Map<string, OptionRow> }>();
  for (const w of waiting) {
    const e = bySearch.get(w.search.id) ?? { search: w.search, legs: new Map<string, OptionRow>() };
    e.legs.set(w.option.fieldId, w.option);
    bySearch.set(w.search.id, e);
  }
  const names = new Map(fieldRows.map((f) => [f.id, f.name]));
  const offeredSearchIds: string[] = [];
  const ordered = [...bySearch.values()].sort((a, b) => a.search.createdAt.getTime() - b.search.createdAt.getTime() || a.search.id.localeCompare(b.search.id));
  for (const { search, legs } of ordered) {
    // la ricerca puo' essere stata chiusa (prenotata) dall'arbitraggio qui sopra
    const [cur] = await tx.select({ status: searches.status }).from(searches).where(eq(searches.id, search.id));
    if (!cur || !(ACTIVE_SEARCH as readonly string[]).includes(cur.status)) continue;
    // una sola proposta per struttura: gia' disponibile o prenotata qui
    const [has] = await tx
      .select({ id: searchOptions.id })
      .from(searchOptions)
      .where(and(eq(searchOptions.searchId, search.id), eq(searchOptions.structureId, check.structureId), inArray(searchOptions.state, ["available", "booked"])))
      .limit(1);
    if (has) continue;
    // the player already said no to an alternative time here: not proposed again
    const [declined] = await tx
      .select({ id: searchOptions.id })
      .from(searchOptions)
      .where(and(eq(searchOptions.searchId, search.id), eq(searchOptions.structureId, check.structureId), isNotNull(searchOptions.alternativeTo), isNotNull(searchOptions.declinedAt)))
      .limit(1);
    if (declined) continue;

    const options = windows
      .filter((w) => sameFormat.has(w.fieldId) && legs.has(w.fieldId))
      .map((w) => ({ w, leg: legs.get(w.fieldId)! }))
      .sort(
        (a, b) =>
          Math.abs(+a.w.start - +check.startAt) - Math.abs(+b.w.start - +check.startAt) ||
          +a.w.start - +b.w.start ||
          a.leg.rank - b.leg.rank ||
          a.leg.priceCents - b.leg.priceCents ||
          (names.get(a.w.fieldId) ?? "").localeCompare(names.get(b.w.fieldId) ?? ""),
      );
    for (const { w, leg } of options) {
      if (!isBookable(await slotInfo(tx, w.fieldId, w.start, w.end))) continue;
      const [row] = await tx
        .insert(searchOptions)
        .values({
          searchId: search.id,
          fieldId: w.fieldId,
          structureId: leg.structureId,
          startAt: w.start,
          endAt: w.end,
          rank: leg.rank,
          state: "available",
          priceCents: leg.priceCents,
          alternativeTo: check.startAt,
        })
        .onConflictDoNothing()
        .returning();
      if (!row) continue; // quell'orario e' gia' una gamba della ricerca (se aperta, l'arbitraggio l'ha gia' trattata)
      await offerOption(c, { search, option: row }, await slotLabels(c, w.fieldId));
      offeredSearchIds.push(search.id);
      break;
    }
  }

  await audit(tx, {
    type: "availability.check.alternative",
    entityType: "check",
    entityId: check.id,
    structureId: check.structureId,
    payload: { fieldIds, from: free.from, to: free.to, offered: offeredSearchIds.length },
  });
  return { opened, offeredSearchIds };
}

export type RecordAlternativeResult = { status: "applied" | "duplicate" | "stale" | "rejected"; reason?: string; alternative?: AlternativeResult };

/** Il «no» e' gia' stato registrato e solo dopo si e' saputo l'intervallo libero: stessa scrittura e stesse proposte, per le ricerche ancora aperte. */
export async function recordCheckAlternative(input: { checkId: string; freeSlot: FreeSlotInput; actor: Actor; idempotencyKey?: string }): Promise<RecordAlternativeResult> {
  const [probe] = await db.select().from(availabilityChecks).where(eq(availabilityChecks.id, input.checkId));
  if (!probe) return { status: "rejected", reason: "not_found" };
  if (!(await canActOnStructure(input.actor, probe.structureId))) return { status: "rejected", reason: "forbidden" };
  if (!(await validFreeSlot(probe, input.freeSlot))) return { status: "rejected", reason: "invalid_free_interval" };
  const lockSet = [...(await checkLockSet(probe)), ...input.freeSlot.fieldIds];
  return runTx(async (c) => {
    const { tx } = c;
    await lockFields(tx, lockSet);
    const [check] = await tx.select().from(availabilityChecks).where(eq(availabilityChecks.id, input.checkId)).for("update");
    if (!check) return { status: "rejected", reason: "not_found" } as RecordAlternativeResult;
    if (check.status !== "ANSWERED" || check.answer !== "no") return { status: "stale", reason: check.status.toLowerCase() } as RecordAlternativeResult;
    if (!(await claimKey(tx, input.idempotencyKey, "recordCheckAlternative"))) return { status: "duplicate" } as RecordAlternativeResult;
    const alternative = await offerAlternativeInTx(c, check, input.freeSlot);
    return { status: "applied", alternative } as RecordAlternativeResult;
  });
}


export type FreeIntervalCode = "unclear" | "past" | "half_hour" | "overlaps_busy" | "covers_slot";

/**
 * The «da – a» (HH:MM) the gestore gave for the free interval of a «no», placed on the check's day in the structure's timezone
 * (Trello #126, same rules as the voice: shifts around midnight). The domain (`validFreeSlot`) does not enforce these route-level rules.
 */
export function resolveFreeInterval(input: {
  check: Pick<CheckRow, "startAt" | "endAt">;
  tz: string;
  fromText: string;
  toText: string;
  busy?: { from: Date; to: Date };
  now?: Date;
}): { ok: true; from: Date; to: Date; fromText: string; toText: string } | { ok: false; code: FreeIntervalCode } {
  const { check, tz, busy } = input;
  const now = input.now ?? new Date();
  if (!HHMM.test(input.fromText) || !HHMM.test(input.toText)) return { ok: false, code: "unclear" };
  const fromText = pad(input.fromText);
  const toText = pad(input.toText);
  const dayOf = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(check.startAt);
  let iv = intervalOf(dayOf, fromText, toText, tz);
  if (!iv) return { ok: false, code: "unclear" };
  // a check that crosses (or ends at) midnight: «00:30 – 02:00» said about 23:00–00:30 is the day after, not before the check
  if (iv.end <= check.startAt) {
    const next = addDays(parseYMD(dayOf), 1);
    const shifted = intervalOf(ymd(next), fromText, toText, tz);
    if (shifted && shifted.start > check.startAt && +shifted.start - +check.endAt <= 6 * 3600_000) iv = shifted;
  }
  // a check right after midnight (00:30 – 02:00): «22:00 – 23:30» said about it is the evening before, not 20 hours after it
  if (+iv.start - +check.endAt > 6 * 3600_000) {
    const prev = intervalOf(ymd(addDays(parseYMD(dayOf), -1)), fromText, toText, tz);
    if (prev && prev.end <= check.endAt && +prev.start >= +check.startAt - 6 * 3600_000) {
      if (prev.end <= now) return { ok: false, code: "past" };
      iv = prev;
    }
  }
  if (iv.end <= now) return { ok: false, code: "past" };
  if (!isHalfHour(iv.start, tz) || !isHalfHour(iv.end, tz)) return { ok: false, code: "half_hour" };
  if (busy && busy.from < iv.end && iv.start < busy.to) return { ok: false, code: "overlaps_busy" };
  if (iv.start <= check.startAt && iv.end >= check.endAt) return { ok: false, code: "covers_slot" };
  return { ok: true, from: iv.start, to: iv.end, fromText, toText };
}

/** True when the pieces really opened cover the whole interval on that field. */
export function coversFully(opened: AlternativeResult["opened"], fieldId: string, from: Date, to: Date): boolean {
  let at = +from;
  for (const r of opened.filter((o) => o.fieldId === fieldId).sort((a, b) => +a.from - +b.from)) {
    if (+r.from > at) return false;
    at = Math.max(at, +r.to);
  }
  return at >= +to;
}

/**
 * Whether the opened pieces cover the whole free interval on every field. What the opening hours and the clock leave out does not count:
 * only bookings, busy times or closures cutting the interval make it not full.
 */
export async function freeIsFull(fieldIds: string[], from: Date, to: Date, opened: AlternativeResult["opened"]): Promise<boolean> {
  for (const id of fieldIds) {
    for (const piece of await clampToOpening(db as never, id, from, to, new Date())) if (!coversFully(opened, id, piece.from, piece.to)) return false;
  }
  return true;
}
