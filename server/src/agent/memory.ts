/**
 * Memoria del Joker (Trello #160, D76): UNA per persona e ruolo, condivisa da tutte le sue chat (app, WhatsApp, Telegram).
 * Vive in `agent_memories`: la conversazione OpenAI, l'ultimo canale, gli avvisi già raccontati e le pulizie rimandate.
 * Le chat restano separate solo per ciò che si vede (messaggi, bozza, riepilogo, pulsanti). Tutto ciò che scrive qui gira
 * dentro la coda della persona (`personKey`, vedi orchestrator): le letture fuori coda non fanno mai `dropMemory`.
 */
import { and, asc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { db, schema } from "../db/client";
import { deleteConversation } from "../metering/providers/openai";
import { MAX_NOTES, type AgentScope, type Conv } from "./state";

type Role = "player" | "gestore";

const MAX_NOTICE_KEYS = 50;

/** Chiave della coda dei turni: una per persona. Senza ruolo, così si accoda subito (l'ordine dei messaggi resta) senza leggerlo dal DB. */
export const personKey = (userId: string): string => `person:${userId}`;

export interface Memory {
  openaiConversationId: string | null;
  lastChannel: string | null;
  noticeKeys: string[];
  cleanupDue: boolean;
  resetDue: boolean;
}

const EMPTY: Memory = { openaiConversationId: null, lastChannel: null, noticeKeys: [], cleanupDue: false, resetDue: false };

async function readRow(userId: string, role: Role): Promise<Memory | null> {
  const [m] = await db.select().from(schema.agentMemories).where(and(eq(schema.agentMemories.userId, userId), eq(schema.agentMemories.role, role))).limit(1);
  return m
    ? { openaiConversationId: m.openaiConversationId, lastChannel: m.lastChannel, noticeKeys: m.noticeKeys ?? [], cleanupDue: m.cleanupDue, resetDue: m.resetDue }
    : null;
}

/**
 * La memoria della persona. Con `drop` (solo da dentro la coda) una memoria da azzerare (`reset_due`) viene azzerata ora;
 * va chiamata PRIMA di leggere lo scope delle chat, perché `dropMemory` svuota le note nel DB. Fuori coda (`drop` falso)
 * una memoria da azzerare si legge come vuota e non si tocca nulla.
 */
export async function loadMemory(userId: string, role: Role, opts: { drop?: boolean; scopes?: AgentScope[] } = {}): Promise<Memory> {
  const m = await readRow(userId, role);
  if (!m) return { ...EMPTY };
  if (!m.resetDue) return m;
  if (!opts.drop) return { ...EMPTY, cleanupDue: m.cleanupDue, resetDue: true };
  await dropMemory(userId, role, { scopes: opts.scopes });
  return { ...EMPTY, cleanupDue: m.cleanupDue };
}

/** Salva la conversazione OpenAI appena creata. Se la persona è sparita nel frattempo (FK), la conversazione si cancella e l'errore sale. */
export async function saveMemoryConversation(conv: Pick<Conv, "openaiConversationId"> | null, userId: string, role: Role, openaiId: string): Promise<void> {
  try {
    await db
      .insert(schema.agentMemories)
      .values({ userId, role, openaiConversationId: openaiId })
      .onConflictDoUpdate({ target: [schema.agentMemories.userId, schema.agentMemories.role], set: { openaiConversationId: openaiId, updatedAt: new Date() } });
  } catch (e) {
    await deleteConversation(openaiId);
    throw e;
  }
  if (conv) conv.openaiConversationId = openaiId;
}

/**
 * Azzera la memoria. Prima il DB (nessuno la usa più), poi la cancellazione su OpenAI, poi le note di TUTTE le chat della persona
 * (le note descrivono ciò che la memoria non sa più). Gli scope in mano a chi chiama (`scopes`) si svuotano anche in memoria,
 * altrimenti il prossimo `saveScope` li ripristinerebbe. `chatNotes`, azioni e proposte delle chat non si toccano.
 * Se OpenAI non conferma, l'id resta in una chat della persona (vecchia colonna) e lo ritenta il job di pulizia.
 */
export async function dropMemory(userId: string, role: Role, opts: { scopes?: AgentScope[] } = {}): Promise<void> {
  const old = await db.transaction(async (tx) => {
    const [m] = await tx.select({ id: schema.agentMemories.openaiConversationId }).from(schema.agentMemories).where(and(eq(schema.agentMemories.userId, userId), eq(schema.agentMemories.role, role))).for("update");
    if (!m) return null;
    await tx
      .update(schema.agentMemories)
      .set({ openaiConversationId: null, lastChannel: null, noticeKeys: [], resetDue: false, updatedAt: new Date() })
      .where(and(eq(schema.agentMemories.userId, userId), eq(schema.agentMemories.role, role)));
    return m.id;
  });
  for (const s of opts.scopes ?? []) s.notes = [];
  await db.execute(sql`update conversations set scope = jsonb_set(scope, '{agent,notes}', '[]'::jsonb) where user_id = ${userId} and role = ${role} and scope -> 'agent' is not null`);
  if (old && !(await deleteConversation(old))) {
    // OpenAI non ha confermato: l'id si parcheggia nella vecchia colonna di una chat della persona (libera), il job lo ritenta
    const [slot] = await db
      .select({ id: schema.conversations.id })
      .from(schema.conversations)
      .where(and(eq(schema.conversations.userId, userId), eq(schema.conversations.role, role), isNull(schema.conversations.legacyOpenaiConversationId)))
      .orderBy(asc(schema.conversations.createdAt))
      .limit(1);
    if (slot) await db.update(schema.conversations).set({ legacyOpenaiConversationId: old }).where(eq(schema.conversations.id, slot.id));
  }
}

/** Pulizia di fine partita rimandata (o ripresa): il job guarda queste righe. */
export async function setCleanupDue(userId: string, role: Role, due: boolean): Promise<void> {
  if (due) {
    await db
      .insert(schema.agentMemories)
      .values({ userId, role, cleanupDue: true })
      .onConflictDoUpdate({ target: [schema.agentMemories.userId, schema.agentMemories.role], set: { cleanupDue: true, updatedAt: new Date() } });
  } else {
    await db.update(schema.agentMemories).set({ cleanupDue: false, updatedAt: new Date() }).where(and(eq(schema.agentMemories.userId, userId), eq(schema.agentMemories.role, role)));
  }
}

/** Una di queste chiavi è già stata raccontata al modello (in qualunque chat della persona)? */
export async function noticeTold(userId: string, role: Role, keys: string[]): Promise<boolean> {
  if (keys.length === 0) return false;
  const m = await readRow(userId, role);
  return !!m && keys.some((k) => m.noticeKeys.includes(k));
}

/** Segna le chiavi come raccontate: solo quando l'avviso è davvero entrato in OpenAI o nelle note (tetto 50, restano le più recenti). */
export async function markNoticeTold(userId: string, role: Role, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const m = await readRow(userId, role);
  const next = [...(m?.noticeKeys ?? []), ...keys.filter((k) => !m?.noticeKeys.includes(k))].slice(-MAX_NOTICE_KEYS);
  await db
    .insert(schema.agentMemories)
    .values({ userId, role, noticeKeys: next })
    .onConflictDoUpdate({ target: [schema.agentMemories.userId, schema.agentMemories.role], set: { noticeKeys: next, updatedAt: new Date() } });
}

/** Registra il canale dell'ultimo messaggio entrato in memoria (dopo che è entrato). */
export async function setLastChannel(userId: string, role: Role, channel: string): Promise<void> {
  await db
    .insert(schema.agentMemories)
    .values({ userId, role, lastChannel: channel })
    .onConflictDoUpdate({ target: [schema.agentMemories.userId, schema.agentMemories.role], set: { lastChannel: channel, updatedAt: new Date() } });
}

/**
 * Le note generali delle altre chat della persona passano a questa (una volta, senza doppioni, le più recenti) e si svuotano nel DB
 * di quelle: il modello le legge una volta sola, da qualunque chat parli. Da chiamare dentro la coda, prima di costruire le istruzioni.
 */
export async function takeNotesFromOtherChats(conv: Conv, userId: string, role: Role): Promise<void> {
  const rows = await db
    .select({ id: schema.conversations.id, scope: schema.conversations.scope })
    .from(schema.conversations)
    .where(and(eq(schema.conversations.userId, userId), eq(schema.conversations.role, role), ne(schema.conversations.id, conv.id)));
  const taken: string[] = [];
  for (const r of rows) {
    const notes = (r.scope as { agent?: { notes?: unknown } } | null)?.agent?.notes;
    if (!Array.isArray(notes) || notes.length === 0) continue;
    for (const n of notes) if (typeof n === "string" && !taken.includes(n)) taken.push(n);
    await db.execute(sql`update conversations set scope = jsonb_set(scope, '{agent,notes}', '[]'::jsonb) where id = ${r.id}`);
  }
  if (taken.length === 0) return;
  const own = conv.scope.notes;
  conv.scope.notes = [...taken.filter((n) => !own.includes(n)), ...own].slice(-MAX_NOTES);
}

/**
 * Conversazioni OpenAI vecchie (una per chat, prima della memoria unica) o rimaste dopo una cancellazione non confermata:
 * il job le cancella, `limit` per giro; la colonna si svuota solo se OpenAI conferma o risponde 404.
 */
export async function drainLegacyConversations(limit = 50, only?: string[]): Promise<number> {
  const rows = await db
    .select({ id: schema.conversations.id, openai: schema.conversations.legacyOpenaiConversationId })
    .from(schema.conversations)
    .where(and(isNotNull(schema.conversations.legacyOpenaiConversationId), only ? inArray(schema.conversations.id, only) : undefined))
    // ordine casuale: righe che falliscono sempre non bloccano le altre
    .orderBy(sql`random()`)
    .limit(limit);
  let done = 0;
  for (const r of rows) {
    if (!r.openai) continue;
    if (await deleteConversation(r.openai)) {
      await db.update(schema.conversations).set({ legacyOpenaiConversationId: null }).where(and(eq(schema.conversations.id, r.id), eq(schema.conversations.legacyOpenaiConversationId, r.openai)));
      done++;
    }
  }
  return done;
}
