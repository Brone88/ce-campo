/** Transaction plumbing shared by every domain service. */
import { randomInt } from "node:crypto";
import { sql } from "drizzle-orm";
import type { ActorRole } from "@cecampo/shared";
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
    const c: Ctx = { tx: undefined as unknown as Tx, events: [], after: [] };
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
}

export async function audit(tx: Pick<Tx, "insert">, a: AuditInput): Promise<void> {
  await tx.insert(schema.eventsAudit).values({
    type: a.type,
    entityType: a.entityType ?? null,
    entityId: a.entityId ?? null,
    actorUserId: a.actorUserId ?? null,
    actorRole: a.actorRole ?? "system",
    payload: a.payload ?? {},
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

const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export function randomBookingCode(): string {
  let s = "CC-";
  for (let i = 0; i < 4; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return s;
}
