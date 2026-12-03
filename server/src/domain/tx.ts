/** Transaction plumbing shared by every domain service. */
import { randomInt } from "node:crypto";
import { sql } from "drizzle-orm";
import type { ActorRole, OperationChannel } from "@cecampo/shared";
import { db, schema } from "../db/client";
import type { Db } from "../db/client";
import { currentOperation } from "../metering";
import { bus, type RealtimeEvent } from "./ports";

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface Ctx {
  tx: Tx;
  /** Realtime events published after the transaction commits. */
  events: RealtimeEvent[];
  /** Callbacks run after commit (metering links, scheduling). Failures are logged, never thrown. */
  after: Array<() => Promise<void> | void>;
  /** Groups (`searchId:structureId`) to re-evaluate after commit: an availability event left their legs without a live check. */
  reevaluate: Set<string>;
  /** Checks with a «sì» pending whose wanted fields shrank: settled after commit (one wanted field left = that one). */
  settle: Set<string>;
}

/** Ask for a post-commit settlement of a check that already got its «sì» and is waiting for the field choice. */
export function queueSettle(c: Ctx, checkId: string): void {
  c.settle.add(checkId);
}

/** Ask for a re-evaluation of the legs of (search, structure) once the transaction has committed. */
export function queueReevaluate(c: Ctx, searchId: string, structureId: string): void {
  c.reevaluate.add(`${searchId}:${structureId}`);
}

/** Driver errors wrap the Postgres error in `cause`. */
export function pgCode(e: unknown): string | undefined {
  const x = e as { code?: string; cause?: { code?: string } };
  return x?.cause?.code ?? x?.code;
}
export function pgConstraint(e: unknown): string | undefined {
  const x = e as { constraint?: string; cause?: { constraint?: string } };
  return x?.cause?.constraint ?? x?.constraint;
}

const RETRYABLE = new Set(["40P01", "40001"]);

/** Run `fn` in a transaction; retries deadlocks/serialization failures; flushes events/after-hooks on commit. */
export async function runTx<T>(fn: (c: Ctx) => Promise<T>): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    const c: Ctx = { tx: undefined as unknown as Tx, events: [], after: [], reevaluate: new Set(), settle: new Set() };
    try {
      const result = await db.transaction(async (tx) => {
        c.tx = tx;
        return fn(c);
      });
      for (const e of c.events) bus.publish(e);
      for (const a of c.after) {
        try {
          await a();
        } catch (err) {
          console.error("[domain] after-commit hook failed", err);
        }
      }
      if (c.settle.size > 0) {
        const { settleYesPool } = await import("./answer");
        for (const checkId of c.settle) {
          try {
            await settleYesPool(checkId);
          } catch (err) {
            console.error("[domain] settle of check", checkId, "failed", err);
          }
        }
      }
      if (c.reevaluate.size > 0) {
        // idempotent: every group is evaluated in its own transaction, which may queue further groups
        const { evaluateGroupTx } = await import("./availability");
        for (const key of c.reevaluate) {
          const [searchId, structureId] = key.split(":") as [string, string];
          try {
            await evaluateGroupTx(searchId, structureId);
          } catch (err) {
            console.error("[domain] re-evaluation of", key, "failed", err);
          }
        }
      }
      return result;
    } catch (e) {
      const code = pgCode(e);
      if (code && RETRYABLE.has(code)) {
        lastErr = e;
        await new Promise((r) => setTimeout(r, 10 + randomInt(40)));
        continue;
      }
      throw e;
    }
  }
  throw lastErr;
}

/** Serializes every mutation of a field's calendar (arbitration, external events, delegations, commits). */
export async function lockField(tx: Tx, fieldId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"field:" + fieldId}))`);
}

export async function lockFields(tx: Tx, fieldIds: string[]): Promise<void> {
  for (const id of [...new Set(fieldIds)].sort()) await lockField(tx, id);
}

export interface AuditInput {
  type: string;
  entityType?: string;
  entityId?: string;
  actorUserId?: string | null;
  actorRole?: ActorRole;
  payload?: Record<string, unknown>;
  /**
   * Canale e struttura dell'azione: finiscono nel payload e servono al ponte fra telefono e chat (D38,
   * channels/recent-actions.ts), che legge il registro per canale e per struttura.
   */
  channel?: OperationChannel;
  structureId?: string;
}

export async function audit(tx: Pick<Tx, "insert">, a: AuditInput): Promise<void> {
  await tx.insert(schema.eventsAudit).values({
    type: a.type,
    entityType: a.entityType ?? null,
    entityId: a.entityId ?? null,
    actorUserId: a.actorUserId ?? null,
    actorRole: a.actorRole ?? "system",
    payload: {
      ...(a.payload ?? {}),
      ...(a.channel ? { channel: a.channel } : {}),
      ...(a.structureId ? { structureId: a.structureId } : {}),
    },
    operationId: currentOperation()?.operationId ?? null,
  });
}

/** Claim an idempotency key inside the transaction; false when it was already used (duplicate). */
export async function claimKey(tx: Tx, key: string | undefined, scope: string): Promise<boolean> {
  if (!key) return true;
  const r = await tx.execute(
    sql`insert into idempotency_keys (key, scope, expires_at) values (${key}, ${scope}, now() + interval '7 days')
        on conflict (key) do nothing returning key`,
  );
  return r.rows.length > 0;
}

/** Risposta salvata con una chiave gia' usata: `exists` dice se la chiave c'e', `response` cio' che e' stato salvato (null se niente). */
export async function readKeyResponse(tx: Tx, key: string, scope: string): Promise<{ exists: boolean; response: unknown }> {
  const r = await tx.execute(sql`select response from idempotency_keys where key = ${key} and scope = ${scope}`);
  const row = r.rows[0] as { response: unknown } | undefined;
  return { exists: !!row, response: row?.response ?? null };
}

/** Salva la risposta sulla chiave presa nella stessa transazione, per restituirla a una ripetizione. */
export async function storeKeyResponse(tx: Tx, key: string, response: unknown): Promise<void> {
  await tx.execute(sql`update idempotency_keys set response = ${JSON.stringify(response)}::jsonb where key = ${key}`);
}

const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export function randomBookingCode(): string {
  let s = "CC-";
  for (let i = 0; i < 4; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return s;
}
