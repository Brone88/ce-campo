/**
 * Sessioni dell'utente con l'agente (docs/07, Trello #72, fase C): una riga di `agent_sessions` per ogni
 * «conversazione senza pause» in chat e per ogni chiamata vocale. Non e' un'operazione: la `conversation_free`
 * si chiude quando parte una ricerca e i consumi passano alla `search`, la sessione resta e i suoi consumi (`usage_events.session_id`)
 * con lei. Nessun testo dei messaggi: solo contatori, tempi, blocco e (fase D) pertinenza e spiegazione.
 *
 *  - chat: i messaggi di una conversazione senza un vuoto oltre `REPORT_CONVERSATION_IDLE_MIN`. `touchSession` all'inizio di ogni
 *    turno (dentro la coda dei turni della chat) apre o prosegue la sessione, chiudendo quella scaduta; `sweepIdleSessions`
 *    chiude quelle abbandonate; `/nuova` e la pulizia D28 chiudono la sessione PRIMA di cancellare il testo.
 *  - voce: la riga nasce a `call.initiated` (o alla composizione, per le chiamate nostre) e `call.hangup` la chiude.
 */
import { and, eq, isNotNull, isNull, lt, sql } from "drizzle-orm";
import type { ActorRole, OperationChannel, SessionBlockReason, SessionEndReason } from "@cecampo/shared";
import { env } from "../config/env";
import { db, schema } from "../db/client";
import { getVoiceContext } from "../channels/voice-context";
import { currentSession, defaultDataMode, runOutsideSession } from "../metering";
import { listAssistantMessages } from "../metering/providers/telnyx";
import { classifyVoiceSession, finalizeSession, requestClassification, settlePendingSessions } from "./classify";

export { currentSession, runInSession, runOutsideSession } from "../metering";

type SessionRow = typeof schema.agentSessions.$inferSelect;

/** Una chiamata senza `call.hangup` da cosi' tanto e' considerata finita. */
const VOICE_STALE_MS = 3 * 3600_000;
const idleMs = () => env.REPORT_CONVERSATION_IDLE_MIN * 60_000;

/**
 * Punto di aggancio della fase D: gira PRIMA che la sessione si chiuda (e quindi prima che `/nuova` o la pulizia D28
 * cancellino il testo) per classificarla e spiegarla. Un errore dell'aggancio non impedisce la chiusura.
 * Almeno una volta (at-least-once): se la chiusura perde una gara (la chat e' ripresa nel frattempo) l'aggancio ha gia girato e
 * la sessione resta aperta, quindi la finalizzazione della fase D deve essere idempotente. Gira fuori dalla sessione
 * (`runOutsideSession`): i consumi del classificatore non sono mai della sessione. Non gira per la cancellazione dell'account.
 */
export type BeforeSessionClose = (session: SessionRow, reason: SessionEndReason) => Promise<void>;
const beforeCloseHooks: BeforeSessionClose[] = [];
export function onBeforeSessionClose(hook: BeforeSessionClose): void {
  beforeCloseHooks.push(hook);
}

// la finalizzazione della fase D (pertinenza e sommario) gira prima di ogni chiusura, quindi prima che il testo sparisca
onBeforeSessionClose(finalizeSession);

/* ───────────────────────── Chat ───────────────────────── */

export interface ChatSessionInit {
  conversationId: string;
  userId: string;
  role: "player" | "gestore";
  channel: OperationChannel;
  /** Letto solo quando la riga si inserisce davvero (puo' costare una query). */
  structureId?: string | null | (() => Promise<string | null>);
}

async function openChatSession(conversationId: string): Promise<SessionRow | undefined> {
  const [row] = await db
    .select()
    .from(schema.agentSessions)
    .where(and(eq(schema.agentSessions.conversationId, conversationId), isNull(schema.agentSessions.endedAt)))
    .limit(1);
  return row;
}

/**
 * Apre o prosegue la sessione chat della conversazione. Se quella aperta e' ferma da oltre `REPORT_CONVERSATION_IDLE_MIN`
 * la chiude (`idle`, fine = ultima attivita') e ne apre una nuova. Da chiamare dentro la coda dei turni della chat.
 */
export async function touchSession(init: ChatSessionInit, now: Date = new Date()): Promise<string> {
  const open = await openChatSession(init.conversationId);
  if (open) {
    if (open.userId !== init.userId || open.actorRole !== init.role) {
      // la conversazione e' passata a un altro utente o ruolo (account ricollegato): sessione nuova, mai mescolate
      await closeSession(open.id, "reset", now);
    } else if (now.getTime() - open.lastActivityAt.getTime() < idleMs()) {
      await db
        .update(schema.agentSessions)
        .set({ lastActivityAt: sql`greatest(${schema.agentSessions.lastActivityAt}, ${now.toISOString()}::timestamptz)` })
        .where(eq(schema.agentSessions.id, open.id));
      return open.id;
    } else if (!(await closeSession(open.id, "idle", open.lastActivityAt, { idleBefore: new Date(now.getTime() - idleMs()) }))) {
      // gara: un altro percorso l'ha ripresa tra la lettura e la chiusura; resta quella
      const again = await openChatSession(init.conversationId);
      if (again && again.userId === init.userId && again.actorRole === init.role) return again.id;
    }
  }
  const structureId = typeof init.structureId === "function" ? await init.structureId() : (init.structureId ?? null);
  const [created] = await db
    .insert(schema.agentSessions)
    .values({
      kind: "chat",
      conversationId: init.conversationId,
      userId: init.userId,
      actorRole: init.role,
      channel: init.channel,
      structureId,
      dataMode: defaultDataMode(),
      startedAt: now,
      lastActivityAt: now,
      messagesIn: 0,
      messagesOut: 0,
    })
    .onConflictDoNothing()
    .returning({ id: schema.agentSessions.id });
  if (created) return created.id;
  // una gara con un altro percorso (webhook + turno): l'indice unico parziale ha lasciato vincere l'altro
  return (await openChatSession(init.conversationId))!.id;
}

/**
 * Chiude una sessione (chat o voce). Idempotente: una sessione gia chiusa non cambia. `endedAt`: di norma adesso;
 * per `idle` e' l'ultima attivita' (il momento in cui la persona se ne e' andata).
 */
export async function closeSession(id: string, reason: SessionEndReason, endedAt: Date = new Date(), opts: { idleBefore?: Date } = {}): Promise<boolean> {
  const [session] = await db.select().from(schema.agentSessions).where(eq(schema.agentSessions.id, id)).limit(1);
  if (!session || session.endedAt) return false;
  for (const hook of beforeCloseHooks) {
    try {
      await runOutsideSession(() => hook(session, reason));
    } catch (e) {
      console.error("[sessions] before-close hook failed:", (e as Error).message);
    }
  }
  // chiusura per inattivita': solo se nessuno ha toccato la sessione nel frattempo
  const closed = await db
    .update(schema.agentSessions)
    .set({ endedAt, endReason: reason })
    .where(and(eq(schema.agentSessions.id, id), isNull(schema.agentSessions.endedAt), opts.idleBefore ? lt(schema.agentSessions.lastActivityAt, opts.idleBefore) : undefined))
    .returning({ id: schema.agentSessions.id });
  return closed.length > 0;
}

/** Chiude la sessione aperta di una conversazione (se c'e): `/nuova` e pulizia D28, prima di cancellare il testo. */
export async function closeConversationSession(conversationId: string, reason: SessionEndReason): Promise<void> {
  const open = await openChatSession(conversationId);
  if (open) await closeSession(open.id, reason);
}

/**
 * Un messaggio e' stato scritto in `chat_messages`: lo conta sulla sessione aperta della conversazione (utente = ricevuto,
 * assistente = inviato). L'attivita' avanza per i messaggi dell'utente e per quelli scritti dentro un turno; un avviso
 * automatico dell'assistente a chat ferma non prolunga la sessione.
 */
export async function countMessage(conversationId: string, role: "user" | "assistant" | "system", inputKind?: "tap"): Promise<void> {
  if (role === "system") return;
  const s = schema.agentSessions;
  const bump = role === "user" || !!currentSession();
  const updated = await db
    .update(s)
    .set({
      ...(role === "user" ? { messagesIn: sql`coalesce(${s.messagesIn}, 0) + 1` } : { messagesOut: sql`coalesce(${s.messagesOut}, 0) + 1` }),
      ...(bump ? { lastActivityAt: sql`greatest(${s.lastActivityAt}, now())` } : {}),
    })
    .where(and(eq(s.conversationId, conversationId), isNull(s.endedAt)))
    .returning({ id: s.id });
  // testo scritto dall'utente: la classificazione incrementale (fase D) lo riprende tra un minuto
  if (role === "user" && !inputKind && updated[0]) requestClassification(updated[0].id);
}

/**
 * Messaggio di un canale gestito fuori dall'agente (tocco su un bottone, nome del campo scritto a mano): conta sulla sessione
 * del contesto. Ricevuto = attivita' dell'utente. Una risposta per gestore, non una per ogni invio.
 */
export async function countSessionMessage(direction: "in" | "out"): Promise<void> {
  const id = currentSession()?.sessionId;
  if (!id) return;
  const s = schema.agentSessions;
  await db
    .update(s)
    .set(direction === "in" ? { messagesIn: sql`coalesce(${s.messagesIn}, 0) + 1`, lastActivityAt: sql`greatest(${s.lastActivityAt}, now())` } : { messagesOut: sql`coalesce(${s.messagesOut}, 0) + 1` })
    .where(and(eq(s.id, id), isNull(s.endedAt)));
}

/** L'agente ha smesso di rispondere in questa sessione. L'ultimo motivo vince; il primo istante resta. */
export async function markBlocked(sessionId: string | undefined, reason: SessionBlockReason): Promise<void> {
  if (!sessionId) return;
  const s = schema.agentSessions;
  await db
    .update(s)
    .set({ blockedAt: sql`coalesce(${s.blockedAt}, now())`, blockReason: reason })
    .where(eq(s.id, sessionId));
}

/** Un turno ammesso dopo un blocco: l'agente risponde di nuovo. */
export async function clearBlocked(sessionId: string | undefined): Promise<void> {
  if (!sessionId) return;
  const s = schema.agentSessions;
  await db.update(s).set({ blockedAt: null, blockReason: null }).where(and(eq(s.id, sessionId), isNotNull(s.blockedAt)));
}

/** Le sessioni abbandonate si chiudono da sole (job `session-cleanup-sweep`); riprova anche i conteggi vocali mancanti. */
export async function sweepIdleSessions(now: Date = new Date()): Promise<{ closed: number }> {
  const s = schema.agentSessions;
  const cutoff = new Date(now.getTime() - idleMs());
  const stale = await db
    .select({ id: s.id, kind: s.kind, lastActivityAt: s.lastActivityAt })
    .from(s)
    .where(and(isNull(s.endedAt), lt(s.lastActivityAt, cutoff)))
    .limit(500);
  let closed = 0;
  for (const row of stale) {
    // una chiamata dura minuti: solo senza `call.hangup` da ore (webhook perso) si chiude, come `cleanup`
    if (row.kind === "voice" && now.getTime() - row.lastActivityAt.getTime() < VOICE_STALE_MS) continue;
    try {
      if (await closeSession(row.id, row.kind === "voice" ? "cleanup" : "idle", row.lastActivityAt, { idleBefore: cutoff })) closed++;
    } catch (e) {
      console.error("[sessions] idle close failed:", row.id, (e as Error).message);
    }
  }
  // rete di sicurezza della fase D: una sessione chiusa da piu' di 35 minuti non resta `pending`
  await settlePendingSessions(now).catch((e) => console.error("[sessions] settle pending failed:", (e as Error).message));
  await retryVoiceCounts(now).catch((e) => console.error("[sessions] voice counts retry failed:", (e as Error).message));
  return { closed };
}

/* ───────────────────────── Voce ───────────────────────── */

export interface VoiceSessionInit {
  callControlId: string;
  telnyxSessionId?: string | null;
  direction: "inbound" | "outbound";
  userId?: string | null;
  role?: ActorRole;
  structureId?: string | null;
  /** Le chiamate che facciamo noi sono pertinenti per definizione (docs/07, Pertinenza). */
  pertinence?: "relevant";
}

/**
 * Crea la sessione della chiamata (idempotente per `callControlId`: `call.initiated` e la composizione possono arrivare in
 * qualunque ordine) e le lega i consumi della chiamata gia registrati.
 */
export async function ensureVoiceSession(init: VoiceSessionInit): Promise<string> {
  const s = schema.agentSessions;
  const [row] = await db
    .insert(s)
    .values({
      kind: "voice",
      userId: init.userId ?? null,
      actorRole: init.role,
      channel: "voice",
      structureId: init.structureId ?? null,
      dataMode: defaultDataMode(),
      callControlId: init.callControlId,
      telnyxSessionId: init.telnyxSessionId ?? null,
      direction: init.direction,
      ...(init.pertinence ? { pertinence: init.pertinence } : {}),
    })
    .onConflictDoUpdate({
      target: s.callControlId,
      set: {
        telnyxSessionId: sql`coalesce(${s.telnyxSessionId}, ${init.telnyxSessionId ?? null})`,
        userId: sql`coalesce(${s.userId}, ${init.userId ?? null})`,
        structureId: sql`coalesce(${s.structureId}, ${init.structureId ?? null})`,
      },
    })
    .returning({ id: s.id });
  const id = row!.id;
  await db
    .update(schema.usageEvents)
    .set({ sessionId: id })
    .where(and(eq(schema.usageEvents.provider, "telnyx_voice"), eq(schema.usageEvents.providerRef, init.callControlId), isNull(schema.usageEvents.sessionId)));
  // `call.hangup` arrivato prima di `call.initiated` (webhook fuori ordine): il contesto della chiamata dice gia che e' finita
  const ctx = await getVoiceContext(init.callControlId).catch(() => null);
  if (ctx?.endedAt) {
    const end = new Date(ctx.endedAt);
    const answered = ctx.answeredAt ? Date.parse(ctx.answeredAt) : NaN;
    const talkSeconds = Number.isFinite(answered) ? Math.max(0, Math.round((end.getTime() - answered) / 1000)) : 0;
    if (await endVoiceSession(init.callControlId, { talkSeconds, endedAt: end })) {
      if (talkSeconds > 0) scheduleVoiceCounts(init.callControlId);
    }
  }
  return id;
}

/** Sessione della chiamata che abbiamo fatto noi: il destinatario e' quello della riga dell'outbox; pertinente per definizione. */
export async function openOutboundSession(callControlId: string, outboxId: string, telnyxSessionId?: string): Promise<void> {
  const [row] = await db.select({ userId: schema.notificationsOutbox.userId, structureId: schema.notificationsOutbox.structureId }).from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.id, outboxId)).limit(1);
  await ensureVoiceSession({ callControlId, telnyxSessionId, direction: "outbound", userId: row?.userId ?? null, role: row?.structureId ? "gestore" : "player", structureId: row?.structureId ?? null, pertinence: "relevant" });
}

/**
 * `call.hangup`: chiude la sessione con la durata di conversazione. Senza riga (chiamata rifiutata o precedente alla fase C) non fa nulla.
 * L'hangup vince su una chiusura `cleanup` dello sweep (webhook in ritardo). Chiamata non risposta (0 secondi): nessun messaggio, 0/0.
 */
export async function endVoiceSession(callControlId: string, p: { talkSeconds: number; endedAt: Date; telnyxSessionId?: string }): Promise<string | undefined> {
  const s = schema.agentSessions;
  const [row] = await db.select({ id: s.id, endedAt: s.endedAt, endReason: s.endReason }).from(s).where(eq(s.callControlId, callControlId)).limit(1);
  if (!row) return undefined;
  if (row.endedAt && row.endReason !== "cleanup") return undefined; // gia chiusa da un hangup (evento duplicato)
  await db
    .update(s)
    .set({
      talkSeconds: p.talkSeconds,
      lastActivityAt: p.endedAt,
      ...(p.talkSeconds === 0 ? { messagesIn: 0, messagesOut: 0 } : {}),
      ...(p.telnyxSessionId ? { telnyxSessionId: sql`coalesce(${s.telnyxSessionId}, ${p.telnyxSessionId})` } : {}),
    })
    .where(eq(s.id, row.id));
  if (row.endedAt) await db.update(s).set({ endedAt: p.endedAt, endReason: "hangup" }).where(eq(s.id, row.id));
  else await closeSession(row.id, "hangup", p.endedAt);
  // chiamata senza conversazione (rifiutata, non risposta): nessuna trascrizione da leggere, pertinente per regola (ripiego)
  if (p.talkSeconds === 0) {
    // (le nostre chiamate in uscita nascono gia' pertinenti: si guarda se manca una valutazione, non la pertinenza)
    await db.update(s).set({ pertinence: "relevant", classifiedThrough: p.endedAt, explanation: null, explanationSource: "fallback", explanationAt: new Date() }).where(and(eq(s.id, row.id), isNull(s.explanationSource)));
  }
  return row.id;
}

/** La chiamata e' bloccata: l'assistente non e' partito (`voice_start_failed`) o l'abbiamo chiusa noi alla durata massima (`voice_max_duration`). */
export async function markVoiceBlocked(callControlId: string, reason: Extract<SessionBlockReason, "voice_start_failed" | "voice_max_duration">): Promise<void> {
  const s = schema.agentSessions;
  const [row] = await db.select({ id: s.id }).from(s).where(eq(s.callControlId, callControlId)).limit(1);
  await markBlocked(row?.id, reason);
}

/**
 * Messaggi della chiamata contati dalla trascrizione di Telnyx (utente = ricevuti, assistente = inviati; i `tool` e i messaggi
 * senza testo non contano). Il testo non si conserva. Best effort: un errore lascia i contatori nulli (li riprova lo sweep).
 */
export async function fetchVoiceMessageCounts(callControlId: string, opts: { noConversationMeansZero?: boolean } = {}): Promise<boolean> {
  const messages = await listAssistantMessages(callControlId);
  if (!messages && !opts.noConversationMeansZero) return false;
  if (!opts.noConversationMeansZero && !(messages ?? []).some((m) => m.text?.trim())) {
    // trascrizione vuota: su una chiamata con conversazione non e' 0/0 ma «non ancora pronta» (la rilegge lo sweep)
    const [row] = await db.select({ talkSeconds: schema.agentSessions.talkSeconds }).from(schema.agentSessions).where(eq(schema.agentSessions.callControlId, callControlId)).limit(1);
    if ((row?.talkSeconds ?? 0) > 0) return false;
  }
  await writeVoiceMessageCounts(callControlId, messages ?? []);
  return true;
}

/**
 * Scrive i contatori della chiamata dai messaggi della trascrizione (utente = ricevuti, assistente = inviati) e avvia la
 * classificazione. Condiviso dalla lettura di Telnyx e dal webhook post-chiamata di ElevenLabs (che passa `agent` come `assistant`).
 */
export async function writeVoiceMessageCounts(callControlId: string, messages: { role: string; text: string | null }[]): Promise<void> {
  let messagesIn = 0;
  let messagesOut = 0;
  for (const m of messages) {
    if (!m.text?.trim()) continue;
    if (m.role === "user") messagesIn++;
    else if (m.role === "assistant") messagesOut++;
  }
  await db.update(schema.agentSessions).set({ messagesIn, messagesOut }).where(eq(schema.agentSessions.callControlId, callControlId));
  // pertinenza e sommario dalla trascrizione, letta in memoria e mai conservata (fase D); un errore non annulla i conteggi
  await classifyVoiceSession(callControlId, messages).catch((e) => console.error("[sessions] voice classify failed:", (e as Error).message));
}

/** Id della sessione vocale di una chiamata (per i consumi registrati con un altro `providerRef`, come la gamba B del ponte SIP). */
export async function voiceSessionIdOf(callControlId: string): Promise<string | undefined> {
  const [row] = await db.select({ id: schema.agentSessions.id }).from(schema.agentSessions).where(eq(schema.agentSessions.callControlId, callControlId)).limit(1);
  return row?.id;
}

/** Subito dopo l'hangup, senza bloccare il webhook: la trascrizione puo' arrivare con qualche secondo di ritardo. */
export function scheduleVoiceCounts(callControlId: string, delaysMs: number[] = [2_000, 10_000]): void {
  // motore elevenlabs: la trascrizione non e' di Telnyx, i contatori arrivano dal webhook post-chiamata (routes/webhooks/elevenlabs.ts)
  if (env.VOICE_ENGINE === "elevenlabs") return;
  void (async () => {
    for (const d of delaysMs) {
      await new Promise((r) => setTimeout(r, d));
      try {
        if (await fetchVoiceMessageCounts(callControlId)) return;
      } catch (e) {
        console.error("[sessions] voice counts failed:", (e as Error).message);
      }
    }
  })();
}

/**
 * Chiamate finite da poco con i contatori ancora nulli (errore o trascrizione non pronta): una nuova lettura a ogni giro dello sweep.
 * Se Telnyx non ha nessuna conversazione per la chiamata (nessun assistente collegato) dopo i tentativi dell'hangup, e' 0/0 e non si riprova.
 */
async function retryVoiceCounts(now: Date): Promise<void> {
  // motore elevenlabs: Telnyx non ha nessuna conversazione, quindi la rilettura scriverebbe 0/0 prima del webhook post-chiamata
  if (env.VOICE_ENGINE === "elevenlabs") return;
  const s = schema.agentSessions;
  const since = new Date(now.getTime() - 30 * 60_000);
  const rows = await db
    .select({ callControlId: s.callControlId })
    .from(s)
    .where(and(eq(s.kind, "voice"), isNotNull(s.endedAt), isNull(s.messagesIn), sql`${s.talkSeconds} > 0`, sql`${s.endedAt} > ${since.toISOString()}::timestamptz`, lt(s.endedAt, new Date(now.getTime() - 30_000))))
    .limit(20);
  for (const r of rows) {
    if (!r.callControlId) continue;
    try {
      await fetchVoiceMessageCounts(r.callControlId, { noConversationMeansZero: true });
    } catch (e) {
      console.error("[sessions] voice counts retry failed:", (e as Error).message);
    }
  }
}
