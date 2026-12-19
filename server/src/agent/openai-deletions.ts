/**
 * Conversazioni OpenAI da cancellare (`openai_deletions`, D76). L'id si scrive PRIMA di chiedere la cancellazione e si toglie solo
 * quando OpenAI conferma (o risponde 404): se la richiesta fallisce o il processo si ferma, il job la ritenta. Nessun dato della persona.
 */
import { inArray, eq, sql } from "drizzle-orm";
import { db, schema } from "../db/client";
import type { Tx } from "../domain/tx";
import { deleteConversation } from "../metering/providers/openai";

const { openaiDeletions } = schema;

/** Mette gli id in elenco; nella transazione di chi li stacca dalla persona, così non se ne perde nessuno. */
export async function listForDeletion(tx: Tx | typeof db, ids: string[]): Promise<void> {
  if (ids.length > 0) await tx.insert(openaiDeletions).values(ids.map((openaiId) => ({ openaiId }))).onConflictDoNothing();
}

/** Cancella una conversazione già in elenco; se OpenAI non conferma resta lì per il job. */
export async function deleteListed(id: string): Promise<boolean> {
  if (!(await deleteConversation(id))) return false;
  await db.delete(openaiDeletions).where(eq(openaiDeletions.openaiId, id));
  return true;
}

/** Il job ritenta le cancellazioni non confermate, `limit` per giro. `only`: solo per i test. */
export async function drainDeletions(limit = 50, only?: string[]): Promise<number> {
  const rows = await db
    .select({ id: openaiDeletions.openaiId })
    .from(openaiDeletions)
    .where(only ? inArray(openaiDeletions.openaiId, only) : undefined)
    // ordine casuale: righe che falliscono sempre non bloccano le altre
    .orderBy(sql`random()`)
    .limit(limit);
  let done = 0;
  for (const r of rows) if (await deleteListed(r.id)) done++;
  return done;
}
