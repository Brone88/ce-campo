/**
 * /admin/api/report/* — aggregati sui consumi (docs/07 §7). Sola lettura; l'export CSV e' tracciato nell'audit.
 * Costi `missing` fuori dai totali (mai 0); pool non attribuito sempre separato dai totali di struttura.
 */
import { and, count, desc, eq, gte, inArray, isNull, lt, lte, sql, type SQL } from "drizzle-orm";
import { Router, type Request } from "express";
import { CYCLE_ITEMS, CYCLE_OUTCOMES, type CycleOutcome, type DataMode, type OperationOutcome, type OperationType } from "@cecampo/shared";
import { env } from "../../config/env";
import { db, schema } from "../../db/client";
import { defaultDataMode } from "../../metering";
import { ReconcileBusyError, reconcileTelnyxCosts, unmatchedCostRecords } from "../../metering/reconcile-telnyx";
import { effectiveCost, effectiveCostOrNull, effectiveCostSql, sumEffectiveCostSql } from "../../metering/cost";
import { adminError } from "./auth";
import { buildCycleReport, cycleCoverage, useCaseAggregates, type CycleData } from "./cycles";

const { operations, usageEvents, structures, priceList, eventsAudit, agentSessions, bookings } = schema;

const GROUPS: Record<string, OperationType[]> = {
  prenotazione: ["search", "availability_check", "booking_commit", "booking_notice", "conflict"],
  gestore: ["delegation", "external_event", "gestore_command"],
  non_legate: ["conversation_free"],
  account: ["linking", "verification"],
};
const groupOf = (t: OperationType) => Object.entries(GROUPS).find(([, ts]) => ts.includes(t))?.[0] ?? "altro";

/**
 * Cella del CSV. Un testo che Excel leggerebbe come formula (= + - @ tab CR in testa: es. il nome di una struttura) prende un apostrofo davanti;
 * i numeri, anche negativi, restano numeri.
 */
export function csvCell(v: unknown): string {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-\d+([.,]\d+)?$/.test(s)) s = `'${s}`;
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const q = (req: Request, k: string) => (typeof req.query[k] === "string" && req.query[k] ? (req.query[k] as string) : undefined);

interface Filters {
  dataMode: DataMode;
  from: Date;
  to: Date;
  structureId?: string | "unattributed";
  channel?: string;
  markup: number;
  type?: string;
  outcome?: string;
}

function parseDate(v: string | undefined, fallback: Date, endOfDay = false): Date {
  if (!v) return fallback;
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00.000Z` : v);
  if (Number.isNaN(d.getTime())) throw adminError(400, "invalid_date");
  return endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(d.getTime() + 86400_000 - 1) : d;
}

function filtersOf(req: Request): Filters {
  const dm = q(req, "dataMode") ?? defaultDataMode();
  if (dm !== "demo" && dm !== "real") throw adminError(400, "invalid_data_mode");
  const to = parseDate(q(req, "to"), new Date(), true);
  const from = parseDate(q(req, "from"), new Date(to.getTime() - 30 * 86400_000));
  const sid = q(req, "structureId");
  if (sid && sid !== "unattributed" && !/^[0-9a-f-]{36}$/i.test(sid)) throw adminError(400, "invalid_structure");
  const markup = q(req, "markup") !== undefined ? Number(q(req, "markup")) : env.REPORT_MARKUP;
  if (!Number.isFinite(markup) || markup < 0) throw adminError(400, "invalid_markup");
  return {
    dataMode: dm,
    from,
    to,
    structureId: ["1", "true"].includes(q(req, "unattributed") ?? "") ? "unattributed" : sid,
    channel: q(req, "channel"),
    markup,
    type: q(req, "type"),
    outcome: q(req, "outcome"),
  };
}

function whereOf(f: Filters): SQL {
  const parts: (SQL | undefined)[] = [
    eq(operations.dataMode, f.dataMode),
    gte(operations.startedAt, f.from),
    lte(operations.startedAt, f.to),
    f.structureId === "unattributed" ? isNull(operations.structureId) : f.structureId ? eq(operations.structureId, f.structureId) : undefined,
    f.channel ? eq(operations.channel, f.channel as never) : undefined,
    f.type ? eq(operations.type, f.type as OperationType) : undefined,
    f.outcome ? eq(operations.outcome, f.outcome as OperationOutcome) : undefined,
  ];
  return and(...parts.filter((x): x is SQL => Boolean(x)))!;
}

interface OpAgg {
  op: typeof operations.$inferSelect;
  costMicros: number;
  events: number;
  missingEvents: number;
}

async function loadOps(f: Filters, limit?: number): Promise<OpAgg[]> {
  const base = db
    .select({
      op: operations,
      cost: sql<string>`${sumEffectiveCostSql}`,
      events: sql<number>`count(${usageEvents.id})::int`,
      missingEvents: sql<number>`(count(${usageEvents.id}) filter (where ${usageEvents.missing} = true))::int`,
    })
    .from(operations)
    .leftJoin(usageEvents, eq(usageEvents.operationId, operations.id))
    .where(whereOf(f))
    .groupBy(operations.id)
    .orderBy(desc(operations.startedAt), desc(operations.id));
  const rows = await (limit ? base.limit(limit) : base);
  return rows.map((r) => ({ op: r.op, costMicros: Number(r.cost), events: r.events, missingEvents: r.missingEvents }));
}

/** crediti per operazione = ceil(costo x markup / 1e6 x CREDITS_PER_EUR) (docs/07 §6). */
const credits = (costMicros: number, markup: number) => Math.ceil(((costMicros * markup) / 1e6) * env.CREDITS_PER_EUR - 1e-9);
const eur = (micros: number) => (micros / 1e6).toFixed(6);

interface Bucket {
  operations: number;
  completed: number;
  notCompleted: number;
  noBooking: number;
  open: number;
  costMicros: number;
  priceMicros: number;
  credits: number;
  events: number;
  missingEvents: number;
  byType: Record<string, { count: number; costMicros: number }>;
  byGroup: Record<string, { count: number; costMicros: number }>;
}
const emptyBucket = (): Bucket => ({ operations: 0, completed: 0, notCompleted: 0, noBooking: 0, open: 0, costMicros: 0, priceMicros: 0, credits: 0, events: 0, missingEvents: 0, byType: {}, byGroup: {} });

function addTo(b: Bucket, a: OpAgg, markup: number) {
  b.operations += 1;
  if (a.op.outcome === "completed") b.completed += 1;
  else if (a.op.outcome === "not_completed") b.notCompleted += 1;
  else if (a.op.outcome === "no_booking") b.noBooking += 1;
  else b.open += 1;
  b.costMicros += a.costMicros;
  b.priceMicros += Math.round(a.costMicros * markup);
  b.credits += credits(a.costMicros, markup);
  b.events += a.events;
  b.missingEvents += a.missingEvents;
  const t = (b.byType[a.op.type] ??= { count: 0, costMicros: 0 });
  t.count += 1;
  t.costMicros += a.costMicros;
  const g = (b.byGroup[groupOf(a.op.type)] ??= { count: 0, costMicros: 0 });
  g.count += 1;
  g.costMicros += a.costMicros;
}
const coverage = (b: { events: number; missingEvents: number }) => (b.events === 0 ? 1 : (b.events - b.missingEvents) / b.events);

export function adminReportRouter(): Router {
  const r = Router();

  r.get("/report/summary", async (req, res) => {
    const f = filtersOf(req);
    const ops = await loadOps(f);
    const names = new Map((await db.select({ id: structures.id, name: structures.name }).from(structures)).map((s) => [s.id, s.name]));

    const byStructure = new Map<string, Bucket>();
    const pool = emptyBucket();
    const total = emptyBucket();
    for (const a of ops) {
      addTo(total, a, f.markup);
      if (a.op.structureId) addTo(byStructure.get(a.op.structureId) ?? byStructure.set(a.op.structureId, emptyBucket()).get(a.op.structureId)!, a, f.markup);
      else addTo(pool, a, f.markup);
    }
    const attributed = emptyBucket();
    for (const b of byStructure.values()) {
      attributed.operations += b.operations;
      attributed.costMicros += b.costMicros;
    }
    const commits = (id?: string) => ops.filter((a) => a.op.type === "booking_commit" && a.op.outcome === "completed" && (id ? a.op.structureId === id : a.op.structureId)).length;
    const poolShare = (b: Bucket) => (attributed.costMicros === 0 ? 0 : pool.costMicros * (b.costMicros / attributed.costMicros));
    const perBooking = (b: Bucket, n: number) => ({
      bookings: n,
      directMicros: n ? Math.round(b.costMicros / n) : null,
      // "pieno": quota proporzionale del pool non attribuito, solo simulazione
      fullMicros: n ? Math.round((b.costMicros + poolShare(b)) / n) : null,
    });

    const conv = ops.filter((a) => a.op.type === "conversation_free");
    const convShare = (role: string) => {
      const mine = conv.filter((a) => (a.op.actorRole ?? "system") === role);
      const cost = mine.reduce((s, a) => s + a.costMicros, 0);
      return { operations: mine.length, costMicros: cost, costShare: total.costMicros ? cost / total.costMicros : 0, countShare: total.operations ? mine.length / total.operations : 0 };
    };

    const view = (b: Bucket) => ({ ...b, coverage: coverage(b), completeCostPercent: Math.round(coverage(b) * 100) });
    res.json({
      filters: { dataMode: f.dataMode, from: f.from.toISOString(), to: f.to.toISOString(), structureId: f.structureId ?? null, channel: f.channel ?? null, markup: f.markup },
      totals: view(total),
      structures: [...byStructure.entries()]
        .map(([id, b]) => ({ structureId: id, name: names.get(id) ?? id, ...view(b), costPerCompletedBooking: perBooking(b, commits(id)) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      // pool non attribuito: mai incluso nei totali di struttura
      unattributed: view(pool),
      costPerCompletedBooking: perBooking(attributed, commits()),
      conversations: { gestore: convShare("gestore"), player: convShare("player"), system: convShare("system") },
    });
  });

  /** Costi e prenotazioni per struttura (Trello #115): AI dei giocatori, WhatsApp messaggi e template. Dato mancante: fuori dai totali, contato in `missingEvents`. */
  r.get("/report/structures", async (req, res) => {
    const f = filtersOf(req);
    const counted = sql`(${usageEvents.missing} = false or ${usageEvents.actualCostMicros} is not null)`;
    const isAi = sql`${usageEvents.provider} = 'openai' and ${operations.actorRole} = 'player'`;
    const isTpl = sql`${usageEvents.provider} = 'telnyx_whatsapp' and coalesce(${usageEvents.model}, '') = 'template'`;
    const isMsg = sql`${usageEvents.provider} = 'telnyx_whatsapp' and coalesce(${usageEvents.model}, '') <> 'template'`;
    const sumOf = (cond: SQL) => sql<string>`coalesce(sum(${effectiveCostSql}) filter (where ${cond} and ${counted}), 0)`;
    const costRows = await db
      .select({
        structureId: operations.structureId,
        ai: sumOf(isAi),
        msg: sumOf(isMsg),
        tpl: sumOf(isTpl),
        missing: sql<number>`(count(${usageEvents.id}) filter (where (${isAi} or ${isMsg} or ${isTpl}) and not ${counted}))::int`,
      })
      .from(operations)
      .innerJoin(usageEvents, eq(usageEvents.operationId, operations.id))
      .where(and(eq(operations.dataMode, f.dataMode), gte(operations.startedAt, f.from), lte(operations.startedAt, f.to)))
      .groupBy(operations.structureId);
    const bookingRows = await db
      .select({ structureId: bookings.structureId, n: count() })
      .from(bookings)
      .where(and(eq(bookings.status, "BOOKED"), gte(bookings.createdAt, f.from), lte(bookings.createdAt, f.to)))
      .groupBy(bookings.structureId);
    const names = new Map((await db.select({ id: structures.id, name: structures.name }).from(structures)).map((s) => [s.id, s.name]));

    const blank = () => ({ bookings: 0, playerAiMicros: 0, whatsappMessageMicros: 0, whatsappTemplateMicros: 0, totalMicros: 0, missingEvents: 0 });
    const byId = new Map<string, ReturnType<typeof blank>>();
    const slot = (id: string) => byId.get(id) ?? byId.set(id, blank()).get(id)!;
    const pool = blank();
    for (const c of costRows) {
      const row = c.structureId ? slot(c.structureId) : pool;
      row.playerAiMicros = Number(c.ai);
      row.whatsappMessageMicros = Number(c.msg);
      row.whatsappTemplateMicros = Number(c.tpl);
      row.totalMicros = row.playerAiMicros + row.whatsappMessageMicros + row.whatsappTemplateMicros;
      row.missingEvents = c.missing;
    }
    for (const b of bookingRows) slot(b.structureId).bookings = b.n;
    const rows = [...byId.entries()]
      .map(([structureId, v]) => ({ structureId, name: names.get(structureId) ?? structureId, ...v }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const totals = blank();
    for (const v of [...byId.values(), pool]) for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] += v[k];
    res.json({ filters: { from: f.from.toISOString(), to: f.to.toISOString() }, rows, unattributed: { structureId: null, name: null, ...pool }, totals });
  });

  r.get("/report/operations", async (req, res) => {
    const f = filtersOf(req);
    const cursor = q(req, "cursor");
    const rawLimit = Number(q(req, "limit") ?? 50);
    if (!Number.isFinite(rawLimit)) throw adminError(400, "invalid_limit");
    const limit = Math.min(100, Math.max(1, Math.trunc(rawLimit)));
    let rows = await loadOps(f);
    if (cursor) {
      const [at, id] = cursor.split("|");
      const t = new Date(at ?? "");
      if (Number.isNaN(t.getTime()) || !id) throw adminError(400, "invalid_cursor");
      rows = rows.filter((a) => a.op.startedAt < t || (a.op.startedAt.getTime() === t.getTime() && a.op.id < id));
    }
    const page = rows.slice(0, limit);
    const names = new Map((await db.select({ id: structures.id, name: structures.name }).from(structures)).map((s) => [s.id, s.name]));
    const last = page[page.length - 1];
    res.json({
      items: page.map((a) => ({
        id: a.op.id,
        type: a.op.type,
        outcome: a.op.outcome,
        structureId: a.op.structureId,
        structureName: a.op.structureId ? (names.get(a.op.structureId) ?? null) : null,
        actorRole: a.op.actorRole,
        channel: a.op.channel,
        dataMode: a.op.dataMode,
        startedAt: a.op.startedAt.toISOString(),
        endedAt: a.op.endedAt?.toISOString() ?? null,
        costMicros: a.costMicros,
        priceMicros: Math.round(a.costMicros * f.markup),
        credits: credits(a.costMicros, f.markup),
        events: a.events,
        missingEvents: a.missingEvents,
      })),
      nextCursor: rows.length > limit && last ? `${last.op.startedAt.toISOString()}|${last.op.id}` : null,
    });
  });

  r.get("/report/operations/:id", async (req, res) => {
    const id = String(req.params.id);
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw adminError(404, "not_found");
    const [op] = await db.select().from(operations).where(eq(operations.id, id));
    if (!op) throw adminError(404, "not_found");
    const events = await db
      .select({ e: usageEvents, version: priceList.version })
      .from(usageEvents)
      .leftJoin(priceList, eq(priceList.id, usageEvents.priceVersionId))
      .where(eq(usageEvents.operationId, id))
      .orderBy(usageEvents.occurredAt);
    const [st] = op.structureId ? await db.select({ name: structures.name }).from(structures).where(eq(structures.id, op.structureId)) : [];
    const markup = q(req, "markup") !== undefined ? Number(q(req, "markup")) : env.REPORT_MARKUP;
    const cost = events.reduce((s, x) => s + effectiveCost(x.e), 0);
    res.json({
      operation: {
        id: op.id,
        type: op.type,
        outcome: op.outcome,
        structureId: op.structureId,
        structureName: st?.name ?? null,
        actorRole: op.actorRole,
        channel: op.channel,
        dataMode: op.dataMode,
        links: { searchId: op.searchId, bookingId: op.bookingId, checkId: op.checkId, delegationId: op.delegationId, parentOperationId: op.parentOperationId },
        startedAt: op.startedAt.toISOString(),
        endedAt: op.endedAt?.toISOString() ?? null,
        durationMs: op.endedAt ? op.endedAt.getTime() - op.startedAt.getTime() : null,
        costMicros: cost,
        priceMicros: Math.round(cost * markup),
        credits: credits(cost, markup),
      },
      timeline: events.map((x) => ({
        id: x.e.id,
        at: x.e.occurredAt.toISOString(),
        provider: x.e.provider,
        metric: x.e.metric,
        quantity: x.e.quantity,
        unit: x.e.unit,
        model: x.e.model,
        priceVersion: x.version ?? null,
        costMicros: effectiveCostOrNull(x.e),
        missing: x.e.missing,
        missingReason: x.e.missingReason,
        providerRef: x.e.providerRef,
      })),
    });
  });

  /* ───────────── Sessioni (docs/07, Trello #72, fase E) ───────────── */

  type SessionRow = typeof agentSessions.$inferSelect;
  const sessionState = (x: Pick<SessionRow, "blockedAt" | "endedAt">) => (x.blockedAt ? "blocked" : x.endedAt ? "closed" : "active") as "blocked" | "active" | "closed";
  const STATE_FILTERS = { bloccata: sql`${agentSessions.blockedAt} is not null`, "in-corso": sql`${agentSessions.blockedAt} is null and ${agentSessions.endedAt} is null`, chiusa: sql`${agentSessions.blockedAt} is null and ${agentSessions.endedAt} is not null` } as const;
  /** Ordine e cursore al millisecondo: il cursore viaggia come ISO (ms), le chiamate vocali hanno microsecondi. */
  const startedMs = sql`date_trunc('milliseconds', ${agentSessions.startedAt})`;

  /** Minuti di conversazione: chat = prima-ultima attivita' arrotondata per eccesso (minimo 1); voce = secondi di conversazione. */
  const sessionMinutes = (x: SessionRow): number | null => {
    if (x.kind === "voice") return x.talkSeconds == null ? null : Math.ceil(x.talkSeconds / 60);
    return Math.max(1, Math.ceil((x.lastActivityAt.getTime() - x.startedAt.getTime()) / 60_000));
  };

  r.get("/report/sessions", async (req, res) => {
    const f = filtersOf(req);
    const pertinenza = q(req, "pertinenza") ?? "pertinenti";
    if (pertinenza !== "pertinenti" && pertinenza !== "non-pertinenti") throw adminError(400, "invalid_pertinence");
    const stato = q(req, "stato");
    if (stato && !(stato in STATE_FILTERS)) throw adminError(400, "invalid_state");
    const cursor = q(req, "cursor");
    const rawLimit = Number(q(req, "limit") ?? 50);
    if (!Number.isFinite(rawLimit)) throw adminError(400, "invalid_limit");
    const limit = Math.min(100, Math.max(1, Math.trunc(rawLimit)));

    const s = agentSessions;
    const base = and(
      eq(s.dataMode, f.dataMode),
      gte(s.startedAt, f.from),
      lte(s.startedAt, f.to),
      f.channel ? eq(s.channel, f.channel as never) : undefined,
      stato ? STATE_FILTERS[stato as keyof typeof STATE_FILTERS] : undefined,
    );
    // «pending» e' in valutazione: sta nei pertinenti
    const inTab = pertinenza === "pertinenti" ? inArray(s.pertinence, ["relevant", "pending"]) : eq(s.pertinence, "not_relevant");
    let page = and(base, inTab);
    if (cursor) {
      const [at, id] = cursor.split("|");
      const t = new Date(at ?? "");
      if (Number.isNaN(t.getTime()) || !id || !/^[0-9a-f-]{36}$/i.test(id)) throw adminError(400, "invalid_cursor");
      page = and(page, sql`(${startedMs}, ${s.id}) < (${t.toISOString()}::timestamptz, ${id}::uuid)`);
    }

    // riepilogo (conteggi, totale, aggiornamento costi) solo sulla prima pagina: con il cursore non serve e costa
    let summary: { counts: { relevant: number; notRelevant: number }; totalCostMicros: number; totalPartial: boolean; costsUpdatedAt: string | null } | null = null;
    if (!cursor) {
      const [counts] = await db
        .select({
          relevant: sql<number>`(count(*) filter (where ${s.pertinence} in ('relevant', 'pending')))::int`,
          notRelevant: sql<number>`(count(*) filter (where ${s.pertinence} = 'not_relevant'))::int`,
        })
        .from(s)
        .where(base);
      const [total] = await db
        .select({ cost: sql<string>`${sumEffectiveCostSql}`, partial: sql<boolean>`coalesce(bool_or(${usageEvents.missing} = true and ${usageEvents.actualCostMicros} is null), false)` })
        .from(usageEvents)
        .innerJoin(s, eq(s.id, usageEvents.sessionId))
        .where(and(base, inTab));
      // ultimo giro di riconciliazione dei costi (job orario o manuale): indice (type, created_at) di events_audit
      const [updated] = await db.select({ at: sql<Date | null>`max(${eventsAudit.createdAt})` }).from(eventsAudit).where(eq(eventsAudit.type, "report.reconcile"));
      summary = {
        counts: { relevant: counts?.relevant ?? 0, notRelevant: counts?.notRelevant ?? 0 },
        totalCostMicros: Number(total?.cost ?? 0),
        totalPartial: total?.partial ?? false,
        costsUpdatedAt: updated?.at ? new Date(updated.at).toISOString() : null,
      };
    }

    const rows = await db.select().from(s).where(page).orderBy(desc(startedMs), desc(s.id)).limit(limit + 1);
    const pageRows = rows.slice(0, limit);
    const ids = pageRows.map((x) => x.id);
    const sums = ids.length
      ? await db
          .select({
            sessionId: usageEvents.sessionId,
            cost: sql<string>`${sumEffectiveCostSql}`,
            partial: sql<boolean>`coalesce(bool_or(${usageEvents.missing} = true and ${usageEvents.actualCostMicros} is null), false)`,
          })
          .from(usageEvents)
          .where(inArray(usageEvents.sessionId, ids))
          .groupBy(usageEvents.sessionId)
      : [];
    const bySession = new Map(sums.map((x) => [x.sessionId, x]));
    const last = pageRows[pageRows.length - 1];
    res.json({
      items: pageRows.map((x) => ({
        id: x.id,
        kind: x.kind,
        channel: x.channel,
        actorRole: x.actorRole,
        direction: x.direction,
        startedAt: x.startedAt.toISOString(),
        lastActivityAt: x.lastActivityAt.toISOString(),
        endedAt: x.endedAt?.toISOString() ?? null,
        state: sessionState(x),
        blockReason: x.blockedAt ? x.blockReason : null,
        endReason: x.endReason,
        pertinence: x.pertinence,
        priceMicros: Number(bySession.get(x.id)?.cost ?? 0),
        partial: bySession.get(x.id)?.partial ?? false,
        messagesIn: x.messagesIn,
        messagesOut: x.messagesOut,
        minutes: sessionMinutes(x),
      })),
      nextCursor: rows.length > limit && last ? `${last.startedAt.toISOString()}|${last.id}` : null,
      counts: summary?.counts ?? null,
      totalCostMicros: summary?.totalCostMicros ?? null,
      totalPartial: summary?.totalPartial ?? null,
      costsUpdatedAt: summary?.costsUpdatedAt ?? null,
      idleMinutes: env.REPORT_CONVERSATION_IDLE_MIN,
    });
  });

  /** «Dettagli» di una sessione: stato e motivo (dai campi della riga) e sommario generato. Mai il testo dei messaggi; l'apertura e' nell'audit. */
  r.get("/report/sessions/:id/explanation", async (req, res) => {
    const id = String(req.params.id);
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw adminError(404, "not_found");
    const [x] = await db.select().from(agentSessions).where(eq(agentSessions.id, id)).limit(1);
    if (!x) throw adminError(404, "not_found");
    await db.insert(eventsAudit).values({ type: "report.session_explanation", actorRole: "admin", entityType: "agent_session", entityId: id, payload: { operator: req.admin?.email ?? null, source: x.explanationSource } });
    res.json({
      state: sessionState(x),
      blockReason: x.blockedAt ? x.blockReason : null,
      endReason: x.endReason,
      summary: x.explanation,
      source: x.explanationSource,
      explanationAt: x.explanationAt?.toISOString() ?? null,
      idleMinutes: env.REPORT_CONVERSATION_IDLE_MIN,
    });
  });

  /* ───────────── Ciclo di prenotazione (docs/07 §11) ───────────── */

  const cycleView = (c: CycleData) => ({
    searchId: c.searchId,
    searchedAt: c.searchedAt.toISOString(),
    channel: c.channel,
    outcome: c.outcome,
    lostInArbitration: c.lostInArbitration,
    structureName: c.structureName,
    costMicros: c.costMicros,
    items: c.items,
    checksOpened: c.checksOpened,
    checksReused: c.checksReused,
    events: c.events,
    missingEvents: c.missingEvents,
    coverage: cycleCoverage(c),
  });
  const cycleFilters = (req: Request) => {
    const f = filtersOf(req);
    const outcome = q(req, "outcome");
    if (outcome && !(CYCLE_OUTCOMES as readonly string[]).includes(outcome)) throw adminError(400, "invalid_outcome");
    return { f, cf: { dataMode: f.dataMode, from: f.from, to: f.to, channel: f.channel }, outcome: outcome as CycleOutcome | undefined };
  };

  r.get("/report/cycles", async (req, res) => {
    const { cf, outcome } = cycleFilters(req);
    const cursor = q(req, "cursor");
    const rawLimit = Number(q(req, "limit") ?? 50);
    if (!Number.isFinite(rawLimit)) throw adminError(400, "invalid_limit");
    const limit = Math.min(100, Math.max(1, Math.trunc(rawLimit)));
    // ricalcola l'intero periodo a ogni richiesta (va bene per la demo, docs/07 §11.4)
    let rows = (await buildCycleReport(cf)).cycles.filter((c) => !outcome || c.outcome === outcome);
    const totals = {
      cycles: rows.length,
      costMicros: rows.reduce((s, c) => s + c.costMicros, 0),
      events: rows.reduce((s, c) => s + c.events, 0),
      missingEvents: rows.reduce((s, c) => s + c.missingEvents, 0),
    };
    if (cursor) {
      const [at, id] = cursor.split("|");
      const t = new Date(at ?? "");
      if (Number.isNaN(t.getTime()) || !id) throw adminError(400, "invalid_cursor");
      rows = rows.filter((c) => c.searchedAt < t || (c.searchedAt.getTime() === t.getTime() && c.searchId < id));
    }
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    res.json({
      items: page.map(cycleView),
      nextCursor: rows.length > limit && last ? `${last.searchedAt.toISOString()}|${last.searchId}` : null,
      totals: { ...totals, coverage: cycleCoverage(totals) },
    });
  });

  r.get("/report/cycles/:searchId", async (req, res) => {
    const id = String(req.params.searchId);
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw adminError(404, "not_found");
    const [cycle] = (await buildCycleReport({ searchIds: [id] })).cycles;
    if (!cycle) throw adminError(404, "not_found");
    const names = new Map((await db.select({ id: structures.id, name: structures.name }).from(structures)).map((s) => [s.id, s.name]));
    const inCycle = new Set(cycle.ops.map((o) => o.id));
    const children = new Map<string | null, typeof cycle.ops>();
    for (const o of cycle.ops) {
      const k = o.parentOperationId && inCycle.has(o.parentOperationId) ? o.parentOperationId : null;
      (children.get(k) ?? children.set(k, []).get(k)!).push(o);
    }
    const perOp = new Map<string, { cost: number; n: number; miss: number }>();
    for (const e of cycle.eventList) {
      const a = perOp.get(e.operationId) ?? perOp.set(e.operationId, { cost: 0, n: 0, miss: 0 }).get(e.operationId)!;
      a.cost += e.costMicros ?? 0; // gia effettivo (reale se riconciliato), null se mancante
      a.n += 1;
      if (e.missing) a.miss += 1;
    }
    const tree: Array<Record<string, unknown>> = [];
    const walk = (parent: string | null, depth: number) => {
      for (const o of (children.get(parent) ?? []).sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())) {
        const a = perOp.get(o.id);
        tree.push({
          id: o.id,
          type: o.type,
          outcome: o.outcome,
          channel: o.channel,
          structureName: o.structureId ? (names.get(o.structureId) ?? null) : null,
          startedAt: o.startedAt.toISOString(),
          parentOperationId: parent,
          depth,
          costMicros: a?.cost ?? 0,
          events: a?.n ?? 0,
          missingEvents: a?.miss ?? 0,
        });
        walk(o.id, depth + 1);
      }
    };
    walk(null, 0);
    res.json({
      cycle: cycleView(cycle),
      operations: tree,
      groups: CYCLE_ITEMS.map((item) => ({
        item,
        costMicros: cycle.items[item],
        missingEvents: cycle.itemEvents[item].missing,
        events: cycle.eventList
          .filter((e) => e.item === item)
          .map((e) => ({ id: e.id, at: e.at.toISOString(), operationId: e.operationId, operationType: e.operationType, provider: e.provider, metric: e.metric, quantity: e.quantity, unit: e.unit, costMicros: e.costMicros, missing: e.missing, missingReason: e.missingReason, channel: e.channel })),
      })).filter((g) => g.events.length > 0),
      reusedChecks: cycle.reused,
    });
  });

  r.get("/report/use-cases", async (req, res) => {
    const { cf } = cycleFilters(req);
    const { cycles, outOfCycle, reconciliation } = await buildCycleReport(cf, { outOfCycle: true });
    res.json({
      cycles: cycles.length,
      ...useCaseAggregates(cycles),
      lostInArbitration: cycles.filter((c) => c.lostInArbitration).length,
      reusedChecks: cycles.reduce((s, c) => s + c.checksReused, 0),
      outOfCycle,
      reconciliation,
    });
  });

  r.get("/report/unattributed", async (req, res) => {
    const f = { ...filtersOf(req), structureId: "unattributed" as const };
    const ops = await loadOps(f);
    const b = emptyBucket();
    const byOutcome: Record<string, { count: number; costMicros: number }> = {};
    for (const a of ops) {
      addTo(b, a, f.markup);
      const o = (byOutcome[a.op.outcome] ??= { count: 0, costMicros: 0 });
      o.count += 1;
      o.costMicros += a.costMicros;
    }
    res.json({ ...b, coverage: coverage(b), byOutcome, filters: { dataMode: f.dataMode, from: f.from.toISOString(), to: f.to.toISOString() } });
  });

  r.get("/report/quality", async (req, res) => {
    const f = filtersOf(req);
    const missing = await db
      .select({ provider: usageEvents.provider, reason: usageEvents.missingReason, n: sql<number>`count(*)::int` })
      .from(usageEvents)
      .innerJoin(operations, eq(operations.id, usageEvents.operationId))
      .where(and(whereOf(f), eq(usageEvents.missing, true)))
      .groupBy(usageEvents.provider, usageEvents.missingReason);
    const [evTotal] = await db
      .select({ cost: sql<string>`${sumEffectiveCostSql}`, n: sql<number>`count(*)::int` })
      .from(usageEvents)
      .innerJoin(operations, eq(operations.id, usageEvents.operationId))
      .where(whereOf(f));
    const ops = await loadOps(f);
    const opsCost = ops.reduce((s, a) => s + a.costMicros, 0);
    // operazioni nate al volo dal wrapper senza contesto: conversation_free di sistema, senza utente ne' struttura
    const noContext = ops.filter((a) => a.op.type === "conversation_free" && a.op.actorRole === "system" && !a.op.userId && !a.op.structureId).length;
    res.json({
      missingByProviderReason: missing.map((m) => ({ provider: m.provider, reason: m.reason ?? "unknown", count: m.n })),
      eventsWithoutContext: noContext,
      // detail records Telnyx senza evento di consumo (docs/07 §3), nel periodo
      unmatchedCostRecords: await unmatchedCostRecords(f.from, f.to),
      reconciliation: { operationsCostMicros: opsCost, eventsCostMicros: Number(evTotal?.cost ?? 0), diffMicros: opsCost - Number(evTotal?.cost ?? 0), events: evTotal?.n ?? 0 },
    });
  });

  /** Giro di riconciliazione dei costi reali Telnyx a mano (lo stesso del job orario). */
  r.post("/report/reconcile", async (req, res) => {
    if (!env.TELNYX_API_KEY) throw adminError(503, "telnyx_not_configured", "Telnyx non è configurato.");
    const result = await reconcileTelnyxCosts().catch((e) => {
      throw e instanceof ReconcileBusyError ? adminError(409, "reconcile_running", "Un aggiornamento dei costi è già in corso.") : e;
    });
    await db.insert(eventsAudit).values({ type: "report.reconcile", actorRole: "admin", entityType: "report", payload: { operator: req.admin?.email ?? null, updated: result.updated, matched: result.matched, unmatched: result.unmatched, priceVersion: result.priceVersion } });
    res.json(result);
  });

  r.get("/report/price-list", async (_req, res) => {
    const rows = await db.select().from(priceList).orderBy(desc(priceList.validFrom), priceList.provider, priceList.metric);
    const versions = new Map<string, { version: string; contentHash: string; validFrom: string; entries: unknown[] }>();
    for (const p of rows) {
      const v = versions.get(`${p.version}|${p.contentHash}`) ?? { version: p.version, contentHash: p.contentHash, validFrom: p.validFrom.toISOString(), entries: [] };
      v.entries.push({ id: p.id, provider: p.provider, metric: p.metric, model: p.model || null, unit: p.unit, unitPriceMicros: p.unitPriceMicros, currency: p.currency, source: p.source });
      versions.set(`${p.version}|${p.contentHash}`, v);
    }
    const unmatched = (await unmatchedCostRecords(new Date(0), new Date())).reduce((n, x) => n + x.count, 0);
    res.json({ versions: [...versions.values()], markup: { default: env.REPORT_MARKUP }, creditsPerEur: env.CREDITS_PER_EUR, trialCredits: env.GESTORE_TRIAL_CREDITS, unmatchedCostRecords: unmatched });
  });

  /** CSV: separatore `;`, UTF-8 con BOM, importi in euro con 6 decimali. Nessun dato personale. */
  r.get("/report/export.csv", async (req, res) => {
    const f = filtersOf(req);
    const level = q(req, "level") === "event" ? "event" : q(req, "level") === "cycle" ? "cycle" : "operation";
    const names = new Map((await db.select({ id: structures.id, name: structures.name }).from(structures)).map((s) => [s.id, s.name]));
    const lines: string[] = [];
    if (level === "cycle") {
      // una riga per ciclo, stesse colonne della vista «Per prenotazione» (docs/07 §11.4)
      lines.push(["searchId", "searchedAt", "outcome", "lostInArbitration", "structureName", "channel", "costEur", ...CYCLE_ITEMS.map((i) => `${i}Eur`), "checksOpened", "checksReused", "events", "missingEvents", "coverage", "dataMode", "markup"].join(";"));
      const outcome = q(req, "outcome");
      if (outcome && !(CYCLE_OUTCOMES as readonly string[]).includes(outcome)) throw adminError(400, "invalid_outcome");
      for (const c of (await buildCycleReport({ dataMode: f.dataMode, from: f.from, to: f.to, channel: f.channel })).cycles) {
        if (outcome && c.outcome !== outcome) continue;
        lines.push(
          [c.searchId, c.searchedAt.toISOString(), c.outcome, c.lostInArbitration, c.structureName, c.channel, eur(c.costMicros), ...CYCLE_ITEMS.map((i) => eur(c.items[i])), c.checksOpened, c.checksReused, c.events, c.missingEvents, cycleCoverage(c).toFixed(4), f.dataMode, f.markup]
            .map(csvCell)
            .join(";"),
        );
      }
    } else if (level === "operation") {
      lines.push(["operationId", "type", "outcome", "structureId", "structureName", "channel", "actorRole", "dataMode", "startedAt", "endedAt", "costEur", "priceEur", "credits", "events", "missingEvents", "markup"].join(";"));
      for (const a of await loadOps(f)) {
        lines.push(
          [a.op.id, a.op.type, a.op.outcome, a.op.structureId, a.op.structureId ? names.get(a.op.structureId) : "", a.op.channel, a.op.actorRole, a.op.dataMode, a.op.startedAt.toISOString(), a.op.endedAt?.toISOString(), eur(a.costMicros), eur(Math.round(a.costMicros * f.markup)), credits(a.costMicros, f.markup), a.events, a.missingEvents, f.markup]
            .map(csvCell)
            .join(";"),
        );
      }
    } else {
      lines.push(["eventId", "operationId", "operationType", "provider", "metric", "quantity", "unit", "model", "priceVersionId", "priceVersion", "costEur", "missing", "missingReason", "occurredAt", "dataMode", "markup"].join(";"));
      const ids = (await loadOps(f)).map((a) => a.op.id);
      const evs = ids.length
        ? await db
            .select({ e: usageEvents, t: operations.type, version: priceList.version })
            .from(usageEvents)
            .innerJoin(operations, eq(operations.id, usageEvents.operationId))
            .leftJoin(priceList, eq(priceList.id, usageEvents.priceVersionId))
            .where(inArray(usageEvents.operationId, ids))
            .orderBy(usageEvents.occurredAt)
        : [];
      for (const x of evs) {
        lines.push(
          [x.e.id, x.e.operationId, x.t, x.e.provider, x.e.metric, x.e.quantity, x.e.unit, x.e.model, x.e.priceVersionId, x.version, effectiveCostOrNull(x.e) == null ? "" : eur(effectiveCostOrNull(x.e)!), x.e.missing, x.e.missingReason, x.e.occurredAt.toISOString(), x.e.dataMode, f.markup]
            .map(csvCell)
            .join(";"),
        );
      }
    }
    await db.insert(eventsAudit).values({ type: "report.export", actorRole: "admin", entityType: "report", payload: { operator: req.admin?.email ?? null, level, dataMode: f.dataMode, from: f.from.toISOString(), to: f.to.toISOString() } });
    res.status(200).set({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="consumi-${level}.csv"` }).send(`﻿${lines.join("\r\n")}\r\n`);
  });

  void lt;
  return r;
}
