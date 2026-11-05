/** Thin, failure-tolerant wrappers around src/metering for domain flows (docs/07 §4). */
import { and, eq } from "drizzle-orm";
import type { OperationChannel, OperationOutcome, OperationType } from "@cecampo/shared";
import { db, schema, type Db } from "../db/client";
import {
  completeOperation,
  linkOperation,
  runInOperation,
  startOperation,
  type OpExecutor,
  type OperationContext,
  type OperationInit,
} from "../metering";
import type { Actor } from "./commands";

export async function openOp(
  type: OperationType,
  init: Omit<OperationInit, "type"> & { actor?: Actor },
  /** Open the operation through this transaction so a rollback takes it away too. */
  tx?: OpExecutor & { transaction: Db["transaction"] },
): Promise<OperationContext | undefined> {
  try {
    const { actor, ...rest } = init;
    const full = {
      type,
      actorRole: actor?.role ?? rest.actorRole ?? "system",
      channel: (actor?.channel ?? rest.channel ?? "system") as OperationChannel,
      userId: actor?.userId ?? rest.userId ?? null,
      ...rest,
    };
    // savepoint: a failed metering insert must not poison the surrounding transaction
    if (tx) return await tx.transaction((sp) => startOperation(full, sp));
    return await startOperation(full);
  } catch (e) {
    console.error("[domain] metering open failed", e);
    return undefined;
  }
}

export async function closeOp(
  ctx: OperationContext | undefined,
  outcome: Exclude<OperationOutcome, "open">,
  links: Parameters<typeof completeOperation>[2] = {},
  tx?: OpExecutor & { transaction: Db["transaction"] },
): Promise<void> {
  if (!ctx) return;
  try {
    if (tx) await tx.transaction((sp) => completeOperation(ctx.operationId, outcome, links, sp));
    else await completeOperation(ctx.operationId, outcome, links);
  } catch (e) {
    console.error("[domain] metering close failed", e);
  }
}

/** The (single) `search` operation of a search, if any. Pass the transaction when the op may have been opened in it. */
export async function searchOperationId(searchId: string, ex: Pick<Db, "select"> = db): Promise<string | undefined> {
  const [row] = await ex
    .select({ id: schema.operations.id })
    .from(schema.operations)
    .where(and(eq(schema.operations.type, "search"), eq(schema.operations.searchId, searchId)))
    .limit(1);
  return row?.id;
}

/** Close a player's search operation; attribute it to the winning structure when there is one. */
export async function finishSearchOp(
  searchId: string,
  outcome: "completed" | "not_completed",
  links: { structureId?: string | null; bookingId?: string | null } = {},
): Promise<void> {
  try {
    const id = await searchOperationId(searchId);
    if (!id) return;
    if (links.structureId || links.bookingId) await linkOperation(id, links);
    await completeOperation(id, outcome);
  } catch (e) {
    console.error("[domain] metering search close failed", e);
  }
}

/** Close the availability_check operation of a check. */
export async function finishCheckOp(checkId: string, outcome: "completed" | "not_completed"): Promise<void> {
  try {
    await db
      .update(schema.operations)
      .set({ outcome, endedAt: new Date() })
      .where(
        and(
          eq(schema.operations.type, "availability_check"),
          eq(schema.operations.checkId, checkId),
          eq(schema.operations.outcome, "open"),
        ),
      );
  } catch (e) {
    console.error("[domain] metering check close failed", e);
  }
}

/**
 * Runs `fn` inside the search's own operation, so what it enqueues (player notifications) is billed to the
 * search and not to whatever ambient operation the caller has (gestore chat turn, shared availability check).
 */
export async function inSearchOperation<T>(searchId: string, fn: () => Promise<T>, ex: Pick<Db, "select"> = db): Promise<T> {
  const id = await searchOperationId(searchId, ex);
  return id ? runInOperation({ operationId: id, type: "search" }, fn) : fn();
}
