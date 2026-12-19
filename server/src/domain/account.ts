/**
 * Eliminazione account (docs/00 F12): richiesta con periodo di grazia, cancellazione vera (hard delete),
 * annullamento al rientro. Le prenotazioni confermate restano, senza utente.
 */
import { and, eq, inArray, isNotNull, lte, ne, sql } from "drizzle-orm";
import { cancelUserSubscriptions } from "../billing/cancel";
import { db, schema } from "../db/client";
import { sendEmail } from "../metering/providers/resend";
import { deleteConversation } from "../metering/providers/openai";
import { domainConfig } from "./config";
import { cancelSearch } from "./search";
import { ACTIVE_SEARCH } from "./slots";
import { audit, type Tx } from "./tx";

const {
  users,
  sessions,
  structures,
  structureMembers,
  externalEvents,
  delegations,
  conflicts,
  notices,
  changeRequests,
  operations,
  bookings,
  notificationsOutbox,
  searches,
  conversations,
  agentMemories,
  agentSessions,
} = schema;

const DAY_MS = 24 * 3600_000;

export const ACCOUNT_DELETED_SUBJECT = "Account eliminato";
export const ACCOUNT_DELETED_TEXT = "Il tuo account CeCampo è stato eliminato. Le prenotazioni già confermate restano valide.";

/** Cio' che serve dopo il commit: l'email da avvisare (solo se verificata) e le chat da chiudere lato OpenAI. */
export interface DeletedAccount {
  userId: string;
  email: string | null;
  openaiConversationIds: string[];
}

/**
 * Cancella l'utente e scollega tutto cio' che lo riferisce senza cascata. Prima mette `suspended` le strutture
 * di cui era l'unico gestore/owner (campi e prenotazioni restano: le elimina l'admin). Chiamare dentro una transazione.
 * Ritorna null se l'utente non esiste.
 */
export async function deleteUserAccount(tx: Tx, userId: string): Promise<DeletedAccount | null> {
  const [u] = await tx.select({ email: users.email, emailVerifiedAt: users.emailVerifiedAt, role: users.role }).from(users).where(eq(users.id, userId));
  if (!u) return null;

  const ownedIds = new Set<string>();
  for (const s of await tx.select({ id: structures.id }).from(structures).where(eq(structures.managerUserId, userId))) ownedIds.add(s.id);
  for (const m of await tx
    .select({ id: structureMembers.structureId })
    .from(structureMembers)
    .where(and(eq(structureMembers.userId, userId), eq(structureMembers.role, "owner")))) ownedIds.add(m.id);
  for (const structureId of ownedIds) {
    const [s] = await tx.select({ status: structures.status, managerUserId: structures.managerUserId }).from(structures).where(eq(structures.id, structureId));
    const [otherOwner] = await tx
      .select({ userId: structureMembers.userId })
      .from(structureMembers)
      .where(and(eq(structureMembers.structureId, structureId), eq(structureMembers.role, "owner"), ne(structureMembers.userId, userId)))
      .limit(1);
    const otherManager = s?.managerUserId != null && s.managerUserId !== userId;
    if (s && !otherOwner && !otherManager && (s.status === "draft" || s.status === "active")) {
      await tx.update(structures).set({ status: "suspended", updatedAt: new Date(), version: sql`${structures.version} + 1` }).where(eq(structures.id, structureId));
    }
  }

  await tx.update(externalEvents).set({ createdByUserId: null }).where(eq(externalEvents.createdByUserId, userId));
  await tx.update(delegations).set({ createdByUserId: null }).where(eq(delegations.createdByUserId, userId));
  await tx.update(conflicts).set({ reportedByUserId: null }).where(eq(conflicts.reportedByUserId, userId));
  await tx.update(notices).set({ createdByUserId: null }).where(eq(notices.createdByUserId, userId));
  await tx.update(notices).set({ removedByUserId: null }).where(eq(notices.removedByUserId, userId));
  await tx.update(changeRequests).set({ requestedByUserId: null }).where(eq(changeRequests.requestedByUserId, userId));
  await tx.update(changeRequests).set({ resolvedByUserId: null }).where(eq(changeRequests.resolvedByUserId, userId));
  await tx.update(operations).set({ userId: null }).where(eq(operations.userId, userId));
  // sessioni con l'agente: restano i contatori e i costi, ma niente utente e niente spiegazione (derivata dai suoi messaggi)
  // le sessioni aperte si chiudono e si segnano definitive per la fase D (nessun testo, nessuna spiegazione dopo): senza passare dall'aggancio
  await tx.update(agentSessions).set({ endedAt: sql`coalesce(${agentSessions.endedAt}, now())`, endReason: sql`coalesce(${agentSessions.endReason}, 'cleanup')`, classifiedThrough: sql`now()` }).where(eq(agentSessions.userId, userId));
  // niente piu' spiegazione (ripiego); una riga ancora `pending` diventa pertinente per regola: non resta mai in valutazione
  await tx.update(agentSessions).set({ userId: null, pertinence: sql`case when ${agentSessions.pertinence} = 'pending' then 'relevant' else ${agentSessions.pertinence} end`, explanation: null, explanationSource: "fallback", explanationAt: null }).where(eq(agentSessions.userId, userId));
  await tx.update(bookings).set({ userId: null }).where(eq(bookings.userId, userId));
  await tx.delete(notificationsOutbox).where(eq(notificationsOutbox.userId, userId));
  // le prenotazioni collegate alle sue ricerche restano senza ricerca
  const ownSearches = tx.select({ id: searches.id }).from(searches).where(eq(searches.userId, userId));
  await tx.update(bookings).set({ searchId: null }).where(inArray(bookings.searchId, ownSearches));
  await tx.delete(searches).where(eq(searches.userId, userId)); // search_options a cascata
  // la memoria del Joker (D76) sparisce a cascata con l'utente: gli id OpenAI si raccolgono prima
  const memories = await tx.select({ openaiId: agentMemories.openaiConversationId }).from(agentMemories).where(eq(agentMemories.userId, userId));
  // chat_messages a cascata
  const removedChats = await tx.delete(conversations).where(eq(conversations.userId, userId)).returning({ openaiId: conversations.legacyOpenaiConversationId });
  await tx.delete(users).where(eq(users.id, userId)); // a cascata: metodi di accesso, sessioni, canali, push, preferenze

  await audit(tx, { type: "account.deleted", entityType: "user", entityId: userId, payload: { role: u.role } });
  return {
    userId,
    email: u.emailVerifiedAt ? u.email : null,
    openaiConversationIds: [...new Set([...memories.map((m) => m.openaiId), ...removedChats.map((c) => c.openaiId)].filter((id): id is string => Boolean(id)))],
  };
}

/** Dopo il commit, best-effort (non lancia mai): email di conferma e pulizia delle chat presso OpenAI. */
export async function completeAccountDeletion(d: DeletedAccount): Promise<void> {
  if (d.email) {
    try {
      await sendEmail({ to: d.email, subject: ACCOUNT_DELETED_SUBJECT, html: `<p>${ACCOUNT_DELETED_TEXT}</p>` });
    } catch (e) {
      console.error("[account] email di conferma non inviata:", (e as Error).message);
    }
  }
  for (const id of d.openaiConversationIds) {
    try {
      await deleteConversation(id);
    } catch (e) {
      console.error("[account] chat OpenAI non cancellata:", (e as Error).message);
    }
  }
}

/**
 * Richiesta dell'utente. Con grazia 0 cancella subito; altrimenti fissa `deletion_due_at`.
 * In entrambi i casi chiude tutte le sessioni.
 */
export async function requestAccountDeletion(userId: string): Promise<{ deleted: boolean; dueAt: Date | null }> {
  const days = domainConfig.accountDeletionGraceDays;
  // «Le ricerche aperte saranno interrotte»: stessi effetti dell'Interrompi (opzioni chiuse, controlli orfani, operazioni)
  const open = await db.select({ id: searches.id }).from(searches).where(and(eq(searches.userId, userId), inArray(searches.status, [...ACTIVE_SEARCH])));
  for (const s of open) await cancelSearch(userId, s.id);
  // con grazia 0 l'account sparisce ora: gli abbonamenti Stripe si chiudono subito (altrimenti il rinnovo addebiterebbe un utente cancellato)
  if (days <= 0) await cancelUserSubscriptions(userId);
  const result = await db.transaction(async (tx) => {
    const [u] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    if (!u) return { deleted: false, dueAt: null, info: null };
    if (days <= 0) {
      const info = await deleteUserAccount(tx, userId);
      return { deleted: true, dueAt: null, info };
    }
    const dueAt = new Date(Date.now() + days * DAY_MS);
    await tx.update(users).set({ deletionDueAt: dueAt }).where(eq(users.id, userId));
    await tx.delete(sessions).where(eq(sessions.userId, userId));
    return { deleted: false, dueAt, info: null };
  });
  if (result.info) await completeAccountDeletion(result.info);
  return { deleted: result.deleted, dueAt: result.dueAt };
}

/** Cancella gli utenti la cui grazia e' scaduta (job orario). Ogni utente ha la sua transazione. */
export async function sweepDueAccountDeletions(now = new Date()): Promise<number> {
  const due = await db.select({ id: users.id }).from(users).where(and(isNotNull(users.deletionDueAt), lte(users.deletionDueAt, now)));
  let n = 0;
  for (const { id } of due) {
    try {
      await cancelUserSubscriptions(id);
      const info = await db.transaction(async (tx) => {
        // ricontrollo sotto lock: nel frattempo l'utente puo' essere rientrato (richiesta annullata)
        const [u] = await tx
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.id, id), isNotNull(users.deletionDueAt), lte(users.deletionDueAt, now)))
          .for("update");
        return u ? deleteUserAccount(tx, id) : null;
      });
      if (info) {
        n++;
        await completeAccountDeletion(info);
      }
    } catch (e) {
      console.error("[account] cancellazione account fallita:", id, (e as Error).message);
    }
  }
  return n;
}

/** Il rientro dell'utente annulla la richiesta pendente. True se ce n'era una. */
export async function cancelPendingDeletion(userId: string): Promise<boolean> {
  const rows = await db.update(users).set({ deletionDueAt: null }).where(and(eq(users.id, userId), isNotNull(users.deletionDueAt))).returning({ id: users.id });
  return rows.length > 0;
}
