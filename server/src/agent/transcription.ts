/**
 * Quota delle trascrizioni (dettatura): una alla volta per utente e un tetto per ora e per 24 ore, contati PRIMA di chiamare il fornitore.
 * I contatori sono righe di `events_audit` (`agent.transcription`), separate da quelle dei turni di chat: dettare non consuma messaggi.
 */
import { and, count, eq, gte, lt, sql } from "drizzle-orm";
import { db, schema } from "../db/client";
import { domainConfig } from "../domain/config";
import { tokenCeilingReached } from "../domain/plans";

const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;
const TYPE = "agent.transcription";

export type TranscriptionRefusal = "transcription_limit" | "transcription_in_progress" | "transcription_plan_limit";

/** Trascrizione rifiutata prima di chiamare il fornitore: la route risponde 429 con `code`. */
export class TranscriptionRefused extends Error {
  constructor(readonly code: TranscriptionRefusal) {
    super(code);
  }
}

// un solo processo serve l'API (vedi `recordNotice`): basta la memoria; un riavvio libera tutto
const inFlight = new Set<string>();

/** Prende l'unico posto dell'utente e restituisce come liberarlo; null se una trascrizione è già in corso. */
export function claimTranscription(userId: string): (() => void) | null {
  if (inFlight.has(userId)) return null;
  inFlight.add(userId);
  return () => void inFlight.delete(userId);
}

/** Conta la trascrizione se c'è posto (lock per utente: due richieste parallele non passano insieme). False = oltre il tetto. Un errore del fornitore consuma comunque. */
export async function reserveTranscription(user: { id: string; role: "player" | "gestore" }, clock: () => Date = () => new Date()): Promise<boolean> {
  const e = schema.eventsAudit;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"agent_transcriptions:" + user.id}))`);
    const now = clock();
    const mine = and(eq(e.type, TYPE), eq(e.actorUserId, user.id));
    const [row] = await tx
      .select({ day: count(), hour: sql<number>`count(*) filter (where ${e.createdAt} >= ${new Date(now.getTime() - HOUR_MS).toISOString()})`.mapWith(Number) })
      .from(e)
      .where(and(mine, gte(e.createdAt, new Date(now.getTime() - DAY_MS))));
    if ((row?.hour ?? 0) >= domainConfig.transcriptionsPerHour || (row?.day ?? 0) >= domainConfig.transcriptionsPerDay) return false;
    if (await tokenCeilingReached(user.id, now, tx)) return false;
    await tx.insert(e).values({ type: TYPE, actorUserId: user.id, actorRole: user.role, createdAt: now });
    // sono contatori, non storia: le righe fuori da ogni finestra si tolgono
    await tx.delete(e).where(and(mine, lt(e.createdAt, new Date(now.getTime() - 2 * DAY_MS))));
    return true;
  });
}
