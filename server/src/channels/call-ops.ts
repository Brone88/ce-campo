import { eq } from "drizzle-orm";
import type { ActorRole, OperationChannel } from "@cecampo/shared";
import { db, schema } from "../db/client";
import { ensureConversationOperation, type OperationContext } from "../metering";

/**
 * Operazione in cui contare l'uso di una chiamata: quella dell'outbox (payload.operationId) se esiste,
 * altrimenti una conversation_free (chiamate in ingresso, docs/07 §4).
 */
export async function ensureOperationFor(init: {
  outboxId?: string;
  channel: OperationChannel;
  actorRole: ActorRole;
}): Promise<OperationContext> {
  if (init.outboxId) {
    const [row] = await db.select({ payload: schema.notificationsOutbox.payload }).from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.id, init.outboxId)).limit(1);
    const opId = (row?.payload as { operationId?: string } | null)?.operationId;
    if (opId) {
      const [op] = await db.select({ type: schema.operations.type }).from(schema.operations).where(eq(schema.operations.id, opId)).limit(1);
      if (op) return { operationId: opId, type: op.type };
    }
  }
  return ensureConversationOperation({ actorRole: init.actorRole, channel: init.channel });
}
