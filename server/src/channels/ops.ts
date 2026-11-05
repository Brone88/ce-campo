import type { ActorRole, OperationChannel, OperationType } from "@cecampo/shared";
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
  init: { userId?: string | null; actorRole?: ActorRole; channel?: OperationChannel; structureId?: string | null },
  fn: () => Promise<T>,
): Promise<T> {
  const ctx = await ensureConversationOperation(init);
  return runInOperation(ctx, fn);
}
