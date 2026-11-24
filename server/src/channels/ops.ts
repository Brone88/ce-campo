import type { ActorRole, OperationChannel, OperationType } from "@cecampo/shared";
import { loadAgentUser } from "../agent/queries";
import { loadConversation } from "../agent/state";
import { runInSession, touchSession } from "../agent/sessions";
import {
  completeOperation,
  ensureConversationOperation,
  runInOperation,
  startOperation,
  type OperationLinks,
} from "../metering";

/** Esegue `fn` in un'operazione breve (linking/verification) e la chiude in base all'esito. */
export async function inShortOperation<T>(
  init: { type: OperationType; userId?: string | null; actorRole?: ActorRole; channel?: OperationChannel } & OperationLinks,
  fn: () => Promise<T>,
  isSuccess: (r: T) => boolean = () => true,
): Promise<T> {
  const ctx = await startOperation(init);
  try {
    const r = await runInOperation(ctx, fn);
    await completeOperation(ctx.operationId, isSuccess(r) ? "completed" : "not_completed");
    return r;
  } catch (e) {
    await completeOperation(ctx.operationId, "not_completed").catch(() => undefined);
    throw e;
  }
}

/** Esegue `fn` nella conversazione libera aperta dell'attore (docs/07 §4). */
export async function inConversation<T>(
  init: { userId?: string | null; actorRole?: ActorRole; channel?: OperationChannel; structureId?: string | null; externalKey?: string; text?: string },
  fn: () => Promise<T>,
): Promise<T> {
  const ctx = await ensureConversationOperation(init);
  const run = () => runInOperation(ctx, fn);
  // canali testuali: il messaggio ricevuto e la risposta inviata (consumi fuori dal turno) sono della sessione dell'utente
  const sessionId = await textChannelSession(init);
  return sessionId ? runInSession(sessionId, run) : run();
}

async function textChannelSession(init: { userId?: string | null; actorRole?: ActorRole; channel?: OperationChannel; externalKey?: string; text?: string }): Promise<string | undefined> {
  const { userId, actorRole, channel, externalKey } = init;
  // `/nuova` non apre una sessione nuova: chiude quella che c'e (lo fa l'agente)
  if (init.text && /^\/nuova$/i.test(init.text.trim())) return undefined;
  if (!userId || !externalKey || (channel !== "whatsapp" && channel !== "telegram") || (actorRole !== "player" && actorRole !== "gestore")) return undefined;
  try {
    const user = { id: userId, role: actorRole };
    const conv = await loadConversation(channel, externalKey, user);
    // la struttura del gestore si legge solo se la riga si inserisce
    const structureId = actorRole === "gestore" ? async () => (await loadAgentUser(userId, actorRole))?.structureIds[0] ?? null : null;
    return await touchSession({ conversationId: conv.id, userId, role: actorRole, channel, structureId });
  } catch (e) {
    console.error("[sessions] text channel session failed:", (e as Error).message);
    return undefined;
  }
}
