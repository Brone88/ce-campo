/**
 * Metering core (docs/07). Every provider call runs inside an OperationContext;
 * provider wrappers call `recordUsage`, domain code opens/links/closes operations.
 *
 * This file is the shared contract between the domain (task 3) and the channels (task 2).
 * Extend it; do not change the exported signatures without updating both sides.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { and, asc, desc, eq, gt, like, or } from "drizzle-orm";
import type {
  ActorRole,
  DataMode,
  OperationChannel,
  OperationOutcome,
  OperationType,
  UsageProvider,
} from "@cecampo/shared";
import { db, schema } from "../db/client";
import { env } from "../config/env";
import { domainConfig } from "../domain/config";

export interface OperationLinks {
  structureId?: string | null;
  userId?: string | null;
  searchId?: string | null;
  bookingId?: string | null;
  checkId?: string | null;
  delegationId?: string | null;
  parentOperationId?: string | null;
}

export interface OperationInit extends OperationLinks {
  type: OperationType;
  actorRole?: ActorRole;
  channel?: OperationChannel;
  dataMode?: DataMode;
}

export interface OperationContext {
  operationId: string;
  type: OperationType;
}

const als = new AsyncLocalStorage<OperationContext>();

/** Sessione dell'utente (`agent_sessions`) in cui gira il codice: l'uso registrato qui dentro ne fa parte (docs/07, Trello #72). */
export interface SessionContext {
  sessionId: string;
}
const sessionAls = new AsyncLocalStorage<SessionContext>();

/** Esegue `fn` dentro la sessione `sessionId`: ogni `recordUsage` chiamato qui dentro la riporta sull'evento. */
export function runInSession<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
  return sessionAls.run({ sessionId }, fn);
}

/** Esegue `fn` FUORI da ogni sessione: l'uso registrato qui dentro (es. il classificatore della fase D) non e' mai della sessione. */
export function runOutsideSession<T>(fn: () => Promise<T>): Promise<T> {
  return sessionAls.exit(fn);
}

export function currentSession(): SessionContext | undefined {
  return sessionAls.getStore();
}

/** L'uso e' sempre reale: non esistono provider simulati. La colonna `data_mode` resta per i dati storici. */
export function defaultDataMode(): DataMode {
  return "real";
}

/** Anything that can run inserts/updates: the global `db` or a transaction handle. */
export type OpExecutor = Pick<typeof db, "insert" | "update">;

export async function startOperation(init: OperationInit, exec: OpExecutor = db): Promise<OperationContext> {
  const [row] = await exec
    .insert(schema.operations)
    .values({
      type: init.type,
      structureId: init.structureId ?? null,
      userId: init.userId ?? null,
      actorRole: init.actorRole,
      channel: init.channel,
      searchId: init.searchId ?? null,
      bookingId: init.bookingId ?? null,
      checkId: init.checkId ?? null,
      delegationId: init.delegationId ?? null,
      parentOperationId: init.parentOperationId ?? currentOperation()?.operationId ?? null,
      dataMode: init.dataMode ?? defaultDataMode(),
    })
    .returning({ id: schema.operations.id });
  if (!row) throw new Error("operation insert returned no row");
  return { operationId: row.id, type: init.type };
}

/** Run `fn` inside an existing operation (e.g. a job resuming work for a check). */
export function runInOperation<T>(ctx: OperationContext, fn: () => Promise<T>): Promise<T> {
  return als.run(ctx, fn);
}

/** Open a new operation and run `fn` inside it. The operation stays open: close it explicitly. */
export async function withOperation<T>(init: OperationInit, fn: (ctx: OperationContext) => Promise<T>): Promise<T> {
  const ctx = await startOperation(init);
  return als.run(ctx, () => fn(ctx));
}

export function currentOperation(): OperationContext | undefined {
  return als.getStore();
}

export async function linkOperation(operationId: string, links: OperationLinks, exec: OpExecutor = db): Promise<void> {
  const patch = Object.fromEntries(Object.entries(links).filter(([, v]) => v !== undefined));
  if (Object.keys(patch).length === 0) return;
  await exec.update(schema.operations).set(patch).where(eq(schema.operations.id, operationId));
}

export async function completeOperation(
  operationId: string,
  outcome: Exclude<OperationOutcome, "open">,
  links: OperationLinks = {},
  exec: OpExecutor = db,
): Promise<void> {
  await exec
    .update(schema.operations)
    .set({ ...links, outcome, endedAt: new Date() })
    .where(eq(schema.operations.id, operationId));
}

/**
 * Find or create the open `conversation_free` operation for an actor (docs/07 §4).
 * Used when a provider is called outside any domain operation.
 */
export async function ensureConversationOperation(init: Omit<OperationInit, "type">): Promise<OperationContext> {
  if (init.userId) {
    const idleMs = env.REPORT_CONVERSATION_IDLE_MIN * 60_000;
    const [open] = await db
      .select({ id: schema.operations.id, startedAt: schema.operations.startedAt })
      .from(schema.operations)
      .where(
        and(
          eq(schema.operations.type, "conversation_free"),
          eq(schema.operations.outcome, "open"),
          eq(schema.operations.userId, init.userId),
        ),
      )
      .orderBy(desc(schema.operations.startedAt))
      .limit(1);
    if (open) {
      const [last] = await db
        .select({ at: schema.usageEvents.occurredAt })
        .from(schema.usageEvents)
        .where(eq(schema.usageEvents.operationId, open.id))
        .orderBy(desc(schema.usageEvents.occurredAt))
        .limit(1);
      const lastActivity = (last?.at ?? open.startedAt).getTime();
      if (Date.now() - lastActivity < idleMs) return { operationId: open.id, type: "conversation_free" };
      await completeOperation(open.id, "no_booking");
    }
  }
  return startOperation({ ...init, type: "conversation_free" });
}

export interface UsageInput {
  provider: UsageProvider;
  metric: string;
  quantity: number;
  unit: string;
  model?: string;
  providerRef?: string;
  /** Identificativo di sessione del fornitore (Telnyx call_session_id), per abbinare i costi reali. */
  providerSessionRef?: string;
  /** Set when the provider does not expose the value: never record it as zero (docs/07). */
  missing?: boolean;
  missingReason?: string;
  /** Count-only metric whose list price may be absent: cost is 0 instead of `no_price` (docs/07 §3). */
  zeroCostIfNoPrice?: boolean;
  /** Without a list price the event is `missing` with this reason (quantity kept), not `no_price`: the real cost may arrive by reconciliation. */
  missingIfNoPrice?: string;
  occurredAt?: Date;
  /** Sessione dell'utente cui attribuire il consumo; senza, quella del contesto (`runInSession`) o, per la voce, quella della chiamata (`providerRef`). */
  sessionId?: string;
}

/**
 * Price-list entries are expressed per list unit ("1M token", "minute", "message"…), events in base
 * units (token, second…). Returns how many base units one list unit contains.
 */
export function listUnitSize(listUnit: string, eventUnit: string): number {
  const m = /^(\d+(?:\.\d+)?)\s*([kKmM]?)\s*(\w+)/.exec(listUnit.trim());
  if (eventUnit === "second" && /^minute/i.test(listUnit.trim())) return 60;
  if (eventUnit === "second" && /^hour/i.test(listUnit.trim())) return 3600;
  if (!m) return 1;
  const mult = m[2]?.toLowerCase() === "m" ? 1e6 : m[2]?.toLowerCase() === "k" ? 1e3 : 1;
  return Number(m[1]) * mult;
}

/**
 * Record a usage event on the current operation. Without a context it opens a
 * `conversation_free` operation and logs a warning (docs/07 §4).
 * Idempotent on (provider, providerRef, metric).
 */
export async function recordUsage(input: UsageInput, fallback?: Omit<OperationInit, "type">): Promise<void> {
  let ctx = currentOperation();
  if (!ctx) {
    console.warn(`[metering] usage ${input.provider}/${input.metric} without OperationContext → conversation_free`);
    ctx = await ensureConversationOperation(fallback ?? { actorRole: "system", channel: "system" });
  }
  const sessionId = input.sessionId ?? currentSession()?.sessionId ?? (await voiceSessionOf(input));
  const price = await lookupPrice(input.provider, input.metric, input.model ?? "");
  const missingNoPrice = !input.missing && !price && input.missingIfNoPrice !== undefined;
  const missing = input.missing || missingNoPrice;
  const costMicros = missing
    ? null
    : price
      ? Math.round((input.quantity * toEurMicros(price.unitPriceMicros, price.currency)) / listUnitSize(price.unit, input.unit))
      : input.zeroCostIfNoPrice
        ? 0
        : null;
  await db
    .insert(schema.usageEvents)
    .values({
      operationId: ctx.operationId,
      provider: input.provider,
      metric: input.metric,
      quantity: input.missing ? 0 : input.quantity,
      unit: input.unit,
      model: input.model ?? null,
      priceVersionId: price?.id ?? null,
      costMicros,
      missing,
      missingReason: input.missing
        ? (input.missingReason ?? "not_exposed")
        : missingNoPrice
          ? input.missingIfNoPrice
          : price || input.zeroCostIfNoPrice
            ? null
            : "no_price",
      providerRef: input.providerRef ?? null,
      providerSessionRef: input.providerSessionRef ?? null,
      sessionId: sessionId ?? null,
      occurredAt: input.occurredAt ?? new Date(),
      dataMode: defaultDataMode(),
    })
    .onConflictDoNothing();
}

/** Consumi di una chiamata (call_attempt, call_seconds, ai_assistant_cost): arrivano da webhook e outbox, fuori da ogni turno; la sessione si trova dall'id Call Control. */
async function voiceSessionOf(input: UsageInput): Promise<string | undefined> {
  if (input.provider !== "telnyx_voice" || !input.providerRef) return undefined;
  const [row] = await db.select({ id: schema.agentSessions.id }).from(schema.agentSessions).where(eq(schema.agentSessions.callControlId, input.providerRef)).limit(1);
  return row?.id;
}

/** Prezzo di listino in micro-euro: i listini in USD (Telnyx, OpenAI) passano dal cambio dell'impostazione `usdEurRate`. */
export function toEurMicros(micros: number, currency: string): number {
  return currency === "USD" ? micros * domainConfig.usdEurRate : micros;
}

type PriceRow = typeof schema.priceList.$inferSelect;

/** `gpt-6-luna-2026-05-01` -> `gpt-6-luna`: l'API puo' restituire (o l'env impostare) lo snapshot datato di un modello a listino. */
function stripSnapshot(model: string): string {
  return model.replace(/-\d{4}-\d{2}-\d{2}$/, "");
}

/** Voce di listino per un modello: esatto, poi senza data di snapshot, poi la voce generica (""). `rows` e' ordinato dal piu' recente. */
export function pickPrice(rows: PriceRow[], model: string): PriceRow | null {
  const base = stripSnapshot(model);
  return rows.find((r) => r.model === model) ?? rows.find((r) => r.model === base) ?? rows.find((r) => r.model === "") ?? null;
}

async function lookupPrice(provider: UsageProvider, metric: string, model: string) {
  const rows = await db
    .select()
    .from(schema.priceList)
    .where(and(eq(schema.priceList.provider, provider), eq(schema.priceList.metric, metric)))
    .orderBy(desc(schema.priceList.validFrom));
  return pickPrice(rows, model);
}

/** Modello del classificatore di pertinenza: quello dell'env, altrimenti il modello di delegazione. */
export const classifierModel = (): string => env.OPENAI_CLASSIFIER_MODEL ?? env.OPENAI_DELEGATION_MODEL;

/** Metriche OpenAI che il client misurato registra per un modello di testo (`recordResponseUsage`). */
const OPENAI_TEXT_METRICS = ["input_tokens", "cached_input_tokens", "output_tokens", "reasoning_tokens"];

/** Avviso all'avvio: un modello OpenAI configurato senza voce di listino produrrebbe eventi `no_price`. Ritorna gli avvisi emessi. */
export async function warnMissingOpenAIPrices(
  models: { label: string; model: string; metrics?: string[] }[] = [
    { label: "OPENAI_DELEGATION_MODEL", model: env.OPENAI_DELEGATION_MODEL },
    { label: "OPENAI_TRANSCRIBE_MODEL", model: env.OPENAI_TRANSCRIBE_MODEL, metrics: ["audio_seconds", "input_tokens", "output_tokens"] },
    { label: "OPENAI_CLASSIFIER_MODEL", model: classifierModel() },
  ],
): Promise<string[]> {
  const rows = await db.select().from(schema.priceList).where(eq(schema.priceList.provider, "openai")).orderBy(desc(schema.priceList.validFrom));
  const warnings: string[] = [];
  for (const { label, model, metrics = OPENAI_TEXT_METRICS } of models) {
    const missing = metrics.filter((m) =>
      !pickPrice(
        rows.filter((r) => r.metric === m),
        model,
      ),
    );
    if (missing.length === 0) continue;
    const msg = `[metering] ${label}=${model}: nessun prezzo a listino per ${missing.join(", ")} (gli eventi saranno no_price)`;
    console.warn(msg);
    warnings.push(msg);
  }
  return warnings;
}

/**
 * Ricalcola costo e versione di listino degli eventi di un fornitore prezzati da una voce PLACEHOLDER
 * o rimasti `no_price`, con il listino piu' recente e il cambio `usdEurRate` correnti (non quelli della data
 * dell'evento). Non tocca mai le colonne `actual_*`. Idempotente.
 * Gli eventi `missing` (quantita' 0, valore non esposto) cambiano solo la versione di listino, mai il costo.
 * `dryRun` conta senza scrivere; `onlyRefPrefix` limita agli eventi con quel prefisso di `providerRef` (test).
 */
export async function repriceUsage(opts: {
  provider: UsageProvider;
  dryRun?: boolean;
  onlyRefPrefix?: string;
}): Promise<{ examined: number; updated: number }> {
  const priceRows = await db
    .select()
    .from(schema.priceList)
    .where(eq(schema.priceList.provider, opts.provider))
    .orderBy(desc(schema.priceList.validFrom));
  const byMetric = new Map<string, PriceRow[]>();
  for (const r of priceRows) byMetric.set(r.metric, [...(byMetric.get(r.metric) ?? []), r]);

  let examined = 0;
  let updated = 0;
  let cursor: string | null = null;
  for (;;) {
    const batch: { e: typeof schema.usageEvents.$inferSelect }[] = await db
      .select({ e: schema.usageEvents })
      .from(schema.usageEvents)
      .leftJoin(schema.priceList, eq(schema.usageEvents.priceVersionId, schema.priceList.id))
      .where(
        and(
          eq(schema.usageEvents.provider, opts.provider),
          or(eq(schema.priceList.source, "PLACEHOLDER"), and(eq(schema.usageEvents.missing, false), eq(schema.usageEvents.missingReason, "no_price"))),
          opts.onlyRefPrefix ? like(schema.usageEvents.providerRef, `${opts.onlyRefPrefix}%`) : undefined,
          cursor ? gt(schema.usageEvents.id, cursor) : undefined,
        ),
      )
      .orderBy(asc(schema.usageEvents.id))
      .limit(500);
    if (batch.length === 0) break;
    for (const { e } of batch) {
      examined++;
      const price = pickPrice(byMetric.get(e.metric) ?? [], e.model ?? "");
      let patch: Partial<typeof schema.usageEvents.$inferInsert> | null = null;
      if (e.missing) {
        if (price && price.id !== e.priceVersionId) patch = { priceVersionId: price.id };
      } else if (price) {
        if (price.id !== e.priceVersionId) {
          const costMicros = Math.round((e.quantity * toEurMicros(price.unitPriceMicros, price.currency)) / listUnitSize(price.unit, e.unit));
          patch = { costMicros, priceVersionId: price.id, missingReason: null };
        }
      } else if (e.quantity === 0 && e.missingReason === "no_price") {
        patch = { costMicros: 0, missingReason: null };
      }
      if (!patch) continue;
      if (!opts.dryRun) await db.update(schema.usageEvents).set(patch).where(eq(schema.usageEvents.id, e.id));
      updated++;
    }
    cursor = batch[batch.length - 1]!.e.id;
  }
  return { examined, updated };
}
