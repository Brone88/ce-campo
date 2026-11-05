/**
 * Stato di una chiamata: call_control_id -> contesto (outbox, variabili, risposta, durata).
 * Persistito in idempotency_keys (scadenza 6 ore) per non dipendere dalla memoria del processo.
 */
import { eq, sql } from "drizzle-orm";
import { db, schema } from "../db/client";

export interface VoiceContext {
  outboxId?: string;
  kind?: string;
  variables?: Record<string, string>;
  direction?: "incoming" | "outgoing";
  answeredAt?: string;
  /** Chiamante riconosciuto come gestore (chiamate in ingresso). */
  gestoreUserId?: string | null;
  /** Strutture del chiamante: i tool risolvono i campi solo qui dentro. */
  structureIds?: string[];
  /** Operazione della chiamata (docs/07): i tool girano dentro questa. */
  operationId?: string;
  operationType?: string;
}

const ctxKey = (callControlId: string) => `voice-ctx:${callControlId}`;
const TTL_MS = 6 * 3600_000;

export async function getVoiceContext(callControlId: string): Promise<VoiceContext | null> {
  const [row] = await db.select().from(schema.idempotencyKeys).where(eq(schema.idempotencyKeys.key, ctxKey(callControlId))).limit(1);
  return (row?.response as VoiceContext | undefined) ?? null;
}

/** Unisce `patch` al contesto esistente (crea se manca). */
export async function setVoiceContext(callControlId: string, patch: VoiceContext): Promise<void> {
  const merged = { ...((await getVoiceContext(callControlId)) ?? {}), ...patch };
  await db
    .insert(schema.idempotencyKeys)
    .values({ key: ctxKey(callControlId), scope: "voice", response: merged, expiresAt: new Date(Date.now() + TTL_MS) })
    .onConflictDoUpdate({ target: schema.idempotencyKeys.key, set: { response: merged } });
}

/** Token del tool `record-structure-response`: una risposta sola per chiamata. */
export interface CallToken {
  callControlId: string;
  outboxId?: string;
  result: unknown | null;
}
const tokKey = (t: string) => `voice-token:${t}`;

export async function saveCallToken(token: string, v: CallToken): Promise<void> {
  await db
    .insert(schema.idempotencyKeys)
    .values({ key: tokKey(token), scope: "voice", response: v, expiresAt: new Date(Date.now() + TTL_MS) })
    .onConflictDoUpdate({ target: schema.idempotencyKeys.key, set: { response: v } });
}

export async function getCallToken(token: string): Promise<CallToken | null> {
  const [row] = await db.select().from(schema.idempotencyKeys).where(eq(schema.idempotencyKeys.key, tokKey(token))).limit(1);
  if (!row || (row.expiresAt && row.expiresAt.getTime() < Date.now())) return null;
  return row.response as CallToken;
}

/**
 * Stores the call's result only if none is stored yet (atomic UPDATE ... WHERE result IS NULL).
 * False when another request already recorded it.
 */
export async function storeCallResult(token: string, result: unknown): Promise<boolean> {
  const r = await db.execute(
    sql`update idempotency_keys set response = jsonb_set(response, '{result}', ${JSON.stringify(result)}::jsonb)
        where key = ${tokKey(token)} and response->>'result' is null returning key`,
  );
  return r.rows.length > 0;
}
