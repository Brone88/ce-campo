/**
 * Stato persistito dell'agente. Tutto sta in `conversations.scope.agent` (jsonb, nessuna migrazione) e in
 * `chat_messages` (testo + widget). Il client non e mai fonte di verita: bozze, riepiloghi e proposte vivono qui.
 */
import { randomBytes } from "node:crypto";
import { and, desc, eq, lt } from "drizzle-orm";
import type { ChatCommand, ChatWidget, FootballType } from "@cecampo/shared";
import { ChatWidgetSchema } from "@cecampo/shared";
import { db, schema } from "../db/client";

export type AgentChannel = "pwa" | "telegram" | "whatsapp";

/** Bozza di ricerca che il modello costruisce a partire dal linguaggio naturale. */
export interface DraftState {
  date?: string; // YYYY-MM-DD locale
  time?: string; // HH:MM locale
  footballType?: FootballType;
  environment?: "indoor" | "outdoor";
  maxPriceCents?: number;
  radiusKm?: number;
  nearMe?: boolean;
  /** Strutture scelte per QUESTA ricerca, in ordine; assente = la lista del profilo. */
  structures?: Array<{ id: string; name: string }>;
  /** «asked»: l'elenco delle alternative e stato proposto; «done»: il giocatore ha risposto. */
  alternatives?: "asked" | "done";
  /** Id delle strutture proposte nel selettore: servono a ricontrollare l'input del client. */
  offered?: string[];
  /** Identifica il selettore mostrato: un selettore piu vecchio risponde «non piu disponibile». */
  askId?: string;
  /** Modalita chiesta dal giocatore prima del selettore: vale anche per la conferma successiva. */
  mode?: "auto" | "manual";
}

/** Riepilogo mostrato (UC03). `start_search` usa SOLO questo, mai argomenti del modello. */
export interface RecapState {
  id: string;
  startAt: string;
  footballType: number | null;
  environment: "indoor" | "outdoor" | null;
  maxPriceCents: number | null;
  radiusKm: number;
  mode: "auto" | "manual";
  shownAt: string;
  /** Lista di strutture congelata per anteprima e avvio; assente = la lista del profilo. */
  structureIds?: string[];
  /** PWA: id delle strutture mostrate nella conferma modificabile; `authorize_search` accetta solo queste. Assente nei riepiloghi vecchi. */
  offered?: string[];
}

export type ProposalState =
  | { kind: "external"; id: string; structureId: string; fieldId: string; from: string; to: string; note?: string; createdAt: string }
  | { kind: "delegation"; id: string; structureId: string; spec: unknown; createdAt: string }
  | { kind: "revoke"; id: string; delegationId: string; createdAt: string }
  | { kind: "alternative"; id: string; bookingId: string; fieldId: string; createdAt: string }
  /** L'avviso «Problema segnalato» è in chat: il giocatore può ancora decidere (alternative o annullamento). */
  | { kind: "conflict"; id: string; bookingId: string; createdAt: string }
  | { kind: "stop"; id: string; searchId: string; createdAt: string }
  /** Avviso del gestore su una prenotazione, in attesa di «Invia avviso» (Trello #79). */
  | { kind: "note"; id: string; bookingId: string; text: string; createdAt: string };

export interface PendingAction {
  command: ChatCommand;
  args: Record<string, unknown>;
  createdAt: string;
  /** «sì» in chat conferma questa azione. */
  yes?: boolean;
  /** «no» in chat sceglie questa azione. */
  no?: boolean;
  /** Etichetta del pulsante (le pending vecchie non l'hanno: ripiego sulla lettura dei messaggi). */
  label?: string;
  /** Id del widget che contiene l'azione: le azioni dello stesso widget sono «sorelle». */
  group?: string;
}

export interface NumberedOption {
  n: number;
  actionId: string;
  label: string;
  yes?: boolean;
  no?: boolean;
  /** Per i suggerimenti testuali: il testo da rimandare come messaggio. */
  text?: string;
  /** Azione registrata ma non stampata ne numerata (il «sì» la conferma, un numero no). */
  silent?: true;
}

/** Ultimo avviso uscito verso questa chat: a cosa risponde il prossimo «sì», «annullala», «avvisa che…» (strutturato, resta finché non ne arriva un altro). */
export interface LastNotice {
  kind: string;
  bookingId?: string;
  checkId?: string;
  requestId?: string;
  searchId?: string;
  optionId?: string;
  /** ISO. */
  at: string;
}

/** Tetto delle note per il modello (le piu recenti). */
export const MAX_NOTES = 8;

export interface AgentScope {
  draft?: DraftState;
  recap?: RecapState;
  proposals: Record<string, ProposalState>;
  pending: Record<string, PendingAction>;
  /** Opzioni numerate dell'ultimo messaggio dell'assistente (risposta «1», «2» sui canali testuali). */
  last?: { options: NumberedOption[] };
  /** Esiti di azioni deterministiche non ancora viste dal modello. */
  notes: string[];
  /** Ultimo avviso registrato in questa chat (vedi `recordNotice`). */
  lastNotice?: LastNotice;
  /** Avvisi del giocatore gia presenti in questa chat (`booked:<id>`, `exhausted:<id>`): non si ripetono come messaggio. */
  noticeKeys?: string[];
  /** Indirizzi proposti da `set_home_location` quando il geocoder ne trova piu di uno (scelta per etichetta esatta). */
  addressCandidates?: { items: Array<{ label: string; lat: number; lng: number }>; createdAt: string };
}

const MAX_NOTICE_KEYS = 50;

/** Registra che la chat ha gia mostrato l'esito `key` (tetto come le `notes`: restano i piu recenti). */
export function markNotice(scope: AgentScope, key: string): void {
  if (scope.noticeKeys?.includes(key)) return;
  scope.noticeKeys = [...(scope.noticeKeys ?? []), key].slice(-MAX_NOTICE_KEYS);
}

export const hasNotice = (scope: AgentScope, key: string): boolean => scope.noticeKeys?.includes(key) ?? false;

const CONFLICT_COMMANDS = ["alt_request", "alt_accept", "alt_decline", "alt_keep"];
/** «Cerca un altro campo» dopo l'annullamento della struttura: si ritira con la prenotazione, ma non vale come conflitto vivo. */
const RETRY_COMMANDS = ["retry_search", "retry_skip"];

/** La chat tiene ancora, per la prenotazione, un avviso di problema, una proposta di alternativa o un'azione in sospeso. */
export function hasLiveConflict(scope: AgentScope, bookingId: string): boolean {
  return (
    Object.values(scope.proposals).some((p) => (p.kind === "alternative" || p.kind === "conflict") && p.bookingId === bookingId) ||
    Object.values(scope.pending).some((p) => CONFLICT_COMMANDS.includes(p.command) && String(p.args.bookingId ?? "") === bookingId)
  );
}

/** Azioni del giocatore sulla propria prenotazione (annulla / «No, la tengo»): non sono un conflitto, ma si ritirano insieme. */
const BOOKING_COMMANDS = ["p_booking_cancel", "p_booking_keep"];

/** La prenotazione si è chiusa: via proposte, avviso e azioni in sospeso su di essa (e dalle opzioni numerate). */
export function retireConflictActions(scope: AgentScope, bookingId: string): void {
  for (const [k, p] of Object.entries(scope.proposals)) if ((p.kind === "alternative" || p.kind === "conflict") && p.bookingId === bookingId) delete scope.proposals[k];
  const gone = new Set<string>();
  for (const [id, p] of Object.entries(scope.pending)) {
    if ((CONFLICT_COMMANDS.includes(p.command) || BOOKING_COMMANDS.includes(p.command) || RETRY_COMMANDS.includes(p.command)) && String(p.args.bookingId ?? "") === bookingId) {
      gone.add(id);
      delete scope.pending[id];
    }
  }
  if (scope.last && gone.size) scope.last = { options: scope.last.options.filter((o) => !gone.has(o.actionId)) };
}

export const emptyScope = (): AgentScope => ({ proposals: {}, pending: {}, notes: [] });

export interface Conv {
  id: string;
  channel: string;
  externalKey: string;
  openaiConversationId: string | null;
  userId: string | null;
  role: "player" | "gestore" | null;
  scope: AgentScope;
}

const MAX_PENDING = 200;
const TTL_MS = 3 * 24 * 3600_000;

export const newId = () => randomBytes(9).toString("base64url");

function parseScope(raw: unknown): AgentScope {
  const agent = (raw as { agent?: Partial<AgentScope> } | null)?.agent;
  return { ...emptyScope(), ...(agent ?? {}), proposals: agent?.proposals ?? {}, pending: agent?.pending ?? {}, notes: agent?.notes ?? [] };
}

export async function loadConversation(
  channel: AgentChannel,
  externalKey: string,
  user: { id: string; role: "player" | "gestore" },
): Promise<Conv> {
  const where = and(eq(schema.conversations.channel, channel), eq(schema.conversations.externalKey, externalKey));
  let [row] = await db.select().from(schema.conversations).where(where).limit(1);
  if (!row) {
    await db
      .insert(schema.conversations)
      .values({ channel, externalKey, userId: user.id, role: user.role })
      .onConflictDoNothing();
    [row] = await db.select().from(schema.conversations).where(where).limit(1);
  } else if (row.userId !== user.id || row.role !== user.role) {
    // account ricollegato o cambio di ruolo: la conversazione segue l'utente autenticato, lo stato si azzera
    await db
      .update(schema.conversations)
      .set({ userId: user.id, role: user.role, scope: null, openaiConversationId: null })
      .where(eq(schema.conversations.id, row.id));
    row = { ...row, userId: user.id, role: user.role, scope: null, openaiConversationId: null };
  }
  const r = row!;
  return {
    id: r.id,
    channel: r.channel,
    externalKey: r.externalKey,
    openaiConversationId: r.openaiConversationId,
    userId: r.userId,
    role: r.role,
    scope: parseScope(r.scope),
  };
}

/** Lo stato di una chat, in sola lettura: non crea la riga e non azzera nulla (a differenza di `loadConversation`). */
export async function peekScope(channel: AgentChannel, externalKey: string, userId: string): Promise<AgentScope | null> {
  const [row] = await db
    .select({ scope: schema.conversations.scope, userId: schema.conversations.userId })
    .from(schema.conversations)
    .where(and(eq(schema.conversations.channel, channel), eq(schema.conversations.externalKey, externalKey)))
    .limit(1);
  return row && row.userId === userId ? parseScope(row.scope) : null;
}

export async function saveScope(conv: Conv): Promise<void> {
  const now = Date.now();
  const entries = Object.entries(conv.scope.pending)
    .filter(([, p]) => now - Date.parse(p.createdAt) < TTL_MS)
    .sort((a, b) => Date.parse(b[1].createdAt) - Date.parse(a[1].createdAt))
    .slice(0, MAX_PENDING);
  conv.scope.pending = Object.fromEntries(entries);
  for (const [k, p] of Object.entries(conv.scope.proposals)) {
    if (now - Date.parse(p.createdAt) > TTL_MS) delete conv.scope.proposals[k];
  }
  conv.scope.notes = conv.scope.notes.slice(-MAX_NOTES);
  const cand = conv.scope.addressCandidates;
  if (cand && now - Date.parse(cand.createdAt) > TTL_MS) delete conv.scope.addressCandidates;
  await db
    .update(schema.conversations)
    .set({ scope: { agent: conv.scope }, lastActivityAt: new Date() })
    .where(eq(schema.conversations.id, conv.id));
}

/** Nuova sessione: cancella i messaggi e azzera stato e conversazione OpenAI. La riga resta (id usato da metering e bus). */
export async function resetConversation(convId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(schema.chatMessages).where(eq(schema.chatMessages.conversationId, convId));
    await tx
      .update(schema.conversations)
      .set({ scope: null, openaiConversationId: null })
      .where(eq(schema.conversations.id, convId));
  });
}

export async function saveOpenAIConversationId(conv: Conv, id: string): Promise<void> {
  conv.openaiConversationId = id;
  await db.update(schema.conversations).set({ openaiConversationId: id }).where(eq(schema.conversations.id, conv.id));
}

export interface StoredMessage {
  id: string;
  role: "user" | "assistant" | "system";
  text: string | null;
  widgets: ChatWidget[];
  createdAt: Date;
}

function toStored(r: typeof schema.chatMessages.$inferSelect): StoredMessage {
  const parsed = ChatWidgetSchema.array().safeParse(r.widgets ?? []);
  return { id: r.id, role: r.role, text: r.text, widgets: parsed.success ? parsed.data : [], createdAt: r.createdAt };
}

/** Valida i widget prima di salvarli: un widget malformato e un bug, non va mai in cronologia. */
export async function addMessage(
  convId: string,
  role: StoredMessage["role"],
  text: string | null,
  widgets: ChatWidget[] = [],
): Promise<StoredMessage> {
  const valid = ChatWidgetSchema.array().parse(widgets);
  const [row] = await db
    .insert(schema.chatMessages)
    .values({ conversationId: convId, role, text, widgets: valid })
    .returning();
  return toStored(row!);
}

export async function listMessages(convId: string, opts: { before?: Date; limit?: number } = {}): Promise<{ messages: StoredMessage[]; hasMore: boolean }> {
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 100);
  const where = opts.before
    ? and(eq(schema.chatMessages.conversationId, convId), lt(schema.chatMessages.createdAt, opts.before))
    : eq(schema.chatMessages.conversationId, convId);
  const rows = await db
    .select()
    .from(schema.chatMessages)
    .where(where)
    .orderBy(desc(schema.chatMessages.createdAt))
    .limit(limit + 1);
  const hasMore = rows.length > limit;
  return { messages: rows.slice(0, limit).reverse().map(toStored), hasMore };
}
