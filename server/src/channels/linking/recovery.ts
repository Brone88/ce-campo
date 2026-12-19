/**
 * Recupero di un account la cui email non e' mai stata provata (link di reset o primo accesso Google attestato).
 * Chi lo ha registrato potrebbe non essere il titolare della casella: cio' che ha collegato prima non vale piu'.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { schema } from "../../db/client";
import { audit, type Tx } from "../../domain/tx";

const { users, agentMemories, conversations, chatMessages, authMethods, sessions, channelLinks, channelLinkRequests, pushSubscriptions, verifications, eventsAudit } = schema;
export const UNPROVEN_CLEANUP = "account.unproven_cleanup";

/**
 * Nella transazione del recupero: toglie l'accesso Google, scollega canali, dispositivi push, telefono e identita', chiude
 * codici e sessioni. Un Google collegato qui non ha mai attestato la casella (altrimenti l'email sarebbe verificata).
 * Una volta sola per account: il reset non verifica l'email, ma da quel momento la password e' di chi ha la casella,
 * quindi un reset successivo non deve cancellare i canali che ha collegato lui (l'evento nel registro fa da segno).
 * Strutture, loro stato e telefono di contatto non si toccano: la struttura di un gestore legittimo resta raggiungibile,
 * e il contatto viene sostituito quando verifica di nuovo il telefono.
 */
export async function detachUnprovenAccount(tx: Tx, userId: string): Promise<boolean> {
  // `no key update`: non blocca le chiavi esterne di un collegamento in corso (altrimenti stallo con confirmTelegramLink)
  const [u] = await tx.select({ role: users.role, emailVerifiedAt: users.emailVerifiedAt }).from(users).where(eq(users.id, userId)).for("no key update");
  if (!u || u.emailVerifiedAt) return false;
  const [done] = await tx
    .select({ id: eventsAudit.id })
    .from(eventsAudit)
    .where(and(eq(eventsAudit.entityType, "user"), eq(eventsAudit.entityId, userId), eq(eventsAudit.type, UNPROVEN_CLEANUP)))
    .limit(1);
  if (done) return false;

  const now = new Date();
  await tx.delete(sessions).where(eq(sessions.userId, userId));
  await tx.delete(authMethods).where(and(eq(authMethods.userId, userId), eq(authMethods.type, "google")));
  // prima le richieste, poi i link: una conferma in corso finisce prima e il suo link viene revocato qui sotto
  await tx
    .update(channelLinkRequests)
    .set({ status: "cancelled" })
    .where(and(eq(channelLinkRequests.userId, userId), inArray(channelLinkRequests.status, ["pending", "claimed"])));
  const links = await tx
    .update(channelLinks)
    .set({ status: "revoked", isPrimary: false, revokedAt: now })
    .where(and(eq(channelLinks.userId, userId), eq(channelLinks.status, "active")))
    .returning({ provider: channelLinks.provider });
  const push = await tx.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, userId)).returning({ id: pushSubscriptions.id });
  await tx
    .update(verifications)
    .set({ consumedAt: now })
    .where(and(eq(verifications.userId, userId), inArray(verifications.kind, ["email_otp", "phone_otp", "reauth_otp", "identity"]), isNull(verifications.consumedAt)));
  // L'identita' SPID/CIE e' della persona che usava l'account: si libera l'hash, il titolare rifa' la verifica.
  // Senza email verificata non si puo' prenotare, quindi nessuna prenotazione dipende da questa identita'.
  await tx
    .update(users)
    .set({ phoneE164: null, phoneVerifiedAt: null, identityVerifiedAt: null, identityMethod: null, identityHash: null })
    .where(eq(users.id, userId));
  // Memoria del Joker (D76): chi recupera l'account non deve trovare ciò che si erano detti con chi lo aveva registrato. La memoria si azzera
  // al prossimo uso (`reset_due`), messaggi e stato delle chat spariscono ora; la vecchia conversazione OpenAI la cancella il job.
  await tx.update(agentMemories).set({ resetDue: true, updatedAt: now }).where(eq(agentMemories.userId, userId));
  const chats = tx.select({ id: conversations.id }).from(conversations).where(eq(conversations.userId, userId));
  await tx.delete(chatMessages).where(inArray(chatMessages.conversationId, chats));
  await tx.update(conversations).set({ scope: null }).where(eq(conversations.userId, userId));
  await audit(tx, { type: UNPROVEN_CLEANUP, entityType: "user", entityId: userId, actorUserId: userId, actorRole: u.role, payload: { unlinked: links.map((l) => l.provider), push: push.length } });
  return true;
}
