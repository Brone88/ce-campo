/**
 * Riconciliazione dei costi reali Telnyx (docs/07 §3): i detail records dell'API (messaging, call-control,
 * ai-voice-assistant, verify) sono abbinati agli eventi di consumo e ne riempiono `actual_*`. La stima
 * (`costMicros`, `priceVersionId`) non si tocca mai. Idempotente: rieseguirla non cambia nulla.
 * In piu' ricava il listino dai costi osservati (versione `telnyx-api-AAAA-MM-GG`, scritta solo se il contenuto cambia).
 * Dei record si salvano solo i campi della whitelist: mai numeri di telefono.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { db, pool, schema } from "../db/client";
import { domainConfig } from "../domain/config";
import { listDetailRecords, type DetailRecordType } from "./providers/telnyx";

const { usageEvents, providerCostRecords, priceList } = schema;

export const TELNYX_COST_SOURCE = "telnyx-api";
export const RECONCILE_WINDOW_HOURS = 48;
const RECORD_TYPES: DetailRecordType[] = ["messaging", "call-control", "ai-voice-assistant", "verify"];

type RecordRow = typeof providerCostRecords.$inferSelect;
type NewRecord = typeof providerCostRecords.$inferInsert;
type EventRow = typeof usageEvents.$inferSelect;
type RawRecord = Record<string, unknown>;

export interface ReconcileResult {
  /** Record letti da Telnyx per tipo. */
  fetched: Record<DetailRecordType, number>;
  /** Eventi aggiornati in questo giro (costo, quantita'). */
  updated: number;
  /** Record della finestra con il loro evento / senza. */
  matched: number;
  unmatched: number;
  /** Versione di listino scritta in questo giro (null se il contenuto non e' cambiato). */
  priceVersion: string | null;
  /** Tipi per cui la lettura da Telnyx e' fallita (gli altri sono stati riconciliati). */
  errors: string[];
}

const toMicros = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 1e6) : null;
};
const whole = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
const text = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const date = (v: unknown): Date | null => {
  if (typeof v !== "string") return null;
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : `${v}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** Solo i campi della whitelist; null se il record non ha identificativo, costo o data utilizzabili. */
export function normalizeRecord(type: DetailRecordType, r: RawRecord): NewRecord | null {
  let row: Omit<Partial<NewRecord>, "recordId" | "nativeMicros" | "occurredAt"> & { recordId: string | null; nativeMicros: number | null; occurredAt: Date | null };
  switch (type) {
    case "messaging":
      row = { recordId: text(r.id), nativeMicros: toMicros(r.cost), occurredAt: date(r.created_at), direction: text(r.direction), billingType: text(r.billing_type), rateMicros: toMicros(r.rate) };
      break;
    case "call-control":
      row = { recordId: text(r.id), telnyxSessionId: text(r.telnyx_session_id), direction: text(r.direction), nativeMicros: toMicros(r.cost), rateMicros: toMicros(r.rate), billedSec: whole(r.billed_sec), occurredAt: date(r.started_at) };
      break;
    case "ai-voice-assistant":
      // senza `id`: la chiamata e' identificata da call_control_id (o conversation_id)
      row = { recordId: text(r.call_control_id) ?? text(r.conversation_id), callControlId: text(r.call_control_id), telnyxSessionId: text(r.telnyx_session_id), nativeMicros: toMicros(r.cost), rateMicros: toMicros(r.rate), billedSec: whole(r.billed_sec), occurredAt: date(r.created_at) };
      break;
    case "verify":
      row = { recordId: text(r.id), nativeMicros: toMicros(r.verify_usage_fee ?? r.cost), rateMicros: toMicros(r.rate), channelRef: text(r.verify_channel_id), occurredAt: date(r.created_at) };
      break;
  }
  if (!row.recordId || row.nativeMicros === null || !row.occurredAt) return null;
  return { ...row, recordType: type, currency: text(r.currency) ?? "USD", recordId: row.recordId, nativeMicros: row.nativeMicros, occurredAt: row.occurredAt };
}

/** Micro-euro del costo reale; null per una valuta che non sappiamo convertire. */
export function toEurActual(nativeMicros: number, currency: string): number | null {
  if (currency === "EUR") return nativeMicros;
  if (currency === "USD") return Math.round(nativeMicros * domainConfig.usdEurRate);
  return null;
}

const chunks = <T>(xs: T[], n = 1000): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, (i + 1) * n));

async function eventsByRef(provider: EventRow["provider"], metric: string, refs: string[]): Promise<Map<string, EventRow>> {
  const out = new Map<string, EventRow>();
  for (const part of chunks([...new Set(refs)])) {
    const rows = await db
      .select()
      .from(usageEvents)
      .where(and(eq(usageEvents.provider, provider), eq(usageEvents.metric, metric), inArray(usageEvents.providerRef, part)));
    for (const e of rows) if (e.providerRef) out.set(e.providerRef, e);
  }
  return out;
}

interface Target {
  event: EventRow;
  nativeMicros: number;
  currency: string;
  /** Solo ai-voice-assistant: secondi fatturati, che diventano la quantita' dell'evento. */
  billedSec?: number;
  recordIds: string[];
}

async function applyTarget(t: Target, now: Date): Promise<boolean> {
  const actualCostMicros = toEurActual(t.nativeMicros, t.currency);
  const e = t.event;
  const quantity = t.billedSec ?? e.quantity;
  const same =
    e.actualNativeMicros === t.nativeMicros &&
    e.actualCurrency === t.currency &&
    e.actualCostMicros === actualCostMicros &&
    e.actualSource === TELNYX_COST_SOURCE &&
    e.quantity === quantity &&
    (t.billedSec === undefined || actualCostMicros === null || (!e.missing && e.missingReason === null));
  if (!same) {
    await db
      .update(usageEvents)
      .set({
        actualNativeMicros: t.nativeMicros,
        actualCurrency: t.currency,
        actualCostMicros,
        actualSource: TELNYX_COST_SOURCE,
        reconciledAt: now,
        ...(t.billedSec === undefined ? {} : { quantity }),
        // missing si toglie solo se il costo reale e noto (valuta convertibile)
        ...(t.billedSec === undefined || actualCostMicros === null ? {} : { missing: false, missingReason: null }),
      })
      .where(eq(usageEvents.id, e.id));
  }
  return !same;
}

async function linkRecords(ids: string[], eventId: string | null): Promise<void> {
  for (const part of chunks(ids)) await db.update(providerCostRecords).set({ usageEventId: eventId }).where(inArray(providerCostRecords.id, part));
}

/** Abbina i record della finestra ai loro eventi e ne aggiorna `actual_*`. Ritorna gli eventi aggiornati. */
async function matchRecords(since: Date, now: Date): Promise<number> {
  const rows = await db.select().from(providerCostRecords).where(gte(providerCostRecords.occurredAt, since));
  const targets: Target[] = [];
  const noEvent: string[] = [];
  const link = (t: Target | undefined, recs: RecordRow[]) => {
    if (t) targets.push(t);
    else noEvent.push(...recs.map((r) => r.id));
  };

  // verifiche: providerRef = id della verifica. Il costo reale e' la quota Verify + l'SMS (record messaging con id = verify_channel_id),
  // che puo' stare in un altro giro: i due lati si cercano in tutto lo storico.
  const msgs = rows.filter((r) => r.recordType === "messaging");
  const windowVerifies = rows.filter((r) => r.recordType === "verify");
  const smsCandidates = msgs.filter((r) => !r.billingType).map((r) => r.recordId);
  const verifyById = new Map(windowVerifies.map((v) => [v.id, v]));
  for (const part of chunks(smsCandidates)) {
    const found = await db.select().from(providerCostRecords).where(and(eq(providerCostRecords.recordType, "verify"), inArray(providerCostRecords.channelRef, part)));
    for (const v of found) verifyById.set(v.id, v);
  }
  const verifies = [...verifyById.values()];
  const smsById = new Map<string, RecordRow>();
  for (const part of chunks(verifies.map((v) => v.channelRef).filter((x): x is string => !!x))) {
    const found = await db.select().from(providerCostRecords).where(and(eq(providerCostRecords.recordType, "messaging"), inArray(providerCostRecords.recordId, part)));
    for (const m of found) if (!m.billingType) smsById.set(m.recordId, m);
  }
  const verifyEvents = await eventsByRef("telnyx_verify", "verification", verifies.map((r) => r.recordId));
  const smsHandled = new Set<string>();
  for (const r of verifies) {
    const event = verifyEvents.get(r.recordId);
    const sms = r.channelRef ? smsById.get(r.channelRef) : undefined;
    const withSms = sms && sms.currency === r.currency ? sms : undefined;
    if (sms) smsHandled.add(sms.recordId);
    link(
      event && { event, nativeMicros: r.nativeMicros + (withSms?.nativeMicros ?? 0), currency: r.currency, recordIds: [r.id, ...(withSms ? [withSms.id] : [])] },
      [r, ...(sms ? [sms] : [])],
    );
  }

  // messaggi WhatsApp: in uscita providerRef = id, in ingresso "in:" + id (gli SMS delle verifiche sono gia' stati abbinati sopra)
  const waMsgs = msgs.filter((r) => !smsHandled.has(r.recordId));
  const msgOut = await eventsByRef("telnyx_whatsapp", "message_out", waMsgs.filter((r) => r.direction !== "inbound").map((r) => r.recordId));
  const msgIn = await eventsByRef("telnyx_whatsapp", "message_in", waMsgs.filter((r) => r.direction === "inbound").map((r) => `in:${r.recordId}`));
  for (const r of waMsgs) {
    const event = r.direction === "inbound" ? msgIn.get(`in:${r.recordId}`) : msgOut.get(r.recordId);
    link(event && { event, nativeMicros: r.nativeMicros, currency: r.currency, recordIds: [r.id] }, [r]);
  }

  // voce: l'AI assistant da' il legame call_control_id <-> telnyx_session_id; le gambe call-control si sommano per sessione
  const ai = rows.filter((r) => r.recordType === "ai-voice-assistant");
  const aiEvents = await eventsByRef("telnyx_voice", "ai_assistant_cost", ai.map((r) => r.callControlId ?? r.recordId));
  for (const r of ai) {
    const event = aiEvents.get(r.callControlId ?? r.recordId);
    link(event && { event, nativeMicros: r.nativeMicros, currency: r.currency, billedSec: r.billedSec ?? undefined, recordIds: [r.id] }, [r]);
  }
  // gambe call-control: per ogni sessione toccata si caricano TUTTE le sue gambe (anche fuori finestra), cosi la somma non e mai parziale
  const sessions = [...new Set(rows.filter((r) => r.recordType === "call-control").map((r) => r.telnyxSessionId).filter((x): x is string => !!x))];
  noEvent.push(...rows.filter((r) => r.recordType === "call-control" && !r.telnyxSessionId).map((r) => r.id));
  const bySession = new Map<string, RecordRow[]>();
  const callBySession = new Map<string, string>();
  const eventBySession = new Map<string, EventRow>();
  for (const part of chunks(sessions)) {
    const all = await db
      .select()
      .from(providerCostRecords)
      .where(and(eq(providerCostRecords.recordType, "call-control"), inArray(providerCostRecords.telnyxSessionId, part)));
    for (const r of all) (bySession.get(r.telnyxSessionId!) ?? bySession.set(r.telnyxSessionId!, []).get(r.telnyxSessionId!)!).push(r);
    const found = await db
      .select({ sid: providerCostRecords.telnyxSessionId, cc: providerCostRecords.callControlId })
      .from(providerCostRecords)
      .where(and(eq(providerCostRecords.recordType, "ai-voice-assistant"), inArray(providerCostRecords.telnyxSessionId, part)));
    for (const f of found) if (f.sid && f.cc) callBySession.set(f.sid, f.cc);
    // l evento della chiamata: prima per call_session_id salvato all hangup, altrimenti per call_control_id dal record dell AI assistant
    const evs = await db
      .select()
      .from(usageEvents)
      .where(and(eq(usageEvents.provider, "telnyx_voice"), eq(usageEvents.metric, "call_seconds"), inArray(usageEvents.providerSessionRef, part)));
    for (const e of evs) if (e.providerSessionRef) eventBySession.set(e.providerSessionRef, e);
  }
  const callEvents = await eventsByRef("telnyx_voice", "call_seconds", [...callBySession.values()]);
  for (const [sid, recs] of bySession) {
    const event = eventBySession.get(sid) ?? callEvents.get(callBySession.get(sid) ?? "");
    const currency = recs[0]!.currency;
    // gambe in valute diverse: non si sommano (non abbinate)
    const sameCurrency = recs.every((r) => r.currency === currency);
    link(event && sameCurrency ? { event, nativeMicros: recs.reduce((s, r) => s + r.nativeMicros, 0), currency, recordIds: recs.map((r) => r.id) } : undefined, recs);
  }

  let updated = 0;
  for (const t of targets) {
    if (await applyTarget(t, now)) updated += 1;
    await linkRecords(t.recordIds, t.event.id);
  }
  await linkRecords(noEvent, null);
  return updated;
}

/* ───────────────────────── Listino dai costi osservati ───────────────────────── */

interface Entry {
  provider: (typeof priceList.$inferInsert)["provider"];
  metric: string;
  model: string;
  unit: string;
  unitPriceMicros: number;
  currency: string;
}
const keyOf = (e: Pick<Entry, "provider" | "metric" | "model">) => `${e.provider}|${e.metric}|${e.model}`;

interface Obs {
  price: number;
  currency: string;
  at: number;
}
/** Il valore piu frequente tra le osservazioni diverse da zero (a parita il piu recente): una tariffa che oscilla non fa cambiare versione a ogni giro. */
const typical = (xs: Obs[]): { price: number; currency: string } | undefined => {
  const counts = new Map<string, { n: number; at: number; o: Obs }>();
  for (const o of xs.filter((x) => x.price > 0)) {
    const k = `${o.price}|${o.currency}`;
    const c = counts.get(k);
    counts.set(k, { n: (c?.n ?? 0) + 1, at: Math.max(c?.at ?? 0, o.at), o });
  }
  const best = [...counts.values()].sort((a, b) => b.n - a.n || b.at - a.at)[0];
  return best && { price: best.o.price, currency: best.o.currency };
};

/** Le voci di listino che i record osservati dicono: zero esclusi, tariffa piu frequente. */
export function observedEntries(rows: RecordRow[]): Entry[] {
  const obs = (xs: RecordRow[], pick: (r: RecordRow) => number | null): Obs[] =>
    xs.map((r) => ({ price: pick(r) ?? 0, currency: r.currency, at: r.occurredAt.getTime() }));
  const out: Entry[] = [];
  const add = (provider: Entry["provider"], metric: string, model: string, unit: string, o: { price: number; currency: string } | undefined) => {
    if (o) out.push({ provider, metric, model, unit, unitPriceMicros: o.price, currency: o.currency });
  };
  const msgs = rows.filter((r) => r.recordType === "messaging");
  // prezzo per messaggio = costo osservato (la tariffa rate non comprende la quota di Meta dei template)
  const service = msgs.filter((r) => r.billingType === "whatsapp_service");
  add("telnyx_whatsapp", "message_in", "", "message", typical(obs(service.filter((r) => r.direction === "inbound"), (r) => r.nativeMicros)));
  add("telnyx_whatsapp", "message_out", "session", "message", typical(obs(service.filter((r) => r.direction === "outbound"), (r) => r.nativeMicros)));
  add("telnyx_whatsapp", "message_out", "template", "message", typical(obs(msgs.filter((r) => r.billingType === "whatsapp_utility" && r.direction === "outbound"), (r) => r.nativeMicros)));
  // chiamata: costo di tutte le gambe della sessione / minuti fatturati (come gli eventi, che hanno model = direzione)
  const perSession = new Map<string, RecordRow[]>();
  for (const r of rows.filter((x) => x.recordType === "call-control" && x.telnyxSessionId)) (perSession.get(r.telnyxSessionId!) ?? perSession.set(r.telnyxSessionId!, []).get(r.telnyxSessionId!)!).push(r);
  const calls = new Map<string, Obs[]>();
  for (const legs of perSession.values()) {
    const billed = Math.max(...legs.map((l) => l.billedSec ?? 0));
    const total = legs.reduce((s, l) => s + l.nativeMicros, 0);
    if (billed <= 0 || total <= 0 || legs.some((l) => l.currency !== legs[0]!.currency)) continue;
    const dir = legs[0]!.direction ?? "";
    (calls.get(dir) ?? calls.set(dir, []).get(dir)!).push({ price: Math.round((total * 60) / billed), currency: legs[0]!.currency, at: Math.max(...legs.map((l) => l.occurredAt.getTime())) });
  }
  for (const [dir, o] of calls) add("telnyx_voice", "call_seconds", dir, "minute", typical(o));
  add("telnyx_voice", "ai_assistant_cost", "", "minute", typical(obs(rows.filter((r) => r.recordType === "ai-voice-assistant"), (r) => r.rateMicros)));
  // verifica: quota Verify + SMS (record messaging con id = verify_channel_id) quando entrambi osservati
  const smsByChannel = new Map(msgs.filter((r) => !r.billingType).map((r) => [r.recordId, r]));
  add(
    "telnyx_verify",
    "verification",
    "",
    "verification",
    typical(
      obs(
        rows.filter((r) => r.recordType === "verify"),
        (r) => {
          const sms = r.channelRef ? smsByChannel.get(r.channelRef) : undefined;
          return r.nativeMicros + (sms && sms.currency === r.currency ? sms.nativeMicros : 0);
        },
      ),
    ),
  );
  return out;
}

const hashOf = (entries: Entry[]) =>
  createHash("sha256")
    .update(JSON.stringify([...entries].sort((a, b) => keyOf(a).localeCompare(keyOf(b))).map((e) => [e.provider, e.metric, e.model, e.unit, e.unitPriceMicros, e.currency])))
    .digest("hex");

/** Scrive una nuova versione `telnyx-api-AAAA-MM-GG` solo se le voci (osservate + riportate dall'ultima versione) cambiano. */
async function updatePriceList(rows: RecordRow[], now: Date): Promise<string | null> {
  const observed = observedEntries(rows);
  if (observed.length === 0) return null;
  const [latest] = await db
    .select({ version: priceList.version, contentHash: priceList.contentHash })
    .from(priceList)
    .where(eq(priceList.source, TELNYX_COST_SOURCE))
    .orderBy(desc(priceList.validFrom))
    .limit(1);
  const previous = latest ? await db.select().from(priceList).where(and(eq(priceList.source, TELNYX_COST_SOURCE), eq(priceList.version, latest.version))) : [];
  const merged = new Map<string, Entry>(previous.map((p) => [keyOf(p), { provider: p.provider, metric: p.metric, model: p.model, unit: p.unit, unitPriceMicros: p.unitPriceMicros, currency: p.currency }]));
  for (const e of observed) merged.set(keyOf(e), e);
  const entries = [...merged.values()];
  const contentHash = hashOf(entries);
  if (latest?.contentHash === contentHash) return null;
  const base = `${TELNYX_COST_SOURCE}-${now.toISOString().slice(0, 10)}`;
  const taken = new Set((await db.selectDistinct({ v: priceList.version }).from(priceList).where(sql`${priceList.version} like ${`${base}%`}`)).map((r) => r.v));
  let version = base;
  for (let n = 2; taken.has(version); n++) version = `${base}-${n}`;
  await db.insert(priceList).values(entries.map((e) => ({ ...e, version, contentHash, validFrom: now, source: TELNYX_COST_SOURCE })));
  return version;
}

/** Un altro giro di riconciliazione e gia in corso (job orario o chiamata manuale). */
export class ReconcileBusyError extends Error {
  constructor() {
    super("reconcile already running");
  }
}
const LOCK_KEY = 720_072;

/** Dedupe per recordId (pagine che scorrono durante la lettura). Record uguali: uno solo; ai-voice-assistant con lo stesso call_control_id ma contenuto diverso: somma. */
export function dedupeRecords(rows: NewRecord[]): NewRecord[] {
  const byId = new Map<string, NewRecord>();
  for (const r of rows) {
    const prev = byId.get(r.recordId);
    if (!prev) byId.set(r.recordId, r);
    else if (JSON.stringify(prev) === JSON.stringify(r)) continue;
    else if (r.recordType === "ai-voice-assistant") byId.set(r.recordId, { ...prev, nativeMicros: prev.nativeMicros + r.nativeMicros, billedSec: (prev.billedSec ?? 0) + (r.billedSec ?? 0) });
    else byId.set(r.recordId, r);
  }
  return [...byId.values()];
}

/** Il giro completo: legge i record della finestra, li salva, li abbina, aggiorna il listino. Un giro alla volta (lock advisory). */
export async function reconcileTelnyxCosts(opts: { windowHours?: number; now?: Date } = {}): Promise<ReconcileResult> {
  const lock = await pool.connect();
  try {
    const { rows } = await lock.query("select pg_try_advisory_lock($1) as ok", [LOCK_KEY]);
    if (!rows[0]?.ok) throw new ReconcileBusyError();
    try {
      return await runReconcile(opts);
    } finally {
      await lock.query("select pg_advisory_unlock($1)", [LOCK_KEY]);
    }
  } finally {
    lock.release();
  }
}

async function runReconcile(opts: { windowHours?: number; now?: Date }): Promise<ReconcileResult> {
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - (opts.windowHours ?? RECONCILE_WINDOW_HOURS) * 3600_000);
  const result: ReconcileResult = { fetched: { messaging: 0, "call-control": 0, "ai-voice-assistant": 0, verify: 0 }, updated: 0, matched: 0, unmatched: 0, priceVersion: null, errors: [] };

  for (const type of RECORD_TYPES) {
    try {
      const { records, truncated } = await listDetailRecords(type, since);
      if (truncated) result.errors.push(`${type}: troppe pagine, lettura troncata`);
      result.fetched[type] = records.length;
      const rows = dedupeRecords(records.map((r) => normalizeRecord(type, r)).filter((r): r is NewRecord => r !== null));
      for (const part of chunks(rows, 500)) {
        await db
          .insert(providerCostRecords)
          .values(part)
          .onConflictDoUpdate({
            target: [providerCostRecords.recordType, providerCostRecords.recordId],
            set: {
              telnyxSessionId: sql`excluded.telnyx_session_id`,
              callControlId: sql`excluded.call_control_id`,
              direction: sql`excluded.direction`,
              billingType: sql`excluded.billing_type`,
              channelRef: sql`excluded.channel_ref`,
              currency: sql`excluded.currency`,
              nativeMicros: sql`excluded.native_micros`,
              rateMicros: sql`excluded.rate_micros`,
              billedSec: sql`excluded.billed_sec`,
              occurredAt: sql`excluded.occurred_at`,
              fetchedAt: now,
            },
          });
      }
    } catch (e) {
      result.errors.push(`${type}: ${(e as Error).message}`);
    }
  }

  result.updated = await matchRecords(since, now);
  const window = await db.select().from(providerCostRecords).where(gte(providerCostRecords.occurredAt, since));
  result.matched = window.filter((r) => r.usageEventId).length;
  result.unmatched = window.length - result.matched;
  result.priceVersion = await updatePriceList(window, now);
  return result;
}

/** Record non abbinati a un evento nel periodo (per /report/quality). */
export async function unmatchedCostRecords(from: Date, to: Date): Promise<{ recordType: string; count: number }[]> {
  return db
    .select({ recordType: providerCostRecords.recordType, count: sql<number>`count(*)::int` })
    .from(providerCostRecords)
    .where(and(isNull(providerCostRecords.usageEventId), gte(providerCostRecords.occurredAt, from), lte(providerCostRecords.occurredAt, to)))
    .groupBy(providerCostRecords.recordType);
}
