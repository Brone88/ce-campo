/**
 * Pulizia della sessione all'orario della partita (Trello #79/#80, S5; D76). Al `start_at` di una prenotazione (qualsiasi stato) o di una
 * ricerca finita senza prenotazione, per il giocatore e (per le prenotazioni) per i gestori della struttura, PERSONA per persona
 * (la memoria del Joker è una per persona e ruolo, condivisa da tutte le sue chat):
 *  1. SEMPRE: spurgo mirato dello scope di ogni chat (azioni in sospeso, proposte, ultimo avviso, chiavi, note di quella partita);
 *  2. cronologia visibile (`chat_messages`) cancellata come `/nuova`, chat per chat, solo se quella chat è quieta E la persona non ha
 *     nient'altro di attivo;
 *  3. memoria dell'assistente (conversazione OpenAI + note) azzerata solo se TUTTE le chat sono quiete e nessuna trattiene.
 * Tutto passa dalla coda della persona (`enqueue`): nessun aggiornamento perso. Se una chat non è quieta si rimanda con
 * `agent_memories.cleanup_due`: lo sweep riprende la persona finché non è fatta (vedi `cleanPerson`). Il lavoro non conta come attività
 * (`saveScope` con `touch: false`).
 */
import { isDeepStrictEqual } from "node:util";
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lte, notExists, or, sql } from "drizzle-orm";
import { db, schema } from "../db/client";
import { bus } from "../domain";
import { dropMemory, loadMemory, personKey, setCleanupDue } from "./memory";
import { enqueue } from "./queue";
import { hasLiveItems } from "./queries";
import { closeConversationSession } from "./sessions";
import { MAX_NOTES, loadConversationById, pruneExpiredProposals, purgeScopeFor, resetConversation, saveScope, type Conv, type MatchRefs } from "./state";

/** Una chat è quieta se nessuno ci ha scritto e nessun turno l'ha toccata negli ultimi 15 minuti. */
export const QUIET_MS = 15 * 60_000;
/** Bozza e riepilogo non hanno scadenza propria: bloccano la rotazione solo finché la chat non è ferma da tanto. */
export const STALE_DRAFT_MS = 2 * 3600_000;
/** Oltre questa finestra una partita non si pulisce più (il backfill della migrazione copre il passato). */
const WINDOW_MS = 48 * 3600_000;

export interface CleanupFilter {
  bookingIds?: string[];
  searchIds?: string[];
  /** Solo per i test: le persone con pulizia rimandata si riprendono solo di questi utenti. */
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

/** Tutto il lavoro su una persona e ruolo, dentro la sua coda: spurgo, cronologia per chat, memoria. */
async function cleanPerson(userId: string, role: "player" | "gestore", refs: MatchRefs | null, now: Date): Promise<Outcome> {
  return enqueue(personKey(userId), async (): Promise<Outcome> => {
    // una memoria da azzerare (recupero account) si azzera ora, PRIMA di leggere gli scope: dropMemory svuota le note nel DB
    const memory = await loadMemory(userId, role, { drop: true });
    const ids = await conversationsOf(userId, role);
    if (ids.length === 0 && !memory.openaiConversationId) {
      // niente da fare: i segni si spengono comunque
      await setCleanupDue(userId, role, false);
      return "done";
    }
    const chats: Array<{ conv: Conv & { rawScope: unknown }; quiet: boolean; lastAt: number }> = [];
    for (const id of ids) {
      const conv = await loadConversationById(id);
      if (!conv?.userId) continue;
      const sc = conv.scope;
      if (refs) purgeScopeFor(sc, refs);
      pruneExpiredProposals(sc, now);
      // ultima attività vera: anche un messaggio scritto senza passare da `saveScope` (es. un avviso) la sposta
      const [lastMsg] = await db
        .select({ at: sql<Date | null>`max(${schema.chatMessages.createdAt})` })
        .from(schema.chatMessages)
        .where(eq(schema.chatMessages.conversationId, conv.id));
      const lastAt = Math.max(conv.lastActivityAt.getTime(), lastMsg?.at ? new Date(lastMsg.at).getTime() : 0);
      const idleMs = now.getTime() - lastAt;
      // proposte, bozza e riepilogo non hanno una scadenza utile: bloccano la rotazione solo finché la chat non è ferma da tanto
      const holding = (Object.keys(sc.proposals).length > 0 || !!sc.draft || !!sc.recap) && idleMs < STALE_DRAFT_MS;
      chats.push({ conv, quiet: idleMs >= QUIET_MS && !holding, lastAt });
    }
    const deferred = chats.some((c) => !c.quiet);
    const live = chats.some((c) => c.quiet) ? await hasLiveItems(userId, role, now) : true;
    // la memoria riparte pulita solo se TUTTE le chat sono quiete (e nessuna trattiene): prima di salvare gli scope, che così non riscrivono note vecchie
    if (!deferred) {
      await dropMemory(userId, role, { scopes: chats.map((c) => c.conv.scope) });
      for (const c of chats) c.conv.scope.chatNotes = [];
    } else if (!live) {
      // la memoria resta ma le chat ferme si svuotano: le loro note generali non ancora lette passano alla chat attiva più di recente
      const heir = chats.filter((c) => !c.quiet).sort((a, b) => b.lastAt - a.lastAt)[0]!.conv.scope;
      const left = chats.filter((c) => c.quiet).flatMap((c) => c.conv.scope.notes);
      heir.notes = [...new Set([...left, ...heir.notes])].slice(-MAX_NOTES);
    }
    for (const c of chats) {
      const { conv } = c;
      if (c.quiet && !live) {
        // come /nuova: via messaggi e stato (su WhatsApp/Telegram solo la nostra copia). La sessione si chiude prima del testo (la fase D la classifica da qui).
        const [cnt] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.chatMessages).where(eq(schema.chatMessages.conversationId, conv.id));
        const n = cnt?.n ?? 0;
        if (n > 0) await closeConversationSession(conv.id, "cleanup");
        if (n > 0 || conv.rawScope) await resetConversation(conv.id);
        if (n > 0) bus.publish({ type: "chat.message", userId, conversationId: conv.id });
      } else {
        // c'è altro in programma (o la chat non è quieta): la cronologia resta. Si salva solo se è cambiato qualcosa (una persona rimandata torna qui ogni minuto).
        const saved = (conv.rawScope as { agent?: unknown } | null)?.agent;
        if (!isDeepStrictEqual(saved, JSON.parse(JSON.stringify(conv.scope)))) await saveScope(conv, { touch: false });
      }
    }
    await setCleanupDue(userId, role, deferred);
    return deferred ? "deferred" : "done";
  });
}

/**
 * Recupero di un account mai provato (D74), subito dopo il commit: in coda, quindi dopo un turno di chi lo aveva registrato ancora in corso,
 * che altrimenti riscriverebbe messaggi e stato già tolti da `detachUnprovenAccount`. Ciò che scrive il titolare si accoda dopo.
 */
export function wipeRecoveredAccount(userId: string): Promise<void> {
  return enqueue(personKey(userId), async () => {
    const rows = await db.select({ id: schema.conversations.id }).from(schema.conversations).where(eq(schema.conversations.userId, userId));
    for (const r of rows) {
      await closeConversationSession(r.id, "reset");
      await resetConversation(r.id);
    }
    for (const role of ["player", "gestore"] as const) await dropMemory(userId, role);
  });
}

/** Pulisce le persone coinvolte; false se una è andata in errore (quelle rimandate contano come fatte: le riprende `cleanup_due`). */
async function cleanMatch(refs: MatchRefs, players: string[], gestori: string[], now: Date): Promise<boolean> {
  let ok = true;
  for (const [u, role] of [...players.map((u) => [u, "player"] as const), ...gestori.map((u) => [u, "gestore"] as const)]) {
    try {
      await cleanPerson(u, role, refs, now);
    } catch (err) {
      ok = false;
      console.error("[agent] session cleanup failed for", role, u, (err as Error).message);
    }
  }
  return ok;
}

/** Le persone rimandate (e le memorie da azzerare): stesso lavoro senza spurgo (già fatto). Anche lo stato salvato prima di D76 (`cleanupDue` nello scope). */
async function retryDue(now: Date, only?: CleanupFilter): Promise<void> {
  if (only && !only.userIds) return;
  const memories = await db
    .select({ userId: schema.agentMemories.userId, role: schema.agentMemories.role })
    .from(schema.agentMemories)
    .where(and(or(eq(schema.agentMemories.cleanupDue, true), eq(schema.agentMemories.resetDue, true)), only?.userIds ? inArray(schema.agentMemories.userId, only.userIds) : undefined))
    .orderBy(asc(schema.agentMemories.updatedAt))
    .limit(200);
  const old = await db
    .select({ userId: schema.conversations.userId, role: schema.conversations.role })
    .from(schema.conversations)
    .where(and(sql`${schema.conversations.scope} -> 'agent' ->> 'cleanupDue' = 'true'`, isNotNull(schema.conversations.userId), only?.userIds ? inArray(schema.conversations.userId, only.userIds) : undefined))
    .orderBy(asc(schema.conversations.lastActivityAt))
    .limit(200);
  const seen = new Set<string>();
  for (const r of [...memories, ...old]) {
    if (!r.userId || (r.role !== "player" && r.role !== "gestore")) continue;
    const key = `${r.userId}:${r.role}`;
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      await cleanPerson(r.userId, r.role, null, now);
    } catch (err) {
      console.error("[agent] session cleanup retry failed for", key, (err as Error).message);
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
