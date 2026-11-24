/**
 * Metering core (docs/07). Every provider call runs inside an OperationContext;
 * provider wrappers call `recordUsage`, domain code opens/links/closes operations.
 *
 * This file is the shared contract between the domain (task 3) and the channels (task 2).
 * Extend it; do not change the exported signatures without updating both sides.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { and, desc, eq } from "drizzle-orm";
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
      occurredAt: input.occurredAt ?? new Date(),
      dataMode: defaultDataMode(),
    })
    .onConflictDoNothing();
}

/** Prezzo di listino in micro-euro: i listini in USD (Telnyx, OpenAI) passano dal cambio dell'impostazione `usdEurRate`. */
export function toEurMicros(micros: number, currency: string): number {
  return currency === "USD" ? micros * domainConfig.usdEurRate : micros;
}

async function lookupPrice(provider: UsageProvider, metric: string, model: string) {
  const rows = await db
    .select()
    .from(schema.priceList)
    .where(and(eq(schema.priceList.provider, provider), eq(schema.priceList.metric, metric)))
    .orderBy(desc(schema.priceList.validFrom));
  return rows.find((r) => r.model === model) ?? rows.find((r) => r.model === "") ?? null;
}
