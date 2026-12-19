/**
 * Stato persistito dell'agente. Tutto sta in `conversations.scope.agent` (jsonb, nessuna migrazione) e in
 * `chat_messages` (testo + widget). Il client non e mai fonte di verita: bozze, riepiloghi e proposte vivono qui.
 */
import { randomBytes } from "node:crypto";
import { and, desc, eq, lt } from "drizzle-orm";
import type { ChatCommand, ChatWidget, FootballType } from "@cecampo/shared";
import { ChatWidgetSchema } from "@cecampo/shared";
import { db, schema } from "../db/client";
import { closeConversationSession, countMessage } from "./sessions";
import { loadMemory } from "./memory";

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
  /** Profilo di strutture nominato dal giocatore (Trello #100); assente = la preferenza personale. */
  profileId?: string;
  profileName?: string;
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
  /** Profilo di strutture della ricerca (Trello #100); assente = la preferenza personale. */
  profileId?: string;
  profileName?: string;
  /** PWA: id delle strutture mostrate nella conferma modificabile; `authorize_search` accetta solo queste. Assente nei riepiloghi vecchi. */
  offered?: string[];
}

export type ProposalState =
  | { kind: "external"; id: string; structureId: string; fieldId: string; from: string; to: string; note?: string; previewToken?: string; bookings?: number; createdAt: string }
  /** «No» a una verifica con l'intervallo sopra prenotazioni (Trello #103): in attesa del sì (o del sì parziale). `ifUnanswered`: solo l'app. */
  | { kind: "check_no"; id: string; checkId: string; from: string; to: string; reason?: string; note?: string; ifUnanswered?: boolean; freeSlot?: { fieldIds: string[]; from: string; to: string }; previewToken?: string; bookings: number; createdAt: string }
  /** Chiusura di tutta la struttura (Trello #82) o di un campo solo (`fieldId`, #118): intervalli ISO e motivo per i giocatori. */
  | { kind: "closure"; id: string; structureId: string; fieldId?: string; ranges: Array<{ from: string; to: string }>; note?: string; previewToken?: string; bookings?: number; createdAt: string }
  /** «Segna disponibile» in attesa di «Conferma disponibilità» (Trello #103): `args` e' la richiesta testuale, `overwrite` solo per un giorno (non per una ricorrenza). */
  | { kind: "open"; id: string; structureId: string; fieldId: string; args: Record<string, unknown>; overwrite: boolean; previewToken?: string; bookings: number; createdAt: string }
  /** Solo proposte salvate prima del rilascio di #103 (vivono fino a 3 giorni): non si creano piu', non aprono nulla da sole. */
  | { kind: "delegation"; id: string; structureId: string; spec: unknown; createdAt: string }
  | { kind: "revoke"; id: string; delegationId: string; createdAt: string }
  | { kind: "alternative"; id: string; bookingId: string; fieldId: string; createdAt: string }
  /** L'avviso «Problema segnalato» è in chat: il giocatore può ancora decidere (alternative o annullamento). */
  | { kind: "conflict"; id: string; bookingId: string; createdAt: string }
  | { kind: "stop"; id: string; searchId: string; createdAt: string }
  /** Avviso del gestore su una prenotazione, in attesa di «Invia avviso» (Trello #79). */
  | { kind: "note"; id: string; bookingId: string; text: string; createdAt: string }
  /** Avviso di struttura (fieldId null) o di campo in attesa di «Pubblica avviso» (Trello #63). Conferma con `g_note_send`. */
  | { kind: "notice_add"; id: string; structureId: string; fieldId: string | null; text: string; startsAt?: string; endsAt?: string; createdAt: string }
  /** Avviso attivo in attesa di «Rimuovi avviso» (Trello #63). Conferma con `g_note_send`. */
  | { kind: "notice_remove"; id: string; noticeId: string; createdAt: string }
  /** Richiesta di spostamento del giocatore in attesa di «Invia richiesta» (Trello #79/#80): `startAt` e' ISO. */
  | { kind: "move"; id: string; bookingId: string; startAt: string; /** Solo la richiesta del gestore: un altro campo della struttura. */ fieldId?: string; note?: string; /** Solo la richiesta del gestore: che cosa diventa il vecchio orario se il giocatore accetta. */ oldSlot?: { outcome: "busy" | "closed" | "open"; note?: string }; /** Solo la richiesta del gestore: se il giocatore rifiuta la prenotazione resta (keep, come prima) o si annulla (Trello #111). */ onDecline?: "keep" | "cancel"; createdAt: string };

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
  /** L'azione vale «da questa in poi» (ricorrenza): sui canali di testo si stampa l'etichetta prima della domanda. */
  series?: true;
  /** Scheda stampata a cui appartiene (0 = la prima) e i nomi di TUTTE le schede stampate nel messaggio (vuoto se non ne hanno): gli ordinali e i nomi contano sulle schede viste, con o senza azioni. */
  card?: number;
  printed?: string[];
  /** Per i suggerimenti testuali: il testo da rimandare come messaggio. */
  text?: string;
  /** Azione registrata ma non stampata (il «sì» la conferma, il nome o l'ordinale no). */
  silent?: true;
  /** Comando dell'azione: serve a riconoscere le scelte pericolose (annullamenti) e il tipo di scheda. Assente nelle opzioni salvate prima. */
  command?: string;
  /** Come l'utente chiama la scheda a cui l'opzione appartiene («Olimpia · Campo 2»): la risposta scritta la sceglie per nome. */
  hint?: string;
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

/** Le scelte dell'ultimo messaggio e il loro stato: `at` quando sono uscite, `carried` se vengono da un messaggio precedente, `reasked` se la domanda e gia stata ripetuta una volta. */
export interface LastOptions {
  options: NumberedOption[];
  carried?: true;
  at?: string;
  reasked?: true;
}

/**
 * Le `options` rimaste dopo che qualcosa e stato tolto o ritirato fuori da un messaggio nuovo: restano, ma `carried` (non sono appena uscite,
 * un «sì» o un nome non le esegue piu da solo). `at` e `reasked` restano quelli di prima.
 */
export function keepLast(prev: LastOptions | undefined, options: NumberedOption[]): LastOptions {
  return { options, ...(options.length ? { carried: true as const } : {}), ...(prev?.at ? { at: prev.at } : {}), ...(prev?.reasked ? { reasked: true as const } : {}) };
}

/** Quanto a lungo una bozza, un riepilogo o un'azione in attesa contano come prenotazione in corso (esenzione dal tetto del piano Free). */
export const BOOKING_FRESH_MS = 30 * 60_000;
export const isFresh = (iso: string | undefined, now: Date, ttl = BOOKING_FRESH_MS): boolean => !!iso && now.getTime() - Date.parse(iso) < ttl;

export interface AgentScope {
  draft?: DraftState;
  /** Quando è iniziata la bozza (ISO). Non si rinnova finché è fresca: una bozza ritoccata di continuo non resta esente dal tetto. */
  draftAt?: string;
  recap?: RecapState;
  proposals: Record<string, ProposalState>;
  pending: Record<string, PendingAction>;
  /**
   * Scelte dell'ultimo messaggio dell'assistente sui canali testuali: si risponde a parole (sì/no, il nome, «la prima»);
   * il numero `n` non e piu stampato e resta solo per i messaggi gia consegnati.
   * `carried`: le scelte arrivano da un messaggio precedente (un turno senza nuove scelte le porta avanti una volta sola).
   */
  last?: LastOptions;
  /** Esiti di azioni deterministiche non ancora viste dal modello. Generali: valgono per la persona, le raccoglie il primo turno col modello di una chat qualsiasi (D76). */
  notes: string[];
  /** Note legate a QUESTA chat (conferma di annullamento armata, «Segnala variazione», «c'era in sospeso»): le legge solo questa chat. */
  chatNotes: string[];
  /** Ultimo avviso registrato in questa chat (vedi `recordNotice`). */
  lastNotice?: LastNotice;
  /** Avvisi del giocatore gia presenti in questa chat (`booked:<id>`, `exhausted:<id>`): non si ripetono come messaggio. Al modello li racconta una volta sola `agent_memories.notice_keys`. */
  noticeKeys?: string[];
  /** Solo nello stato salvato prima di D76 (la migrazione 0046 lo porta in `agent_memories.cleanup_due`): non si scrive più, si ignora e si toglie. */
  cleanupDue?: boolean;
  /** La scheda «Completa il tuo accesso» è già uscita in questa chat: non si ripete in automatico. */
  accessShown?: true;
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
const BOOKING_COMMANDS = ["p_booking_cancel", "p_booking_keep", "p_move_send", "p_move_answer", "g_move_send", "g_move_answer"];

/** Via dalla chat le azioni `g_move_answer` / `p_move_answer` della richiesta (accettare e rifiutare hanno chiave diversa) e le sorelle del loro gruppo, anche dalle opzioni numerate. */
export function dropMoveRequestActions(scope: AgentScope, requestId: string): void {
  const pend = scope.pending;
  const groups = new Set<string>();
  const gone = new Set<string>();
  for (const [id, a] of Object.entries(pend)) {
    if ((a.command === "g_move_answer" || a.command === "p_move_answer") && String(a.args.requestId ?? "") === requestId) {
      gone.add(id);
      if (a.group) groups.add(a.group);
    }
  }
  for (const [id, a] of Object.entries(pend)) if (a.group && groups.has(a.group)) gone.add(id);
  for (const id of gone) delete pend[id];
  if (scope.last && gone.size) scope.last = keepLast(scope.last, scope.last.options.filter((o) => !gone.has(o.actionId)));
}

/** La prenotazione si è chiusa: via proposte, avviso e azioni in sospeso su di essa (e dalle opzioni numerate). */
export function retireConflictActions(scope: AgentScope, bookingId: string): void {
  for (const [k, p] of Object.entries(scope.proposals)) if ((p.kind === "alternative" || p.kind === "conflict" || p.kind === "move") && p.bookingId === bookingId) delete scope.proposals[k];
  const gone = new Set<string>();
  for (const [id, p] of Object.entries(scope.pending)) {
    if ((CONFLICT_COMMANDS.includes(p.command) || BOOKING_COMMANDS.includes(p.command) || RETRY_COMMANDS.includes(p.command)) && String(p.args.bookingId ?? "") === bookingId) {
      gone.add(id);
      delete scope.pending[id];
    }
  }
  if (scope.last && gone.size) scope.last = keepLast(scope.last, scope.last.options.filter((o) => !gone.has(o.actionId)));
}

/** Di che cosa si parla in una partita (prenotazione o ricerca) che è iniziata: gli id con cui si riconoscono le sue tracce nello scope. */
export interface MatchRefs {
  bookingId?: string;
  searchId?: string;
  /** Opzioni della ricerca (le azioni «sì»/«no» di una proposta portano `optionId`). */
  optionIds?: string[];
  /** Codice leggibile `CC-xxxx`: le note per il modello lo citano. */
  code?: string;
  /** Verifiche di disponibilità collegate alla ricerca (le azioni del gestore portano `checkId`). */
  checkIds?: string[];
  /** Richieste di spostamento della prenotazione (le azioni del gestore portano `requestId`). */
  requestIds?: string[];
}

/** Via le proposte scadute (stessa soglia di `saveScope`, ma rispetto a `now`). Ritorna true se ne ha tolta qualcuna. */
export function pruneExpiredProposals(scope: AgentScope, now: Date): boolean {
  let changed = false;
  for (const [k, p] of Object.entries(scope.proposals)) {
    if (now.getTime() - Date.parse(p.createdAt) > TTL_MS) {
      delete scope.proposals[k];
      changed = true;
    }
  }
  return changed;
}

/**
 * Pulizia mirata di fine partita: via da questo scope tutto ciò che riguarda QUELLA prenotazione/ricerca (azioni in sospeso, proposte,
 * ultimo avviso, chiavi degli avvisi, opzioni numerate, note che la citano). Le tracce di altre partite restano. Bozza e riepilogo non
 * hanno un id di partita: non si toccano qui (la rotazione della memoria li aspetta). Ritorna true se qualcosa è cambiato.
 */
export function purgeScopeFor(scope: AgentScope, m: MatchRefs): boolean {
  const checks = new Set(m.checkIds ?? []);
  const requests = new Set(m.requestIds ?? []);
  const ids = new Set([m.bookingId, m.searchId, ...(m.optionIds ?? [])].filter((x): x is string => !!x));
  if (ids.size === 0) return false;
  const removedProposals = new Set<string>();
  const argHit = (args: Record<string, unknown>) =>
    [args.bookingId, args.searchId, args.optionId].some((v) => typeof v === "string" && ids.has(v)) ||
    (typeof args.checkId === "string" && checks.has(args.checkId)) ||
    (typeof args.requestId === "string" && requests.has(args.requestId)) ||
    (typeof args.proposalId === "string" && removedProposals.has(args.proposalId));
  let changed = false;
  for (const [k, p] of Object.entries(scope.proposals)) {
    const hit = "bookingId" in p ? ids.has(p.bookingId) : "searchId" in p ? ids.has(p.searchId) : false;
    if (hit) {
      removedProposals.add(k).add(p.id);
      delete scope.proposals[k];
      changed = true;
    }
  }
  const gone = new Set<string>();
  for (const [id, p] of Object.entries(scope.pending)) {
    if (argHit(p.args)) {
      gone.add(id);
      delete scope.pending[id];
      changed = true;
    }
  }
  if (scope.last) {
    const options = scope.last.options.filter((o) => !gone.has(o.actionId));
    if (options.length !== scope.last.options.length) {
      scope.last = keepLast(scope.last, options);
      changed = true;
    }
  }
  const ln = scope.lastNotice;
  if (ln && ([ln.bookingId, ln.searchId, ln.optionId].some((v) => v && ids.has(v)) || (ln.checkId && checks.has(ln.checkId)) || (ln.requestId && requests.has(ln.requestId)))) {
    delete scope.lastNotice;
    changed = true;
  }
  if (scope.noticeKeys) {
    const keys = scope.noticeKeys.filter((k) => {
      const id = k.slice(k.indexOf(":") + 1);
      return !((/^(booked|notice|exhausted):/.test(k) && ids.has(id)) || (k.startsWith("check:") && checks.has(id)));
    });
    if (keys.length !== scope.noticeKeys.length) {
      scope.noticeKeys = keys;
      changed = true;
    }
  }
  const code = m.code?.replace(/^#/, "");
  const notes = scope.notes.filter((n) => ![...ids, ...checks].some((id) => n.includes(id)) && !(code && n.includes(code)));
  if (notes.length !== scope.notes.length) {
    scope.notes = notes;
    changed = true;
  }
  const chatNotes = scope.chatNotes.filter((n) => ![...ids, ...checks].some((id) => n.includes(id)) && !(code && n.includes(code)));
  if (chatNotes.length !== scope.chatNotes.length) {
    scope.chatNotes = chatNotes;
    changed = true;
  }
  return changed;
}

export const emptyScope = (): AgentScope => ({ proposals: {}, pending: {}, notes: [], chatNotes: [] });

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
export const TTL_MS = 3 * 24 * 3600_000;

export const newId = () => randomBytes(9).toString("base64url");

function parseScope(raw: unknown): AgentScope {
  const agent = (raw as { agent?: Partial<AgentScope> } | null)?.agent;
  const scope = { ...emptyScope(), ...(agent ?? {}), proposals: agent?.proposals ?? {}, pending: agent?.pending ?? {}, notes: agent?.notes ?? [], chatNotes: agent?.chatNotes ?? [] };
  delete scope.cleanupDue; // vecchio formato (D76): la pulizia rimandata sta in `agent_memories`
  return scope;
}

/**
 * La chat di un canale (si crea se manca). `inQueue`: chiamata da dentro la coda della persona, quindi una memoria da azzerare
 * (`reset_due`) si azzera ORA, prima di leggere lo scope; fuori coda non si azzera nulla (D76).
 * Se la riga appartiene a un altro utente o ruolo (numero ricollegato, cambio di ruolo) la chat passa al nuovo: sessione chiusa,
 * messaggi del precedente cancellati, stato azzerato. La memoria di nessuno dei due si tocca.
 */
export async function loadConversation(
  channel: AgentChannel,
  externalKey: string,
  user: { id: string; role: "player" | "gestore" },
  opts: { inQueue?: boolean } = {},
): Promise<Conv> {
  const memory = await loadMemory(user.id, user.role, { drop: opts.inQueue === true });
  const where = and(eq(schema.conversations.channel, channel), eq(schema.conversations.externalKey, externalKey));
  let [row] = await db.select().from(schema.conversations).where(where).limit(1);
  if (!row) {
    await db
      .insert(schema.conversations)
      .values({ channel, externalKey, userId: user.id, role: user.role })
      .onConflictDoNothing();
    [row] = await db.select().from(schema.conversations).where(where).limit(1);
  } else if (row.userId !== user.id || row.role !== user.role) {
    // account ricollegato o cambio di ruolo: la chat segue l'utente autenticato e lo stato si azzera; i messaggi di un'ALTRA persona spariscono
    const otherPerson = row.userId !== user.id;
    await closeConversationSession(row.id, "reset");
    await db.transaction(async (tx) => {
      if (otherPerson) await tx.delete(schema.chatMessages).where(eq(schema.chatMessages.conversationId, row!.id));
      await tx.update(schema.conversations).set({ userId: user.id, role: user.role, scope: null }).where(eq(schema.conversations.id, row!.id));
    });
    row = { ...row, userId: user.id, role: user.role, scope: null };
  }
  const r = row!;
  return {
    id: r.id,
    channel: r.channel,
    externalKey: r.externalKey,
    openaiConversationId: memory.openaiConversationId,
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

/** La conversazione di un canale, se esiste e appartiene a `userId`: non crea la riga (a differenza di `loadConversation`). */
export async function findConversation(channel: AgentChannel, externalKey: string, userId: string): Promise<Conv | null> {
  const [r] = await db
    .select()
    .from(schema.conversations)
    .where(and(eq(schema.conversations.channel, channel), eq(schema.conversations.externalKey, externalKey)))
    .limit(1);
  if (!r || r.userId !== userId) return null;
  return { id: r.id, channel: r.channel, externalKey: r.externalKey, openaiConversationId: null, userId: r.userId, role: r.role, scope: parseScope(r.scope) };
}

/** Una conversazione per id, con lo stato com'è (nessun azzeramento per cambio di utente: chi chiama ha già scelto la riga giusta). */
export async function loadConversationById(id: string): Promise<(Conv & { lastActivityAt: Date; rawScope: unknown }) | null> {
  const [r] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, id)).limit(1);
  if (!r) return null;
  return { id: r.id, channel: r.channel, externalKey: r.externalKey, openaiConversationId: null, userId: r.userId, role: r.role, scope: parseScope(r.scope), lastActivityAt: r.lastActivityAt, rawScope: r.scope };
}

/** `touch: false`: lavoro di manutenzione, non attività della chat (non sposta `lastActivityAt`, da cui dipende il «quieta»). */
export async function saveScope(conv: Conv, opts: { touch?: boolean } = {}): Promise<void> {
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
  conv.scope.chatNotes = conv.scope.chatNotes.slice(-MAX_NOTES);
  const cand = conv.scope.addressCandidates;
  if (cand && now - Date.parse(cand.createdAt) > TTL_MS) delete conv.scope.addressCandidates;
  await db
    .update(schema.conversations)
    .set(opts.touch === false ? { scope: { agent: conv.scope } } : { scope: { agent: conv.scope }, lastActivityAt: new Date() })
    .where(eq(schema.conversations.id, conv.id));
}

/** Svuota una chat: cancella i messaggi e azzera lo stato. La riga resta (id usato da metering e bus). La memoria del Joker non si tocca qui (vedi `dropMemory`). */
export async function resetConversation(convId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(schema.chatMessages).where(eq(schema.chatMessages.conversationId, convId));
    await tx.update(schema.conversations).set({ scope: null }).where(eq(schema.conversations.id, convId));
  });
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
  inputKind?: "tap",
): Promise<StoredMessage> {
  const valid = ChatWidgetSchema.array().parse(widgets);
  const [row] = await db
    .insert(schema.chatMessages)
    .values({ conversationId: convId, role, text, widgets: valid, inputKind: inputKind ?? null })
    .returning();
  // contatori della sessione, scritti ora: il testo sparisce con `/nuova` e la pulizia D28. Mai un motivo per perdere il messaggio.
  await countMessage(convId, role, inputKind).catch((e) => console.error("[sessions] count failed:", (e as Error).message));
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
