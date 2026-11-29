/**
 * Ciclo di prenotazione (docs/07 §11, D18): tutto quello che nasce da una ricerca, con il costo diviso per voce.
 * Nessun evento viene copiato o spostato: ogni operazione e' assegnata a UN solo ciclo (o a nessuno) risalendo
 *   op.searchId -> bookings.searchId (via op.bookingId) -> operazione padre,
 * e ogni `usage_event` cade in UNA sola voce. Due riconciliazioni, distinte:
 *  (i) per i cicli mostrati: somma delle voci = totale del ciclo, e il ciclo contiene TUTTE le sue operazioni,
 *      ovunque cadano nel tempo (il ciclo e' scelto per `searches.createdAt`);
 *  (ii) per le operazioni INIZIATE nel periodo: «fuori ciclo» + operazioni dei cicli in vista iniziate nel periodo
 *      + `other_cycles` (operazioni di cicli non in questa vista: ricerca creata prima o dopo il periodo, ciclo scartato
 *      dal filtro canale) = costo degli eventi delle operazioni iniziate nel periodo (`reconciliation`, calcolata
 *      con una query indipendente).
 * Non vale invece «somma dei cicli + fuori ciclo = totale del periodo»: un ciclo include operazioni fuori periodo.
 * Via catena dei padri entrano nel ciclo solo i tipi che ne fanno parte (PARENT_TYPES): il lavoro del gestore
 * aperto nello stesso turno di una verifica resta «fuori ciclo».
 *
 * Esito: `bookings.snapshot.trigger` (scritto da commitOption nella stessa transazione del booking, vedi
 * domain/arbitration.ts). E' persistito sulla riga e leggibile per `bookings.searchId`, quindi niente audit da incrociare.
 */
import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { CYCLE_ITEMS, type CycleItem, type CycleOutcome, type DataMode, type OutOfCycleKind } from "@cecampo/shared";
import { db, schema } from "../../db/client";
import { ACTIVE_SEARCH } from "../../domain/slots";
import { effectiveCost, effectiveCostOrNull, effectiveCostRaw, sumEffectiveCostSql } from "../../metering/cost";

const { operations, usageEvents, searches, searchOptions, bookings, availabilityChecks, structures, conflicts } = schema;

export interface CycleFilters {
  dataMode?: DataMode;
  from?: Date;
  to?: Date;
  channel?: string;
  /** Solo test / dettaglio: limita ai cicli indicati (ignora periodo e modo dati). */
  searchIds?: string[];
}

type OpRow = typeof operations.$inferSelect;

export interface CycleEvent {
  id: string;
  at: Date;
  operationId: string;
  operationType: string;
  provider: string;
  metric: string;
  quantity: number;
  unit: string;
  costMicros: number | null;
  missing: boolean;
  missingReason: string | null;
  channel: string | null;
  item: CycleItem;
}

export interface CycleData {
  searchId: string;
  searchedAt: Date;
  channel: string | null;
  outcome: CycleOutcome;
  lostInArbitration: boolean;
  structureName: string | null;
  costMicros: number;
  items: Record<CycleItem, number>;
  itemEvents: Record<CycleItem, { events: number; missing: number }>;
  /** Costo delle voci di verifica per canale della verifica. */
  itemChannels: Record<CycleItem, Record<string, number>>;
  checksOpened: number;
  checksReused: number;
  events: number;
  missingEvents: number;
  ops: OpRow[];
  eventList: CycleEvent[];
  reused: Array<{ checkId: string; openedBySearchId: string | null; structureName: string | null; channel: string | null; status: string; answer: string | null }>;
}

export interface OutOfCycleRow {
  kind: OutOfCycleKind;
  operations: number;
  costMicros: number;
  events: number;
  missingEvents: number;
}

/** Tipi che appartengono a un ciclo anche solo per discendenza (padre dentro il ciclo). */
const PARENT_TYPES = new Set(["conversation_free", "booking_commit", "booking_notice", "conflict", "availability_check"]);

const zeroItems = <T>(f: () => T) => Object.fromEntries(CYCLE_ITEMS.map((k) => [k, f()])) as Record<CycleItem, T>;
const evCost = effectiveCost;

async function chunked<T, R>(ids: T[], fn: (part: T[]) => Promise<R[]>, size = 5000): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < ids.length; i += size) out.push(...(await fn(ids.slice(i, i + size))));
  return out;
}

const opsByIds = (ids: string[]) => chunked(ids, (p) => db.select().from(operations).where(inArray(operations.id, p)));

/** Risolve il ciclo (searchId) di ogni operazione; carica al bisogno gli antenati e le prenotazioni. */
class Resolver {
  readonly ops = new Map<string, OpRow>();
  private bookingSearch = new Map<string, string | null>();
  private memo = new Map<string, string | null>();

  add(rows: OpRow[]) {
    for (const r of rows) this.ops.set(r.id, r);
  }

  async hydrate(start: OpRow[]): Promise<void> {
    this.add(start);
    for (;;) {
      const parents = [...new Set([...this.ops.values()].map((o) => o.parentOperationId).filter((p): p is string => !!p && !this.ops.has(p)))];
      if (parents.length === 0) break;
      this.add(await opsByIds(parents));
      // ogni giro aggiunge solo antenati nuovi: se la riga manca (cancellata) non si ripete
      for (const p of parents) if (!this.ops.has(p)) this.ops.set(p, { id: p } as OpRow);
    }
    const bookingIds = [...new Set([...this.ops.values()].map((o) => o.bookingId).filter((b): b is string => !!b && !this.bookingSearch.has(b)))];
    const rows = await chunked(bookingIds, (p) => db.select({ id: bookings.id, searchId: bookings.searchId }).from(bookings).where(inArray(bookings.id, p)));
    for (const r of rows) this.bookingSearch.set(r.id, r.searchId);
    for (const b of bookingIds) if (!this.bookingSearch.has(b)) this.bookingSearch.set(b, null);
  }

  cycleOf(id: string, seen = new Set<string>()): string | null {
    if (this.memo.has(id)) return this.memo.get(id)!;
    const o = this.ops.get(id);
    if (!o || seen.has(id)) return null;
    seen.add(id);
    let r: string | null = o.searchId ?? (o.bookingId ? (this.bookingSearch.get(o.bookingId) ?? null) : null);
    if (!r && o.parentOperationId && PARENT_TYPES.has(o.type) && !(o.type === "conversation_free" && o.actorRole === "gestore")) r = this.cycleOf(o.parentOperationId, seen);
    this.memo.set(id, r);
    return r;
  }
}

/** Operazioni candidate: legate alle ricerche, ai loro booking e (ricorsivamente) i discendenti. */
async function candidateOps(searchIds: string[]): Promise<OpRow[]> {
  const found = new Map<string, OpRow>();
  const take = (rows: OpRow[]) => {
    const fresh = rows.filter((r) => !found.has(r.id));
    for (const r of fresh) found.set(r.id, r);
    return fresh;
  };
  take(await chunked(searchIds, (p) => db.select().from(operations).where(inArray(operations.searchId, p))));
  const bk = await chunked(searchIds, (p) => db.select({ id: bookings.id }).from(bookings).where(inArray(bookings.searchId, p)));
  take(await chunked(bk.map((b) => b.id), (p) => db.select().from(operations).where(inArray(operations.bookingId, p))));
  let frontier = [...found.values()];
  while (frontier.length) {
    frontier = take(await chunked(frontier.map((f) => f.id), (p) => db.select().from(operations).where(inArray(operations.parentOperationId, p))));
  }
  return [...found.values()];
}

export interface Reconciliation {
  periodMicros: number;
  /** Eventi del periodo e quanti `missing` (costo non disponibile, fuori dai totali): diff 0 non vuol dire completo. */
  periodEvents: number;
  periodMissingEvents: number;
  outOfCycleMicros: number;
  cyclesInPeriodMicros: number;
  otherCyclesMicros: number;
  diffMicros: number;
}

export interface CycleReport {
  cycles: CycleData[];
  outOfCycle: OutOfCycleRow[];
  reconciliation: Reconciliation | null;
}

export async function buildCycleReport(f: CycleFilters, opts: { outOfCycle?: boolean } = {}): Promise<CycleReport> {
  /* 1. le ricerche del periodo (il periodo filtra sulla data di creazione della ricerca) */
  const where = f.searchIds ? inArray(searches.id, f.searchIds) : and(f.from ? gte(searches.createdAt, f.from) : undefined, f.to ? lte(searches.createdAt, f.to) : undefined);
  const srows = await db.select().from(searches).where(where);
  const searchIds = srows.map((s) => s.id);
  const searchSet = new Set(searchIds);

  const resolver = new Resolver();
  const cand = searchIds.length ? await candidateOps(searchIds) : [];
  await resolver.hydrate(cand);

  /* 2. appartenenza: ogni candidata a UN solo ciclo */
  const members = new Map<string, OpRow[]>();
  for (const o of cand) {
    const c = resolver.cycleOf(o.id);
    if (c && searchSet.has(c)) (members.get(c) ?? members.set(c, []).get(c)!).push(o);
  }

  /* 3. dati di contorno */
  const memberIds = [...members.values()].flat().map((o) => o.id);
  const events = await chunked(memberIds, (p) => db.select().from(usageEvents).where(inArray(usageEvents.operationId, p)));
  const checkIds = [...new Set([...members.values()].flat().map((o) => o.checkId).filter((x): x is string => !!x))];
  const checks = new Map((await chunked(checkIds, (p) => db.select().from(availabilityChecks).where(inArray(availabilityChecks.id, p)))).map((c) => [c.id, c]));
  const options = await chunked(searchIds, (p) => db.select().from(searchOptions).where(inArray(searchOptions.searchId, p)));
  const bks = await chunked(searchIds, (p) => db.select().from(bookings).where(inArray(bookings.searchId, p)));
  const bookingBySearch = new Map(bks.filter((b) => b.searchId).map((b) => [b.searchId!, b]));
  const commitBookingIds = [...members.values()].flat().filter((o) => o.type === "booking_commit" && o.bookingId).map((o) => o.bookingId!);
  const commitBookings = new Map((await chunked(commitBookingIds, (p) => db.select().from(bookings).where(inArray(bookings.id, p)))).map((b) => [b.id, b]));
  // prenotazioni chiuse con «Annulla la prenotazione» (conflitto `declined`), una sola query per tutti i cicli:
  // quelle delle ricerche e quelle dei commit (una sostituzione poi rifiutata a un secondo conflitto)
  const declinedBookings = new Set(
    (await chunked([...new Set([...bks.map((b) => b.id), ...commitBookingIds])], (p) => db.select({ bookingId: conflicts.bookingId }).from(conflicts).where(and(inArray(conflicts.bookingId, p), eq(conflicts.status, "declined"))))).map((x) => x.bookingId),
  );
  // prenotazioni annullate dal giocatore (Trello #79): esito proprio, la prenotazione non e' piu' attiva
  const playerCancelled = new Set(
    (await chunked([...new Set([...bks.map((b) => b.id), ...commitBookingIds])], (p) => db.select({ id: bookings.id }).from(bookings).where(and(inArray(bookings.id, p), eq(bookings.status, "CANCELLED"), eq(bookings.cancelledBy, "player"), eq(bookings.cancelReason, "player"))))).map((x) => x.id),
  );
  const names = new Map((await db.select({ id: structures.id, name: structures.name }).from(structures)).map((s) => [s.id, s.name]));
  // verifiche riusate: referenziate dalle opzioni della ricerca ma aperte da un altro ciclo
  const refIds = [...new Set(options.map((o) => o.checkId).filter((x): x is string => !!x))];
  const missingRefs = refIds.filter((id) => !checks.has(id));
  for (const c of await chunked(missingRefs, (p) => db.select().from(availabilityChecks).where(inArray(availabilityChecks.id, p)))) checks.set(c.id, c);
  const openerOf = new Map<string, OpRow>();
  for (const o of await chunked(refIds, (p) => db.select().from(operations).where(and(eq(operations.type, "availability_check"), inArray(operations.checkId, p))))) openerOf.set(o.checkId!, o);

  const eventsByOp = new Map<string, (typeof events)[number][]>();
  for (const e of events) (eventsByOp.get(e.operationId) ?? eventsByOp.set(e.operationId, []).get(e.operationId)!).push(e);

  const out: CycleData[] = [];
  for (const s of srows) {
    const ops = (members.get(s.id) ?? []).sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
    const searchOp = ops.find((o) => o.type === "search" && o.searchId === s.id);
    // modo dati e canale sono quelli dell'operazione `search` (altrimenti della prima operazione del ciclo)
    const anchor = searchOp ?? ops[0];
    if (!f.searchIds) {
      if (!anchor) continue;
      if (f.dataMode && anchor.dataMode !== f.dataMode) continue;
      if (f.channel && anchor.channel !== f.channel) continue;
    }
    const inCycle = new Set(ops.map((o) => o.id));
    const conflictAncestor = (o: OpRow) => {
      for (let p = o.parentOperationId, n = 0; p && inCycle.has(p) && n < 50; n++) {
        const po = resolver.ops.get(p);
        if (!po) return false;
        if (po.type === "conflict") return true;
        p = po.parentOperationId;
      }
      return false;
    };

    const items = zeroItems(() => 0);
    const itemEvents = zeroItems(() => ({ events: 0, missing: 0 }));
    const itemChannels = zeroItems<Record<string, number>>(() => ({}));
    const eventList: CycleEvent[] = [];
    let replaced = false;
    for (const o of ops) {
      if (o.type === "booking_commit" && conflictAncestor(o)) replaced = true;
      const chk = o.checkId ? checks.get(o.checkId) : undefined;
      const itemOf = (e: (typeof events)[number]): CycleItem => {
        switch (o.type) {
          case "conversation_free":
            return "request";
          case "search":
            return e.occurredAt.getTime() <= s.createdAt.getTime() ? "request" : "searching";
          case "availability_check":
            if (e.provider === "telnyx_voice" || e.provider === "elevenlabs_voice") return "fallback_call";
            if (chk?.status === "ANSWERED") return chk.answer === "yes" ? "check_yes" : "check_no";
            return "check_unanswered";
          default:
            if (o.type === "conflict" || conflictAncestor(o)) return "conflict";
            if (o.type === "booking_commit") return "confirmation";
            if (o.type === "booking_notice") return "notice";
            return "searching";
        }
      };
      for (const e of eventsByOp.get(o.id) ?? []) {
        const item = itemOf(e);
        const cost = evCost(e);
        items[item] += cost;
        itemEvents[item].events += 1;
        if (e.missing) itemEvents[item].missing += 1;
        const channel = o.type === "availability_check" ? (e.provider === "telnyx_voice" || e.provider === "elevenlabs_voice" ? "voice" : (chk?.channel ?? "unknown")) : null;
        if (channel) itemChannels[item][channel] = (itemChannels[item][channel] ?? 0) + cost;
        eventList.push({ id: e.id, at: e.occurredAt, operationId: o.id, operationType: o.type, provider: e.provider, metric: e.metric, quantity: e.quantity, unit: e.unit, costMicros: effectiveCostOrNull(e), missing: e.missing, missingReason: e.missingReason, channel, item });
      }
    }
    eventList.sort((a, b) => a.at.getTime() - b.at.getTime() || a.id.localeCompare(b.id));

    const opts = options.filter((x) => x.searchId === s.id);
    const lost = opts.some((x) => x.state === "lost");
    const booking = bookingBySearch.get(s.id);
    // struttura finale: quella dell'ultimo booking_commit del ciclo (dopo una sostituzione e' la nuova)
    const lastCommit = [...ops].reverse().find((o) => o.type === "booking_commit" && o.bookingId);
    const finalStructureId = (lastCommit?.bookingId ? commitBookings.get(lastCommit.bookingId)?.structureId : undefined) ?? booking?.structureId ?? null;
    let outcome: CycleOutcome;
    // la prenotazione finale e' stata annullata dopo un conflitto (anche dopo una sostituzione): ciclo non concluso con una prenotazione
    const finalBookingId = lastCommit?.bookingId ?? booking?.id;
    if (finalBookingId && declinedBookings.has(finalBookingId)) outcome = "cancelled";
    else if (finalBookingId && playerCancelled.has(finalBookingId)) outcome = "player_cancelled";
    else if (replaced) outcome = "replaced";
    else if (booking) {
      const trig = (booking.snapshot as { trigger?: string } | null)?.trigger;
      if (trig === "auto_first_choice" || trig === "auto_mode" || trig === "manual") outcome = trig;
      else {
        console.warn(`[report] booking ${booking.id} has unknown trigger ${JSON.stringify(trig)}`);
        outcome = "booked_unknown";
      }
    } else if (s.status === "CANCELLED") outcome = "cancelled";
    else if ((ACTIVE_SEARCH as readonly string[]).includes(s.status)) outcome = "in_progress";
    else outcome = "no_availability"; // NO_AVAILABILITY, or COMPLETED without a booking as before

    const opened = ops.filter((o) => o.type === "availability_check");
    const reused = [...new Set(opts.map((x) => x.checkId).filter((x): x is string => !!x))]
      .filter((id) => !opened.some((o) => o.checkId === id))
      .map((id) => {
        const c = checks.get(id);
        return { checkId: id, openedBySearchId: openerOf.get(id)?.searchId ?? null, structureName: c ? (names.get(c.structureId) ?? null) : null, channel: c?.channel ?? null, status: c?.status ?? "unknown", answer: c?.answer ?? null };
      });

    const total = Object.values(items).reduce((a, b) => a + b, 0);
    out.push({
      searchId: s.id,
      searchedAt: s.createdAt,
      channel: anchor?.channel ?? null,
      outcome,
      lostInArbitration: lost,
      structureName: finalStructureId ? (names.get(finalStructureId) ?? null) : null,
      costMicros: total,
      items,
      itemEvents,
      itemChannels,
      checksOpened: opened.length,
      checksReused: reused.length,
      events: eventList.length,
      missingEvents: eventList.filter((e) => e.missing).length,
      ops,
      eventList,
      reused,
    });
  }
  out.sort((a, b) => b.searchedAt.getTime() - a.searchedAt.getTime() || b.searchId.localeCompare(a.searchId));

  const extra = opts.outOfCycle ? await outOfCycle(f, resolver, new Set(out.map((c) => c.searchId))) : null;
  return { cycles: out, outOfCycle: extra?.rows ?? [], reconciliation: extra?.reconciliation ?? null };
}

/**
 * Operazioni iniziate nel periodo che non stanno in nessun ciclo mostrato: «fuori ciclo» per tipo, oppure
 * `other_cycles` se appartengono a un ciclo non in vista. Calcola anche la riconciliazione (ii) dell'intestazione.
 */
async function outOfCycle(f: CycleFilters, resolver: Resolver, shown: Set<string>): Promise<{ rows: OutOfCycleRow[]; reconciliation: Reconciliation }> {
  const rows = await db
    .select()
    .from(operations)
    .where(
      and(
        f.dataMode ? eq(operations.dataMode, f.dataMode) : undefined,
        f.from ? gte(operations.startedAt, f.from) : undefined,
        f.to ? lte(operations.startedAt, f.to) : undefined,
        f.channel ? eq(operations.channel, f.channel as never) : undefined,
      ),
    );
  const fresh = rows.filter((o) => !resolver.ops.has(o.id));
  await resolver.hydrate(fresh);
  const cycleFor = new Map(rows.map((o) => [o.id, resolver.cycleOf(o.id)]));
  const free = rows.filter((o) => {
    const c = cycleFor.get(o.id);
    return c === null || c === undefined || !shown.has(c);
  });
  const agg = await chunked(rows.map((o) => o.id), (p) =>
    db
      .select({
        id: usageEvents.operationId,
        cost: sql<string>`${sumEffectiveCostSql}`,
        n: sql<number>`count(*)::int`,
        miss: sql<number>`(count(*) filter (where ${usageEvents.missing} = true))::int`,
      })
      .from(usageEvents)
      .where(inArray(usageEvents.operationId, p))
      .groupBy(usageEvents.operationId),
  );
  const byOp = new Map(agg.map((a) => [a.id, a]));
  const kindOf = (o: OpRow): OutOfCycleKind => {
    if (cycleFor.get(o.id)) return "other_cycles";
    if (o.type === "conversation_free") return o.actorRole === "gestore" ? "conversation_gestore" : o.actorRole === "player" ? "conversation_player" : "other";
    if (o.type === "external_event" || o.type === "delegation" || o.type === "gestore_command") return "gestore_work";
    if (o.type === "linking" || o.type === "verification") return "account";
    return "other";
  };
  const res = new Map<OutOfCycleKind, OutOfCycleRow>();
  for (const o of free) {
    const k = kindOf(o);
    const r = res.get(k) ?? res.set(k, { kind: k, operations: 0, costMicros: 0, events: 0, missingEvents: 0 }).get(k)!;
    const a = byOp.get(o.id);
    r.operations += 1;
    r.costMicros += Number(a?.cost ?? 0);
    r.events += a?.n ?? 0;
    r.missingEvents += a?.miss ?? 0;
  }
  const costOf = (o: OpRow) => Number(byOp.get(o.id)?.cost ?? 0);
  const inView = rows.filter((o) => {
    const c = cycleFor.get(o.id);
    return !!c && shown.has(c);
  });
  const [tot] = (
    await db.execute(
      sql`select coalesce(sum(${sql.raw(effectiveCostRaw("e"))}) filter (where e.missing = false or e.actual_cost_micros is not null), 0)::bigint as c,
                 count(*)::int as n, (count(*) filter (where e.missing = true))::int as miss
          from usage_events e join operations on operations.id = e.operation_id
          where ${and(
            f.dataMode ? eq(operations.dataMode, f.dataMode) : undefined,
            f.from ? gte(operations.startedAt, f.from) : undefined,
            f.to ? lte(operations.startedAt, f.to) : undefined,
            f.channel ? eq(operations.channel, f.channel as never) : undefined,
          ) ?? sql`true`}`,
    )
  ).rows as Array<{ c: string; n: number; miss: number }>;
  const otherMicros = res.get("other_cycles")?.costMicros ?? 0;
  const outMicros = [...res.values()].reduce((a, r) => a + r.costMicros, 0) - otherMicros;
  const inViewMicros = inView.reduce((a, o) => a + costOf(o), 0);
  const periodMicros = Number(tot?.c ?? 0);
  return {
    rows: [...res.values()],
    reconciliation: { periodMicros, periodEvents: tot?.n ?? 0, periodMissingEvents: tot?.miss ?? 0, outOfCycleMicros: outMicros, cyclesInPeriodMicros: inViewMicros, otherCyclesMicros: otherMicros, diffMicros: periodMicros - outMicros - inViewMicros - otherMicros },
  };
}

/* ───────────── aggregati (vista 3) ───────────── */

const median = (xs: number[]) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
};
const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

export function useCaseAggregates(cycles: CycleData[]) {
  const byItem = CYCLE_ITEMS.map((item) => {
    const present = cycles.filter((c) => c.itemEvents[item].events > 0);
    const costs = present.map((c) => c.items[item]);
    const events = present.reduce((a, c) => a + c.itemEvents[item].events, 0);
    const missing = present.reduce((a, c) => a + c.itemEvents[item].missing, 0);
    const byChannel: Record<string, number> = {};
    for (const c of present) for (const [ch, v] of Object.entries(c.itemChannels[item])) byChannel[ch] = (byChannel[ch] ?? 0) + v;
    return {
      item,
      cycles: present.length,
      costMicros: costs.reduce((a, b) => a + b, 0),
      avgMicros: avg(costs),
      medianMicros: median(costs),
      minMicros: costs.length ? Math.min(...costs) : null,
      maxMicros: costs.length ? Math.max(...costs) : null,
      events,
      missingEvents: missing,
      coverage: events === 0 ? 1 : (events - missing) / events,
      byChannel,
    };
  });
  const outcomes = [...new Set(cycles.map((c) => c.outcome))];
  const byOutcome = outcomes.map((outcome) => {
    const mine = cycles.filter((c) => c.outcome === outcome);
    const costs = mine.map((c) => c.costMicros);
    return {
      outcome,
      cycles: mine.length,
      costMicros: costs.reduce((a, b) => a + b, 0),
      avgMicros: avg(costs),
      medianMicros: median(costs),
      avgByItem: Object.fromEntries(CYCLE_ITEMS.map((i) => [i, Math.round(mine.reduce((a, c) => a + c.items[i], 0) / mine.length)])),
    };
  });
  return { byItem, byOutcome };
}

export const cycleCoverage = (c: { events: number; missingEvents: number }) => (c.events === 0 ? 1 : (c.events - c.missingEvents) / c.events);
