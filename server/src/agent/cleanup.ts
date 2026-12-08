/**
 * Pulizia della sessione all'orario della partita (Trello #79/#80, S5). Al `start_at` di una prenotazione (qualsiasi stato) o di una
 * ricerca finita senza prenotazione, nelle chat del giocatore e (per le prenotazioni) dei gestori della struttura:
 *  1. SEMPRE: spurgo mirato dello scope (azioni in sospeso, proposte, ultimo avviso, chiavi, note di quella partita);
 *  2. memoria dell'assistente (conversazione OpenAI + note) azzerata, solo se la chat è quieta;
 *  3. cronologia visibile (`chat_messages`) cancellata come `/nuova`, solo se è quieta E la persona non ha nient'altro di attivo.
 * Tutto passa dalla coda dei turni della chat (`enqueue`): nessun aggiornamento perso. Una chat non quieta si rimanda con
 * `scope.cleanupDue`: lo sweep la riprende al minuto successivo. Il lavoro non conta come attività (`saveScope` con `touch: false`).
 */
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lte, notExists, sql } from "drizzle-orm";
import { db, schema } from "../db/client";
import { bus } from "../domain";
import { deleteConversation } from "../metering/providers/openai";
import { enqueue } from "./orchestrator";
import { hasLiveItems } from "./queries";
import { closeConversationSession } from "./sessions";
import { loadConversationById, pruneExpiredProposals, purgeScopeFor, resetConversation, saveScope, type MatchRefs } from "./state";

/** Una chat è quieta se nessuno ci ha scritto e nessun turno l'ha toccata negli ultimi 15 minuti. */
export const QUIET_MS = 15 * 60_000;
/** Bozza e riepilogo non hanno scadenza propria: bloccano la rotazione solo finché la chat non è ferma da tanto. */
export const STALE_DRAFT_MS = 2 * 3600_000;
/** Oltre questa finestra una partita non si pulisce più (il backfill della migrazione copre il passato). */
const WINDOW_MS = 48 * 3600_000;

export interface CleanupFilter {
  bookingIds?: string[];
  searchIds?: string[];
  /** Solo per i test: le chat con `cleanupDue` si riprendono solo di questi utenti. */
  userIds?: string[];
  /** Solo per i test: le scansioni di prenotazioni e ricerche restano senza filtro (come in produzione); i filtri sopra non le limitano. */
  allMatches?: boolean;
}

type Outcome = "done" | "deferred";

/** Gestori della struttura: il responsabile e i membri con ruolo gestore. */
async function gestoriOf(structureId: string): Promise<string[]> {
  const [s] = await db.select({ m: schema.structures.managerUserId }).from(schema.structures).where(eq(schema.structures.id, structureId));
  const members = await db
    .select({ id: schema.structureMembers.userId })
    .from(schema.structureMembers)
    .innerJoin(schema.users, eq(schema.users.id, schema.structureMembers.userId))
    .where(and(eq(schema.structureMembers.structureId, structureId), eq(schema.users.role, "gestore")));
  const ids = new Set(members.map((m) => m.id));
  if (s?.m) ids.add(s.m);
  return [...ids];
}

async function conversationsOf(userId: string, role: "player" | "gestore"): Promise<string[]> {
  const rows = await db
    .select({ id: schema.conversations.id })
    .from(schema.conversations)
    .where(and(eq(schema.conversations.userId, userId), eq(schema.conversations.role, role)));
  return rows.map((r) => r.id);
}

/** Le verifiche collegate alle opzioni della ricerca. */
async function checkIdsOf(searchId: string | null): Promise<string[]> {
  if (!searchId) return [];
  const rows = await db.select({ id: schema.searchOptions.checkId }).from(schema.searchOptions).where(and(eq(schema.searchOptions.searchId, searchId), isNotNull(schema.searchOptions.checkId)));
  return [...new Set(rows.map((r) => r.id!))];
}

/** Una chat: spurgo (se `refs`), poi rotazione della memoria e wipe se è il momento. Dentro la coda dei turni della chat. */
async function cleanConversation(convId: string, refs: MatchRefs | null, now: Date): Promise<Outcome> {
  const probe = await loadConversationById(convId);
  if (!probe) return "done";
  return enqueue(`${probe.channel}:${probe.externalKey}`, async (): Promise<Outcome> => {
    const conv = await loadConversationById(convId);
    if (!conv?.userId) return "done";
    const role = conv.role === "gestore" ? "gestore" : "player";
    let changed = refs ? purgeScopeFor(conv.scope, refs) : false;
    const sc = conv.scope;
    if (pruneExpiredProposals(sc, now)) changed = true;
    // ultima attività vera: anche un messaggio scritto senza passare da `saveScope` (es. un avviso) la sposta
    const [lastMsg] = await db
      .select({ at: sql<Date | null>`max(${schema.chatMessages.createdAt})` })
      .from(schema.chatMessages)
      .where(eq(schema.chatMessages.conversationId, conv.id));
    const lastAt = Math.max(conv.lastActivityAt.getTime(), lastMsg?.at ? new Date(lastMsg.at).getTime() : 0);
    const idleMs = now.getTime() - lastAt;
    // proposte, bozza e riepilogo non hanno una scadenza utile: bloccano la rotazione solo finché la chat non è ferma da tanto
    const holding = (Object.keys(sc.proposals).length > 0 || !!sc.draft || !!sc.recap) && idleMs < STALE_DRAFT_MS;
    if (idleMs < QUIET_MS || holding) {
      if (changed || !sc.cleanupDue) {
        sc.cleanupDue = true;
        await saveScope(conv, { touch: false });
      }
      return "deferred";
    }
    const remoteId = conv.openaiConversationId;
    if (!(await hasLiveItems(conv.userId, role, now))) {
      // come /nuova: via messaggi, stato e memoria. Su WhatsApp/Telegram si cancella solo la nostra copia.
      // la sessione si chiude prima del testo (la fase D la classifica da qui)
      await closeConversationSession(conv.id, "cleanup");
      await resetConversation(conv.id);
      if (remoteId) await deleteConversation(remoteId);
      bus.publish({ type: "chat.message", userId: conv.userId, conversationId: conv.id });
      return "done";
    }
    // c'è altro in programma: la cronologia resta, la memoria riparte pulita (ciò che è vivo torna dal contesto del DB). Una sola scrittura.
    sc.notes = [];
    delete sc.cleanupDue;
    await db.update(schema.conversations).set({ scope: { agent: sc }, openaiConversationId: null }).where(eq(schema.conversations.id, conv.id));
    if (remoteId) await deleteConversation(remoteId);
    return "done";
  });
}

/** Pulisce tutte le chat coinvolte; false se una è andata in errore (quelle rimandate contano come fatte: le riprende `cleanupDue`). */
async function cleanMatch(refs: MatchRefs, players: string[], gestori: string[], now: Date): Promise<boolean> {
  const lists = await Promise.all([...players.map((u) => conversationsOf(u, "player")), ...gestori.map((u) => conversationsOf(u, "gestore"))]);
  let ok = true;
  for (const id of lists.flat()) {
    try {
      await cleanConversation(id, refs, now);
    } catch (err) {
      ok = false;
      console.error("[agent] session cleanup failed for conversation", id, (err as Error).message);
    }
  }
  return ok;
}

/** Le chat rimandate: stesso lavoro senza spurgo (già fatto). */
async function retryDue(now: Date, only?: CleanupFilter): Promise<void> {
  if (only && !only.userIds) return;
  const rows = await db
    .select({ id: schema.conversations.id })
    .from(schema.conversations)
    .where(and(sql`${schema.conversations.scope} -> 'agent' ->> 'cleanupDue' = 'true'`, only?.userIds ? inArray(schema.conversations.userId, only.userIds) : undefined))
    .orderBy(asc(schema.conversations.lastActivityAt))
    .limit(200);
  for (const r of rows) {
    try {
      await cleanConversation(r.id, null, now);
    } catch (err) {
      console.error("[agent] session cleanup retry failed for conversation", r.id, (err as Error).message);
    }
  }
}

/**
 * Sweep al minuto: pulisce le partite iniziate (nelle ultime 48 ore) non ancora pulite e riprende le chat rimandate.
 * Idempotente: `session_cleaned_at` segna le partite fatte. `only` (test): limita lo sweep a quelle prenotazioni/ricerche/utenti.
 */
export async function sweepSessionCleanups(now = new Date(), only?: CleanupFilter, limit = 200): Promise<{ cleaned: number }> {
  const since = new Date(now.getTime() - WINDOW_MS);
  let cleaned = 0;

  const due = await db
    .select({ id: schema.bookings.id, code: schema.bookings.code, userId: schema.bookings.userId, searchId: schema.bookings.searchId, structureId: schema.bookings.structureId })
    .from(schema.bookings)
    .where(and(lte(schema.bookings.startAt, now), gt(schema.bookings.startAt, since), isNull(schema.bookings.sessionCleanedAt), only && !only.allMatches ? (only.bookingIds ? inArray(schema.bookings.id, only.bookingIds) : sql`false`) : undefined))
    .orderBy(schema.bookings.startAt)
    .limit(limit);
  for (const b of due) {
    try {
      const options = b.searchId ? await db.select({ id: schema.searchOptions.id }).from(schema.searchOptions).where(eq(schema.searchOptions.searchId, b.searchId)) : [];
      const requests = await db.select({ id: schema.changeRequests.id }).from(schema.changeRequests).where(eq(schema.changeRequests.bookingId, b.id));
      const refs: MatchRefs = { bookingId: b.id, code: b.code, ...(b.searchId ? { searchId: b.searchId } : {}), optionIds: options.map((o) => o.id), checkIds: await checkIdsOf(b.searchId), requestIds: requests.map((r) => r.id) };
      const ok = await cleanMatch(refs, b.userId ? [b.userId] : [], await gestoriOf(b.structureId), now);
      if (!ok) continue;
      await db.update(schema.bookings).set({ sessionCleanedAt: now }).where(eq(schema.bookings.id, b.id));
      // la ricerca che ha prodotto la prenotazione si chiude con lei
      if (b.searchId) await db.update(schema.searches).set({ sessionCleanedAt: now }).where(and(eq(schema.searches.id, b.searchId), isNull(schema.searches.sessionCleanedAt)));
      cleaned++;
    } catch (err) {
      console.error("[agent] session cleanup failed for booking", b.id, (err as Error).message);
    }
  }

  // ricerche finite senza prenotazione (NO_AVAILABILITY, annullate, ancora aperte allo scoccare dell'orario)
  const ended = await db
    .select({ id: schema.searches.id, userId: schema.searches.userId })
    .from(schema.searches)
    .where(
      and(
        lte(schema.searches.startAt, now),
        // la finestra conta dall'ultimo orario in gioco: quello della ricerca o quello di un orario alternativo ancora proposto (Trello #99)
        sql`greatest(${schema.searches.startAt}, coalesce((select max(${schema.searchOptions.startAt}) from ${schema.searchOptions} where ${schema.searchOptions.searchId} = ${schema.searches.id} and ${schema.searchOptions.alternativeTo} is not null and ${schema.searchOptions.state} = 'available'), ${schema.searches.startAt})) > ${since}`,
        isNull(schema.searches.sessionCleanedAt),
        notExists(db.select({ x: sql`1` }).from(schema.bookings).where(eq(schema.bookings.searchId, schema.searches.id))),
        // una proposta ancora in piedi a un orario futuro (un orario alternativo, Trello #99) tiene aperta la conversazione
        notExists(
          db
            .select({ x: sql`1` })
            .from(schema.searchOptions)
            .where(and(eq(schema.searchOptions.searchId, schema.searches.id), eq(schema.searchOptions.state, "available"), gt(schema.searchOptions.startAt, now))),
        ),
        only && !only.allMatches ? (only.searchIds ? inArray(schema.searches.id, only.searchIds) : sql`false`) : undefined,
      ),
    )
    .orderBy(desc(schema.searches.startAt))
    .limit(limit);
  for (const s of ended) {
    try {
      const options = await db.select({ id: schema.searchOptions.id }).from(schema.searchOptions).where(eq(schema.searchOptions.searchId, s.id));
      const ok = await cleanMatch({ searchId: s.id, optionIds: options.map((o) => o.id), checkIds: await checkIdsOf(s.id) }, [s.userId], [], now);
      if (!ok) continue;
      await db.update(schema.searches).set({ sessionCleanedAt: now }).where(eq(schema.searches.id, s.id));
      cleaned++;
    } catch (err) {
      console.error("[agent] session cleanup failed for search", s.id, (err as Error).message);
    }
  }

  await retryDue(now, only);
  return { cleaned };
}
