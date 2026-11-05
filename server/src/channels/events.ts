import { db, schema } from "../db/client";

/** Dedupe nel DB (non in memoria): true se l'evento e' nuovo. */
export async function claimEvent(provider: string, eventId: string, kind?: string): Promise<boolean> {
  const rows = await db
    .insert(schema.channelEvents)
    .values({ provider, eventId, kind: kind ?? null })
    .onConflictDoNothing()
    .returning({ id: schema.channelEvents.id });
  return rows.length > 0;
}
