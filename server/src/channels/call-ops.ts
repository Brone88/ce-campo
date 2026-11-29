import { eq } from "drizzle-orm";
import type { ActorRole, OperationChannel } from "@cecampo/shared";
import { db, schema } from "../db/client";
import { ensureConversationOperation, type OperationContext } from "../metering";
import { getVoiceContext, setVoiceContext } from "./voice-context";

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

/**
 * Operazione di una chiamata gia' avviata, per i consumi che arrivano dopo (gamba B del ponte SIP, webhook post-chiamata
 * di ElevenLabs): quella salvata nel contesto dai tool o da `call.initiated`, altrimenti la si trova come `ensureOperationFor`
 * e la si salva, cosi' tutti i consumi della chiamata restano in una sola operazione. Null se la chiamata e' sconosciuta.
 */
export async function operationOfCall(callControlId: string): Promise<OperationContext | null> {
  const ctx = await getVoiceContext(callControlId);
  if (!ctx) return null;
  if (ctx.operationId && ctx.operationType) return { operationId: ctx.operationId, type: ctx.operationType as OperationContext["type"] };
  const operation = await ensureOperationFor({ outboxId: ctx.outboxId, channel: "voice", actorRole: ctx.outboxId ? "system" : "gestore" });
  await setVoiceContext(callControlId, { operationId: operation.operationId, operationType: operation.type });
  return operation;
}
